/**
 * Dünne Helfer rund um die `requests`-Collection: Anlegen, inkrementelles Anhängen
 * von Transkript-Turns und Tool-Aufrufen, Finalisieren. Hält die DB-Details aus dem
 * callHandler/agentSession heraus.
 */
import type { Types } from "mongoose";

import { RequestModel } from "./models/Request.js";

export interface NewRequestInput {
  channelId: string;
  mode: "agent" | "passthrough";
  callerNumber?: string;
  targetNumber?: string;
  /** Web-Widget: Token für das öffentliche Live-Transkript des Anrufs. */
  widgetToken?: string;
  agentId?: Types.ObjectId;
  /** Opake Kennung aus dem Overlay-Hook (0.9.0); wird in allen Ereignissen gespiegelt. */
  agentRef?: string;
  /** Kennung des anlegenden Systems, vom Agenten übernommen (0.10.0). */
  externalRef?: string;
  /** Ob das Overlay griff. Nur gesetzt, wenn ein Hook konfiguriert ist. */
  resolverStatus?: "ok" | "unavailable";
  /**
   * Nummer der Gegenseite (0.20.0). Fehlt sie, gilt bei einem eingehenden Anruf der Anrufer —
   * ausgehende Gespräche entstehen nicht hier, sondern als Auftrag (siehe outbound/orderStore.ts).
   */
  remoteNumber?: string;
  /** Testsitzung (0.21.0) — fehlt bei allen anderen Gesprächen. */
  test?: boolean;
  /** Felder, an denen eine Testsitzung scheiterte (0.21.0): Name und Art, nie der Wert. */
  fieldErrors?: Array<{ field: string; reason: string }>;
}

export interface TranscriptTurn {
  t: number;
  end?: number;
  speaker: string;
  text: string;
}

export interface FunctionCallRecord {
  name: string;
  arguments?: unknown;
  result?: unknown;
  status: "ok" | "error";
  requestedAt: Date;
  completedAt: Date;
}

export async function createRequest(input: NewRequestInput): Promise<string> {
  const doc = await RequestModel.create({
    channelId: input.channelId,
    mode: input.mode,
    callerNumber: input.callerNumber,
    targetNumber: input.targetNumber,
    widgetToken: input.widgetToken,
    agentId: input.agentId,
    agentRef: input.agentRef,
    externalRef: input.externalRef,
    resolverStatus: input.resolverStatus,
    direction: "inbound",
    remoteNumber: input.remoteNumber ?? input.callerNumber,
    ...(input.test ? { test: true } : {}),
    ...(input.fieldErrors?.length ? { fieldErrors: input.fieldErrors } : {}),
    startedAt: new Date(),
    status: "in_progress",
  });
  return doc.id;
}

// ── Ausgehende Aufträge (0.20.0) ─────────────────────────────────────────────
// Angelegt werden sie von der API (outbound/orderStore.ts). Hier stehen nur die Übergänge,
// an denen Ereignisse hängen — der Ereignis-Dekorator (callRepo.ts) sieht so jeden davon.

/**
 * Das Wählen beginnt: Ab hier ist der Auftrag ein Gespräch (`in_progress`, `startedAt`).
 * Geschrieben VOR dem Originate — stürzt die Engine danach ab, findet der Boot-Sweep ein
 * laufendes Gespräch und beendet es, statt den Auftrag ein zweites Mal klingeln zu lassen.
 * Liefert den Zeitpunkt, oder null, wenn der Auftrag nicht mehr in Vorbereitung war.
 */
export async function markDialing(id: string, channelId: string): Promise<Date | null> {
  const startedAt = new Date();
  const res = await RequestModel.updateOne(
    { _id: id, status: "preparing" },
    { $set: { status: "in_progress", startedAt, channelId } },
  );
  return res.modifiedCount ? startedAt : null;
}

/** Es klingelt beim Ziel. Nur der erste Hinweis zählt (true), weitere sind Wiederholungen. */
export async function markRinging(id: string): Promise<boolean> {
  const res = await RequestModel.updateOne(
    { _id: id, "outbound.ringingAt": null },
    { $set: { "outbound.ringingAt": new Date() } },
  );
  return res.modifiedCount > 0;
}

