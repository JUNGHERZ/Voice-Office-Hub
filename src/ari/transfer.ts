/**
 * Weiterleitung mit Auto-Rückkehr (Vorstufe Warm Transfer) über ARI.
 *
 * Ablauf:
 *   1. Neuen Kanal zum Ziel dialen und in die bestehende Bridge legen.
 *   2. Nimmt das Ziel innerhalb TRANSFER_TIMEOUT an → connected:true (Mensch ↔ Anrufer).
 *   3. Sonst (Timeout/abgelehnt/besetzt) → Kanal aufräumen, connected:false → der
 *      callHandler reaktiviert den Agenten (Session bleibt durchgehend offen, Kontext erhalten).
 */
import type { AriBridge, AriClient } from "ari-client";

import { config } from "../config.js";
import type { ResolvedAgent } from "../types.js";
import { logger } from "../util/logger.js";
import { looksExternal, toSipgateCli } from "../util/phone.js";
import { isEndpointMissing } from "./ariErrors.js";

const log = logger.child({ mod: "transfer" });

/**
 * Warum eine Weiterleitung nicht zustande kam, wenn es mehr ist als „niemand nahm ab“ (0.21.9).
 * `invalid_target`: Das Ziel gibt es nicht, es hat nirgends geklingelt.
 */
export type TransferFailure = "invalid_target";

export interface TransferResult {
  connected: boolean;
  channel?: any;
  failure?: TransferFailure;
}

/** Q.850-Codes des Trunks für eine Nummer, die es nicht gibt: nicht vergeben, falsches Format. */
const INVALID_NUMBER_CAUSES: ReadonlySet<number> = new Set([1, 28]);

/**
 * Gibt es die Durchwahl nicht? Gefragt wird erst nach einem gescheiterten Wählversuch, denn der
 * sagt es nicht: Asterisk meldet „Allocation failed“, ob die Durchwahl fehlt oder ihr Telefon nur
 * gerade nicht angemeldet ist (geprüft mit 20.6). Über den Trunk scheitert das Wählen nicht am
 * Ziel, sondern an der eigenen Leitung. Im Zweifel gibt es das Ziel.
 */
