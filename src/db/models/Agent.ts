/**
 * Agent-Datensatz (Multi-Agent / DDI-Routing). Bündelt das gesamte Verhalten und
 * mappt 1:1 auf die Deepgram-Settings (siehe deepgram/settings.ts).
 *
 * Hinweis (Plan): Das Routing über `agents` ist eine spätere Ausbaustufe; das Schema
 * ist aber bereits jetzt vollständig konzipiert, damit der Default-Agent (aus config)
 * und DB-Agents dieselbe Form haben.
 */
import { Schema, model, type InferSchemaType } from "mongoose";

import { AMBIENCE_PRESET_IDS } from "../../audio/ambiencePresets.js";
import { IMPLEMENTED_TTS_PROVIDER_IDS } from "../../tts/catalog.js";
import { BUILTIN_TOOL_NAMES } from "../../tools/names.js";
import { MAX_TRANSFER_LABEL, MAX_TRANSFER_TARGETS, MAX_TRANSFER_WHEN } from "../../tools/transferTargets.js";
import { isPhoneLike } from "../../util/phone.js";
import { IMPLEMENTED_VOICE_PROVIDERS } from "../../voice/types.js";

export type CallMode = "agent" | "passthrough";
export type ThinkSource = "requesty" | "deepgram";

const ListenSchema = new Schema(
  {
    model: { type: String, default: "nova-3" },
    keyterms: { type: [String], default: [] },
    smart_format: { type: Boolean, default: true },
    eot_threshold: { type: Number },
    eot_timeout_ms: { type: Number },
  },
  { _id: false },
);

const ThinkSchema = new Schema(
  {
    source: { type: String, enum: ["requesty", "deepgram"], default: "requesty" },
    model: { type: String },
    temperature: { type: Number, default: 0.5 },
    reasoning_mode: { type: String, enum: ["low", "medium", "high"] },
    context_length: { type: Schema.Types.Mixed }, // number | "max"
  },
  { _id: false },
);

const SpeakSchema = new Schema(
  {
    // Provider-Matrix samt Modell-/Stimmlisten und DSGVO-Einstufung steht in
    // tts/catalog.ts. Das Enum enthält bewusst NUR implementierte Provider —
    // wie bei voiceProvider soll sich ein Agent gar nicht erst auf etwas
    // speichern lassen, das im Anruf nicht liefe.
    // API-Keys kommen immer aus dem Server-Env, nie aus der DB; die Stimm- bzw.
    // Referenz-ID steht in `voice`.
    provider: { type: String, enum: [...IMPLEMENTED_TTS_PROVIDER_IDS], default: "deepgram" },
    model: { type: String, default: "aura-2-thalia-en" },
    voice: { type: String },
    language: { type: String },
    speed: { type: Number },
    volume: { type: Number },
    // ElevenLabs-Feinschliff (voice_settings der nativen Kaskade; im Deepgram-Modus
    // gelten stattdessen die Voice-Defaults aus dem ElevenLabs-Dashboard).
    stability: { type: Number, min: [0, "speak.stability: 0–1"], max: [1, "speak.stability: 0–1"] },
    similarityBoost: {
      type: Number,
      min: [0, "speak.similarityBoost: 0–1"],
      max: [1, "speak.similarityBoost: 0–1"],
    },
    // Fish-Audio-Feinschliff (0.8.4). speed/volume teilen sich die Felder oben;
    // die Bereiche unterscheiden sich je Anbieter und werden im Adapter geklemmt.
    temperature: { type: Number, min: [0, "speak.temperature: 0–1"], max: [1, "speak.temperature: 0–1"] },
    topP: { type: Number, min: [0, "speak.topP: 0–1"], max: [1, "speak.topP: 0–1"] },
    latencyMode: { type: String, enum: ["low", "balanced", "normal"] },
    // Formatierung vor der Synthese entfernen (0.11.2). Fehlt = an: Ein Modell, das
    // „**fett**" schreibt, ist der Normalfall, und eine Synthese liest die Sternchen vor.
    sanitize: { type: Boolean, default: true },
  },
  { _id: false },
);

