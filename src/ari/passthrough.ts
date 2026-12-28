/**
 * Modus B — Passthrough/Aufnahme.
 *
 * Keine KI: der Anruf wird an eine fest hinterlegte Nummer (agent.passthroughTarget)
 * durchgeleitet, beide Beine liegen in einer Mixing-Bridge und werden gemeinsam aufgezeichnet.
 * Legt eine Seite auf, endet der ganze Anruf. Nach dem Auflegen: Aufnahme in GridFS +
 * Batch-Transkription (Deepgram Pre-recorded, Diarization) → ins requests-Dokument.
 */
import { rm } from "node:fs/promises";

import type { AriChannel, AriClient } from "ari-client";

import { writeCallEnd } from "../db/callEnd.js";
import { uploadRecording } from "../db/gridfs.js";
// Gekapseltes Repo: identische API, zusätzlich die Ereignis-Zustellung (0.9.0). Ohne
// WEBHOOK_URL ist es dasselbe Modul — durchgestellte Anrufe sollen aber nicht der eine
// Pfad sein, den der Empfänger nie zu sehen bekommt.
import { callRepo as repo } from "../db/callRepo.js";
import type { CallEndStatus } from "../db/repository.js";
import { transcribeRecording } from "../deepgram/transcribe.js";
import { runPostCallSummary } from "../llm/summarize.js";
import type { ResolvedAgent } from "../types.js";
import { logger } from "../util/logger.js";
import { startBridgeRecording, wavDurationSec, type ActiveRecording } from "./recording.js";
import { resolveOutboundTransfer, transferIntoBridge } from "./transfer.js";
import { isChannelGone } from "./ariErrors.js";

