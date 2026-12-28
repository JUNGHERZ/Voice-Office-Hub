/**
 * Ein ausgehender Auftrag von der Beanspruchung bis zum Ende (0.20.0).
 *
 *   prüfen → vorbereiten (Begrüßung, Werkzeuge) → wählen → klingeln → annehmen → Gespräch
 *
 * Jeder Schritt vor dem Wählen kann den Auftrag beenden, ohne dass es irgendwo klingelt
 * (`preparation_failed`, `cancelled`, `expired`) — dann kommt nur `call.failed`. Ab dem
 * Wählen ist der Auftrag ein Gespräch: `call.started`, danach `call.ended` (angenommen) oder
 * `call.failed` mit Grund (`no_answer`, `busy`, `rejected`, `unreachable`, `cancelled`).
 */
import type { AriClient } from "ari-client";

import { prepareOutboundCall, runOutboundCall, type OutboundPreparation } from "../ari/callHandler.js";
import { config } from "../config.js";
import { END_WRITE_RETRY_MS, writeCallEnd } from "../db/callEnd.js";
import { callRepo } from "../db/callRepo.js";
import type * as repo from "../db/repository.js";
import { logger } from "../util/logger.js";
import { dialOutbound } from "./dial.js";
import { checkOrder, describeErrors, type OrderCheckDeps } from "./order.js";
import { loadAgentDoc, ownNumbers, type StoredOrder } from "./orderStore.js";

export interface OutboundCallDeps {
  repo: Pick<typeof repo, "markDialing" | "markRinging" | "markAnswered" | "failOrder" | "finalizeRequest">;
  check: () => OrderCheckDeps;
  prepare: typeof prepareOutboundCall;
  dial: typeof dialOutbound;
  runCall: typeof runOutboundCall;
  now: () => Date;
  /** Abstände, in denen ein gescheiterter Abschluss-Schreibvorgang nachgeholt wird (0.20.5). */
  endWriteRetryMs: readonly number[];
}

export const defaultOutboundCallDeps: OutboundCallDeps = {
  repo: callRepo,
  check: () => ({
    loadAgentDoc,
    ownNumbers,
    now: () => new Date(),
    allowedPrefixes: config.outbound.allowedPrefixes,
    maxRingTimeoutSec: config.outbound.ringTimeoutSec,
    outboundCallerId: config.trunk.outboundCallerId,
  }),
  prepare: prepareOutboundCall,
  dial: dialOutbound,
  runCall: runOutboundCall,
  now: () => new Date(),
  endWriteRetryMs: END_WRITE_RETRY_MS,
};

/** Stasis-Argumente eines ausgehenden Kanals — ariClient.ts erkennt ihn daran. */
export const OUTBOUND_STASIS_ARG = "outbound";

/**
 * Führt den Auftrag aus und kehrt erst zurück, wenn er vorbei ist — die Engine zählt ihn
 * bis dahin gegen `OUTBOUND_MAX_CONCURRENT`. `signal` ist der Abbruch über die API.
 */