/** Der Angerufene hat abgehoben. Ab hier zählt die Gesprächsdauer. */
export async function markAnswered(id: string): Promise<Date> {
  const answeredAt = new Date();
  await RequestModel.updateOne({ _id: id }, { $set: { answeredAt } });
  return answeredAt;
}

/**
 * Auftrag beenden, der nie gewählt wurde (`expired`, `cancelled`, `preparation_failed`) —
 * nur, solange er noch wartet oder vorbereitet wird. Liefert false, wenn ihn inzwischen
 * etwas anderes weitergebracht hat. Das Overlay wird dabei entfernt (siehe Request-Schema).
 */
export async function failOrder(id: string, endedReason: string): Promise<boolean> {
  const res = await RequestModel.updateOne(
    { _id: id, status: { $in: ["queued", "preparing"] } },
    { $set: { status: "failed", endedReason, endedAt: new Date() }, $unset: { "outbound.overlay": 1, "outbound.voicemail": 1 } },
  );
  return res.modifiedCount > 0;
}

export async function appendTranscript(id: string, turn: TranscriptTurn): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $push: { transcript: turn } });
}

/**
 * Letzten Agenten-Turn im Transkript kürzen (Sprechuhr). Das Protokoll soll zeigen,
 * was der Anrufer GEHÖRT hat — beim Anhängen war das noch nicht bekannt, weil die
 * Sprachausgabe da gerade erst anfing.
 */
export async function truncateLastAgentTranscript(id: string, text: string): Promise<void> {
  const doc = await RequestModel.findById(id, { transcript: 1 }).lean<{
    transcript?: TranscriptTurn[];
  }>();
  const list = doc?.transcript ?? [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.speaker === "agent") {
      await RequestModel.updateOne({ _id: id }, { $set: { [`transcript.${i}.text`]: text } });
      return;
    }
  }
}

export async function appendFunctionCall(id: string, call: FunctionCallRecord): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $push: { functionCalls: call } });
}

/** Der gesprochene Eröffnungssatz — siehe `greetingText` im Request-Schema. */
export async function setGreetingText(id: string, greetingText: string): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { greetingText } });
}

/**
 * Felder, an denen eine Testsitzung scheiterte (0.21.0) — für die Fälle, in denen das erst
 * nach dem Anlegen feststeht (Werkzeuge). Vor dem Abschluss geschrieben, damit das
 * Ende-Ereignis sie mitnimmt.
 */
export async function setFieldErrors(id: string, fieldErrors: Array<{ field: string; reason: string }>): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { fieldErrors } });
}

export async function setLanguage(id: string, language: string): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { language } });
}

export async function setTranscriptionStatus(
  id: string,
  status: "live" | "pending" | "done" | "failed",
): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { transcriptionStatus: status } });
}

export async function setRecording(
  id: string,
  recording: { gridFsId: Types.ObjectId; filename: string; durationSec?: number; channels?: "mixed" | "separate" },
): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { recording } });
}

export async function setTransfer(
  id: string,
  transfer: { attempted: boolean; target?: string; connected?: boolean; failure?: string },
): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { transfer } });
}

export async function setSummary(
  id: string,
  summary: { text?: string; model?: string; status: "pending" | "done" | "failed"; createdAt?: Date },
): Promise<void> {
  await RequestModel.updateOne({ _id: id }, { $set: { summary } });
}