export async function handlePassthrough(
  client: AriClient,
  channel: AriChannel,
  agent: ResolvedAgent,
  meta: {
    targetNumber?: string;
    callerNumber?: string;
    /** Kennung und Status aus dem Overlay-Hook (0.9.0), falls einer konfiguriert ist. */
    agentRef?: string;
    resolverStatus?: "ok" | "unavailable";
  },
): Promise<void> {
  const log = logger.child({ mod: "passthrough", channel: channel.id });
  const target = agent.passthroughTarget;

  const requestId = await repo.createRequest({
    channelId: channel.id,
    mode: "passthrough",
    callerNumber: meta.callerNumber,
    targetNumber: meta.targetNumber,
    ...(agent.id ? { agentId: agent.id as unknown as never } : {}),
    ...(agent.externalRef ? { externalRef: agent.externalRef } : {}),
    ...(meta.agentRef ? { agentRef: meta.agentRef } : {}),
    ...(meta.resolverStatus ? { resolverStatus: meta.resolverStatus } : {}),
  });

  if (!target) {
    log.error("Passthrough ohne Zielnummer (PASSTHROUGH_TARGET) — Abbruch");
    await writeCallEnd(repo, requestId, "failed", { log });
    try { await channel.hangup(); } catch { /* ignore */ }
    return;
  }

  let bridge: any;
  let calleeChannel: any; // der durchverbundene Ziel-Kanal
  let recording: ActiveRecording | null = null;
  let cleaned = false;

  // Beide Beine sind verbunden: legt eine Seite auf, beenden wir die andere ebenfalls.
  const onCallerGone = (_ev: unknown, ch: AriChannel) => {
    if (ch.id === channel.id) void cleanup("completed");
  };
  const onCalleeGone = (_ev: unknown, ch: AriChannel) => {
    if (calleeChannel && ch?.id === calleeChannel.id) void cleanup("completed");
  };

  const cleanup = async (status: CallEndStatus) => {
    if (cleaned) return;
    cleaned = true;
    log.info("Passthrough-Teardown", { status });
    client.removeListener("StasisEnd", onCallerGone);
    client.removeListener("ChannelDestroyed", onCalleeGone);

    try { if (recording) await recording.stop(); } catch { /* ignore */ }
    // Beide Beine + Bridge beenden (durchgeschaltete Beendigung).
    try { await calleeChannel?.hangup(); } catch { /* ignore */ }
    try { await channel.hangup(); } catch { /* ignore */ }
    try { await bridge?.destroy(); } catch { /* ignore */ }

    if (recording) {
      try {
        const gridFsId = await uploadRecording(recording.filePath, `${requestId}.wav`, { requestId });
        const durationSec = await wavDurationSec(recording.filePath).catch(() => 0);
        await repo.setRecording(requestId, { gridFsId, filename: `${requestId}.wav`, channels: "mixed", durationSec });

        // Batch-Transkription (Diarization → caller/callee) — VOR dem Löschen der temp-WAV.
        await repo.setTranscriptionStatus(requestId, "pending");
        const turns = await transcribeRecording(recording.filePath, { language: agent.language });
        for (const turn of turns) await repo.appendTranscript(requestId, turn);
        await repo.setTranscriptionStatus(requestId, "done");
        log.info("Passthrough-Transkription fertig", { turns: turns.length });

        await rm(recording.filePath, { force: true });

        // Post-Call-Summary über das Batch-Transkript (asynchron, blockiert nichts).
        if (agent.summary.enabled) void runPostCallSummary(requestId, agent, log);
      } catch (err) {
        log.warn("Aufnahme/Transkription fehlgeschlagen", { err: String(err) });
        await repo.setTranscriptionStatus(requestId, "failed");
      }
    }

    // Scheitert das Schreiben, holt writeCallEnd es nach (0.20.5) — statt das Gespräch bis
    // zum Neustart als laufend stehen zu lassen.
    await writeCallEnd(repo, requestId, status, { log });
  };

  try {
    await channel.answer();
    await repo.setTransfer(requestId, { attempted: true, target });

    bridge = await client.bridges.create({ type: "mixing" });
    await bridge.addChannel({ channel: channel.id });

    // Kein Mitschnitt, wenn der Agent ihn abgewählt hat. Folge hier größer als im
    // agent-Modus: Im Passthrough entsteht das Transkript AUS der Aufnahme (Batch-
    // Transkription weiter unten) — ohne sie gibt es weder Transkript noch Zusammenfassung.
    recording = agent.recording.enabled ? await startBridgeRecording(bridge, requestId) : null;
    if (!recording) log.info("Aufnahme abgewählt — kein Mitschnitt, kein Transkript");

    // Externe Ziele über den Trunk, mit eigener Absender-Nummer — wie transfer_call (0.20.0).
    // Ein ausgeschriebener Endpunkt (`…@trunk`, `PJSIP/…`) bleibt, wie er ist.
    const dial =
      target.includes("@") || target.startsWith("PJSIP/")
        ? { target }
        : resolveOutboundTransfer(agent, target, meta.callerNumber);
    const { connected, channel: callee, failure } = await transferIntoBridge(
      client,
      bridge,
      dial.target,
      dial.callerId ? { callerId: dial.callerId } : {},
    );
    await repo.setTransfer(requestId, { attempted: true, target, connected, ...(failure ? { failure } : {}) });
    if (!connected) {
      log.info("Passthrough-Ziel nicht erreichbar", { target });
      await cleanup("completed");
      return;
    }
    calleeChannel = callee;
    log.info("Passthrough verbunden", { target });

    // Ende, sobald eine der beiden Seiten auflegt.
    client.on("StasisEnd", onCallerGone);
    client.on("ChannelDestroyed", onCalleeGone);
  } catch (err) {
    // Der Anrufer kann während des Klingelns beim Ziel auflegen — hier laufen mehrere
    // Sekunden Wählzeit, in denen noch kein Hangup-Handler hängt. Ein verschwundener
    // Kanal ist auch hier ein regulärer Ausgang, kein Fehlschlag.
    if (isChannelGone(err)) {
      log.info("Anrufer hat vor dem Durchstellen aufgelegt");
      await cleanup("abandoned");
      return;
    }
    log.error("Passthrough-Fehler", { err: String(err) });
    await cleanup("failed");
  }
}