export async function runOutboundOrder(
  client: AriClient,
  order: StoredOrder,
  signal: AbortSignal,
  depsOverride?: Partial<OutboundCallDeps>,
): Promise<void> {
  const deps: OutboundCallDeps = depsOverride ? { ...defaultOutboundCallDeps, ...depsOverride } : defaultOutboundCallDeps;
  const log = logger.child({ mod: "outbound", requestId: order.id });
  const fail = async (reason: string) => {
    await deps.repo.failOrder(order.id, reason);
  };

  if (signal.aborted) return fail("cancelled");
  if (deps.now() >= order.notAfter) return fail("expired");

  // Noch einmal prüfen: Seit dem Auftrag kann der Agent geändert oder abgeschaltet worden
  // sein, und alle Schranken sollen auch für Aufträge gelten, die nicht über die API kamen.
  const check = await checkOrder(
    {
      agentId: order.agentId,
      to: order.to,
      callerId: order.callerId,
      ...(order.overlay ? { overlay: order.overlay } : {}),
      ...(order.agentRef ? { agentRef: order.agentRef } : {}),
      ...(order.idempotencyKey ? { idempotencyKey: order.idempotencyKey } : {}),
      ringTimeoutSec: order.ringTimeoutSec,
      notAfter: order.notAfter,
      firstSpeaker: order.firstSpeaker,
      ...(order.firstSpeakerWaitMs !== undefined ? { firstSpeakerWaitMs: order.firstSpeakerWaitMs } : {}),
      recording: order.recording,
      ...(order.voicemail ? { voicemail: order.voicemail } : {}),
    },
    deps.check(),
  );
  if (!check.ok) {
    log.warn("Auftrag vor dem Wählen ungültig — nicht gewählt", { fields: describeErrors(check.errors) });
    return fail("preparation_failed");
  }
  const valid = check.order;

  let prepared: OutboundPreparation;
  try {
    prepared = await deps.prepare(valid.agent, {
      requestId: order.id,
      remoteNumber: valid.to,
      callerNumber: valid.callerId,
      fixedGreeting: typeof valid.overlay?.greeting === "string" && valid.overlay.greeting.trim().length > 0,
      signal,
    });
  } catch (err) {
    if (signal.aborted) return fail("cancelled");
    log.warn("Vorbereitung gescheitert — nicht gewählt", { err: String(err) });
    return fail("preparation_failed");
  }

  if (signal.aborted || deps.now() >= order.notAfter) {
    await prepared.dispose();
    return fail(signal.aborted ? "cancelled" : "expired");
  }

  // Ab hier ist der Auftrag ein Gespräch. Der Wechsel steht in der Datenbank, BEVOR es
  // klingelt: Ein Absturz danach endet als `engine_restart`, nie als zweites Klingeln.
  const channel = client.Channel();
  let startedAt: Date | null;
  try {
    startedAt = await deps.repo.markDialing(order.id, channel.id);
  } catch (err) {
    // Nicht gewählt: Die Vorbereitung (Werkzeuge, offene Verbindungen) wieder abbauen. Der
    // Auftrag bleibt in Vorbereitung, der Boot-Sweep gibt ihn frei.
    await prepared.dispose();
    throw err;
  }
  if (!startedAt) {
    await prepared.dispose();
    log.warn("Auftrag war nicht mehr in Vorbereitung — nicht gewählt");
    return;
  }
  log.info("Wähle", { to: valid.to, callerId: valid.callerId, ringTimeoutSec: valid.ringTimeoutSec });

  const outcome = await deps.dial(client, {
    channel,
    to: valid.to,
    callerId: valid.callerId,
    appArgs: `${OUTBOUND_STASIS_ARG},${order.id}`,
    ringTimeoutSec: valid.ringTimeoutSec,
    signal,
    onRinging: () => {
      void deps.repo.markRinging(order.id).catch((err) => log.debug("Klingeln nicht vermerkt", { err: String(err) }));
    },
  });

  if (outcome.kind === "failed") {
    await prepared.dispose();
    // Scheitert das Schreiben, holt writeCallEnd es nach — der Platz wird trotzdem frei.
    await writeCallEnd(deps.repo, order.id, "failed", {
      endedReason: outcome.reason,
      log,
      retryMs: deps.endWriteRetryMs,
    });
    return;
  }

  // Abgehoben ist abgehoben: Scheitert nur der Vermerk, läuft das Gespräch trotzdem — sonst
  // hörte die Gegenseite Stille, und niemand räumte den Kanal ab (0.20.5).
  let answeredAt: Date;
  try {
    answeredAt = await deps.repo.markAnswered(order.id);
  } catch (err) {
    answeredAt = deps.now();
    log.warn("Annahme nicht vermerkt — Gespräch läuft trotzdem", { err: String(err) });
  }
  log.info("Angenommen", { ringMs: answeredAt.getTime() - startedAt.getTime() });

  let resolveEnded!: () => void;
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  try {
    await deps.runCall(
      client,
      outcome.channel,
      valid.agent,
      { callerNumber: valid.callerId, remoteNumber: valid.to, ...(valid.agentRef ? { agentRef: valid.agentRef } : {}) },
      {
        requestId: order.id,
        localizer: prepared.localizer,
        greeting: prepared.greeting,
        toolset: prepared.toolset,
        metrics: prepared.metrics,
        answeredAt: answeredAt.getTime(),
        firstSpeaker: valid.firstSpeaker,
        ...(valid.firstSpeakerWaitMs !== undefined ? { firstSpeakerWaitMs: valid.firstSpeakerWaitMs } : {}),
        recording: valid.recording,
        ...(valid.voicemail ? { voicemail: valid.voicemail } : {}),
        cancelSignal: signal,
        onEnded: resolveEnded,
      },
    );
  } catch (err) {
    // runAgentCall fängt seine Fehler selbst und räumt auf; das hier ist nur das Netz.
    log.error("Gespräch ließ sich nicht führen", { err: String(err) });
    resolveEnded();
  }
  await ended;
}