/** Per-Call-Metriken; der callHandler sammelt sie lokal und übergibt sie beim Finalisieren. */
export interface CallMetrics {
  /**
   * Answer → erstes TTS-Audio (Begrüßung), in Millisekunden — also die Stille, die der
   * Anrufer NACH dem Abheben erlebt. Eine vor dem Answer erzeugte Begrüßung (0.10.0) fällt
   * bewusst nicht hinein: Sie läuft im Rufton.
   */
  timeToFirstAudioMs?: number;
  /** Median der Turn-Latenz über alle Agenten-Turns (ms) — Basis für Provider-Vergleiche. */
  turnLatencyMs?: number;
  /** Median-Anteil bis zum ersten LLM-Token (ms). */
  turnThinkMs?: number;
  /** Median-Anteil ab dem ersten Satz bis zum ersten Audio (ms). */
  turnTtsMs?: number;
  /** Anzahl gemessener Turns (Aussagekraft des Medians). */
  turns?: number;
  bargeIns: number;
  toolCalls: number;
  toolErrors: number;
  voiceProvider?: string;
  sttModel?: string;
  /** TTS-Verbrauch (nur native: dort senden WIR den Text und kennen die Abrechnungsbasis). */
  ttsProvider?: string;
  ttsModel?: string;
  ttsCharacters?: number;
  /** Nur ElevenLabs (Credit-Modell): Zeichen × Modell-Multiplikator (Flash/Turbo 0,5). */
  ttsCredits?: number;
  /**
   * Nur Anbieter mit Abrechnung nach Audiozeit, die sie melden (heute KugelAudio, 0.19.5):
   * Summe der gemeldeten Sekunden, gleich der Protokollzeile „KugelAudio-Verbrauch laut
   * Anbieter". Abgebrochene Turns meldet der Anbieter nicht — mit Barge-ins eine Untergrenze.
   */
  ttsAudioSeconds?: number;
  /**
   * LLM-Verbrauch (nur native — der gebündelte Voice-Agent meldet keine Token). Mengen,
   * keine Beträge: Preise sind vertragsabhängig und gehören nicht in eine Appliance.
   * `llmModel` ist das tatsächlich benutzte Modell, nicht das Feld am Agenten.
   */
  llmModel?: string;
  llmPromptTokens?: number;
  llmCachedPromptTokens?: number;
  /** Neu in den Prompt-Cache geschrieben (0.18.2) — Teilmenge von llmPromptTokens wie die Treffer. */
  llmCacheWriteTokens?: number;
  llmCompletionTokens?: number;
  /** Davon zum Nachdenken (0.21.8) — Teilmenge von llmCompletionTokens. */
  llmReasoningTokens?: number;
  llmRequests?: number;
  /** Vor ihrem Ergebnis abgebrochene Streams (0.18.2) — angefallen, aber in keinem Token-Feld. */
  llmAbortedRequests?: number;
  /** Gescheiterte LLM-Versuche (0.18.0), inklusive der von einer Ausweichstufe aufgefangenen. */
  llmErrors?: number;
  /** Runden, die eine Ausweichstufe der Modellkette beantwortet hat (0.18.0). */
  llmFallbacks?: number;
  /**
   * An den Sprach-Provider gestreamte Audiodauer in Sekunden. Nahe an `durationSec`, aber
   * nicht identisch: Während eines durchgestellten Gesprächs fließt nichts mehr zur Session.
   */
  sttSeconds?: number;
  /** Wie oft der Agent bei Stille nachgefasst hat (0.6.27) — Tuning-Basis für idlePrompts.timeoutMs. */
  idlePrompts?: number;
  /** Der Anruf endete, weil die Stille-Leiter erschöpft war (idlePrompts.hangupAfter). */
  idleHangup?: boolean;
  /** Sprache der ausgespielten Begrüßung, wenn sie aus einem Prior kam (0.7.0). */
  greetingLanguage?: string;
  /**
   * Woher der Prior stammte: "profile" (Anrufer-Gedächtnis) oder "browser" (Sprache des
   * Web-Besuchers, 0.18.3). Fehlt, wenn wie bisher in Standardsprache begrüßt wurde.
   */
  priorSource?: string;
  /**
   * Herkunft von `request.language` (0.18.3): `localizer` = im Gespräch per LLM bestätigt,
   * `scorer` = Stopwort-Schätzung über den Anrufertext (einsprachige Agenten, kurze Anrufe).
   */
  languageSource?: "localizer" | "scorer";
  /** Hat der Anrufer den Prior bestätigt? `false` = er sprach eine andere Sprache. */
  priorConfirmed?: boolean;
}

/**
 * Wie ein Anruf endet.
 *
 * `abandoned` (0.10.1) ist weder das eine noch das andere: Der Anrufer war vor dem
 * Zustandekommen wieder weg — kein Gespräch, aber auch kein Fehler. Ohne diesen Wert
 * müsste ein aufgelegter Klingelversuch entweder als `failed` (eine Falschmeldung, die
 * den Betreiber alarmiert) oder als `completed` (ein Gespräch, das nie stattfand, und
 * das jede Auswertung über `status` verfälscht) verbucht werden.
 */
