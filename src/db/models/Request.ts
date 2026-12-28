/**
 * `requests`-Collection: ein Dokument pro Anruf (= Request/Interaktion), eingehend wie
 * ausgehend. Enthält Metadaten, eingebettetes JSON-Transkript, Aufnahme-Verweis (GridFS),
 * Tool-Aufrufe, Transfer-Status und optionale Post-Call-Summary.
 *
 * Seit 0.20.0 ist ein ausgehender Auftrag (`POST /api/calls`) dasselbe Dokument wie das
 * Gespräch, das daraus wird: angelegt mit Status `queued`, ohne `startedAt`. Erst das Wählen
 * macht ihn zum Gespräch (`in_progress`, `startedAt`). Eine ID für Auftrag und Gespräch.
 */
import { Schema, model, type InferSchemaType } from "mongoose";

/** Ein Transkript-Turn: fortlaufende Zeit in Sekunden + Sprecherseite + Text. */
const TranscriptTurnSchema = new Schema(
  {
    t: { type: Number, required: true }, // Start-Offset in Sekunden ab Gesprächsbeginn
    end: { type: Number }, // optionaler End-Offset
    // agent-Modus: "agent" | "caller"; passthrough: "caller" | "callee"
    speaker: { type: String, required: true },
    text: { type: String, required: true },
  },
  { _id: false },
);

const RecordingSchema = new Schema(
  {
    gridFsId: { type: Schema.Types.ObjectId },
    filename: { type: String },
    format: { type: String, default: "wav" },
    channels: { type: String, enum: ["mixed", "separate"], default: "mixed" },
    durationSec: { type: Number, default: 0 },
  },
  { _id: false },
);

const SummarySchema = new Schema(
  {
    text: { type: String },
    model: { type: String },
    status: { type: String, enum: ["pending", "done", "failed"] },
    createdAt: { type: Date },
  },
  { _id: false },
);

const FunctionCallSchema = new Schema(
  {
    name: { type: String, required: true },
    arguments: { type: Schema.Types.Mixed },
    result: { type: Schema.Types.Mixed },
    status: { type: String, enum: ["ok", "error"] },
    requestedAt: { type: Date },
    completedAt: { type: Date },
  },
  { _id: false },
);

/** Beim Finalisieren geschriebene Per-Call-Metriken (Latenz/Interaktion, siehe callHandler). */
const MetricsSchema = new Schema(
  {
    // Answer → erstes TTS-Audio des Agenten (i. d. R. die Begrüßung), in Millisekunden.
    // Ab 0.10.0 wirklich ab dem Answer gemessen: Die Erzeugung der Begrüßung liegt davor
    // (Rufton) und soll diesen Wert nicht aufblähen.
    timeToFirstAudioMs: { type: Number },
    // Turn-Latenzen (0.8.0): Median über alle Agenten-Turns des Anrufs, in Millisekunden.
    // Der Provider-Vergleich (ElevenLabs ↔ Voxtral ↔ Aura) soll aus Produktionsdaten
    // fallen, nicht aus Herstellerangaben — bis 0.7.x landeten diese Werte nur im Log.
    turnLatencyMs: { type: Number },
    // Anteil davon bis zum ersten LLM-Token (time-to-think) bzw. ab erstem Satz (TTS).
    turnThinkMs: { type: Number },
    turnTtsMs: { type: Number },
    turns: { type: Number },
    bargeIns: { type: Number, default: 0 },
    toolCalls: { type: Number, default: 0 },
    toolErrors: { type: Number, default: 0 },
    voiceProvider: { type: String },
    sttModel: { type: String },
    // TTS-Verbrauch (nur native, zeichengenau wie an den Anbieter gesendet).
    ttsProvider: { type: String },
    ttsModel: { type: String },
    ttsCharacters: { type: Number },
    ttsCredits: { type: Number },
    // Abgerechnete Audiozeit (0.19.5), nur Anbieter, die nach Zeit abrechnen (KugelAudio).
    ttsAudioSeconds: { type: Number },
    // LLM-/STT-Mengen (0.10.0) — Grundlage der Einkaufsrechnung auf dem native-Pfad.
    // Beim gebündelten Voice-Agent bleiben sie leer: dort denkt der Anbieter selbst.
    llmModel: { type: String },
    llmPromptTokens: { type: Number },
    llmCachedPromptTokens: { type: Number },
    // Cache-Schreiben und abgebrochene Streams (0.18.2): beide fallen beim Anbieter an —
    // ohne sie wären die Mengen oben nur eine Untergrenze der tatsächlichen Rechnung.
    llmCacheWriteTokens: { type: Number },
    llmCompletionTokens: { type: Number },
    // Davon zum Nachdenken (0.21.8). Ohne die Zahl ist ein nachdenkendes Modell nur ein langsames.
    llmReasoningTokens: { type: Number },
    llmRequests: { type: Number },
    llmAbortedRequests: { type: Number },
    // Ausfallbild der Modellkette (0.18.0): ohne diese zwei wäre ein Anbieterausfall
    // im Anrufprotokoll unsichtbar — der Anruf endet regulär, nur ein Log wüsste davon.
    llmErrors: { type: Number },
    llmFallbacks: { type: Number },
    sttSeconds: { type: Number },
    // Stille-Reengagement (0.6.27): Nachfass-Ansagen und ob der Anruf daran endete.
    idlePrompts: { type: Number },
    idleHangup: { type: Boolean },
    // Begrüßung in der Anrufersprache (0.7.0): womit begrüßt wurde, woher die Sprache kam
    // und ob der Anrufer sie bestätigt hat. Ohne diese drei ist nicht beurteilbar, ob der
    // Prior trägt — genau die Frage, die den ganzen Mechanismus rechtfertigen muss.
    greetingLanguage: { type: String },
    priorSource: { type: String },
    priorConfirmed: { type: Boolean },
    // Woher `language` stammt (0.18.3): „localizer" (LLM-bestätigt) oder „scorer" (Schätzung).
    // Seit 0.18.3 wird die Sprache bei jedem Anruf erfasst, nicht nur bei mehrsprachigen Agenten.
    languageSource: { type: String },
  },
  { _id: false },
);

