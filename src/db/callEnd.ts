/**
 * Das Ende eines Gesprächs schreiben, ohne dass ein Schreibfehler den Anruf festhält (0.20.5).
 *
 * Bis 0.20.4 wartete der Abschluss eines Gesprächs auf diesen einen Schreibvorgang. Scheiterte
 * er, kam der Rest des Abschlusses nie an die Reihe: Ein ausgehender Anruf belegte seinen Platz
 * bis zum Neustart (die Engine zählt ihn, bis `onEnded` kommt), das Gespräch stand weiter als
 * laufend da, und kein Ende-Ereignis ging hinaus.
 *
 * Jetzt kehrt der erste Versuch immer zurück, auch wenn er scheitert. Das Ende holt ein
 * Hintergrund-Takt nach, mit der Endezeit des ersten Versuchs — Dauer und Ereignis stimmen
 * dann, als wäre nichts gewesen. Der Schreibvorgang ist dafür wiederholbar: Er setzt nur
 * Werte, und das Ende-Ereignis geht erst hinaus, wenn er vollständig gelang. Gibt die Engine
 * vorher auf (Neustart), schließt der Boot-Sweep das Gespräch als `engine_restart`.
 */
import type { Logger } from "../util/logger.js";
import type { CallEndStatus, CallMetrics } from "./repository.js";

/** Abstände der Wiederholungen: gut 20 Minuten, dann bleibt es beim Boot-Sweep. */
export const END_WRITE_RETRY_MS: readonly number[] = [1_000, 5_000, 15_000, 60_000, 300_000, 900_000];

export interface CallEndStore {
  finalizeRequest(
    id: string,
    status: CallEndStatus,
    metrics?: CallMetrics,
    endedReason?: string,
    endedAt?: Date,
  ): Promise<void>;
}

export interface CallEndOptions {
  metrics?: CallMetrics;
  endedReason?: string;
  log: Logger;
  /** Läuft genau einmal, sobald das Ende geschrieben ist — sofort oder beim Nachholen. */
  onWritten?: () => void;
  retryMs?: readonly number[];
  now?: () => Date;
}

/**
 * Schreibt das Ende. Liefert true, wenn der erste Versuch gelang, sonst false — dann läuft
 * das Nachholen im Hintergrund. Wirft nie.
 */
export async function writeCallEnd(
  store: CallEndStore,
  id: string,
  status: CallEndStatus,
  opts: CallEndOptions,
): Promise<boolean> {
  const { log } = opts;
  const endedAt = opts.now ? opts.now() : new Date();
  const delays = opts.retryMs ?? END_WRITE_RETRY_MS;
  const write = () => store.finalizeRequest(id, status, opts.metrics, opts.endedReason, endedAt);
  const written = () => {
    try {
      opts.onWritten?.();
    } catch (err) {
      log.warn("Nacharbeit nach dem Gesprächsende gescheitert", { requestId: id, err: String(err) });
    }
  };

  const retry = (index: number): void => {
    if (index >= delays.length) {
      log.error("Ende des Gesprächs nicht geschrieben — bleibt bis zum nächsten Neustart offen", {
        requestId: id,
        versuche: delays.length + 1,
      });
      return;
    }
    const timer = setTimeout(() => {
      write().then(
        () => {
          log.info("Ende des Gesprächs nachgeholt", { requestId: id, versuch: index + 2 });
          written();
        },
        (err: unknown) => {
          log.warn("Ende des Gesprächs weiter nicht geschrieben", { requestId: id, versuch: index + 2, err: String(err) });
          retry(index + 1);
        },
      );
    }, delays[index]);
    timer.unref?.();
  };

  try {
    await write();
  } catch (err) {
    log.warn("Ende des Gesprächs nicht geschrieben — wird nachgeholt", { requestId: id, status, err: String(err) });
    retry(0);
    return false;
  }
  written();
  return true;
}
