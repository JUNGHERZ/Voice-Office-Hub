/**
 * Wählen eines ausgehenden Anrufs über den Trunk (0.20.0).
 *
 * Anders als die Weiterleitung (transfer.ts) gibt es hier keine bestehende Bridge: Der neue
 * Kanal steht für sich, und erst wenn er angenommen ist, baut der Anrufablauf Bridge,
 * Medienkanal und Sprachsitzung darum. Dazu kommt, was die Weiterleitung nicht braucht:
 * die Klingeldauer je Auftrag und der Grund des Scheiterns.
 *
 * Annahme heißt: Der Kanal betritt die Stasis-App (`StasisStart` mit `outbound,<id>`) —
 * ariClient.ts reicht ihn deshalb nicht an den Eingangsweg weiter.
 */
import type { AriChannel, AriClient } from "ari-client";

import { config } from "../config.js";
import { logger } from "../util/logger.js";

const log = logger.child({ mod: "outbound-dial" });

export type DialFailure = "no_answer" | "busy" | "rejected" | "unreachable" | "cancelled";

export type DialOutcome =
  | { kind: "answered"; channel: AriChannel }
  | { kind: "failed"; reason: DialFailure; cause?: number };

export interface DialOptions {
  /** Kanal-Objekt aus `client.Channel()` — seine ID steht schon VOR dem Wählen am Auftrag. */
  channel: AriChannel;
  /** Ziel in E.164 mit `+`. */
  to: string;
  /** Absender in E.164 mit `+` (geprüft: eigene Nummer des Agenten oder OUTBOUND_CALLER_ID). */
  callerId: string;
  /** Stasis-Argumente, an denen die Annahme erkannt wird. */
  appArgs: string;
  ringTimeoutSec: number;
  /** Abbruch über die API, solange es klingelt. */
  signal: AbortSignal;
  /** Es klingelt beim Ziel (180/183). Kann ausbleiben, wenn der Trunk es nicht meldet. */
  onRinging?: () => void;
}

/**
 * Grund eines Endes vor der Annahme aus dem Q.850-Code von `ChannelDestroyed`.
 * 16 (normales Auslösen) vor der Annahme heißt in der Praxis: Die Gegenseite hat das
 * Klingeln beendet — eine Ablehnung, kein technischer Fehler.
 */
export function reasonFromCause(cause: number | undefined): Exclude<DialFailure, "cancelled"> {
  switch (cause) {
    case 17: // USER_BUSY
      return "busy";
    case 16: // NORMAL_CLEARING vor der Annahme
    case 21: // CALL_REJECTED
      return "rejected";
    case 18: // NO_USER_RESPONSE
    case 19: // NO_ANSWER
      return "no_answer";
    default:
      return "unreachable";
  }
}

/** Ziffern für P-Preferred-Identity im sipgate-Format (`49…`, ohne `+`). */
function cli(e164: string): string {
  return e164.replace(/^\+/, "");
}

export function dialOutbound(client: AriClient, opts: DialOptions): Promise<DialOutcome> {
  const { channel } = opts;
  if (opts.signal.aborted) return Promise.resolve({ kind: "failed", reason: "cancelled" });

  return new Promise<DialOutcome>((resolve) => {
    let settled = false;
    let answered = false;

    const finish = (outcome: DialOutcome) => {
      if (settled) return;
      settled = true;
      answered = outcome.kind === "answered";
      clearTimeout(timer);
      client.removeListener("StasisStart", onStart);
      client.removeListener("ChannelDestroyed", onDestroyed);
      client.removeListener("ChannelStateChange", onState);
      opts.signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    const hangup = async () => {
      try {
        await channel.hangup();
      } catch {
        /* schon weg */
      }
    };

    // Eigene Uhr für die Klingeldauer: Der Grund steht dann fest (`no_answer`), statt aus
    // einem Code zu raten, den Asterisk beim eigenen Timeout setzt.
    const timer = setTimeout(() => {
      log.info("Niemand hat abgenommen", { to: opts.to, ringTimeoutSec: opts.ringTimeoutSec });
      finish({ kind: "failed", reason: "no_answer" });
      void hangup();
    }, opts.ringTimeoutSec * 1000);

    const onStart = (_ev: unknown, ch: AriChannel) => {
      if (ch?.id !== channel.id) return;
      finish({ kind: "answered", channel });
    };

    const onDestroyed = (ev: { cause?: number; cause_txt?: string } | undefined, ch: AriChannel) => {
      if (ch?.id !== channel.id) return;
      const reason = reasonFromCause(ev?.cause);
      log.info("Ziel nicht erreicht", { to: opts.to, cause: ev?.cause, causeText: ev?.cause_txt, reason });
      finish({ kind: "failed", reason, ...(ev?.cause !== undefined ? { cause: ev.cause } : {}) });
    };

    const onState = (_ev: unknown, ch: AriChannel & { state?: string }) => {
      if (ch?.id !== channel.id || ch.state !== "Ringing") return;
      opts.onRinging?.();
    };

    const onAbort = () => {
      log.info("Wählen abgebrochen", { to: opts.to });
      finish({ kind: "failed", reason: "cancelled" });
      void hangup();
    };

    client.on("StasisStart", onStart);
    client.on("ChannelDestroyed", onDestroyed);
    client.on("ChannelStateChange", onState);
    opts.signal.addEventListener("abort", onAbort, { once: true });

    const number = cli(opts.callerId);
    const originate = {
      endpoint: `PJSIP/${opts.to}@${config.trunk.endpoint}`,
      app: config.ari.app,
      appArgs: opts.appArgs,
      // Netz unter der eigenen Uhr: Hängt der Prozess, beendet Asterisk das Klingeln selbst.
      timeout: opts.ringTimeoutSec + 10,
      formats: "slin16",
      callerId: number,
      // Absender-Rufnummer wie bei der externen Weiterleitung (sipgate wertet den Header aus).
      variables: {
        [`PJSIP_HEADER(add,${config.trunk.clipHeader})`]: `<sip:${number}@${config.trunk.server}>`,
      },
    };

    Promise.resolve((channel as unknown as { originate(o: unknown): Promise<unknown> }).originate(originate))
      .then(async () => {
        // Abgebrochen oder abgelaufen, während der Kanal entstand: Das Auflegen oben ging
        // ins Leere, weil es ihn da noch nicht gab — jetzt nachholen.
        if (settled && !answered) await hangup();
      })
      .catch((err: unknown) => {
        log.warn("Originate fehlgeschlagen", { to: opts.to, err: String(err) });
        finish({ kind: "failed", reason: "unreachable" });
      });
  });
}