const TransferSchema = new Schema(
  {
    attempted: { type: Boolean, default: false },
    target: { type: String },
    connected: { type: Boolean },
    // Warum sie nicht zustande kam (0.21.9), wenn es mehr ist als „niemand nahm ab“. Bekannter
    // Wert: `invalid_target` = das Ziel gibt es nicht, es hat nirgends geklingelt. Ohne enum aus
    // demselben Grund wie `endedReason`.
    failure: { type: String },
  },
  { _id: false },
);

/**
 * Auftragsdaten eines ausgehenden Anrufs (0.20.0). Ziel und Absender stehen nicht hier,
 * sondern wie bei jedem Gespräch in `targetNumber`/`remoteNumber` und `callerNumber`.
 */
const OutboundSchema = new Schema(
  {
    // Gleicher Schlüssel, gleicher Anruf: Ein zweiter Auftrag damit liefert den ersten.
    idempotencyKey: { type: String },
    // Felder wie bei agent.resolve, geprüft beim Anlegen. Wird nach dem Ende entfernt:
    // Eingehend steht ein Overlay nie in der Datenbank, ausgehend nur, solange die Engine
    // es braucht.
    overlay: { type: Schema.Types.Mixed },
    firstSpeaker: { type: String, enum: ["agent", "callee"], default: "agent" },
    // Wartezeit auf das erste Wort in ms (0.21.7). Fehlt, wenn der Auftrag keine nennt: Dann
    // gilt die Vorgabe der Engine (outbound/firstSpeaker.ts).
    firstSpeakerWaitMs: { type: Number },
    // Aufnahme nur, wenn der Auftrag sie einschaltet — unabhängig von der Vorgabe am Agenten.
    recording: { type: Boolean, default: false },
    // Mailbox (0.21.2): `{ message }`, `message: null` = auflegen ohne Nachricht. Mixed, damit
    // das `null` gespeichert bleibt. Wie das Overlay nach dem Ende entfernt.
    voicemail: { type: Schema.Types.Mixed },
    ringTimeoutSec: { type: Number },
    // Bis wann gewählt werden darf. Danach verfällt der Auftrag (`expired`).
    notAfter: { type: Date },
    // Von der Engine beansprucht (queued → preparing).
    claimedAt: { type: Date },
    ringingAt: { type: Date },
    // Abbruch über die API. Die API setzt nur diesen Zeitpunkt; beendet wird in der Engine.
    cancelRequestedAt: { type: Date },
  },
  { _id: false },
);