async function extensionMissing(client: AriClient, endpoint: string): Promise<boolean> {
  const resource = endpoint.replace(/^PJSIP\//, "");
  if (resource.includes("@")) return false;
  try {
    await client.endpoints.get({ tech: "PJSIP", resource });
    return false;
  } catch (err) {
    return isEndpointMissing(err);
  }
}

export interface TransferOptions {
  /** Absender-CLI (sipgate-Format `49…`) für externe Wahl über den Trunk → P-Preferred-Identity. */
  callerId?: string;
  appArgs?: string;
  /**
   * Bricht das Klingeln ab: Legt der Anrufer auf, solange das Ziel noch klingelt, legt der
   * Aufrufer hierüber auch den Ziel-Kanal auf. Ohne das klingelte das Zieltelefon bis zum
   * Timeout weiter — und wer abnahm, landete in einem Gespräch, das es nicht mehr gab.
   */
  signal?: AbortSignal;
}

/**
 * Entscheidet, WIE ein Transfer-Ziel gewählt wird:
 *  - **intern** (kurze Durchwahl, z. B. `101`) → `PJSIP/<ziel>` wie bisher, keine CLI.
 *  - **extern** (PSTN/Mobil) → `PJSIP/<e164>@<trunk-endpoint>` + Absender-CLI.
 *    CLI = Original-Anrufernummer, wenn `agent.useTransferCallerId` UND der Trunk CLIP no screening
 *    erlaubt (`TRUNK_CLIP_NO_SCREENING`); sonst die eigene Agent-DID (bzw. `OUTBOUND_CALLER_ID`).
 */
export function resolveOutboundTransfer(
  agent: Pick<ResolvedAgent, "targetNumbers" | "useTransferCallerId">,
  target: string,
  callerNumber?: string,
): { target: string; callerId?: string } {
  if (!looksExternal(target)) return { target };

  // Ziel als E.164 mit führendem "+" (sipgate erwartet das im Request-URI).
  const dialNumber = `+${toSipgateCli(target)}`;
  const ownRaw = (agent.targetNumbers ?? []).find(looksExternal) || config.trunk.outboundCallerId;
  const ownCli = toSipgateCli(ownRaw);

  let callerId = ownCli;
  if (agent.useTransferCallerId) {
    if (config.trunk.clipNoScreening) {
      callerId = toSipgateCli(callerNumber) || ownCli;
    } else {
      log.warn("useTransferCallerId aktiv, aber TRUNK_CLIP_NO_SCREENING=false → eigene Nummer", {
        callerNumber,
      });
    }
  }

  return { target: `${dialNumber}@${config.trunk.endpoint}`, callerId: callerId || undefined };
}

export async function transferIntoBridge(
  client: AriClient,
  bridge: AriBridge,
  target: string,
  opts: TransferOptions = {},
): Promise<TransferResult> {
  const appArgs = opts.appArgs ?? "transfer";
  const endpoint = target.startsWith("PJSIP/") ? target : `PJSIP/${target}`;
  let outbound: any;

  try {
    outbound = client.Channel();
  } catch {
    // Ältere ari-client-API: channels.originate
    outbound = undefined;
  }

  // Der Anrufer ist schon weg, bevor überhaupt gewählt wurde: gar nicht erst klingeln lassen.
  if (opts.signal?.aborted) return { connected: false };

  return new Promise<TransferResult>((resolve) => {
    let settled = false;
    let connectedOutcome = false;
    const done = (connected: boolean, failure?: TransferFailure) => {
      if (settled) return;
      settled = true;
      connectedOutcome = connected;
      clearTimeout(timer);
      client.removeListener("StasisStart", onStart);
      client.removeListener("ChannelDestroyed", onDestroyed);
      opts.signal?.removeEventListener("abort", onAbort);
      // Bei Erfolg den Ziel-Kanal zurückgeben, damit der callHandler die durchgeschaltete
      // Beendigung verdrahten kann (legt eine Seite auf → ganzer Anruf endet).
      resolve({ connected, channel: connected ? outbound : undefined, ...(failure ? { failure } : {}) });
    };

    const invalidTarget = () => {
      log.warn("Weiterleitungsziel gibt es nicht — es hat nirgends geklingelt", { target });
      done(false, "invalid_target");
    };

    const timer = setTimeout(async () => {
      log.info("Transfer-Timeout — Rückkehr zum Agenten", { target });
      await cleanup();
      done(false);
    }, config.transfer.timeoutSec * 1000);

    const cleanup = async () => {
      try {
        await outbound?.hangup?.();
      } catch {
        /* schon weg */
      }
    };

    const originateOpts: Record<string, unknown> = {
      endpoint,
      app: config.ari.app,
      appArgs,
      timeout: config.transfer.timeoutSec,
      formats: "slin16",
    };
    // Externe Wahl über den Trunk: Absender-Rufnummer setzen. sipgate wertet die angezeigte
    // Nummer aus `P-Preferred-Identity` aus (gesetzt als PJSIP-Header beim Kanalaufbau).
    if (opts.callerId) {
      originateOpts.callerId = opts.callerId;
      originateOpts.variables = {
        [`PJSIP_HEADER(add,${config.trunk.clipHeader})`]: `<sip:${opts.callerId}@${config.trunk.server}>`,
      };
    }

    // Named handlers, damit removeListener sie in done() entfernen kann.
    const onStart = (_ev: unknown, ch: any) => {
      if (outbound && ch?.id === outbound.id) {
        // Ziel hat angenommen → in die Bridge legen.
        bridge
          .addChannel({ channel: outbound.id })
          .then(() => {
            log.info("Ziel verbunden", { target });
            done(true);
          })
          .catch(async (err: unknown) => {
            log.warn("addChannel fehlgeschlagen", { err: String(err) });
            await cleanup();
            done(false);
          });
      }
    };

    const onDestroyed = (ev: { cause?: number } | undefined, ch: any) => {
      if (outbound && ch?.id === outbound.id && !settled) {
        if (ev?.cause !== undefined && INVALID_NUMBER_CAUSES.has(ev.cause)) {
          invalidTarget();
          return;
        }
        log.info("Ziel-Kanal beendet (abgelehnt/besetzt)", { target, cause: ev?.cause });
        done(false);
      }
    };

    // Der Anrufer legt auf, während das Ziel noch klingelt: Ziel-Kanal auflegen, fertig.
    const onAbort = () => {
      if (settled) return;
      log.info("Anrufer hat aufgelegt — Klingeln beim Ziel abgebrochen", { target });
      void cleanup();
      done(false);
    };

    client.on("StasisStart", onStart);
    client.on("ChannelDestroyed", onDestroyed);
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    const startOriginate = outbound
      ? outbound.originate(originateOpts)
      : client.channels.originate(originateOpts).then((ch: any) => (outbound = ch));

    Promise.resolve(startOriginate)
      .then(async () => {
        // Abgebrochen (oder abgelaufen), während der Kanal noch entstand: Das Auflegen oben
        // ging ins Leere, weil es ihn da noch nicht gab — jetzt gibt es ihn, also nachholen.
        if (settled && !connectedOutcome) await cleanup();
      })
      .catch(async (err: unknown) => {
        await cleanup();
        if (await extensionMissing(client, endpoint)) {
          invalidTarget();
          return;
        }
        log.error("Originate fehlgeschlagen", { target, err: String(err) });
        done(false);
      });
  });
}
