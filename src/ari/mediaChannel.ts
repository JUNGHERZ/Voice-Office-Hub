/**
 * Den eigenen Medienkanal in die Bridge hängen (0.21.10).
 *
 * Asterisk legt ihn asynchron an: Die Antwort auf `externalMedia` kommt, bevor der Kanal in der
 * Stasis-Anwendung angekommen ist. Ein `addChannel` im selben Moment scheitert dann mit „Channel
 * not in Stasis application“, demselben Text wie bei einem aufgelegten Anrufer. Bis 0.21.9
 * legte die Engine deshalb gelegentlich gleich nach dem Abheben auf, obwohl der Anrufer in der
 * Leitung war, und verbuchte das als `abandoned` (gemessen: 2 von 200 Aufbauten).
 */
import type { AriBridge } from "ari-client";

import type { Logger } from "../util/logger.js";
import { MediaChannelError, isNotInStasis } from "./ariErrors.js";

/** Pausen zwischen den Anläufen, zusammen gut eine Sekunde. Üblich ist ein zweiter Anlauf. */
export const MEDIA_JOIN_RETRY_MS: readonly number[] = [5, 10, 20, 40, 80, 160, 320, 640];

export interface JoinMediaOptions {
  /** Ist der Anrufer inzwischen weg? Dann lohnt kein weiterer Anlauf. */
  callerGone: () => boolean;
  log: Logger;
  retryMs?: readonly number[];
}

/** Wirft `MediaChannelError`, wenn der Kanal nicht in die Bridge kommt. */
export async function joinMediaChannel(
  bridge: Pick<AriBridge, "addChannel">,
  channelId: string,
  { callerGone, log, retryMs = MEDIA_JOIN_RETRY_MS }: JoinMediaOptions,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await bridge.addChannel({ channel: channelId });
      if (attempt > 0) log.info("Medienkanal war nicht sofort bereit", { anlaeufe: attempt + 1 });
      return;
    } catch (err) {
      const pause = isNotInStasis(err) && !callerGone() ? retryMs[attempt] : undefined;
      if (pause === undefined) throw new MediaChannelError(err);
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
}
