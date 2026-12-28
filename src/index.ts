/**
 * Bootstrap der Telefonie-Komponente:
 *   Config laden → MongoDB verbinden → Tools registrieren → ARI verbinden & Stasis starten.
 */
import { config } from "./config.js";
import {
  DEEPGRAM_REGIONS,
  endpointDrift,
} from "./deepgram/endpoints.js";
import { connectMongo, disconnectMongo } from "./db/mongo.js";
import { startRecordingRetention } from "./db/recordingRetention.js";
import { startRequestRetention } from "./db/requestRetention.js";
import { callRepo } from "./db/callRepo.js";
import { startAri } from "./ari/ariClient.js";
import { audioSocketServer } from "./ari/audiosocketServer.js";
import { readModelChain } from "./llm/chain.js";
import { startOutboundWorker } from "./outbound/worker.js";
import { registerAllTools } from "./tools/index.js";
import { printBanner } from "./util/banner.js";
import { logger } from "./util/logger.js";
import { notifier } from "./webhooks/notifier.js";

const log = logger.child({ mod: "bootstrap" });

process.on("unhandledRejection", (reason) => {
  log.error("Unbehandelte Promise-Rejection", { reason: String(reason) });
});
process.on("uncaughtException", (err) => {
  log.error("Uncaught Exception", { err: String(err) });
});

/** Host einer URL fürs Log; unparsbare Werte bleiben roh, damit der Fehler sichtbar ist. */
function hostOrRaw(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function main(): Promise<void> {
  printBanner();
  log.info("Starte Voice-Office-Hub", {
    app: config.ari.app,
    llm: config.llm.provider,
    embedAsterisk: config.ari.embedAsterisk,
    echoTest: config.echoTest,
    // Wohin das Anruferaudio tatsächlich geht — unabhängig davon, ob es über
    // DEEPGRAM_REGION oder eine einzelne URL-Variable eingestellt wurde.
    deepgramRegion: config.deepgram.region,
    sttHost: hostOrRaw(config.native.sttUrl),
  });

  if (!config.deepgram.regionRecognized) {
    log.error(
      `DEEPGRAM_REGION hat einen unbekannten Wert — es gilt "global" (USA). Erlaubt: ${DEEPGRAM_REGIONS.join(", ")}.`,
      { configured: process.env.DEEPGRAM_REGION },
    );
  }

  const drift = endpointDrift(config.deepgram.region, {
    sttUrl: config.native.sttUrl,
    ttsUrl: config.native.ttsUrl,
    fluxTtsUrl: config.native.fluxTtsUrl,
    agentUrl: config.deepgram.agentUrl,
  });
  if (drift.kind === "uniform") {
    // Die URLs gewinnen und sind untereinander stimmig — der Verkehr ist also in
    // Ordnung. Gefährlich ist nur die Richtung, in der jemand EU wollte und global
    // bekommt; umgekehrt ist es bloß eine vor 0.8.12 eingerichtete Installation.
    const msg =
      `Deepgram-URLs überschreiben DEEPGRAM_REGION — effektiv gilt "${drift.actual}". ` +
      `Sauberer: DEEPGRAM_REGION=${drift.actual} setzen und die einzelnen URL-Variablen entfernen.`;
    if (drift.actual === "global") log.warn(msg, { region: config.deepgram.region });
    else log.info(msg, { region: config.deepgram.region });
  } else if (drift.kind === "mixed") {
    log.warn("Deepgram-URLs sind uneinheitlich — ein Teil des Verkehrs läuft woanders", {
      region: config.deepgram.region,
      abweichend: drift.fields,
    });
  }

  // Anhänge an den Modellnamen (0.21.8) schon beim Start prüfen: Ein Tippfehler fiele sonst erst
  // im Gespräch auf, und dort nur als langsames Modell.
  readModelChain(config.llm.model, log, { variable: "LLM_MODEL" });
  readModelChain(config.summary.model, log, { variable: "SUMMARY_MODEL" });
  readModelChain(config.localize.model, log, { variable: "LOCALIZE_MODEL" });

  if (!config.echoTest && !config.deepgram.apiKey) {
    log.warn("DEEPGRAM_API_KEY ist leer — Anrufe scheitern bis ein Key gesetzt ist.");
  }

  await connectMongo();

  // Verwaiste Anrufe der Vor-Instanz schließen (Absturz/Redeploy mitten im Gespräch):
  // beim Engine-Start KANN nichts mehr in_progress sein — Reste würden sonst dauerhaft
  // in der Live-Ansicht als „laufend" erscheinen. Seit 0.20.0 mit Grund `engine_restart`
  // und Abschluss-Ereignis; ausgehende Aufträge in Vorbereitung werden wieder frei.
  const orphaned = await callRepo.failOrphanedRequests();
  if (orphaned.length) log.warn("Verwaiste in_progress-Requests als failed markiert", { count: orphaned.length });
  const released = await callRepo.releasePreparingOrders();
  if (released) log.warn("Ausgehende Aufträge aus der Vorbereitung wieder freigegeben", { count: released });

  // Aufbewahrungsgrenze für Aufnahmen (0.10.0): ein Lauf beim Start, danach stündlich.
  // Ohne RECORDING_TTL_DAYS wird nicht einmal ein Timer gestellt.
  startRecordingRetention();
  // Aufbewahrungsfrist für Gesprächsinhalte (0.21.6), derselbe Takt. Nach dem Schließen der
  // verwaisten Anrufe: Deren Abschluss-Ereignisse stehen dann schon in der Zustellung.
  startRequestRetention();

  registerAllTools();
  if (config.audio.transport === "audiosocket") {
    await audioSocketServer.start();
  }
  const client = await startAri();
  // Ausgehende Aufträge (0.20.0): Ohne OUTBOUND_ENABLED läuft kein Takt.
  const outbound = config.outbound.enabled ? startOutboundWorker(client) : undefined;

  const shutdown = async (signal: string) => {
    log.info("Shutdown", { signal });
    outbound?.stop();
    try {
      client.stop?.();
    } catch { /* ignore */ }
    await audioSocketServer.stop().catch(() => undefined);
    // Offene Ereignis-Zustellungen kurz auslaufen lassen: die Warteschlange liegt im
    // Speicher, ein Redeploy mitten im Backoff würde sie sonst verlieren.
    await notifier.flush(5000).catch(() => undefined);
    await disconnectMongo().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  log.error("Fataler Startfehler", { err: String(err) });
  process.exit(1);
});