const RequestSchema = new Schema(
  {
    channelId: { type: String, index: true },
    agentId: { type: Schema.Types.ObjectId, ref: "Agent" },
    mode: { type: String, enum: ["agent", "passthrough"], default: "agent" },
    callerNumber: { type: String, index: true },
    targetNumber: { type: String, index: true },
    // Richtung (0.20.0). Bestandsdokumente tragen das Feld nicht und gelten als eingehend —
    // Auswertungen filtern deshalb mit `$ne: "outbound"` und nicht auf `inbound`.
    direction: { type: String, enum: ["inbound", "outbound"], default: "inbound" },
    // Nummer der Gegenseite (0.20.0), in beiden Richtungen: eingehend der Anrufer, ausgehend
    // das Ziel. `callerNumber` bleibt „wer anruft“ — ausgehend also die eigene Nummer.
    remoteNumber: { type: String, index: true },
    // Web-Widget: pro Anruf generiertes Zufalls-Token — Schlüssel für das öffentliche,
    // token-gebundene Live-Transkript (GET /api/widget/call/:token). Sparse: Telefonie hat keins.
    widgetToken: { type: String, index: { sparse: true } },
    // Konfigurations-Overlay pro Anruf (0.9.0): opake Kennung des externen Dienstes, die
    // dieser beim Auflösen mitgegeben hat — geht unverändert in alle Ereignisse zurück.
    // Sparse: ohne konfigurierten Hook trägt kein Dokument das Feld.
    agentRef: { type: String, index: { sparse: true } },
    // Kennung des anlegenden Systems, zum Zeitpunkt des Anrufs vom Agenten übernommen
    // (0.10.0). Denormalisiert: Ein Ereignis soll zeigen, was DAMALS galt, und der
    // Ereignis-Dekorator soll dafür keinen Agenten nachlesen müssen.
    externalRef: { type: String, index: { sparse: true } },
    // "ok" = Overlay wurde angewendet, "unavailable" = der Hook war nicht erreichbar und
    // der gespeicherte Agent galt (Fail-open). Fehlt, wenn kein Hook konfiguriert ist.
    resolverStatus: { type: String, enum: ["ok", "unavailable"] },
    // Testsitzung (0.21.0): Ein Entwurf wurde über das Widget getestet. Steht in jedem
    // Ereignis, zählt in keiner Statistik und hinterlässt am gespeicherten Agenten nichts
    // (keine Übersetzungen, kein Anrufer-Gedächtnis). Fehlt bei allen anderen Gesprächen.
    test: { type: Boolean },
    // Felder, an denen eine Testsitzung scheiterte (0.21.0): nur Name und Art, nie der Wert —
    // ein Overlay darf Geheimes tragen. Der Browser liest sie über die Widget-Endpunkte.
    fieldErrors: {
      type: [{ _id: false, field: { type: String }, reason: { type: String } }],
      default: undefined,
    },
    // Der TATSÄCHLICH gesprochene Eröffnungssatz (0.10.0). Bewusst am Gespräch und nicht
    // nur am Agenten: Beide werden zu verschiedenen Zeitpunkten gelesen, und ein seither
    // geändertes `greeting` würde sonst rückwirkend eine Antwort belegen, die nie fiel.
    greetingText: { type: String },
    // Warum das Gespräch endete (0.10.0) — bewusst OHNE enum: ein künftig ergänzter Grund
    // darf weder ein Bestandsdokument noch einen älteren Empfänger in einen Fehler laufen
    // lassen. Bekannte Werte: caller | agent | transfer | idle | announce | maxDuration |
    // abandoned | failed | engine_restart; ausgehend (0.20.0) zusätzlich callee | no_answer |
    // busy | rejected | unreachable | cancelled | expired | preparation_failed. Testsitzungen
    // (0.21.0): resolver_unavailable | resolver_rejected | invalid_overlay | preparation_failed.
    // Mailbox (0.21.2): voicemail — Nachricht hinterlassen oder ohne Nachricht aufgelegt.
    endedReason: { type: String },
    forwardedTo: { type: String },
    language: { type: String },
    dgRequestId: { type: String },
    // `abandoned`: Der Anrufer hat aufgelegt, bevor das Gespräch zustande kam (0.10.1) —
    // kein Fehler und kein geführtes Gespräch. Siehe CallEndStatus in repository.ts.
    // `queued`/`preparing` (0.20.0): ausgehender Auftrag, noch nicht gewählt. Zählt nicht als
    // Gespräch — weder in der Statistik noch bei den laufenden Anrufen.
    status: {
      type: String,
      enum: ["queued", "preparing", "in_progress", "completed", "failed", "abandoned"],
      default: "in_progress",
    },
    // Eingehend: Eingang des Anrufs. Ausgehend: Beginn des Wählens — fehlt bei einem Auftrag,
    // der nie gewählt wurde (bis 0.19.x setzte das Schema den Wert selbst).
    startedAt: { type: Date, index: true },
    // Ausgehend (0.20.0): Der Angerufene hat abgehoben.
    answeredAt: { type: Date },
    endedAt: { type: Date },
    // Anruflänge in Sekunden (startedAt→endedAt; ausgehend ab der Annahme). Immer gesetzt,
    // unabhängig von einer Aufnahme — für Abrechnung/Statistik auch bei Agents ohne Recording.
    durationSec: { type: Number },
    // Klingelzeit in Sekunden (0.20.0, nur ausgehend): Wählen bis Annahme bzw. bis zum Ende.
    ringSec: { type: Number },
    outbound: { type: OutboundSchema },

    recording: { type: RecordingSchema },
    transcript: { type: [TranscriptTurnSchema], default: [] },
    transcriptionStatus: {
      type: String,
      enum: ["live", "pending", "done", "failed"],
      default: "live",
    },
    summary: { type: SummarySchema },
    functionCalls: { type: [FunctionCallSchema], default: [] },
    transfer: { type: TransferSchema },
    metrics: { type: MetricsSchema },
    /**
     * Aufbewahrungsfrist (0.21.6, db/requestRetention.ts): seit wann Transkript, Zusammenfassung,
     * Begrüßungstext, Rufnummern, Werkzeugdaten und Aufnahme gelöscht sind.
     */
    contentExpiredAt: { type: Date },
    /** Seit wann Argumente und Ergebnisse der Werkzeugaufrufe gelöscht sind (eigene oder volle Frist). */
    functionCallsExpiredAt: { type: Date },
  },
  { timestamps: true, collection: "requests" },
);

