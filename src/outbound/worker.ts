/**
 * Auftragstakt der Engine für ausgehende Anrufe (0.20.0).
 *
 * API und Engine teilen nur die Datenbank. Die Engine schaut deshalb im Takt nach — ein
 * Change Stream bräuchte ein Replica Set, das eine Appliance mit einer einzelnen MongoDB
 * nicht hat. Je Takt, in dieser Reihenfolge:
 *
 *   1. abgelaufene Aufträge beenden (`expired`)
 *   2. wartende Aufträge mit Abbruch beenden (`cancelled`)
 *   3. laufende Aufträge mit Abbruch abbrechen (die Engine legt auf)
 *   4. bis zur Höchstzahl neue Aufträge beanspruchen und starten
 *
 * Alle Zustandswechsel schreibt nur die Engine; die API setzt höchstens `cancelRequestedAt`.
 */
import type { AriClient } from "ari-client";

import { config } from "../config.js";
import { callRepo } from "../db/callRepo.js";
import { logger } from "../util/logger.js";
import { runOutboundOrder } from "./call.js";
import {
  cancelledQueuedIds,
  cancelRequestedAmong,
  claimNextOrder,
  expiredOrderIds,
  type StoredOrder,
} from "./orderStore.js";

const log = logger.child({ mod: "outbound-worker" });

export interface OutboundWorkerDeps {
  now: () => Date;
  pollMs: number;
  maxConcurrent: number;
  claimNext: (now: Date) => Promise<StoredOrder | null>;
  expiredIds: (now: Date) => Promise<string[]>;
  cancelledQueuedIds: () => Promise<string[]>;
  cancelRequestedAmong: (ids: string[]) => Promise<string[]>;
  failOrder: (id: string, reason: string) => Promise<boolean>;
  runOrder: (client: AriClient, order: StoredOrder, signal: AbortSignal) => Promise<void>;
}

export interface OutboundWorker {
  /** Ein Takt — exportiert für Tests; im Betrieb ruft ihn der Timer. */
  tick(): Promise<void>;
  /** Laufende Aufträge (Vorbereitung, Klingeln, Gespräch). */
  active(): number;
  stop(): void;
}

export function startOutboundWorker(
  client: AriClient,
  depsOverride: Partial<OutboundWorkerDeps> = {},
  opts: { autoStart?: boolean } = {},
): OutboundWorker {
  const deps: OutboundWorkerDeps = {
    now: () => new Date(),
    pollMs: config.outbound.pollMs,
    maxConcurrent: config.outbound.maxConcurrent,
    claimNext: claimNextOrder,
    expiredIds: expiredOrderIds,
    cancelledQueuedIds,
    cancelRequestedAmong,
    failOrder: (id, reason) => callRepo.failOrder(id, reason),
    runOrder: (c, order, signal) => runOutboundOrder(c, order, signal),
    ...depsOverride,
  };
  const running = new Map<string, AbortController>();
  let ticking = false;
  let stopped = false;

  const tick = async () => {
    if (ticking || stopped) return;
    ticking = true;
    try {
      const now = deps.now();
      for (const id of await deps.expiredIds(now)) {
        if (await deps.failOrder(id, "expired")) log.info("Auftrag verfallen", { id });
      }
      for (const id of await deps.cancelledQueuedIds()) {
        if (await deps.failOrder(id, "cancelled")) log.info("Auftrag abgebrochen, bevor er gewählt wurde", { id });
      }
      if (running.size) {
        for (const id of await deps.cancelRequestedAmong([...running.keys()])) {
          const ctrl = running.get(id);
          if (ctrl && !ctrl.signal.aborted) ctrl.abort();
        }
      }
      while (!stopped && running.size < deps.maxConcurrent) {
        const order = await deps.claimNext(now);
        if (!order) break;
        const ctrl = new AbortController();
        running.set(order.id, ctrl);
        log.info("Auftrag übernommen", { id: order.id, laufend: running.size });
        void deps
          .runOrder(client, order, ctrl.signal)
          .catch((err) => log.error("Auftrag mit Fehler beendet", { id: order.id, err: String(err) }))
          .finally(() => running.delete(order.id));
      }
    } catch (err) {
      // Ein Datenbank-Hickser darf den Takt nicht beenden — der nächste versucht es wieder.
      log.warn("Auftragstakt fehlgeschlagen", { err: String(err) });
    } finally {
      ticking = false;
    }
  };

  const timer = opts.autoStart === false ? undefined : setInterval(() => void tick(), deps.pollMs);
  timer?.unref?.();
  if (timer) {
    log.info("Ausgehende Anrufe aktiv", {
      maxConcurrent: deps.maxConcurrent,
      prefixes: config.outbound.allowedPrefixes.join(",") || "(keine — nichts erlaubt)",
    });
    void tick();
  }

  return {
    tick,
    active: () => running.size,
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}