export type CallEndStatus = "completed" | "failed" | "abandoned";

export async function finalizeRequest(
  id: string,
  status: CallEndStatus,
  metrics?: CallMetrics,
  /** Warum das Gespräch endete — freier String, siehe `endedReason` im Request-Schema. */
  endedReason?: string,
  /**
   * Endezeit (0.20.5). Ein nachgeholter Schreibvorgang (db/callEnd.ts) reicht die Zeit des
   * ersten Versuchs herein, damit Dauer und Ereignis nicht um die Wartezeit verrutschen.
   */
  endedAt: Date = new Date(),
): Promise<void> {
  // Anruflänge aus startedAt ableiten (immer, auch ohne Aufnahme — für Abrechnung/Statistik).
  const doc = await RequestModel.findById(id, { startedAt: 1, answeredAt: 1, direction: 1 }).lean();
  const set: Record<string, unknown> = { status, endedAt };
  const seconds = (from: Date | string, to: Date | string) =>
    Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  if (doc?.direction === "outbound") {
    // Ausgehend zählt die Dauer ab der Annahme, die Klingelzeit steht getrennt (0.20.0).
    // Ohne Annahme gab es kein Gespräch: Dauer 0, die ganze Zeit war Klingeln.
    set.durationSec = doc.answeredAt ? seconds(doc.answeredAt, endedAt) : 0;
    if (doc.startedAt) set.ringSec = seconds(doc.startedAt, doc.answeredAt ?? endedAt);
  } else if (doc?.startedAt) {
    set.durationSec = seconds(doc.startedAt, endedAt);
  }
  if (metrics) set.metrics = metrics;
  if (endedReason) set.endedReason = endedReason;
  await RequestModel.updateOne(
    { _id: id },
    { $set: set, ...(doc?.direction === "outbound" ? { $unset: { "outbound.overlay": 1, "outbound.voicemail": 1 } } : {}) },
  );
}

/**
 * Boot-Sweep der Engine: Requests, die beim Start noch in_progress sind, stammen
 * zwangsläufig von einer früheren Engine-Instanz (Absturz/Redeploy mitten im Anruf) —
 * diese Anrufe existieren nicht mehr. Als failed markieren, damit Live-Ansicht und
 * Statistik sauber bleiben. endedAt bleibt bewusst leer (die echte Endezeit ist
 * unbekannt; eine Dauer aus „jetzt" wäre um Tage falsch — UI zeigt dann „—").
 *
 * Seit 0.20.0 mit eigenem Grund `engine_restart` und mit Abschluss-Ereignis (callRepo.ts):
 * Vorher blieb ein `call.started` beim Empfänger für immer offen. Liefert die IDs.
 */
export async function failOrphanedRequests(): Promise<string[]> {
  const orphans = await RequestModel.find({ status: "in_progress" }, { _id: 1 }).lean();
  if (!orphans.length) return [];
  const ids = orphans.map((o) => o._id);
  await RequestModel.updateMany(
    { _id: { $in: ids }, status: "in_progress" },
    { $set: { status: "failed", endedReason: "engine_restart" }, $unset: { "outbound.overlay": 1, "outbound.voicemail": 1 } },
  );
  return ids.map(String);
}

/**
 * Boot-Sweep für ausgehende Aufträge (0.20.0): Was beim Absturz in Vorbereitung war, wurde
 * nie gewählt und wird wieder frei. `notAfter` gilt auch dann — ein Auftrag, dessen Frist
 * inzwischen abgelaufen ist, verfällt im nächsten Takt.
 */
export async function releasePreparingOrders(): Promise<number> {
  const res = await RequestModel.updateMany(
    { direction: "outbound", status: "preparing" },
    { $set: { status: "queued" }, $unset: { "outbound.claimedAt": 1 } },
  );
  return res.modifiedCount ?? 0;
}

export async function getTranscript(id: string): Promise<TranscriptTurn[]> {
  const doc = await RequestModel.findById(id, { transcript: 1 }).lean();
  return (doc?.transcript as TranscriptTurn[] | undefined) ?? [];
}