const CustomToolEndpointSchema = new Schema(
  {
    url: {
      type: String,
      required: true,
      validate: {
        validator: (v: string) => /^https?:\/\//i.test(v),
        message: "endpoint.url muss mit http:// oder https:// beginnen",
      },
    },
    method: { type: String, enum: ["GET", "POST"], default: "POST" },
    // Header-Werte dürfen `${ENV:NAME}`-Platzhalter enthalten (Auflösung zur Laufzeit,
    // Secrets bleiben außerhalb der DB — siehe util/http.ts).
    headers: { type: Map, of: String, default: () => ({}) },
    timeoutMs: { type: Number, default: 8000, min: 500, max: 30000 },
  },
  { _id: false },
);

const CustomToolSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      match: [/^[a-z][a-z0-9_]{0,63}$/, "Tool-Name: kleinbuchstaben_mit_unterstrichen, max. 64 Zeichen"],
      validate: {
        validator: (v: string) => !(BUILTIN_TOOL_NAMES as readonly string[]).includes(v),
        message: "Tool-Name kollidiert mit einem eingebauten Tool",
      },
    },
    description: { type: String, required: true },
    // JSON-Schema der Argumente (wird 1:1 als function.parameters an den Voice-Provider gereicht).
    parameters: { type: Schema.Types.Mixed, default: () => ({ type: "object", properties: {} }) },
    endpoint: { type: CustomToolEndpointSchema, required: true },
    enabled: { type: Boolean, default: true },
    // Optionale eigene Filler-Ansage bei Wartezeit auf dieses Tool (Standardsprache; wird lokalisiert).
    fillerPhrase: { type: String },
  },
  { _id: false },
);

// Ein erlaubtes Weiterleitungsziel (0.19.7). `number` ist, was gewählt wird, `label`, was das
// Modell sieht und nennt. Verglichen wird unabhängig von der Schreibweise (tools/transferTargets.ts).
const TransferTargetSchema = new Schema(
  {
    number: {
      type: String,
      required: [true, "transferTargets: Nummer fehlt"],
      trim: true,
      validate: {
        validator: (v: string) => isPhoneLike(v),
        message: "transferTargets: „{VALUE}“ ist keine Rufnummer oder Durchwahl",
      },
    },
    label: {
      type: String,
      trim: true,
      maxlength: [MAX_TRANSFER_LABEL, `transferTargets: Bezeichnung höchstens ${MAX_TRANSFER_LABEL} Zeichen`],
    },
    // Anlass, bei dem verbunden wird (0.21.12). Hat mindestens ein Ziel einen, ersetzen die
    // Anlässe die festen Auslöser in der Beschreibung von transfer_call.
    when: {
      type: String,
      trim: true,
      maxlength: [MAX_TRANSFER_WHEN, `transferTargets: Anlass höchstens ${MAX_TRANSFER_WHEN} Zeichen`],
    },
  },
  { _id: false },
);

const McpServerSchema = new Schema(
  {
    // Präfix der Tool-Namen (`<name>_<tool>`) — gleiche Zeichenklasse wie Tool-Namen.
    name: {
      type: String,
      required: true,
      match: [/^[a-z][a-z0-9_]{0,31}$/, "MCP-Server-Name: kleinbuchstaben_mit_unterstrichen, max. 32 Zeichen"],
    },
    url: {
      type: String,
      required: true,
      validate: {
        validator: (v: string) => /^https?:\/\//i.test(v),
        message: "url muss mit http:// oder https:// beginnen",
      },
    },
    // Statische Auth-Header; Werte dürfen `${ENV:NAME}`-Platzhalter enthalten.
    headers: { type: Map, of: String, default: () => ({}) },
    enabled: { type: Boolean, default: true },
    // Leer = alle Tools; sonst Whitelist der (unpräfixierten) Tool-Namen.
    toolFilter: { type: [String], default: [] },
    timeoutMs: { type: Number, default: 8000, min: 500, max: 30000 },
    // Anrufkontext in `_meta` jedes Tool-Aufrufs (0.19.6): none = nichts (Vorgabe, Server gehören
    // oft Dritten), ids = Kennungen/Richtung/Kanal, full = dazu die Rufnummern.
    callContext: { type: String, enum: ["none", "ids", "full"], default: "none" },
  },
  { _id: false },
);

const SummarySchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    prompt: { type: String, default: "" },
    // Optionales eigenes Summary-Modell (Requesty), unabhängig vom Konversations-Modell.
    model: { type: String },
  },
  { _id: false },
);

/** Hintergrundatmosphäre im Anruf (leise Dauerschleife unter/zwischen der Agent-Sprache). */
const AmbienceSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    preset: { type: String, enum: AMBIENCE_PRESET_IDS, default: "office" },
    // Linearer Pegel 0..1 (0.25 = dezent hörbar).
    volume: { type: Number, default: 0.25, min: 0, max: 1 },
  },
  { _id: false },
);

/**
 * Timer-Filler bei Tool-Wartezeiten (nur native): Droht während eines langsamen Tool-Calls
 * Stille, spricht der Agent nach `delayMs` eine kurze Ansage aus `phrases` (rotierend,
 * zur Laufzeit in die Anrufersprache übersetzt). Nicht bei end_call/transfer_call.
 */
const FillersSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    delayMs: { type: Number, default: 2000, min: 0 },
    phrases: { type: [String], default: [] },
  },
  { _id: false },
);

/**
 * Stille-Reengagement (0.6.27, beide Provider): Schweigt der Anrufer `timeoutMs`, spricht der
 * Agent eine Ansage aus `phrases` — Zeilenreihenfolge = Eskalationsstufe, die Abstände wachsen
 * je Stufe. Nach `maxPrompts` Ansagen endet die Leiter, mit `hangupAfter` im Auflegen.
 * Untergrenze 3000 ms: darunter kollidiert die Ansage mit normalen Denkpausen.
 */
const IdlePromptsSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    timeoutMs: { type: Number, default: 8000, min: 3000, max: 60000 },
    maxPrompts: { type: Number, default: 2, min: 1, max: 5 },
    phrases: { type: [String], default: [] },
    hangupAfter: { type: Boolean, default: false },
    hangupAnnouncement: { type: String },
  },
  { _id: false },
);

/**
 * Gesprächsmitschnitt (0.10.0). Default `true` — das entspricht dem Verhalten aller
 * Installationen vor diesem Feld. Ein FEHLENDES Feld darf nie als „aus" gelesen werden,
 * sonst hörte eine bestehende Appliance nach dem Update stillschweigend auf aufzunehmen.
 * Aus heißt: kein Mitschnitt, kein GridFS-Objekt, kein `recording`-Block am Request — im
 * Passthrough damit auch kein Transkript, weil es dort aus der Aufnahme entsteht.
 */
const RecordingSchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
  },
  { _id: false },
);

/**
 * Anrufer-Gedächtnis (0.7.0): pseudonymisiert je Rufnummer gespeicherte Fakten, damit die
 * Begrüßung beim nächsten Anruf in der richtigen Sprache kommt. Gestuft, damit spätere
 * Fakten eigene Zustimmung brauchen. Wirkt nur mit gesetztem CALLER_PROFILE_SECRET.
 */
const CallerMemorySchema = new Schema(
  {
    language: { type: Boolean, default: false },
  },
  { _id: false },
);

/**
 * Web-Widget (einbettbares Browser-Softphone, 0.6.9). `key` wird server-seitig
 * generiert (agents-Route) und nie vom Client übernommen; `exten` ist die 3-stellige
 * Pseudo-Durchwahl, die der Browser wählt — sie muss zusätzlich in `targetNumbers`
 * stehen, damit das normale DDI-Routing greift. `allowedOrigins` steuert per
 * CSP frame-ancestors, welche Websites das Widget einbetten dürfen.
 */
const WidgetSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    key: { type: String },
    exten: {
      type: String,
      match: [/^\d{3}$/, "widget.exten: dreistellige Durchwahl (z. B. 120)"],
    },
    allowedOrigins: {
      type: [String],
      default: [],
      validate: {
        validator: (origins: string[]) =>
          origins.every((o) => /^https?:\/\/[^/\s]+$/i.test(o)),
        message: "widget.allowedOrigins: Origins ohne Pfad, z. B. https://kunde.de",
      },
    },
    // Live-Transkript im Widget anzeigen (öffentlicher, token-gebundener Endpoint).
    showTranscript: { type: Boolean, default: true },
  },
  { _id: false },
);

const AgentSchema = new Schema(
  {
    name: { type: String, required: true },
    // Freie Kennung des anlegenden Systems (0.10.0). VOH benutzt sie nicht, führt sie aber
    // mit: in GET /api/agents/:id, in der eigenen Liste und in jedem Ereignis zu diesem
    // Agenten. Abgrenzung zu `agentRef` am Request: das stammt aus einer Resolver-Antwort und
    // existiert nur, wenn ein Anruf über den Hook lief — `externalRef` gilt immer.
    externalRef: { type: String, index: { sparse: true } },
    // Verwaltendes System (0.20.4). Ein anbindendes System setzt es per API, wenn es den
    // Agenten selbst pflegt und bei jedem Abgleich neu schreibt. Die Oberfläche zeigt es als
    // Hinweis, ohne Schreibschutz: Im Notfall muss man dort eingreifen können. Ein künftiger
    // MCP-Zugang je Agent bleibt einem verwalteten Agenten verschlossen, auch nach Zustimmung.
    // Kein Overlay-Feld (OVERLAY_FIELDS): Ein Anruf ändert nicht, wer den Agenten verwaltet.
    managedBy: { type: String, trim: true, maxlength: 64 },
    enabled: { type: Boolean, default: true },
    targetNumbers: { type: [String], default: [], index: true },
    mode: { type: String, enum: ["agent", "passthrough"], default: "agent" },
    passthroughTarget: { type: String },

    // Welche Voice-Plattform den Anruf bedient (Auswahl in voice/factory.ts). Enum enthält
    // bewusst nur implementierte Provider — Nichtlauffähiges wird schon beim Speichern abgewiesen.
    voiceProvider: { type: String, enum: [...IMPLEMENTED_VOICE_PROVIDERS], default: "deepgram" },

    // Bei externem Transfer/Outbound über den Trunk die ORIGINAL-Anrufernummer als Absender
    // präsentieren (transparente Weiterleitung). Wirkt nur, wenn der Trunk CLIP no screening
    // erlaubt (ENV TRUNK_CLIP_NO_SCREENING). Aus = eigene Agent-Nummer (targetNumber).
    useTransferCallerId: { type: Boolean, default: false },
    // Erlaubte Weiterleitungsziele (0.19.7). `default: undefined` ist Absicht: Mongoose gäbe
    // einem Array sonst `[]`, und eine leere Liste sperrt die Weiterleitung. Fehlt das Feld
    // (oder ist es `null`, so hebt die Oberfläche die Beschränkung auf), wählt transfer_call
    // wie bisher jedes Ziel.
    transferTargets: {
      type: [TransferTargetSchema],
      default: undefined,
      validate: {
        validator: (v: unknown[] | null | undefined) => v == null || v.length <= MAX_TRANSFER_TARGETS,
        message: `transferTargets: höchstens ${MAX_TRANSFER_TARGETS} Ziele`,
      },
    },

    // STT-Sprache → agent.listen.provider.language ("multi", "de", "en" …). Fällt im Resolver
    // auf den Config-Default zurück, wenn leer.
    language: { type: String },
    // Sprache, in der Greeting/Ansagen VERFASST sind (Ausgangssprache jeder Übersetzung).
    // Leer = wird beim Speichern aus Greeting + Prompt erkannt (admin/routes/agents.ts).
    contentLanguage: { type: String },
    greeting: { type: String },
    // Anweisung, aus der die Begrüßung je Anruf ENTSTEHT (0.10.0) — für Eröffnungen, die
    // nicht konstant sind (Tageszeit, später Anrede). Ist sie gesetzt, wird `greeting` zum
    // Sicherheitsnetz für den Fall, dass die Erzeugung scheitert; es bleibt deshalb nötig.
    greetingPrompt: { type: String },
    prompt: { type: String },
    // Ansage bei fehlgeschlagenem Transfer (Standardsprache; wird zur Laufzeit lokalisiert).
    // Leer = Config-Default (config.announcements.transferFailed).
    transferFailedAnnouncement: { type: String },

    // Harte Obergrenze der Gesprächsdauer (0.10.0). Danach legt die Engine auf — der
    // laufende Satz wird noch ausgespielt, `durationSec` liegt deshalb knapp darüber.
    // Untergrenze 5 s: darunter wäre nicht einmal die Begrüßung zu Ende gesprochen.
    maxDurationSec: { type: Number, min: [5, "maxDurationSec: mindestens 5 Sekunden"] },

    listen: { type: ListenSchema, default: () => ({}) },
    think: { type: ThinkSchema, default: () => ({}) },
    speak: { type: SpeakSchema, default: () => ({}) },

    tools: { type: [String], default: [] },
    // Am Agent hinterlegte HTTP-Tools (Engine dispatcht selbst; siehe tools/toolset.ts).
    customTools: {
      type: [CustomToolSchema],
      default: [],
      validate: {
        validator: (tools: Array<{ name?: string }>) =>
          new Set(tools.map((t) => t.name)).size === tools.length,
        message: "customTools: Tool-Namen müssen eindeutig sein",
      },
    },
    // MCP-Server als externe Tool-Quellen (Tools erscheinen präfixiert als <server>_<tool>).
    mcpServers: {
      type: [McpServerSchema],
      default: [],
      validate: {
        validator: (servers: Array<{ name?: string }>) =>
          new Set(servers.map((s) => s.name)).size === servers.length,
        message: "mcpServers: Namen müssen eindeutig sein",
      },
    },
    summary: { type: SummarySchema, default: () => ({}) },
    recording: { type: RecordingSchema, default: () => ({}) },
    ambience: { type: AmbienceSchema, default: () => ({}) },
    fillers: { type: FillersSchema, default: () => ({}) },
    idlePrompts: { type: IdlePromptsSchema, default: () => ({}) },
    callerMemory: { type: CallerMemorySchema, default: () => ({}) },
    widget: { type: WidgetSchema, default: () => ({}) },
    tags: { type: [String], default: [] },
    mip_opt_out: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "agents" },
);