// Live-Ansicht: laufende Anrufe werden alle paar Sekunden abgefragt. Partial-Index
// hält nur in_progress-Dokumente vor (bleibt winzig, egal wie groß die Historie wird).
RequestSchema.index(
  { status: 1 },
  { partialFilterExpression: { status: "in_progress" } },
);

// Ausgehende Aufträge (0.20.0): Die Engine sucht je Takt fällige und abzubrechende Aufträge.
// Partiell, damit eingehende Gespräche — praktisch die ganze Historie — nicht im Index stehen.
RequestSchema.index({ status: 1, createdAt: 1 }, { partialFilterExpression: { direction: "outbound" } });
// Gleicher Schlüssel, gleicher Anruf — auch bei zwei gleichzeitigen Aufträgen.
RequestSchema.index(
  { "outbound.idempotencyKey": 1 },
  { unique: true, partialFilterExpression: { "outbound.idempotencyKey": { $type: "string" } } },
);

// Aufbewahrungsfrist (0.21.6): Der stündliche Lauf liest nur Gespräche, die noch nicht geleert
// sind — geleerte fallen mit dem Zeitstempel aus dem gelesenen Bereich, der Lauf wird nicht
// mit dem Bestand langsamer. Der zweite Index enthält nur Gespräche mit Werkzeugaufrufen.
RequestSchema.index({ contentExpiredAt: 1, createdAt: 1 });
RequestSchema.index(
  { functionCallsExpiredAt: 1, createdAt: 1 },
  { partialFilterExpression: { "functionCalls.name": { $exists: true } } },
);

export type RequestDoc = InferSchemaType<typeof RequestSchema>;
export const RequestModel = model("Request", RequestSchema);