// Widget nur aktivierbar, wenn die Pseudo-Durchwahl gesetzt ist UND als DDI geroutet wird.
// Läuft in ZWEI Kontexten: als Dokument-Validator (create/save → `this` = Dokument) und als
// Update-Validator (findByIdAndUpdate + runValidators + context:"query" → `this` = Query;
// targetNumbers dann aus dem Update lesen — die UI PATCHt immer den vollen Body).
AgentSchema.path("widget").validate(function (this: unknown, w: {
  enabled?: boolean;
  exten?: string;
}) {
  if (!w?.enabled) return true;
  if (!w.exten) return false;
  const ctx = this as {
    targetNumbers?: string[];
    getUpdate?: () => Record<string, unknown> | null;
  };
  let numbers = ctx?.targetNumbers;
  if (!numbers && typeof ctx?.getUpdate === "function") {
    const update = ctx.getUpdate() ?? {};
    const set = (update as { $set?: Record<string, unknown> }).$set ?? {};
    numbers = ((update as Record<string, unknown>).targetNumbers ?? set.targetNumbers) as
      | string[]
      | undefined;
  }
  // Partielles API-Update ohne targetNumbers: nicht blockieren (exten-Pflicht ist geprüft;
  // Routing-Konsistenz stellt der Voll-PATCH der UI bzw. das nächste Speichern sicher).
  if (!Array.isArray(numbers)) return true;
  return numbers.includes(w.exten);
}, "Widget: exten muss gesetzt sein und in targetNumbers stehen");

export type AgentDoc = InferSchemaType<typeof AgentSchema>;
export const Agent = model("Agent", AgentSchema);
