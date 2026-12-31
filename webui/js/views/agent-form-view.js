/*
 * Agent anlegen und bearbeiten (0.19.0, nach dem Mockup).
 *
 * Aufbau je Gerät (layout.js):
 *  - Desktop: Blocknavigation links, rechts genau ein Block; Überblick als Spalte, sobald die
 *    Fläche reicht, sonst als Sheet. Im Breitbild zusätzlich die Agentenleiste als Spalte.
 *  - Tablet und Telefon: dieselben acht Blöcke als Akkordeon, Überblick als Sheet; die
 *    Agentenleiste öffnet am Tablet ein Popover, am Telefon führt „Agents" zurück zur Liste.
 *
 * Wichtig: PATCH ersetzt Subdokumente komplett ($set) — deshalb tragen _listen/_speak/… das
 * geladene Original-Subobjekt mit und toBody() schreibt es vollständig zurück (sonst verlöre
 * jeder Save z. B. listen.keyterms oder speak.voice). Widget-Key und Web-Durchwahl vergibt der
 * Server; die Durchwahl steht deshalb als eigener Chip neben den Rufnummern und ist nur lesbar.
 *
 * Das Element bleibt beim Wechsel zwischen Agenten stehen (app.js setzt nur agentId neu):
 * Leiste, gewählter Block und Überblick bleiben, das Formular lädt neu.
 */
import { define, html } from "hybrids";

import {
  dailyOf,
  loadAgentStats,
  loadTtsCatalog,
  pathLabel,
  railSubtitle,
  stripParen,
  TTS_SHORT,
  voiceLine,
} from "../agent-meta.js";
import { api, ApiError, UnauthorizedError } from "../api.js";
import { layoutProperty } from "../layout.js";
import {
  partyLabel,
  columnsView,
  confirmDialog,
  copyText,
  dismissable,
  fmtCallDuration,
  fmtDec,
  fmtInt,
  fmtSec2,
  ICON,
  icon,
  langLabel,
  menuKeys,
  modeOf,
  navigate,
  statusOf,
  toast,
  whenLabel,
} from "../ui.js";

// ---- Kataloge und Rückfälle ---------------------------------------------------

// Kurzlabels für die eingebauten Tools (Rückfall: erster Satz der Registry-Beschreibung).
const TOOL_LABELS = {
  transfer_call: "Weiterleitung an Mensch/Durchwahl",
  end_call: "Gespräch selbst beenden (auflegen)",
  get_weather: "Wetter-Demo",
};

function toolLabel(b) {
  const short = TOOL_LABELS[b.name] || (b.description || "").split(". ")[0].slice(0, 70);
  return short ? `${b.name} · ${short}` : b.name;
}

// Rückfall, falls /api/tools nicht erreichbar ist (Formular bleibt benutzbar).
const FALLBACK_BUILTINS = [
  { name: "transfer_call", description: "" },
  { name: "end_call", description: "" },
  { name: "get_weather", description: "" },
];

// Rückfall, falls /api/ambience nicht erreichbar ist (Labels wie im Server-Manifest).
const FALLBACK_AMBIENCE = [
  { id: "office", label: "Büroatmosphäre (Raumklang + Tippen)" },
  { id: "room", label: "Neutraler Raumklang" },
  { id: "rain", label: "Regen" },
];

// Rückfall, falls /api/tts/providers nicht erreichbar ist. Bewusst knapp: Stimmlisten und
// DSGVO-Hinweise liefert der Server.
const FALLBACK_TTS_PROVIDERS = [
  {
    id: "deepgram",
    label: "Deepgram Aura",
    paths: ["native", "deepgram"],
    models: [{ id: "aura-2-thalia-en", label: "Thalia (englisch)", languages: ["en"] }],
    defaultModel: "aura-2-thalia-en",
    modelFreeText: true,
    voices: [],
    voiceFreeText: false,
    knobs: ["speed", "volume"],
    residency: "eu-optional",
    residencyNote: "",
    costPer1kChars: 0.03,
    envKey: "DEEPGRAM_API_KEY",
    configured: true,
  },
];

// DSGVO-Badge neben der Provider-Auswahl.
const RESIDENCY = {
  eu: ["EU-Verarbeitung", "glass-badge--success"],
  "eu-optional": ["EU-Endpoint möglich", "glass-badge--success"],
  us: ["USA — SCC/DPF nötig", "glass-badge--warning"],
  "third-country": ["Drittland", "glass-badge--error"],
};

// Sprachen für „Sprache der Ansagen" — die, die der serverseitige Stopwort-Scorer erkennt
// (src/llm/languageScorer.ts); nur für die kann die automatische Ermittlung etwas liefern.
const CONTENT_LANGUAGES = [
  { code: "de", label: "Deutsch" },
  { code: "en", label: "Englisch" },
  { code: "fr", label: "Französisch" },
  { code: "es", label: "Spanisch" },
  { code: "it", label: "Italienisch" },
  { code: "nl", label: "Niederländisch" },
  { code: "pt", label: "Portugiesisch" },
  { code: "pl", label: "Polnisch" },
  { code: "tr", label: "Türkisch" },
];

/** Die acht Blöcke: Schlüssel, Titel in der Navigation, Icon, Einleitung, Titel im Block. */
const BLOCKS = [
  ["ident", "Identität & Nummern", ICON.user, "Name, Rufnummern, Modus und Sprachpfad.", "Identität & Nummern", "Identität und Nummern"],
  ["greet", "Begrüßung & Sprache", ICON.msg, "Erster Satz, Sprache der Ansagen und Spracherkennung.", "Begrüßung & Sprache", "Begrüßung und Sprache"],
  ["prompt", "System-Prompt", ICON.file, "Rolle, Gesprächsablauf und Grenzen des Agenten.", "System-Prompt", "System-Prompt"],
  ["voice", "Stimme", ICON.mic, "Sprachausgabe (TTS), Tempo und Hintergrundatmosphäre.", "Stimme", "Stimme"],
  ["ann", "Ansagen", ICON.speaker, "Was der Agent bei Wartezeit, Stille und fehlgeschlagener Weiterleitung sagt.", "Ansagen", "Ansagen"],
  ["tools", "Weiterleitung & Tools", ICON.tool, "Eingebaute Tools, eigene HTTP-Tools und MCP-Server.", "Weiterleitung & Tools", "Weiterleitung und Tools"],
  ["widget", "Web-Widget", ICON.code, "Einbettbares Browser-Softphone für die Website des Kunden.", "Web-Widget", "Web-Widget"],
  ["mem", "Gedächtnis & Aufnahme", ICON.db, "Was nach dem Anruf bleibt.", "Anrufer-Gedächtnis & Aufnahme", "Anrufer-Gedächtnis und Aufnahme"],
];

// Nur Provider, die im gewählten Sprachpfad laufen. `duplex` ist dieselbe Kaskade wie
// `native`, nur mit Gesprächsführung davor — es bekommt deshalb dieselbe TTS-Auswahl.
function providersForPath(providers, voiceProvider) {
  const path = voiceProvider === "native" || voiceProvider === "duplex" ? "native" : "deepgram";
  return (providers || []).filter((p) => (p.paths || []).indexOf(path) !== -1);
}

function providerById(providers, id) {
  return (providers || []).find((p) => p.id === id);
}

// Stimmen sind teils ans Modell gebunden (Speechify: die *_32-Stimmen gehören zu 3.2).
function voicesForModel(provider, modelId) {
  if (!provider) return [];
  return (provider.voices || []).filter((v) => !v.models || v.models.indexOf(modelId) !== -1);
}

function knobActive(provider, knob) {
  return Boolean(provider && (provider.knobs || []).indexOf(knob) !== -1);
}

function isFluxModel(model) {
  return typeof model === "string" && model.indexOf("flux") === 0;
}

// ---- Formularmodell -----------------------------------------------------------

/** Leeres Formular (Defaults wie im Mongoose-Schema). */
function emptyForm() {
  return {
    name: "",
    targetNumbers: [],
    mode: "agent",
    voiceProvider: "deepgram",
    passthroughTarget: "",
    language: "",
    listenModel: "nova-3",
    eotThreshold: "",
    eotTimeoutMs: "",
    greeting: "",
    greetingPrompt: "",
    prompt: "",
    speakProvider: "deepgram",
    // Modell und Stimme je Provider getrennt: Beim Umschalten geht kein Wert verloren. In der
    // DB landet immer nur der Wert des AKTIVEN Providers.
    modelBy: {},
    voiceBy: {},
    // ElevenLabs voice_settings und Tempo (leer = Voice-Default).
    speakStability: "",
    speakSimilarity: "",
    speakSpeed: "",
    ambienceEnabled: false,
    ambiencePreset: "office",
    ambienceVolume: "25",
    widgetEnabled: false,
    widgetOrigins: [],
    widgetShowTranscript: true,
    transferFailedAnnouncement: "",
    fillersEnabled: false,
    fillersDelayMs: "2000",
    fillersPhrases: "",
    idleEnabled: false,
    idleTimeoutMs: "8000",
    idleMaxPrompts: "2",
    idlePhrases: "",
    idleHangupAfter: false,
    idleHangupAnnouncement: "",
    // Leer = „Automatisch erkennen"; der Server trägt beim Speichern den erkannten Code ein.
    contentLanguage: "",
    callerMemoryLanguage: false,
    tools: ["transfer_call", "end_call"],
    customTools: [],
    mcpServers: [],
    useTransferCallerId: false,
    // Erlaubte Weiterleitungsziele (0.19.7): aus = jedes Ziel wie bisher (gespeichert als null).
    transferRestrict: false,
    transferTargets: [],
    summaryEnabled: false,
    recordingEnabled: true,
    enabled: true,
    // Carry-along: komplette Subdokumente des geladenen Agenten (siehe Kopfkommentar).
    _listen: {},
    _speak: {},
    _ambience: {},
    _widget: {},
    _fillers: {},
    _idlePrompts: {},
    _callerMemory: {},
  };
}

/** API-Agent → Formular. */
function toForm(a) {
  const listen = a.listen || {};
  const ambience = a.ambience || {};
  const widget = a.widget || {};
  const fillers = a.fillers || {};
  const idle = a.idlePrompts || {};
  const provider = (a.speak && a.speak.provider) || "deepgram";
  return {
    name: a.name || "",
    targetNumbers: [...(a.targetNumbers || [])],
    mode: a.mode || "agent",
    voiceProvider: a.voiceProvider || "deepgram",
    passthroughTarget: a.passthroughTarget || "",
    language: a.language || "",
    listenModel: listen.model || "nova-3",
    // != null, damit ein gespeicherter 0-Wert erhalten bleibt.
    eotThreshold: listen.eot_threshold != null ? String(listen.eot_threshold) : "",
    eotTimeoutMs: listen.eot_timeout_ms != null ? String(listen.eot_timeout_ms) : "",
    greeting: a.greeting || "",
    greetingPrompt: a.greetingPrompt || "",
    prompt: a.prompt || "",
    speakProvider: provider,
    // Der gespeicherte Wert gehört per Definition dem aktiven Provider.
    modelBy: { [provider]: (a.speak && a.speak.model) || "" },
    voiceBy: { [provider]: (a.speak && a.speak.voice) || "" },
    speakStability: a.speak && a.speak.stability != null ? String(a.speak.stability) : "",
    speakSimilarity: a.speak && a.speak.similarityBoost != null ? String(a.speak.similarityBoost) : "",
    speakSpeed: a.speak && a.speak.speed != null ? String(a.speak.speed) : "",
    ambienceEnabled: !!ambience.enabled,
    ambiencePreset: ambience.preset || "office",
    ambienceVolume: String(Math.round((ambience.volume != null ? ambience.volume : 0.25) * 100)),
    widgetEnabled: !!widget.enabled,
    widgetOrigins: [...(widget.allowedOrigins || [])],
    widgetShowTranscript: widget.showTranscript !== false,
    transferFailedAnnouncement: a.transferFailedAnnouncement || "",
    fillersEnabled: !!fillers.enabled,
    fillersDelayMs: fillers.delayMs != null ? String(fillers.delayMs) : "2000",
    fillersPhrases: (fillers.phrases || []).join("\n"),
    idleEnabled: !!idle.enabled,
    idleTimeoutMs: idle.timeoutMs != null ? String(idle.timeoutMs) : "8000",
    idleMaxPrompts: idle.maxPrompts != null ? String(idle.maxPrompts) : "2",
    idlePhrases: (idle.phrases || []).join("\n"),
    idleHangupAfter: !!idle.hangupAfter,
    idleHangupAnnouncement: idle.hangupAnnouncement || "",
    contentLanguage: a.contentLanguage || "",
    callerMemoryLanguage: !!(a.callerMemory && a.callerMemory.language),
    tools: a.tools && a.tools.length ? [...a.tools] : ["transfer_call", "end_call"],
    customTools: (a.customTools || []).map((t) => ({ ...t, endpoint: { ...(t.endpoint || {}) } })),
    mcpServers: (a.mcpServers || []).map((s) => ({ ...s })),
    useTransferCallerId: !!a.useTransferCallerId,
    transferRestrict: Array.isArray(a.transferTargets),
    transferTargets: (a.transferTargets || []).map((t) => ({ label: t.label || "", number: t.number || "", when: t.when || "" })),
    summaryEnabled: !!(a.summary && a.summary.enabled),
    // Fehlendes Feld = aufnehmen: Agents von vor 0.10.0 kennen es nicht.
    recordingEnabled: !(a.recording && a.recording.enabled === false),
    enabled: a.enabled !== false,
    _listen: { ...listen },
    _speak: { ...(a.speak || {}) },
    _ambience: { ...ambience },
    _widget: { ...widget },
    _fillers: { ...fillers },
    _idlePrompts: { ...idle },
    _callerMemory: { ...(a.callerMemory || {}) },
  };
}

/** Zahl aus einem Formularwert; Komma als Dezimaltrenner zulassen („0,5"). */
function num(v) {
  const s = String(v == null ? "" : v).trim().replace(",", ".");
  return s !== "" && Number.isFinite(Number(s)) ? Number(s) : undefined;
}

const lines = (text) =>
  String(text || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

/** Formular → API-Body. */
function toBody(f) {
  const isFlux = isFluxModel(f.listenModel);
  // Der Widget-Key ist server-verwaltet (Client-Werte zählen nie) und bleibt deshalb draußen.
  const { key: _key, ...widget } = f._widget || {};
  return {
    name: f.name.trim(),
    targetNumbers: f.targetNumbers.map((s) => String(s).trim()).filter(Boolean),
    mode: f.mode,
    voiceProvider: f.voiceProvider,
    // passthroughTarget nur im Passthrough-Modus mitsenden.
    passthroughTarget: f.mode === "passthrough" ? f.passthroughTarget.trim() || undefined : undefined,
    language: f.language.trim() || undefined,
    greeting: f.greeting,
    greetingPrompt: f.greetingPrompt.trim(),
    prompt: f.prompt,
    // eot_* nur bei Flux — undefined lässt JSON.stringify die Keys fallen (Rückwechsel räumt auf).
    listen: {
      ...f._listen,
      model: f.listenModel,
      eot_threshold: isFlux ? num(f.eotThreshold) : undefined,
      eot_timeout_ms: isFlux ? num(f.eotTimeoutMs) : undefined,
    },
    speak: {
      ...f._speak,
      provider: f.speakProvider,
      model: (f.modelBy[f.speakProvider] || "").trim() || undefined,
      voice: (f.voiceBy[f.speakProvider] || "").trim() || undefined,
      stability: num(f.speakStability),
      similarityBoost: num(f.speakSimilarity),
      speed: num(f.speakSpeed),
    },
    tools: f.tools,
    customTools: f.customTools,
    mcpServers: f.mcpServers,
    useTransferCallerId: f.useTransferCallerId,
    transferTargets: transferTargetsBody(f),
    summary: { enabled: f.summaryEnabled },
    recording: { enabled: f.recordingEnabled },
    ambience: {
      ...f._ambience,
      enabled: f.ambienceEnabled,
      preset: f.ambiencePreset,
      volume: Math.max(0, Math.min(1, Number(f.ambienceVolume) / 100 || 0)),
    },
    // widget.exten kommt per Carry-along mit; beim ersten Aktivieren vergibt sie der Server.
    widget: {
      ...widget,
      enabled: f.widgetEnabled,
      allowedOrigins: [...f.widgetOrigins],
      showTranscript: f.widgetShowTranscript,
    },
    transferFailedAnnouncement: f.transferFailedAnnouncement.trim() || undefined,
    fillers: {
      ...f._fillers,
      enabled: f.fillersEnabled,
      delayMs: num(f.fillersDelayMs) ?? 2000,
      phrases: lines(f.fillersPhrases),
    },
    idlePrompts: {
      ...f._idlePrompts,
      enabled: f.idleEnabled,
      timeoutMs: num(f.idleTimeoutMs) ?? 8000,
      maxPrompts: num(f.idleMaxPrompts) ?? 2,
      phrases: lines(f.idlePhrases),
      hangupAfter: f.idleHangupAfter,
      hangupAnnouncement: f.idleHangupAnnouncement.trim() || undefined,
    },
    // Leer mitsenden ist Absicht: Der Server erkennt die Sprache dann neu aus Greeting/Prompt.
    contentLanguage: f.contentLanguage.trim(),
    callerMemory: { ...f._callerMemory, language: f.callerMemoryLanguage },
    enabled: f.enabled,
  };
}

/** Stand, mit dem „ungespeichert" verglichen wird. */
function snapshot(f) {
  return f ? JSON.stringify(toBody(f)) : "";
}

function isDirty(host) {
  return Boolean(host.form && host.saved !== undefined && snapshot(host.form) !== host.saved);
}

/** Web-Durchwahl, solange das Widget an ist. */
function webExten(f) {
  return f.widgetEnabled && f._widget && f._widget.exten ? String(f._widget.exten) : "";
}

/** Stimme aus Formular und Katalog: was die Auswahlfelder zeigen. */
function voiceInfo(f, providers) {
  const provider = providerById(providers, f.speakProvider);
  // Leeres Modell heißt beim Anlegen „noch nichts gewählt" — dann zeigt die Auswahl den
  // Provider-Default, damit nicht versehentlich ohne Modell gespeichert wird.
  const rawModel = f.modelBy[f.speakProvider] || "";
  const activeModel = rawModel || (provider && !provider.modelFreeText ? provider.defaultModel : "");
  const activeVoice = f.voiceBy[f.speakProvider] || "";
  const modelVoices = voicesForModel(provider, activeModel || (provider && provider.defaultModel));
  const voiceEntry = modelVoices.find((v) => v.id === activeVoice);
  const modelEntry = provider && (provider.models || []).find((m) => m.id === (activeModel || provider.defaultModel));
  const short = TTS_SHORT[f.speakProvider] || (provider && provider.label) || f.speakProvider;
  const voiceShort = stripParen(voiceEntry ? voiceEntry.label : modelEntry ? modelEntry.label : rawModel || activeVoice);
  return { provider, rawModel, activeModel, activeVoice, modelVoices, short, voiceShort };
}

// ---- Laden ------------------------------------------------------------------

function unauthorized(host) {
  host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
}

function errorText(err) {
  return String((err && err.message) || err);
}

/** Fehler einer Aktion: abgelaufene Sitzung zur Anmeldung, sonst als Meldung. */
function report(host, err, prefix) {
  if (err instanceof UnauthorizedError) unauthorized(host);
  else toast(`${prefix}: ${errorText(err)}`, "error");
}

/** Kataloge (eingebaute Tools, Ambience, TTS) — einmal je Element. */
async function loadCatalogs(host) {
  if (host.builtins && host.ambiencePresets && host.ttsProviders) return;
  const [tools, ambience, tts] = await Promise.all([
    api.listTools().catch(() => null),
    api.listAmbiencePresets().catch(() => null),
    loadTtsCatalog().catch(() => null),
  ]);
  host.builtins = (tools && tools.builtin) || FALLBACK_BUILTINS;
  host.ambiencePresets = (ambience && ambience.presets) || FALLBACK_AMBIENCE;
  host.ttsProviders = tts && tts.length ? tts : FALLBACK_TTS_PROVIDERS;
}

/** Agentenliste (Leiste) und Kennzahlen der letzten sieben Tage. */
async function loadSide(host) {
  try {
    const [res, stats] = await Promise.all([api.listAgents(), loadAgentStats().catch(() => null)]);
    host.agents = (res && res.agents) || [];
    if (stats) host.stats = stats;
  } catch (e) {
    if (e instanceof UnauthorizedError) unauthorized(host);
  }
}

async function load(host) {
  const seq = (host._seq = (host._seq || 0) + 1);
  const id = host.agentId;
  stopPreview(host);
  host.loading = true;
  host.error = "";
  host.notFound = false;
  host.translations = undefined;
  host.translationsError = "";
  host.recent = undefined;
  host.menuOpen = false;
  host.railPop = false;
  host.ddiDraft = "";
  host.orgDraft = "";
  if (host.modal) host.modal = "";
  try {
    await loadCatalogs(host);
    const agent = id ? (await api.getAgent(id)).agent : null;
    if (seq !== host._seq) return;
    const form = agent ? toForm(agent) : emptyForm();
    host.form = form;
    host.saved = snapshot(form);
    host.meta = agent ? metaOf(agent) : undefined;
  } catch (e) {
    if (seq !== host._seq) return;
    if (e instanceof UnauthorizedError) unauthorized(host);
    else if (e instanceof ApiError && e.status === 404) host.notFound = true;
    else host.error = "Agent konnte nicht geladen werden.";
    host.form = undefined;
  } finally {
    if (seq === host._seq) host.loading = false;
  }
  if (seq === host._seq && id && host.form) {
    loadTranslations(host);
    loadRecent(host, seq);
  }
}

/** Die letzten drei beendeten Anrufe des Agenten (Überblick). */
async function loadRecent(host, seq) {
  try {
    const res = await api.listRequests({ agentId: host.agentId, status: "ended", limit: 3 });
    if (seq === host._seq) host.recent = res.items || [];
  } catch (e) {
    if (e instanceof UnauthorizedError) unauthorized(host);
    else if (seq === host._seq) host.recent = [];
  }
}

// ---- Felder -----------------------------------------------------------------

/** Neue Kopie des Formulars (Hybrids erkennt die Änderung nur an einem neuen Objekt). */
function setField(host, key, value) {
  host.form = { ...host.form, [key]: value };
}

/** Modell oder Stimme des aktiven Providers setzen. */
function setByProvider(host, map, value) {
  const f = host.form;
  host.form = { ...f, [map]: { ...f[map], [f.speakProvider]: value } };
}

/**
 * Sprachpfad wechseln. Der Deepgram-Voice-Agent reicht nur eigene Stimmen und ElevenLabs
 * durch — steht dort ein nativ-only-TTS (z. B. Voxtral), fällt die Auswahl auf Deepgram
 * zurück. Sonst zeigte das Formular einen Provider, den der Anruf gar nicht nutzen könnte.
 */
function selectVoiceProvider(host, value) {
  const allowed = providersForPath(host.ttsProviders, value).map((p) => p.id);
  const f = host.form;
  const speak = allowed.length && allowed.indexOf(f.speakProvider) === -1 ? "deepgram" : f.speakProvider;
  host.form = { ...f, voiceProvider: value, speakProvider: speak };
}

/**
 * TTS-Provider wechseln: Modell des neuen Providers vorbelegen und — wo der Katalog Stimmen
 * führt — die erste Stimme in der Sprache des Agenten. Ohne passende Stimme bleibt das Feld
 * leer; eine englische Stimme für einen deutschen Agenten wäre schlechter als keine.
 */
function selectProvider(host, id) {
  const entry = providerById(host.ttsProviders, id);
  const f = host.form;
  const model = f.modelBy[id] || (entry && entry.defaultModel) || "";
  let voice = f.voiceBy[id] || "";
  if (!voice && entry) {
    const lang = (f.contentLanguage || f.language || "de").toLowerCase().split(/[-_]/)[0];
    const fit = voicesForModel(entry, model).find((v) => !v.languages || v.languages.indexOf(lang) !== -1);
    if (fit) voice = fit.id;
  }
  host.form = {
    ...f,
    speakProvider: id,
    modelBy: { ...f.modelBy, [id]: model },
    voiceBy: { ...f.voiceBy, [id]: voice },
  };
}

function toggleBuiltinTool(host, name, checked) {
  const current = new Set(host.form.tools);
  if (checked) current.add(name);
  else current.delete(name);
  setField(host, "tools", [...current]);
}

/**
 * Erlaubte Weiterleitungsziele (0.19.7) für den Request-Body. Ohne Beschränkung `null`: So hebt
 * ein PATCH eine gespeicherte Liste auf. `[]` hieße „kein Ziel erlaubt“. Ganz leere Zeilen
 * entfallen; eine Zeile ohne Nummer geht mit und wird vom Server mit Grund abgelehnt. Leere
 * Bezeichnungen und Anlässe (0.21.12) werden nicht mitgeschickt.
 */
function transferTargetsBody(f) {
  if (!f.transferRestrict) return null;
  return f.transferTargets
    .map((row) => ({ label: row.label.trim(), number: row.number.trim(), when: row.when.trim() }))
    .filter((row) => row.label || row.number || row.when)
    .map(({ label, number, when }) => ({ ...(label ? { label } : {}), number, ...(when ? { when } : {}) }));
}

function setTransferRow(host, i, key, value) {
  setField(host, "transferTargets", host.form.transferTargets.map((row, j) => (j === i ? { ...row, [key]: value } : row)));
}

function addTransferRow(host) {
  setField(host, "transferTargets", [...host.form.transferTargets, { label: "", number: "", when: "" }]);
}

function removeTransferRow(host, i) {
  setField(host, "transferTargets", host.form.transferTargets.filter((_, j) => j !== i));
}

// Chip-Felder: Enter oder Komma übernimmt, Backspace im leeren Feld entfernt den letzten Chip.

function commitChip(host, draftKey, add) {
  const parts = String(host[draftKey] || "")
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  host[draftKey] = "";
  if (parts.length) add(host, parts);
}

function chipKey(host, e, draftKey, values, add, remove) {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    commitChip(host, draftKey, add);
  } else if (e.key === "Backspace" && !e.target.value && values.length) {
    remove(host, values[values.length - 1]);
  }
}

function addNumbers(host, parts) {
  const next = [...host.form.targetNumbers];
  for (const p of parts) if (!next.includes(p)) next.push(p);
  setField(host, "targetNumbers", next);
}

function removeNumber(host, value) {
  setField(host, "targetNumbers", host.form.targetNumbers.filter((n) => n !== value));
}

function addOrigins(host, parts) {
  const next = [...host.form.widgetOrigins];
  for (const p of parts) {
    const origin = p.replace(/\/+$/, "");
    if (origin && !next.includes(origin)) next.push(origin);
  }
  setField(host, "widgetOrigins", next);
}

function removeOrigin(host, value) {
  setField(host, "widgetOrigins", host.form.widgetOrigins.filter((o) => o !== value));
}

// ---- Dialoge ----------------------------------------------------------------

function openModal(host, name) {
  closeMenus(host);
  host.modal = name;
}

/** Dialog ausblenden und danach entfernen; der Browser gibt den Fokus an den Auslöser zurück. */
function closeModal(host) {
  const dlg = host.querySelector("dialog.vo-modal");
  const which = host.modal;
  if (!dlg) {
    host.modal = "";
    return;
  }
  dlg.classList.remove("is-active");
  setTimeout(() => {
    // Inzwischen ein anderer Dialog geöffnet: der übernimmt das Element, nichts schließen.
    if (host.modal !== which) return;
    if (dlg.open) dlg.close();
    host.modal = "";
  }, 200);
}

// HTTP-Tool-Editor

function emptyToolDraft() {
  return {
    name: "",
    description: "",
    url: "",
    method: "POST",
    timeoutMs: "8000",
    enabled: true,
    fillerPhrase: "",
    parametersText: '{\n  "type": "object",\n  "properties": {}\n}',
    headers: [], // [{k, v}] — Werte dürfen ${ENV:NAME}-Platzhalter enthalten
  };
}

function openToolEditor(host, index) {
  const t = index >= 0 ? host.form.customTools[index] : null;
  host.toolError = "";
  host.toolEditIndex = index;
  host.toolDraft = t
    ? {
        name: t.name || "",
        description: t.description || "",
        url: (t.endpoint && t.endpoint.url) || "",
        method: (t.endpoint && t.endpoint.method) || "POST",
        timeoutMs: String(t.endpoint && t.endpoint.timeoutMs != null ? t.endpoint.timeoutMs : 8000),
        enabled: t.enabled !== false,
        fillerPhrase: t.fillerPhrase || "",
        parametersText: JSON.stringify(t.parameters || { type: "object", properties: {} }, null, 2),
        headers: Object.entries((t.endpoint && t.endpoint.headers) || {}).map(([k, v]) => ({ k, v })),
      }
    : emptyToolDraft();
  openModal(host, "tool");
}

function setDraft(host, key, value) {
  host.toolDraft = { ...host.toolDraft, [key]: value };
}

function headersFrom(rows) {
  const headers = {};
  for (const row of rows) {
    const k = row.k.trim();
    if (k) headers[k] = row.v;
  }
  return headers;
}

function clampTimeout(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(30000, Math.max(500, n)) : 8000;
}

function saveToolDraft(host) {
  const d = host.toolDraft;
  const name = d.name.trim();
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(name)) {
    host.toolError = "Name: kleinbuchstaben_mit_unterstrichen (a–z, 0–9, _), max. 64 Zeichen.";
    return;
  }
  if ((host.builtins || FALLBACK_BUILTINS).some((b) => b.name === name)) {
    host.toolError = `„${name}“ ist ein eingebautes Tool — bitte anderen Namen wählen.`;
    return;
  }
  if (host.form.customTools.some((t, i) => t.name === name && i !== host.toolEditIndex)) {
    host.toolError = `Es gibt bereits ein Tool „${name}“.`;
    return;
  }
  if (!d.description.trim()) {
    host.toolError = "Beschreibung ist erforderlich (das LLM entscheidet danach, wann es das Tool nutzt).";
    return;
  }
  if (!/^https?:\/\//i.test(d.url.trim())) {
    host.toolError = "Endpoint-URL muss mit http:// oder https:// beginnen.";
    return;
  }
  let parameters;
  try {
    parameters = JSON.parse(d.parametersText || "{}");
  } catch (e) {
    host.toolError = `Parameters: ungültiges JSON (${e.message}).`;
    return;
  }
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
    host.toolError = "Parameters muss ein JSON-Objekt (Schema) sein.";
    return;
  }
  const tool = {
    name,
    description: d.description.trim(),
    parameters,
    endpoint: { url: d.url.trim(), method: d.method, headers: headersFrom(d.headers), timeoutMs: clampTimeout(d.timeoutMs) },
    enabled: d.enabled,
    fillerPhrase: (d.fillerPhrase || "").trim() || undefined,
  };
  const list = [...host.form.customTools];
  if (host.toolEditIndex >= 0) list[host.toolEditIndex] = tool;
  else list.push(tool);
  setField(host, "customTools", list);
  closeModal(host);
}

function removeCustomTool(host) {
  if (host.toolEditIndex >= 0) {
    setField(host, "customTools", host.form.customTools.filter((_, i) => i !== host.toolEditIndex));
  }
  closeModal(host);
}

// MCP-Server-Editor

function emptyMcpDraft() {
  return { name: "", url: "", timeoutMs: "8000", enabled: true, toolFilter: "", headers: [], callContext: "none" };
}

/** Anrufkontext je MCP-Server (0.19.6): Beschriftung für Auswahl und Liste. */
const MCP_CONTEXT_LABELS = {
  none: "Nein",
  ids: "Nur Kennungen",
  full: "Mit Rufnummern",
};

function openMcpEditor(host, index) {
  const s = index >= 0 ? host.form.mcpServers[index] : null;
  host.mcpError = "";
  host.mcpEditIndex = index;
  host.mcpDraft = s
    ? {
        name: s.name || "",
        url: s.url || "",
        timeoutMs: String(s.timeoutMs != null ? s.timeoutMs : 8000),
        enabled: s.enabled !== false,
        toolFilter: (s.toolFilter || []).join(", "),
        headers: Object.entries(s.headers || {}).map(([k, v]) => ({ k, v })),
        callContext: MCP_CONTEXT_LABELS[s.callContext] ? s.callContext : "none",
      }
    : emptyMcpDraft();
  openModal(host, "mcp");
}

function setMcpDraft(host, key, value) {
  host.mcpDraft = { ...host.mcpDraft, [key]: value };
}

function saveMcpDraft(host) {
  const d = host.mcpDraft;
  const name = d.name.trim();
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) {
    host.mcpError = "Name: kleinbuchstaben_mit_unterstrichen (a–z, 0–9, _), max. 32 Zeichen.";
    return;
  }
  if (host.form.mcpServers.some((s, i) => s.name === name && i !== host.mcpEditIndex)) {
    host.mcpError = `Es gibt bereits einen MCP-Server „${name}“.`;
    return;
  }
  if (!/^https?:\/\//i.test(d.url.trim())) {
    host.mcpError = "URL muss mit http:// oder https:// beginnen.";
    return;
  }
  const server = {
    name,
    url: d.url.trim(),
    headers: headersFrom(d.headers),
    enabled: d.enabled,
    toolFilter: d.toolFilter
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    timeoutMs: clampTimeout(d.timeoutMs),
    callContext: MCP_CONTEXT_LABELS[d.callContext] ? d.callContext : "none",
  };
  const list = [...host.form.mcpServers];
  if (host.mcpEditIndex >= 0) list[host.mcpEditIndex] = server;
  else list.push(server);
  setField(host, "mcpServers", list);
  closeModal(host);
}

function removeMcpServer(host) {
  if (host.mcpEditIndex >= 0) {
    setField(host, "mcpServers", host.form.mcpServers.filter((_, i) => i !== host.mcpEditIndex));
  }
  closeModal(host);
}

/** Kurzfassung der ElevenLabs-voice_settings neben dem Knopf. */
function voiceSettingsSummary(f) {
  const parts = [];
  if (f.speakStability !== "") parts.push(`Stabilität ${f.speakStability}`);
  if (f.speakSimilarity !== "") parts.push(`Ähnlichkeit ${f.speakSimilarity}`);
  return parts.length ? parts.join(" · ") : "Voice-Defaults aus dem ElevenLabs-Dashboard";
}

// ---- Vorübersetzte Ansagen ------------------------------------------------------

/** Sprachen mit offenen (fehlenden oder veralteten) Einträgen. */
function staleOf(l) {
  return (l.entries || []).filter((e) => e.stale).length;
}

/** Kurzform für das Menü: „TR 1 offen", bei mehreren Sprachen die Summe; alles aktuell = nichts. */
function translationTrailing(translations) {
  const open = ((translations && translations.languages) || []).filter((l) => staleOf(l));
  if (!open.length) return "";
  if (open.length === 1) return `${open[0].lang.toUpperCase()} ${staleOf(open[0])} offen`;
  return `${open.reduce((n, l) => n + staleOf(l), 0)} offen`;
}

/** Sprachen, die sich vorab anlegen lassen: die des Erkenners ohne Ausgangs- und vorhandene Sprachen. */
function addableLanguages(translations, f) {
  const src = (translations && translations.contentLanguage) || f.contentLanguage || "de";
  const have = new Set(((translations && translations.languages) || []).map((l) => l.lang));
  return CONTENT_LANGUAGES.filter((l) => l.code !== src && !have.has(l.code));
}

/**
 * Übersetzungs-Aktionen laufen nacheinander. Eine Korrektur wird beim Verlassen des Feldes
 * gespeichert — klickt man dabei direkt „Neu erzeugen", läse die Neuerzeugung sonst den
 * Bestand VOR der Korrektur und schriebe ihn danach zurück.
 */
const translationQueue = new WeakMap();
function enqueueTranslationOp(host, op) {
  const run = (translationQueue.get(host) || Promise.resolve()).then(op);
  translationQueue.set(host, run.catch(() => {}));
  return run;
}

async function loadTranslations(host) {
  const id = host.agentId;
  if (!id) return;
  try {
    const res = await api.getTranslations(id);
    if (id !== host.agentId) return;
    host.translations = res;
    const langs = (res.languages || []).map((l) => l.lang);
    // Gewählte Sprache halten, solange es sie noch gibt.
    if (!langs.includes(host.translationLang)) host.translationLang = langs[0] || "";
  } catch (err) {
    if (err instanceof UnauthorizedError) unauthorized(host);
    else host.translationsError = `Übersetzungen nicht geladen: ${errorText(err)}`;
  }
}

function openTranslations(host) {
  host.translationsError = "";
  host.translationsNotice = "";
  openModal(host, "translations");
  loadTranslations(host);
}

function saveTranslationEntry(host, lang, key, before, after) {
  if ((after || "").trim() === (before || "").trim()) return;
  void enqueueTranslationOp(host, async () => {
    host.translationsError = "";
    try {
      await api.saveTranslation(host.agentId, lang, { [key]: after || "" });
      await loadTranslations(host);
      host.translationsNotice = (after || "").trim()
        ? "Korrektur gespeichert."
        : "Eintrag geleert — „Neu erzeugen“ füllt ihn wieder.";
    } catch (err) {
      host.translationsError = `Speichern fehlgeschlagen: ${errorText(err)}`;
    }
  });
}

function regenerateTranslation(host) {
  if (host.translationsBusy || !host.translationLang) return;
  host.translationsBusy = true;
  void enqueueTranslationOp(host, async () => {
    host.translationsError = "";
    try {
      await api.regenerateTranslation(host.agentId, host.translationLang);
      await loadTranslations(host);
      host.translationsNotice = "Fehlende und veraltete Einträge neu erzeugt; Korrekturen bleiben.";
    } catch (err) {
      host.translationsError = `Neu erzeugen fehlgeschlagen: ${errorText(err)}`;
    } finally {
      host.translationsBusy = false;
    }
  });
}

/**
 * „Sprache anlegen": übersetzt den Katalog vorab, damit schon der ERSTE Anruf in dieser Sprache
 * passend begrüßt wird — ohne Vorlage entsteht die Übersetzung erst nach so einem Anruf.
 */
function addTranslationLanguage(host, lang) {
  if (host.translationsBusy || !lang) return;
  host.translationsBusy = true;
  void enqueueTranslationOp(host, async () => {
    host.translationsError = "";
    try {
      await api.regenerateTranslation(host.agentId, lang);
      await loadTranslations(host);
      const created = ((host.translations && host.translations.languages) || []).some((l) => l.lang === lang);
      if (created) {
        host.translationLang = lang;
        host.translationNewLang = "";
        host.translationsNotice = `${lang.toUpperCase()} angelegt — prüfen und bei Bedarf direkt korrigieren.`;
      } else {
        // Der Server meldet „ok" auch dann, wenn das Modell nichts Brauchbares lieferte.
        host.translationsError = `Die Übersetzung nach ${lang.toUpperCase()} kam nicht zustande. Bitte erneut versuchen.`;
      }
    } catch (err) {
      host.translationsError = `Anlegen fehlgeschlagen: ${errorText(err)}`;
    } finally {
      host.translationsBusy = false;
    }
  });
}

// ---- Hörprobe -----------------------------------------------------------------

const players = new WeakMap();

function stopPreview(host) {
  const p = players.get(host);
  if (p) {
    p.audio.pause();
    URL.revokeObjectURL(p.url);
    players.delete(host);
  }
  if (host.preview) host.preview = "";
}

/** Begrüßung (bzw. ein Standardsatz) mit der eingestellten Stimme — auch ungespeichert. */
async function playPreview(host) {
  if (host.preview === "playing") return stopPreview(host);
  if (host.preview === "loading" || !host.form) return;
  const f = host.form;
  const v = voiceInfo(f, host.ttsProviders);
  const text = (f.greeting.trim() || "Guten Tag! Wie kann ich Ihnen helfen?").slice(0, 300);
  host.preview = "loading";
  try {
    const blob = await api.ttsPreview({
      provider: f.speakProvider,
      model: v.activeModel || undefined,
      voice: v.activeVoice || undefined,
      language: f._speak.language || undefined,
      speed: num(f.speakSpeed),
      stability: num(f.speakStability),
      similarityBoost: num(f.speakSimilarity),
      text,
    });
    if (host.preview !== "loading") return; // inzwischen abgebrochen oder Agent gewechselt
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    players.set(host, { audio, url });
    audio.addEventListener("ended", () => stopPreview(host));
    host.preview = "playing";
    await audio.play();
  } catch (e) {
    stopPreview(host);
    report(host, e, "Hörprobe nicht möglich");
  }
}

// ---- Aktionen -----------------------------------------------------------------

function closeMenus(host) {
  if (host.menuOpen) host.menuOpen = false;
  if (host.railPop) host.railPop = false;
}

/** Vor dem Verlassen: ungespeicherte Änderungen bestätigen lassen. */
/**
 * Darf das Formular verlassen werden? Bei ungespeicherten Änderungen fragt es nach; wer
 * verwirft, hinterlässt ein „sauberes" Formular, damit keine zweite Nachfrage folgt. Die
 * App-Shell fragt darüber auch vor Tab-Wechsel, Abmelden und Zurück (siehe mayLeave).
 */
async function confirmLeave(host) {
  closeMenus(host);
  if (!isDirty(host)) return true;
  const ok = await confirmDialog({
    title: "Änderungen verwerfen?",
    text: `Die Änderungen an „${host.form.name.trim() || "Neuer Agent"}“ sind noch nicht gespeichert.`,
    ok: "Verwerfen",
    danger: true,
  });
  if (ok) host.saved = snapshot(host.form);
  return ok;
}

async function leave(host, go) {
  if (await confirmLeave(host)) go();
}

function pickAgent(host, id) {
  if (id === host.agentId) {
    closeMenus(host);
    return;
  }
  leave(host, () => navigate(host, "agent", id));
}

/** Block öffnen (Desktop: auswählen, sonst aufklappen). */
function showBlock(host, key) {
  if (host.layout.desk) {
    host.block = key;
    const body = host.querySelector(".glass-split__main > .glass-split__body");
    if (body) body.scrollTop = 0;
  } else {
    host.openMap = { ...host.openMap, [key]: true };
  }
}

function toggleBlock(host, key) {
  host.openMap = { ...host.openMap, [key]: !host.openMap[key] };
}

async function save(host) {
  if (host.busy || !host.form) return;
  commitChip(host, "ddiDraft", addNumbers);
  commitChip(host, "orgDraft", addOrigins);
  if (!host.form.name.trim()) {
    showBlock(host, "ident");
    toast("Name ist erforderlich", "error");
    requestAnimationFrame(() => {
      const el = host.querySelector("#f-name");
      if (el) el.focus();
    });
    return;
  }
  host.busy = true;
  try {
    const body = toBody(host.form);
    const res = host.agentId ? await api.updateAgent(host.agentId, body) : await api.createAgent(body);
    const agent = res && res.agent;
    toast(`Gespeichert: ${body.name}`);
    loadSide(host);
    if (!host.agentId && agent && agent._id) {
      host.saved = snapshot(host.form);
      navigate(host, "agent", String(agent._id), { replace: true });
      return;
    }
    if (agent) {
      host.form = toForm(agent);
      host.saved = snapshot(host.form);
      host.meta = metaOf(agent);
    }
    // Der Server erneuert geänderte Übersetzungen im Hintergrund — kurz danach erneut lesen.
    loadTranslations(host);
    setTimeout(() => host.isConnected && loadTranslations(host), 6000);
  } catch (e) {
    report(host, e, "Speichern fehlgeschlagen");
  } finally {
    host.busy = false;
  }
}

/**
 * Als neuen Agenten duplizieren und öffnen. Rufnummern, Web-Durchwahl und Widget-Key kommen
 * nicht mit — sie identifizieren einen Agenten und würden kollidieren. Die Kopie startet
 * inaktiv und ohne Widget, bis jemand ihr Nummern gibt.
 */
async function cloneAgent(host) {
  closeMenus(host);
  if (host.busy || !host.agentId || !host.form) return;
  host.busy = true;
  try {
    const body = toBody(host.form);
    body.name = `${body.name} (Kopie)`;
    body.targetNumbers = [];
    body.enabled = false;
    if (body.widget) {
      delete body.widget.exten;
      body.widget.enabled = false;
    }
    const res = await api.createAgent(body);
    const id = res && res.agent && (res.agent._id || res.agent.id);
    if (!id) throw new Error("Server lieferte keine ID für die Kopie");
    toast("Als neuen Agenten dupliziert – Rufnummern neu vergeben");
    // Die Kopie trägt die aktuellen Änderungen — kein Verwerfen-Dialog für das Original.
    host.saved = snapshot(host.form);
    loadSide(host);
    navigate(host, "agent", String(id));
  } catch (e) {
    report(host, e, "Duplizieren fehlgeschlagen");
  } finally {
    host.busy = false;
  }
}

async function deleteAgent(host) {
  closeMenus(host);
  if (!host.agentId) return;
  const name = (host.form && host.form.name.trim()) || "Dieser Agent";
  const ok = await confirmDialog({
    title: "Agent löschen?",
    text: `„${name}“ wird gelöscht. Das lässt sich nicht rückgängig machen.`,
    ok: "Löschen",
    danger: true,
  });
  if (!ok) return;
  host.busy = true;
  try {
    await api.deleteAgent(host.agentId);
    toast("Agent gelöscht");
    host.saved = snapshot(host.form);
    navigate(host, "agents");
  } catch (e) {
    report(host, e, "Löschen fehlgeschlagen");
  } finally {
    host.busy = false;
  }
}

async function rotateWidgetKey(host) {
  if (!host.agentId) return;
  const ok = await confirmDialog({
    title: "Schlüssel rotieren?",
    text: "Bestehende Einbettungen funktionieren erst wieder mit dem neuen Snippet.",
    ok: "Rotieren",
    danger: true,
  });
  if (!ok) return;
  try {
    const res = await api.rotateWidgetKey(host.agentId);
    host.form = { ...host.form, _widget: { ...host.form._widget, key: res.key } };
    toast("Schlüssel rotiert – alte Einbettungen brauchen das neue Snippet", "warning");
  } catch (e) {
    report(host, e, "Rotieren fehlgeschlagen");
  }
}

function widgetSnippet(key) {
  return `<script src="${location.origin}/widget.js" data-widget-key="${key}" async></script>`;
}

function openDemo(key) {
  window.open(`/widget-demo.html?key=${encodeURIComponent(key)}`, "_blank", "noopener");
}

/** Testanruf im Browser: über die Demo-Seite des Web-Widgets (braucht ein gespeichertes Widget). */
function testCall(host) {
  closeMenus(host);
  const f = host.form;
  const key = f && f._widget && f._widget.key;
  if (!f || !f.widgetEnabled || !key || (host.saved !== undefined && !JSON.parse(host.saved).widget.enabled)) {
    toast("Für den Testanruf das Web-Widget aktivieren und speichern", "warning");
    showBlock(host, "widget");
    return;
  }
  openDemo(key);
}

function toggleOverview(host) {
  closeMenus(host);
  if (host.layout.asideColumn) host.asideOpen = !host.asideOpen;
  else host.ovSheet = !host.ovSheet;
}

function closeOverview(host) {
  if (host.layout.asideColumn) host.asideOpen = false;
  else host.ovSheet = false;
}

function toggleMenu(host) {
  host.railPop = false;
  host.menuOpen = !host.menuOpen;
  if (host.menuOpen) {
    requestAnimationFrame(() => {
      const first = host.querySelector('.vo-menu [role="menuitem"]');
      if (first) first.focus();
    });
  }
}

function toggleRailPop(host) {
  host.menuOpen = false;
  host.railPop = !host.railPop;
  if (host.railPop) {
    requestAnimationFrame(() => {
      const el = host.querySelector(".vo-railpop .is-selected") || host.querySelector(".vo-railpop .glass-list__item");
      if (el) el.focus();
    });
  }
}

// ---- Bausteine der Darstellung ----------------------------------------------------

const opt = (value, label, current) => html`<option value="${value}" selected="${value === current}">${label}</option>`;

function toggle(label, checked, onchange) {
  return html`
    <label class="glass-toggle glass-toggle--label-start glass-toggle--full">
      <input class="glass-toggle__input" type="checkbox" role="switch" checked="${checked}" onchange="${onchange}" />
      <span class="glass-toggle__track"><span class="glass-toggle__thumb"></span></span>
      <span class="glass-toggle__label">${label}</span>
    </label>
  `;
}

/** Schalter für ein boolesches Formularfeld. */
const flag = (f, key, label) => toggle(label, f[key], (host, e) => setField(host, key, e.target.checked));

/** Textfeld bzw. -bereich für ein Formularfeld; jede Eingabe landet sofort im Formular. */
const onField = (key) => (host, e) => setField(host, key, e.target.value);

function chipField(host, { id, label, values, tone, draftKey, add, remove, placeholder, hint, type = "text", extra = "" }) {
  return html`
    <div class="glass-input-group vo-span">
      <label class="glass-label" for="${id}">${label}</label>
      <div class="glass-input glass-chip-field">
        <div class="glass-chip-field__chips">
          <div class="glass-chip-field__values" role="list" aria-label="${`${label}, ${values.length} gewählt`}">
            ${values.map((v) =>
              html`<span class="glass-chip glass-badge glass-badge--tone ${tone}" role="listitem">
                <span class="glass-chip__label"><span class="glass-chip__text">${v}</span></span>
                <button class="glass-chip__remove" type="button" aria-label="${`Entfernen: ${v}`}" onclick="${(h) => remove(h, v)}">${icon(ICON.close)}</button>
              </span>`.key(v),
            )}
            ${extra}
          </div>
          <input
            class="glass-chip-field__input"
            id="${id}"
            type="${type}"
            placeholder="${placeholder}"
            aria-describedby="${`h-${id}`}"
            value="${host[draftKey]}"
            oninput="${(h, e) => {
              h[draftKey] = e.target.value;
            }}"
            onkeydown="${(h, e) => chipKey(h, e, draftKey, values, add, remove)}"
            onchange="${(h) => commitChip(h, draftKey, add)}"
          />
        </div>
      </div>
      <span class="glass-hint" id="${`h-${id}`}">${hint}</span>
    </div>
  `;
}

// ---- Blöcke -------------------------------------------------------------------

function identBlock(host, f) {
  const web = webExten(f);
  const ddis = f.targetNumbers.filter((n) => n !== web);
  return html`
    <div class="vo-fields">
      <div class="glass-input-group vo-span">
        <label class="glass-label" for="f-name">Name</label>
        <input class="glass-input" id="f-name" type="text" value="${f.name}" oninput="${onField("name")}" />
      </div>
      ${chipField(host, {
        id: "f-ddi",
        label: "Zielrufnummern (DDI)",
        values: ddis,
        tone: "vo-tone-primary",
        draftKey: "ddiDraft",
        add: addNumbers,
        remove: removeNumber,
        placeholder: "Nummer + Enter",
        hint: "Enter übernimmt eine Nummer; in Prod E.164 (+49 …). Bei aktivem Web-Widget ergänzt der Server die interne Web-Durchwahl automatisch.",
        extra:
          web &&
          html`<span class="glass-chip glass-badge glass-badge--tone vo-tone-web" role="listitem" title="Vom Server ergänzt">
            <span class="glass-chip__label"><span class="glass-chip__text">Web ${web}</span></span>
          </span>`,
      })}
      <div class="glass-input-group">
        <span class="glass-label" id="l-mode">Modus</span>
        <div class="glass-segmented glass-segmented--full" role="group" aria-labelledby="l-mode">
          <button class="glass-segmented__item" type="button" aria-pressed="${f.mode === "agent" ? "true" : "false"}" onclick="${(h) => setField(h, "mode", "agent")}">Agent</button>
          <button class="glass-segmented__item" type="button" aria-pressed="${f.mode === "passthrough" ? "true" : "false"}" onclick="${(h) => setField(h, "mode", "passthrough")}">Passthrough</button>
        </div>
      </div>
      ${f.mode === "agent"
        ? html`<div class="glass-input-group">
            <label class="glass-label" for="f-path">Voice-Provider</label>
            <select class="glass-select" id="f-path" onchange="${(h, e) => selectVoiceProvider(h, e.target.value)}">
              ${opt("deepgram", "Deepgram Voice Agent", f.voiceProvider)}
              ${opt("native", "Native (STT→LLM→TTS-Kaskade, Flux + Aura)", f.voiceProvider)}
              ${opt("duplex", "Duplex — experimentell (Native + Gesprächsführung)", f.voiceProvider)}
            </select>
          </div>`
        : html`<div class="glass-input-group">
            <label class="glass-label" for="f-pass">Zielrufnummer (Passthrough)</label>
            <input class="glass-input" id="f-pass" type="tel" placeholder="z. B. 101 oder +49 …" value="${f.passthroughTarget}" oninput="${onField("passthroughTarget")}" />
          </div>`}
      <div class="vo-span">${flag(f, "enabled", "Aktiv – der Agent nimmt Anrufe an")}</div>
    </div>
  `;
}

function greetBlock(host, f) {
  const flux = isFluxModel(f.listenModel);
  const eotLabel = f.eotThreshold !== "" && num(f.eotThreshold) !== undefined ? fmtDec(num(f.eotThreshold), 2) : "Standard";
  return html`
    <div class="vo-fields">
      <div class="glass-input-group vo-span">
        <label class="glass-label" for="f-greet">${f.greetingPrompt.trim() ? "Begrüßung (Rückfall)" : "Begrüßung"}</label>
        <textarea class="glass-textarea" id="f-greet" rows="3" aria-describedby="h-greet" value="${f.greeting}" oninput="${onField("greeting")}"></textarea>
        ${f.greetingPrompt.trim() &&
        html`<span class="glass-hint" id="h-greet">Wird nur gesprochen, wenn die Erzeugung nach dem Begrüßungs-Prompt scheitert oder zu lange braucht.</span>`}
      </div>
      <div class="glass-input-group vo-span">
        <label class="glass-label" for="f-gprompt">Begrüßungs-Prompt (optional)</label>
        <textarea
          class="glass-textarea"
          id="f-gprompt"
          rows="2"
          placeholder="z. B. Begrüße mit der Tageszeit und nenne den Namen der Praxis."
          aria-describedby="h-gprompt"
          value="${f.greetingPrompt}"
          oninput="${onField("greetingPrompt")}"
        ></textarea>
        <span class="glass-hint" id="h-gprompt">Ist er gesetzt, formuliert das Modell die Begrüßung bei jedem Anruf nach dieser Vorgabe – in der Sprache des Anrufers, noch während es klingelt.</span>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="f-annlang">Sprache der Ansagen</label>
        <select class="glass-select" id="f-annlang" aria-describedby="h-annlang" onchange="${(h, e) => setField(h, "contentLanguage", e.target.value)}">
          ${opt("", "Automatisch erkennen", f.contentLanguage)}
          ${CONTENT_LANGUAGES.map((l) => opt(l.code, `${l.label} (${l.code})`, f.contentLanguage))}
        </select>
        <span class="glass-hint" id="h-annlang">In welcher Sprache Begrüßung und Ansagen geschrieben sind – die Ausgangssprache jeder Übersetzung. „Automatisch“ ermittelt sie beim Speichern.</span>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="f-lang">Sprache</label>
        <input class="glass-input" id="f-lang" type="text" aria-describedby="h-lang" value="${f.language}" oninput="${onField("language")}" />
        <span class="glass-hint" id="h-lang">z. B. de, en, multi</span>
      </div>
    </div>
    <h3 class="vo-sub">Spracherkennung</h3>
    <div class="vo-fields">
      <div class="glass-input-group">
        <label class="glass-label" for="f-stt">STT-Modell (listen.model)</label>
        <select class="glass-select" id="f-stt" onchange="${(h, e) => setField(h, "listenModel", e.target.value)}">
          ${opt("nova-3", "nova-3", f.listenModel)}
          ${opt("flux-general-multi", "flux-general-multi (mehrsprachig, Turn-Detection)", f.listenModel)}
          ${opt("flux-general-en", "flux-general-en (Englisch, Turn-Detection)", f.listenModel)}
        </select>
      </div>
      ${flux &&
      html`<div class="glass-input-group">
          <label class="glass-label" for="f-eotms">End-of-Turn-Timeout (eot_timeout_ms)</label>
          <input class="glass-input" id="f-eotms" type="number" min="500" step="100" placeholder="z. B. 3000" aria-describedby="h-eotms" value="${f.eotTimeoutMs}" oninput="${onField("eotTimeoutMs")}" />
          <span class="glass-hint" id="h-eotms">Millisekunden; leer = Deepgram-Default</span>
        </div>
        <div class="glass-range-group vo-span">
          <div class="glass-range-header">
            <label class="glass-label" for="f-eot">End-of-Turn-Schwelle (eot_threshold)</label>
            <span class="glass-range-value">${eotLabel}</span>
          </div>
          <input class="glass-range" id="f-eot" type="range" min="0.5" max="0.9" step="0.05" value="${f.eotThreshold || "0.7"}" oninput="${onField("eotThreshold")}" />
        </div>`}
      ${!flux && html`<p class="glass-hint vo-span">End-of-Turn-Schwelle und -Timeout gibt es nur bei den Flux-Modellen.</p>`}
    </div>
  `;
}

function promptBlock(host, f) {
  return html`
    <div class="glass-input-group glass-input-group--label-end">
      <label class="glass-label" for="f-prompt">System-Prompt</label>
      <span class="glass-input-group__label-end glass-input-group__counter" id="c-prompt">${fmtInt(f.prompt.length)} Zeichen</span>
      <textarea class="glass-textarea vo-tall" id="f-prompt" aria-describedby="c-prompt h-prompt" value="${f.prompt}" oninput="${onField("prompt")}"></textarea>
      <span class="glass-hint" id="h-prompt">Tool-Namen wie termin_buchen dürfen vorkommen; die Beschreibung der Tools liefert ihre Definition.</span>
    </div>
  `;
}

function voiceBlock(host, f, v) {
  const { provider, rawModel, activeModel, activeVoice, modelVoices, voiceShort } = v;
  let pathProviders = providersForPath(host.ttsProviders, f.voiceProvider);
  // Ein gespeicherter Provider außerhalb des Pfads bleibt sichtbar, statt still zu wechseln.
  if (provider && !pathProviders.includes(provider)) pathProviders = [...pathProviders, provider];
  const res = provider && RESIDENCY[provider.residency];
  const modelSel = provider && provider.models.some((m) => m.id === activeModel) ? activeModel : "";
  const voiceSel = modelVoices.some((x) => x.id === activeVoice) ? activeVoice : "";
  const speedLabel = f.speakSpeed !== "" && num(f.speakSpeed) !== undefined ? fmtDec(num(f.speakSpeed), 2) : "Standard";
  const greeting = f.greeting.trim() || "Guten Tag! Wie kann ich Ihnen helfen?";
  const sample = `Hörprobe mit ${voiceShort || v.short}: „${greeting.slice(0, 48)}${greeting.length > 48 ? " …" : ""}“`;
  const notes = provider ? [provider.residencyNote, provider.costNote].filter(Boolean).join(" ") : "";
  return html`
    <div class="vo-fields">
      <div class="glass-input-group vo-span">
        <div class="vo-label-row">
          <label class="glass-label" for="f-tts">TTS-Provider (speak.provider)</label>
          ${res && html`<span class="glass-badge ${res[1]}">${res[0]}</span>`}
        </div>
        <select class="glass-select" id="f-tts" onchange="${(h, e) => selectProvider(h, e.target.value)}">
          ${pathProviders.map((p) => opt(p.id, p.label, f.speakProvider))}
        </select>
        ${notes && html`<span class="glass-hint">${notes}</span>`}
        ${provider &&
        !provider.configured &&
        html`<span class="glass-hint glass-hint--error">${provider.envKey} ist auf dem Server nicht gesetzt – Anrufe fallen mit Warnung auf die Deepgram-Stimme zurück.</span>`}
        ${f.voiceProvider === "deepgram" &&
        html`<span class="glass-hint">Der Deepgram-Voice-Agent reicht nur eigene Stimmen und ElevenLabs durch. Für Voxtral und die übrigen Engines den Voice-Provider auf „Native“ stellen.</span>`}
      </div>
      ${provider &&
      html`<div class="glass-input-group">
        <label class="glass-label" for="f-model">Modell (speak.model)</label>
        <select class="glass-select" id="f-model" onchange="${(h, e) => setByProvider(h, "modelBy", e.target.value)}">
          ${provider.modelFreeText && opt("", "— eigenes Modell —", modelSel)}
          ${provider.models.map((m) => opt(m.id, m.label, modelSel))}
        </select>
      </div>`}
      ${provider && modelVoices.length
        ? html`<div class="glass-input-group">
            <label class="glass-label" for="f-voice">Stimme (speak.voice)</label>
            <select class="glass-select" id="f-voice" onchange="${(h, e) => setByProvider(h, "voiceBy", e.target.value)}">
              ${(provider.voiceFreeText || !voiceSel) && opt("", provider.voiceFreeText ? "— eigene Stimm-ID —" : "Standardstimme", voiceSel)}
              ${modelVoices.map((x) => opt(x.id, x.label, voiceSel))}
            </select>
          </div>`
        : ""}
      ${provider && !modelVoices.length && !provider.voiceFreeText
        ? html`<div class="glass-input-group">
            <label class="glass-label" for="f-voice">Stimme (speak.voice)</label>
            <select class="glass-select" id="f-voice" disabled><option>Im Modell enthalten</option></select>
          </div>`
        : ""}
      ${provider &&
      provider.modelFreeText &&
      html`<div class="glass-input-group">
        <label class="glass-label" for="f-model-free">Eigene Modell-ID (optional)</label>
        <input class="glass-input" id="f-model-free" type="text" placeholder="${provider.defaultModel}" aria-describedby="h-model-free" value="${rawModel}" oninput="${(h, e) => setByProvider(h, "modelBy", e.target.value)}" />
        <span class="glass-hint" id="h-model-free">Überschreibt die Auswahl – der Katalog listet nur eine Auswahl.</span>
      </div>`}
      ${provider &&
      provider.voiceFreeText &&
      html`<div class="glass-input-group">
        <label class="glass-label" for="f-voice-free">${modelVoices.length ? "Eigene/geklonte Stimm-ID" : "Stimm-ID (speak.voice)"}</label>
        <input
          class="glass-input"
          id="f-voice-free"
          type="text"
          placeholder="${f.speakProvider === "eleven_labs" ? "z. B. 21m00Tcm4TlvDq8ikWAM" : "ID einer eigenen oder geklonten Stimme"}"
          aria-describedby="h-voice-free"
          value="${activeVoice}"
          oninput="${(h, e) => setByProvider(h, "voiceBy", e.target.value)}"
        />
        <span class="glass-hint" id="h-voice-free">Der API-Key kommt aus der Server-Umgebung – nie aus der Datenbank.</span>
      </div>`}
      ${knobActive(provider, "speed") &&
      html`<div class="glass-range-group vo-span">
        <div class="glass-range-header">
          <label class="glass-label" for="f-speed">Sprechtempo (0,7–1,2)</label>
          <span class="glass-range-value">${speedLabel}</span>
        </div>
        <input class="glass-range" id="f-speed" type="range" min="0.7" max="1.2" step="0.05" value="${f.speakSpeed || "1"}" oninput="${onField("speakSpeed")}" />
      </div>`}
      ${knobActive(provider, "stability") &&
      html`<div class="vo-span vo-row">
        <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => openModal(h, "voice")}">Erweiterte Stimm-Einstellungen …</button>
        <span class="vo-note">${voiceSettingsSummary(f)}</span>
      </div>`}
      <div class="vo-span vo-row">
        <button
          class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto"
          type="button"
          disabled="${host.preview === "loading"}"
          onclick="${playPreview}"
        >
          ${icon(host.preview === "playing" ? ICON.pause : ICON.play)}${host.preview === "loading" ? "Lädt …" : host.preview === "playing" ? "Stopp" : "Hörprobe"}
        </button>
        <span class="vo-note">${sample}</span>
      </div>
    </div>
    <h3 class="vo-sub">Hintergrundatmosphäre</h3>
    <div class="vo-stack">
      ${flag(f, "ambienceEnabled", "Hintergrundatmosphäre (Ambience)")}
      ${f.ambienceEnabled &&
      html`<div class="vo-fields">
        <div class="glass-input-group">
          <label class="glass-label" for="f-amb">Preset</label>
          <select class="glass-select" id="f-amb" onchange="${(h, e) => setField(h, "ambiencePreset", e.target.value)}">
            ${(host.ambiencePresets || FALLBACK_AMBIENCE).map((p) => opt(p.id, p.label, f.ambiencePreset))}
          </select>
        </div>
        <div class="glass-range-group">
          <div class="glass-range-header">
            <label class="glass-label" for="f-ambvol">Lautstärke (%)</label>
            <span class="glass-range-value">${f.ambienceVolume} %</span>
          </div>
          <input class="glass-range" id="f-ambvol" type="range" min="0" max="100" step="5" value="${f.ambienceVolume}" oninput="${onField("ambienceVolume")}" />
        </div>
        <p class="glass-hint vo-span">Leise Dauerschleife, die der Anrufer das ganze Gespräch über hört. Landet mit in der Aufnahme; pausiert bei der Übergabe an einen Menschen.</p>
      </div>`}
    </div>
  `;
}

function annBlock(host, f) {
  const seg = host.annSeg;
  const segBtn = (key, label) =>
    html`<button class="glass-segmented__item" type="button" aria-pressed="${seg === key ? "true" : "false"}" onclick="${(h) => {
      h.annSeg = key;
    }}">${label}</button>`;
  const t = host.translations;
  const langs = (t && t.languages) || [];
  return html`
    <div class="vo-stack">
      <div class="glass-segmented glass-segmented--full" role="group" aria-label="Art der Ansage">
        ${segBtn("filler", "Wartezeit")}${segBtn("idle", "Stille")}${segBtn("xfer", "Weiterleitung")}
      </div>
      ${seg === "filler" &&
      html`<div class="vo-fields">
        <div class="vo-span">${flag(f, "fillersEnabled", "Filler-Ansagen bei Tool-Wartezeiten (nur native)")}</div>
        <div class="glass-input-group">
          <label class="glass-label" for="f-fdelay">Verzögerung bis zur Ansage (ms)</label>
          <input class="glass-input" id="f-fdelay" type="number" min="0" step="100" value="${f.fillersDelayMs}" oninput="${onField("fillersDelayMs")}" />
        </div>
        <div class="glass-input-group vo-span">
          <label class="glass-label" for="f-fillers">Filler-Ansagen (eine pro Zeile)</label>
          <textarea class="glass-textarea" id="f-fillers" rows="3" placeholder="Einen Moment bitte." aria-describedby="h-fillers" value="${f.fillersPhrases}" oninput="${onField("fillersPhrases")}"></textarea>
          <span class="glass-hint" id="h-fillers">Kurze Ansage, wenn ein langsames Tool sonst zu Stille führt – rotierend aus dem Pool. Nur in der Standardsprache pflegen; die Übersetzung passiert zur Laufzeit.</span>
        </div>
      </div>`}
      ${seg === "idle" &&
      html`<div class="vo-fields">
        <div class="vo-span">${flag(f, "idleEnabled", "Nachfassen, wenn der Anrufer schweigt")}</div>
        <div class="glass-input-group">
          <label class="glass-label" for="f-silms">Stille bis zur ersten Ansage (ms)</label>
          <input class="glass-input" id="f-silms" type="number" min="3000" max="60000" step="500" aria-describedby="h-silms" value="${f.idleTimeoutMs}" oninput="${onField("idleTimeoutMs")}" />
          <span class="glass-hint" id="h-silms">3000–60000; spätere Stufen warten automatisch länger</span>
        </div>
        <div class="glass-input-group">
          <label class="glass-label" for="f-silcount">Ansagen pro Stille-Phase</label>
          <input class="glass-input" id="f-silcount" type="number" min="1" max="5" aria-describedby="h-silcount" value="${f.idleMaxPrompts}" oninput="${onField("idleMaxPrompts")}" />
          <span class="glass-hint" id="h-silcount">1–5; spricht der Anrufer, beginnt die Leiter von vorn</span>
        </div>
        <div class="glass-input-group vo-span">
          <label class="glass-label" for="f-sils">Stille-Ansagen (eine pro Zeile = Eskalationsstufe)</label>
          <textarea class="glass-textarea" id="f-sils" rows="3" placeholder="Sind Sie noch da?" aria-describedby="h-sils" value="${f.idlePhrases}" oninput="${onField("idlePhrases")}"></textarea>
          <span class="glass-hint" id="h-sils">Zeile 1 ist die erste, sanfte Nachfrage, Zeile 2 die nächste Stufe. Schweigt während einer Tool-Wartezeit oder Weiterleitung; die Übersetzung passiert zur Laufzeit.</span>
        </div>
        <div class="vo-span">${flag(f, "idleHangupAfter", "Nach der letzten Ansage auflegen")}</div>
        <div class="glass-input-group vo-span">
          <label class="glass-label" for="f-bye">Abschiedsansage vor dem Auflegen</label>
          <input class="glass-input" id="f-bye" type="text" placeholder="Ich melde mich dann ab. Rufen Sie gern noch einmal an." aria-describedby="h-bye" value="${f.idleHangupAnnouncement}" oninput="${onField("idleHangupAnnouncement")}" />
          <span class="glass-hint" id="h-bye">Leer = Standardtext; wird zu Ende gesprochen, bevor die Leitung fällt. Beendet liegengelassene Anrufe statt sie offen zu halten.</span>
        </div>
      </div>`}
      ${seg === "xfer" &&
      html`<div class="glass-input-group">
        <label class="glass-label" for="f-xfail">Ansage bei fehlgeschlagener Weiterleitung</label>
        <textarea
          class="glass-textarea"
          id="f-xfail"
          rows="2"
          placeholder="Ich konnte leider niemanden erreichen. Wir machen zusammen weiter."
          aria-describedby="h-xfail"
          value="${f.transferFailedAnnouncement}"
          oninput="${onField("transferFailedAnnouncement")}"
        ></textarea>
        <span class="glass-hint" id="h-xfail">Leer lassen für den Standardtext. Bei mehrsprachigen Agenten (STT „multi“) automatisch in die Sprache des Anrufers übersetzt.</span>
      </div>`}
    </div>
    <h3 class="vo-sub">Übersetzungen</h3>
    <div class="vo-row">
      ${!host.agentId
        ? html`<span class="vo-note">Verfügbar, sobald der Agent gespeichert ist.</span>`
        : !t
          ? html`<span class="vo-note">${host.translationsError ? "Nicht geladen" : "Lädt …"}</span>`
          : !langs.length
            ? html`<span class="vo-note">Noch keine – sie entstehen beim ersten fremdsprachigen Anruf oder vorab per „Sprache anlegen“.</span>`
            : langs.map((l) =>
                staleOf(l)
                  ? html`<span class="glass-badge glass-badge--warning">${l.lang.toUpperCase()} · ${staleOf(l)} offen</span>`
                  : html`<span class="glass-badge glass-badge--success">${l.lang.toUpperCase()} aktuell</span>`,
              )}
      <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" disabled="${!host.agentId}" onclick="${openTranslations}">Übersetzte Ansagen ansehen …</button>
    </div>
  `;
}

function toolsBlock(host, f) {
  return html`
    <div class="vo-stack">
      ${(host.builtins || FALLBACK_BUILTINS).map((b) =>
        toggle(toolLabel(b), f.tools.indexOf(b.name) !== -1, (h, e) => toggleBuiltinTool(h, b.name, e.target.checked)),
      )}
      ${flag(f, "useTransferCallerId", "Anrufer-Nr. bei externem Transfer (CLIP no screening)")}
    </div>
    ${f.tools.indexOf("transfer_call") !== -1 && transferTargetsBlock(f)}
    <h3 class="vo-sub">Eigene HTTP-Tools</h3>
    <div class="glass-list">
      ${f.customTools.map(
        (t, i) => html`<button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => openToolEditor(h, i)}">
          <span class="glass-list__leading">${icon(ICON.link)}</span>
          <span class="glass-list__content">
            <span class="glass-list__title">${t.name}${t.enabled === false ? " (inaktiv)" : ""}</span>
            <span class="glass-list__subtitle">${(t.endpoint && t.endpoint.method) || "POST"} ${(t.endpoint && t.endpoint.url) || ""}</span>
          </span>
        </button>`,
      )}
      ${!f.customTools.length &&
      html`<div class="glass-list__item"><span class="glass-list__content"><span class="glass-list__subtitle">Noch keine eigenen Tools.</span></span></div>`}
    </div>
    <div class="vo-row vo-row--after">
      <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => openToolEditor(h, -1)}">${icon(ICON.plus)}Tool</button>
    </div>
    <h3 class="vo-sub">MCP-Server (Tool-Quellen)</h3>
    <div class="glass-list">
      ${f.mcpServers.map(
        (s, i) => html`<button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => openMcpEditor(h, i)}">
          <span class="glass-list__leading">${icon(ICON.server)}</span>
          <span class="glass-list__content">
            <span class="glass-list__title">${s.name}${s.enabled === false ? " (inaktiv)" : ""}</span>
            <span class="glass-list__subtitle">${s.url || ""}${s.toolFilter && s.toolFilter.length ? ` · Filter: ${s.toolFilter.join(", ")}` : ""}${s.callContext === "ids" || s.callContext === "full" ? ` · Anrufkontext: ${MCP_CONTEXT_LABELS[s.callContext]}` : ""}</span>
          </span>
        </button>`,
      )}
      ${!f.mcpServers.length &&
      html`<div class="glass-list__item"><span class="glass-list__content"><span class="glass-list__subtitle">Kein MCP-Server verbunden.</span></span></div>`}
    </div>
    <div class="vo-row vo-row--after">
      <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => openMcpEditor(h, -1)}">${icon(ICON.plus)}Server</button>
    </div>
  `;
}

/**
 * Erlaubte Weiterleitungsziele (0.19.7). Ohne Haken wählt transfer_call wie bisher jedes Ziel,
 * das das Modell nennt. Mit Haken nur Ziele aus der Liste — auch dann, wenn sie leer ist.
 */
function transferTargetsBlock(f) {
  return html`
    <h3 class="vo-sub">Weiterleitungsziele</h3>
    <div class="vo-stack">
      ${flag(f, "transferRestrict", "Nur an hinterlegte Ziele weiterleiten")}
      ${f.transferRestrict &&
      html`<div class="vo-stack vo-stack--tight">
        ${f.transferTargets.map(
          (row, i) => html`<div class="vo-hdr-row vo-target">
            <input class="glass-input" type="text" maxlength="80" placeholder="Bezeichnung, z. B. Vertrieb" aria-label="${`Ziel ${i + 1}: Bezeichnung`}" value="${row.label}" oninput="${(h, e) => setTransferRow(h, i, "label", e.target.value)}" />
            <input class="glass-input" type="tel" placeholder="Nummer oder Durchwahl" aria-label="${`Ziel ${i + 1}: Nummer`}" value="${row.number}" oninput="${(h, e) => setTransferRow(h, i, "number", e.target.value)}" />
            <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--icon" type="button" aria-label="${`Ziel ${i + 1} entfernen`}" onclick="${(h) => removeTransferRow(h, i)}">${icon(ICON.close)}</button>
            <input class="glass-input vo-target__when" type="text" maxlength="200" placeholder="Anlass (optional): verbinden, wenn …" aria-label="${`Ziel ${i + 1}: Anlass, verbinden nur, wenn`}" aria-describedby="h-target-when" value="${row.when}" oninput="${(h, e) => setTransferRow(h, i, "when", e.target.value)}" />
          </div>`,
        )}
        ${!f.transferTargets.length &&
        html`<p class="glass-hint glass-hint--error">Kein Ziel hinterlegt: Der Agent leitet an niemanden weiter.</p>`}
        <div class="vo-row">
          <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${addTransferRow}">${icon(ICON.plus)}Ziel</button>
        </div>
        <p class="glass-hint">Das Modell sieht die Bezeichnungen und kann nur diese Ziele wählen. Die Schreibweise der Nummer ist egal: 0171 … und +49 171 … sind dasselbe Ziel.</p>
        ${f.transferTargets.length > 0 &&
        html`<p class="glass-hint" id="h-target-when">Mit Anlass, z. B. „jemand gerade auf dem Weg zu uns ist“, verbindet der Agent nur, wenn er zutrifft. Der Wunsch nach einem Menschen genügt dann nicht, außer er steht selbst im Anlass. Sobald ein Ziel einen Anlass hat, entfallen die üblichen Gründe (Wunsch, Ärger, kein Weiterkommen) für alle Ziele. Für Ziele ohne Anlass zählt dann der System-Prompt.</p>`}
      </div>`}
    </div>
  `;
}

function widgetBlock(host, f) {
  const key = f._widget && f._widget.key;
  const exten = (f._widget && f._widget.exten) || "";
  return html`
    <div class="vo-stack">
      ${flag(f, "widgetEnabled", "Web-Widget (einbettbares Browser-Softphone)")}
      ${f.widgetEnabled &&
      html`<div class="vo-fields">
        <div class="glass-input-group">
          <label class="glass-label" for="f-webext">Interne Web-Durchwahl</label>
          <input class="glass-input" id="f-webext" type="text" inputmode="numeric" readonly placeholder="Vergibt der Server beim Speichern" aria-describedby="h-webext" value="${exten}" />
          <span class="glass-hint" id="h-webext">Automatisch verwaltet – dorthin routet der Web-Anruf.</span>
        </div>
        <div class="glass-input-group">
          <span class="glass-label">Anzeige</span>
          ${flag(f, "widgetShowTranscript", "Live-Transkript im Widget anzeigen")}
        </div>
        ${chipField(host, {
          id: "f-org",
          label: "Erlaubte Websites",
          values: f.widgetOrigins,
          tone: "vo-tone-teal",
          draftKey: "orgDraft",
          add: addOrigins,
          remove: removeOrigin,
          placeholder: "https://kunde.de + Enter",
          type: "url",
          hint: "Eine Origin je Chip; nur diese Seiten dürfen das Widget laden (die eigene Domain ist immer erlaubt). https://*.kunde.de deckt Unterdomänen ab, nicht die Domain selbst.",
        })}
        ${key
          ? html`<figure class="glass-code glass-code--inline vo-span">
                <figcaption class="glass-code__caption">Widget-Key (server-verwaltet)</figcaption>
                <button class="glass-code__copy" type="button" aria-label="Kopieren: Widget-Key" onclick="${() => copyText(key, "Widget-Key kopiert")}">${icon(ICON.copy)}</button>
                <pre class="glass-code__pre">${key}</pre>
              </figure>
              <figure class="glass-code glass-code--wrap vo-span">
                <figcaption class="glass-code__caption">Embed-Snippet</figcaption>
                <button class="glass-code__copy" type="button" aria-label="Kopieren: Embed-Snippet" onclick="${() => copyText(widgetSnippet(key), "Embed-Snippet kopiert")}">${icon(ICON.copy)}</button>
                <pre class="glass-code__pre">${widgetSnippet(key)}</pre>
              </figure>
              <div class="vo-span vo-row">
                <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${() => openDemo(key)}">${icon(ICON.external)}Demo öffnen</button>
                <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" onclick="${rotateWidgetKey}">${icon(ICON.rotate)}Schlüssel rotieren</button>
              </div>`
          : html`<p class="glass-hint vo-span">Der Widget-Key entsteht beim Speichern – danach erscheinen hier Embed-Snippet und Demo.</p>`}
      </div>`}
    </div>
  `;
}

function memBlock(host, f) {
  return html`
    <div class="vo-stack">
      ${flag(f, "callerMemoryLanguage", "Sprache des Anrufers merken")}
      <p class="glass-hint">Gespeichert wird nur ein pseudonymisierter Hash der Rufnummer mit der zuletzt gesprochenen Sprache; der Eintrag läuft ab. Beim nächsten Anruf beginnt der Agent direkt in dieser Sprache.</p>
      ${flag(f, "summaryEnabled", "Post-Call-Summary")}
      ${flag(f, "recordingEnabled", "Gespräch aufzeichnen")}
      <p class="glass-hint">
        ${f.recordingEnabled
          ? "Zusammenfassung und Aufnahme erscheinen im Anrufdetail."
          : "Ohne Aufnahme entsteht kein Mitschnitt. Im Passthrough-Modus entfällt damit auch das Transkript – es wird dort aus der Aufnahme erzeugt."}
      </p>
    </div>
  `;
}

const BLOCK_VIEWS = {
  ident: identBlock,
  greet: greetBlock,
  prompt: promptBlock,
  voice: voiceBlock,
  ann: annBlock,
  tools: toolsBlock,
  widget: widgetBlock,
  mem: memBlock,
};

/** Zusatz zur Kurzfassung des Tools-Blocks, wenn die Weiterleitung beschränkt ist (0.19.7). */
function transferSummary(f) {
  if (!f.transferRestrict || f.tools.indexOf("transfer_call") === -1) return "";
  const n = f.transferTargets.filter((row) => row.number.trim()).length;
  return n ? ` · ${n} ${n === 1 ? "Weiterleitungsziel" : "Weiterleitungsziele"}` : " · Weiterleitung gesperrt";
}

/** Kurzfassung je Block (Navigation und Akkordeon). */
function summaries(host, f, v) {
  const web = webExten(f);
  const numbers = [...f.targetNumbers.filter((n) => n !== web), ...(web ? [`Web ${web}`] : [])].join(" · ") || "Keine Nummer";
  const origins = f.widgetOrigins.length;
  return {
    ident: f.mode === "passthrough" ? `Passthrough · ${numbers}` : numbers,
    greet: `Sprache ${f.language || "–"} · Ansagen ${f.contentLanguage ? langLabel(f.contentLanguage) : "automatisch"}`,
    prompt: `${fmtInt(f.prompt.length)} Zeichen`,
    voice: v.voiceShort ? `${v.short} · ${v.voiceShort}` : v.short,
    ann: `${f.fillersEnabled ? "Wartezeit an" : "Wartezeit aus"} · ${
      f.idleEnabled ? `Stille nach ${Math.round((num(f.idleTimeoutMs) || 0) / 1000)} s` : "Stille aus"
    }`,
    tools: `${f.tools.length} eingebaut · ${f.customTools.length} HTTP · ${f.mcpServers.length} MCP${transferSummary(f)}`,
    widget: f.widgetEnabled ? `Aktiv · ${origins} ${origins === 1 ? "Website" : "Websites"}` : "Aus",
    mem: `${f.callerMemoryLanguage ? "Sprache merken" : "Sprache nicht merken"} · ${f.recordingEnabled ? "Aufnahme an" : "Aufnahme aus"}`,
  };
}

function block(host, def, sum, f, v) {
  const [key, , , lead, title, aria] = def;
  const desk = host.layout.desk;
  const open = desk ? host.block === key : !!host.openMap[key];
  const cls = desk ? (open ? "is-open" : "vo-blk--off") : open ? "is-open" : "";
  return html`
    <section class="glass-accordion__item vo-blk ${cls}" aria-label="${aria}">
      ${!desk &&
      html`<h2 class="vo-acc-h">
        <button class="glass-accordion__trigger" type="button" aria-expanded="${open ? "true" : "false"}" onclick="${(h) => toggleBlock(h, key)}">
          <span>${title}</span>
          <span class="glass-accordion__summary">${sum}</span>
          <span class="glass-accordion__trigger-icon">${icon(ICON.chevronDown)}</span>
        </button>
      </h2>`}
      ${open &&
      html`<div class="glass-accordion__content"><div class="glass-accordion__body">
        ${desk && html`<header class="vo-blk__head"><h2 class="vo-blk__title">${title}</h2><p class="vo-blk__lead">${lead}</p></header>`}
        ${BLOCK_VIEWS[key](host, f, v)}
      </div></div>`}
    </section>
  `.key(key);
}

function secnav(host, sums) {
  return html`
    <nav class="vo-secnav" aria-label="Blöcke des Agenten">
      <div class="glass-list glass-list--bare">
        ${BLOCKS.map(([key, title, ic]) => {
          const cur = host.block === key;
          return html`<button
            class="glass-list__item glass-list__item--interactive ${cur ? "is-selected" : ""}"
            type="button"
            aria-current="${cur ? "true" : null}"
            onclick="${(h) => showBlock(h, key)}"
          >
            <span class="glass-list__leading">${icon(ic)}</span>
            <span class="glass-list__content">
              <span class="glass-list__title">${title}</span>
              <span class="glass-list__subtitle">${sums[key]}</span>
            </span>
          </button>`.key(key);
        })}
      </div>
    </nav>
  `;
}

// ---- Kopf, Agentenleiste, Überblick ---------------------------------------------------

function railNav(host) {
  return html`
    <nav class="glass-split__nav" aria-label="Agents">
      <div class="glass-split__list">
        <div class="glass-list glass-list--bare">
          ${(host.agents || []).map((a) => {
            const cur = a._id === host.agentId;
            return html`<button
              class="glass-list__item glass-list__item--interactive ${cur ? "is-selected" : ""}"
              type="button"
              aria-current="${cur ? "true" : null}"
              onclick="${(h) => pickAgent(h, a._id)}"
            >
              <span class="glass-list__leading"><span class="vo-agicon">${icon(a.mode === "passthrough" ? ICON.pass : ICON.agent)}</span></span>
              <span class="glass-list__content">
                <span class="glass-list__title">${a.name || "Ohne Namen"}</span>
                <span class="glass-list__subtitle">${railSubtitle(a, host.ttsProviders)}</span>
              </span>
            </button>`.key(a._id);
          })}
        </div>
      </div>
      <div class="glass-split__foot">
        <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => leave(h, () => navigate(h, "agents"))}">Alle Agents als Karten</button>
      </div>
    </nav>
  `;
}

function railPane(host) {
  return html`
    <div class="glass-split__pane glass-split__rail">
      <div class="glass-split__head">
        <span class="vo-grow vo-panel__t">Agents</span>
        <span class="glass-badge">${(host.agents || []).length}</span>
        <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--icon" type="button" aria-label="Neuer Agent" onclick="${(h) => leave(h, () => navigate(h, "agent-new"))}">${icon(ICON.plus)}</button>
      </div>
      ${railNav(host)}
    </div>
  `;
}

function railButton(host) {
  return html`
    <div class="glass-popover-anchor">
      <button class="glass-split__railbutton" type="button" aria-haspopup="true" aria-expanded="${host.railPop ? "true" : "false"}" aria-label="Agent wechseln" onclick="${toggleRailPop}">
        ${icon(ICON.list, "glass-split__railbutton-icon")}
        <span class="glass-split__railbutton-label">Agents</span>
        ${icon(ICON.chevronDown, "glass-split__railbutton-chevron")}
      </button>
      ${host.railPop && html`<div class="glass-popover is-open vo-pop vo-railpop">${railNav(host)}</div>`}
    </div>
  `;
}

function menu(host) {
  const open = host.menuOpen;
  const item = (ic, label, onclick, trailing = "") =>
    html`<button class="glass-menu__item" type="button" role="menuitem" onclick="${onclick}">
      <span class="glass-menu__icon">${icon(ic)}</span>
      <span class="glass-menu__label">${label}</span>
      ${trailing && html`<span class="glass-menu__trailing">${trailing}</span>`}
    </button>`;
  return html`
    <div class="vo-menu-anchor">
      <button
        class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--icon"
        type="button"
        data-menu-btn
        aria-haspopup="menu"
        aria-expanded="${open ? "true" : "false"}"
        aria-label="Weitere Aktionen"
        onclick="${toggleMenu}"
      >${icon(ICON.more)}</button>
      ${open &&
      html`<div class="glass-menu vo-menu" role="menu" aria-label="Weitere Aktionen" onkeydown="${(h, e) => menuKeys(e)}">
        ${item(ICON.copy, "Klonen", cloneAgent)}
        ${item(ICON.globe, "Übersetzte Ansagen", openTranslations, translationTrailing(host.translations))}
        ${item(ICON.mic, "Testanruf im Browser", testCall)}
        <hr class="glass-menu__separator" />
        <button class="glass-menu__item glass-menu__item--danger" type="button" role="menuitem" onclick="${deleteAgent}">
          <span class="glass-menu__icon">${icon(ICON.trash)}</span>
          <span class="glass-menu__label">Löschen …</span>
        </button>
      </div>`}
    </div>
  `;
}

/** Was das Formular neben den Feldern vom Agenten braucht; nicht Teil des Formulars. */
function metaOf(agent) {
  return { externalRef: agent.externalRef || "", managedBy: agent.managedBy || "", updatedAt: agent.updatedAt };
}

/**
 * Hinweis für einen Agenten, den ein anderes System verwaltet (0.20.4). Kein Schreibschutz,
 * damit im Notfall hier eingegriffen werden kann — nur der Hinweis, was beim Speichern passiert.
 */
function managedNote(meta) {
  return html`<div class="glass-status glass-status--info glass-status--sm vo-managed" role="note">
    ${icon(ICON.link)}
    <p>Diesen Agenten verwaltet ${meta.managedBy}. Der nächste Abgleich überschreibt Änderungen, die hier gespeichert werden.</p>
  </div>`;
}

function overviewOpen(host) {
  return host.layout.asideColumn ? host.asideOpen : host.ovSheet;
}

function head(host) {
  const { layout, form: f, agentId, meta } = host;
  const name = f ? f.name.trim() || (agentId ? "Ohne Namen" : "Neuer Agent") : agentId ? "Agent" : "Neuer Agent";
  const [modeLabel, modeCls] = modeOf(f ? f.mode : "agent");
  return html`
    <div class="glass-split__head vo-head">
      ${!layout.wide && !layout.phone && railButton(host)}
      <div class="vo-head__titles">
        ${layout.phone &&
        html`<button class="vo-back" type="button" onclick="${(h) => leave(h, () => navigate(h, "agents"))}">${icon(ICON.back)}Agents</button>`}
        <h1 class="vo-h1">${name}</h1>
        ${f &&
        html`<div class="vo-head__meta">
          <span class="glass-badge ${modeCls}">${modeLabel}</span>
          ${!f.enabled && html`<span class="glass-badge">Inaktiv</span>`}
          <span class="glass-badge">${pathLabel(f.mode, f.voiceProvider)}</span>
          ${meta &&
          meta.externalRef &&
          html`<span class="glass-badge" title="${`Kennung des anlegenden Systems: ${meta.externalRef}`}">${meta.externalRef}</span>`}
        </div>`}
      </div>
      <div class="vo-head__actions">
        ${agentId &&
        html`<button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" aria-pressed="${overviewOpen(host) ? "true" : "false"}" onclick="${toggleOverview}">${icon(ICON.sidebar)}Überblick</button>`}
        <button class="glass-btn glass-btn--primary glass-btn--sm glass-btn--auto" type="button" disabled="${!f || host.busy}" onclick="${save}">${host.busy ? "Speichert …" : "Speichern"}</button>
        ${agentId && f && menu(host)}
      </div>
    </div>
  `;
}

function foot(host) {
  const at = host.meta && host.meta.updatedAt;
  const saved = !host.agentId
    ? "Noch nicht gespeichert"
    : at
      ? `Zuletzt gespeichert: ${whenLabel(at).replace(/^(Heute|Gestern)/, (m) => m.toLowerCase())}`
      : "";
  return html`
    <div class="glass-split__foot vo-foot">
      <span>${isDirty(host) ? "Ungespeicherte Änderungen" : saved}</span>
      ${host.agentId && html`<span>Agent-ID ${host.agentId}</span>`}
    </div>
  `;
}

function overview(host, f, v) {
  const { layout } = host;
  const col = layout.asideColumn;
  const outer = col
    ? "glass-split__pane glass-split__aside"
    : layout.phone
      ? "glass-sheet-overlay glass-sheet-overlay--contained vo-float is-active"
      : "glass-sheet-overlay glass-sheet-overlay--end glass-sheet-overlay--modeless glass-sheet-overlay--contained glass-split__sheet is-active";
  const row = host.stats && host.stats.agents ? host.stats.agents[host.agentId] : undefined;
  const daily = dailyOf(host.stats, host.agentId);
  const sum = daily.reduce((x, y) => x + y, 0);
  const pct = row && row.answeredPct != null ? row.answeredPct : null;
  const range = host.stats ? host.stats.range : "letzte 7 Tage";
  const pseudo = { mode: f.mode, speak: { provider: f.speakProvider, model: v.activeModel, voice: v.activeVoice } };
  const recent = host.recent;
  return html`
    <section class="${outer}" role="${col ? "region" : "dialog"}" aria-label="Überblick" onclick="${(h, e) => {
      if (!col && e.target === e.currentTarget) closeOverview(h);
    }}">
      <div class="${col ? "vo-contents" : "glass-sheet"}">
        ${!col && html`<div class="glass-sheet__grip" aria-hidden="true"></div>`}
        <div class="${col ? "glass-split__head glass-sheet__head" : "glass-sheet__head"}">
          <div class="glass-sheet__heading">
            <span class="glass-sheet__eyebrow">Überblick</span>
            <h2 class="glass-sheet__title">${f.name.trim() || "Ohne Namen"}</h2>
          </div>
          <button class="glass-sheet__close" type="button" aria-label="Überblick schließen" onclick="${closeOverview}">${icon(ICON.close)}</button>
        </div>
        <div class="${col ? "glass-split__body" : "glass-sheet__body"}">
          <div class="vo-sheet-body">
            <div class="vo-row">
              <span class="glass-badge">${f.mode === "passthrough" ? `→ ${f.passthroughTarget || "–"}` : voiceLine(pseudo, host.ttsProviders)}</span>
              ${f.language && html`<span class="glass-badge">${langLabel(f.language)}</span>`}
              ${f.widgetEnabled && html`<span class="glass-badge glass-badge--primary">Web-Widget</span>`}
            </div>
            <section>
              <h3 class="vo-h3">Letzte 7 Tage</h3>
              <div class="vo-tile__foot">
                <div class="glass-figure-line">
                  <span class="glass-figure-line__value">${fmtInt(sum)}</span>
                  <span class="glass-figure-line__label">${sum === 1 ? "Anruf" : "Anrufe"}</span>
                </div>
                ${columnsView(daily, `Anrufe pro Tag, ${range}: ${daily.join(", ")}`)}
              </div>
            </section>
            <section class="vo-stack">
              <div class="glass-figure-line glass-figure-line--split">
                <span class="glass-figure-line__value">${pct == null ? "–" : `${pct} %`}</span>
                <span class="glass-figure-line__label">Angenommen</span>
              </div>
              <div class="glass-meter glass-meter--success" role="meter" aria-label="Angenommene Anrufe" aria-valuenow="${pct == null ? 0 : pct}" aria-valuemin="0" aria-valuemax="100">
                <div class="glass-meter__fill" style="${{ width: `${pct == null ? 0 : pct}%` }}"></div>
              </div>
              <div class="glass-figure-line glass-figure-line--split">
                <span class="glass-figure-line__value">${fmtSec2(row && row.firstAvgMs)}</span>
                <span class="glass-figure-line__label">Ø Erste Antwort</span>
              </div>
              <div class="glass-figure-line glass-figure-line--split">
                <span class="glass-figure-line__value">${fmtSec2(row && row.latencyAvgMs)}</span>
                <span class="glass-figure-line__label">Ø Antwortzeit</span>
              </div>
            </section>
            <section>
              <h3 class="vo-h3">Letzte Anrufe</h3>
              <div class="glass-list glass-list--bare">
                ${(recent || []).map((r) => {
                  const [stLabel, stCls] = statusOf(r);
                  return html`<button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => leave(h, () => navigate(h, "request", r._id))}">
                    <span class="glass-list__content">
                      <span class="glass-list__title">${partyLabel(r)}</span>
                      <span class="glass-list__subtitle">${whenLabel(r.startedAt)} · ${fmtCallDuration(r)}</span>
                    </span>
                    <span class="glass-list__trailing"><span class="glass-badge ${stCls}">${stLabel}</span></span>
                  </button>`.key(r._id);
                })}
                ${recent && !recent.length && html`<p class="vo-note">Noch keine Anrufe.</p>`}
                ${!recent && html`<p class="vo-note">Lädt …</p>`}
              </div>
            </section>
          </div>
        </div>
        <div class="${col ? "glass-split__foot" : "glass-sheet__actions"}">
          <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${testCall}">${icon(ICON.mic)}Testanruf im Browser</button>
        </div>
      </div>
    </section>
  `;
}

// ---- Dialoge (Darstellung) ------------------------------------------------------

function modalShell(title, body, actions) {
  return html`
    <dialog
      class="glass-modal-overlay vo-modal"
      aria-labelledby="m-title"
      oncancel="${(h, e) => {
        e.preventDefault();
        closeModal(h);
      }}"
      onpointerdown="${(h, e) => {
        h._downOnBackdrop = e.target === e.currentTarget;
      }}"
      onclick="${(h, e) => {
        if (e.target === e.currentTarget && h._downOnBackdrop) closeModal(h);
      }}"
    >
      <div class="glass-modal">
        <div class="glass-modal__header"><h2 class="glass-modal__title" id="m-title">${title}</h2></div>
        <div class="glass-modal__body vo-modal__body">${body}</div>
        <div class="glass-modal__footer">${actions}</div>
      </div>
    </dialog>
  `;
}

function headerRows(rows, set, remove, add, placeholder) {
  return html`
    <div class="vo-stack vo-stack--tight">
      <span class="glass-label">HTTP-Header – Werte dürfen \${ENV:NAME} enthalten (Secret aus der Server-Umgebung)</span>
      ${rows.map(
        (row, i) => html`<div class="vo-hdr-row">
          <input class="glass-input" type="text" placeholder="authorization" aria-label="${`Header ${i + 1}: Name`}" value="${row.k}" oninput="${(h, e) => set(h, i, "k", e.target.value)}" />
          <input class="glass-input" type="text" placeholder="${placeholder}" aria-label="${`Header ${i + 1}: Wert`}" value="${row.v}" oninput="${(h, e) => set(h, i, "v", e.target.value)}" />
          <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--icon" type="button" aria-label="Header entfernen" onclick="${(h) => remove(h, i)}">${icon(ICON.close)}</button>
        </div>`,
      )}
      <div class="vo-row">
        <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${add}">${icon(ICON.plus)}Header</button>
      </div>
    </div>
  `;
}

function toolModal(host) {
  const d = host.toolDraft;
  const editing = host.toolEditIndex >= 0;
  const setHeader = (h, i, k, value) => setDraft(h, "headers", h.toolDraft.headers.map((r, j) => (j === i ? { ...r, [k]: value } : r)));
  return modalShell(
    editing ? "HTTP-Tool bearbeiten" : "Neues HTTP-Tool",
    html`
      ${host.toolError && html`<div class="glass-hint glass-hint--error" role="alert">${host.toolError}</div>`}
      <div class="glass-hint">Fachliche Funktionen (CRM-Abfrage, Termine …) als externer HTTP-Endpoint – Kontrakt siehe docs/tools.md.</div>
      <div class="glass-input-group">
        <label class="glass-label" for="t-name">Name</label>
        <input class="glass-input" id="t-name" type="text" placeholder="crm_lookup" aria-describedby="h-t-name" value="${d.name}" oninput="${(h, e) => setDraft(h, "name", e.target.value)}" />
        <span class="glass-hint" id="h-t-name">a–z, 0–9, _ – unter diesem Namen ruft das LLM das Tool auf</span>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="t-desc">Beschreibung</label>
        <input class="glass-input" id="t-desc" type="text" aria-describedby="h-t-desc" value="${d.description}" oninput="${(h, e) => setDraft(h, "description", e.target.value)}" />
        <span class="glass-hint" id="h-t-desc">Wann soll das LLM dieses Tool nutzen?</span>
      </div>
      <div class="vo-fields">
        <div class="glass-input-group">
          <label class="glass-label" for="t-method">Methode</label>
          <select class="glass-select" id="t-method" onchange="${(h, e) => setDraft(h, "method", e.target.value)}">
            ${opt("POST", "POST (JSON-Envelope)", d.method)}
            ${opt("GET", "GET (Query-Parameter)", d.method)}
          </select>
        </div>
        <div class="glass-input-group">
          <label class="glass-label" for="t-timeout">Timeout (ms)</label>
          <input class="glass-input" id="t-timeout" type="number" min="500" max="30000" step="100" aria-describedby="h-t-timeout" value="${d.timeoutMs}" oninput="${(h, e) => setDraft(h, "timeoutMs", e.target.value)}" />
          <span class="glass-hint" id="h-t-timeout">500–30000; während des Aufrufs herrscht Stille</span>
        </div>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="t-url">Endpoint-URL</label>
        <input class="glass-input" id="t-url" type="url" placeholder="https://api.example.com/voice-tools/crm-lookup" value="${d.url}" oninput="${(h, e) => setDraft(h, "url", e.target.value)}" />
      </div>
      ${headerRows(
        d.headers,
        setHeader,
        (h, i) => setDraft(h, "headers", h.toolDraft.headers.filter((_, j) => j !== i)),
        (h) => setDraft(h, "headers", [...h.toolDraft.headers, { k: "", v: "" }]),
        "Bearer ${ENV:CRM_API_KEY}",
      )}
      <div class="glass-input-group">
        <label class="glass-label" for="t-params">Parameters (JSON-Schema der Argumente)</label>
        <textarea class="glass-textarea vo-mono" id="t-params" rows="6" spellcheck="false" value="${d.parametersText}" oninput="${(h, e) => setDraft(h, "parametersText", e.target.value)}"></textarea>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="t-filler">Filler-Ansage (optional, nur native)</label>
        <input class="glass-input" id="t-filler" type="text" placeholder="Ich werfe einen Blick in den Kalender …" aria-describedby="h-t-filler" value="${d.fillerPhrase}" oninput="${(h, e) => setDraft(h, "fillerPhrase", e.target.value)}" />
        <span class="glass-hint" id="h-t-filler">Wird gesprochen, wenn dieses Tool länger braucht; zur Laufzeit übersetzt. Leer = allgemeiner Filler-Pool.</span>
      </div>
      ${toggle("Aktiv", d.enabled, (h, e) => setDraft(h, "enabled", e.target.checked))}
    `,
    html`
      ${editing && html`<button class="glass-modal__action glass-modal__action--danger" type="button" onclick="${removeCustomTool}">Entfernen</button>`}
      <button class="glass-modal__action" type="button" onclick="${closeModal}">Abbrechen</button>
      <button class="glass-modal__action glass-modal__action--primary" type="button" onclick="${saveToolDraft}">Übernehmen</button>
    `,
  );
}

function mcpModal(host) {
  const d = host.mcpDraft;
  const editing = host.mcpEditIndex >= 0;
  const setHeader = (h, i, k, value) => setMcpDraft(h, "headers", h.mcpDraft.headers.map((r, j) => (j === i ? { ...r, [k]: value } : r)));
  return modalShell(
    editing ? "MCP-Server bearbeiten" : "Neuer MCP-Server",
    html`
      ${host.mcpError && html`<div class="glass-hint glass-hint--error" role="alert">${host.mcpError}</div>`}
      <div class="glass-hint">Tools eines MCP-Servers erscheinen dem Agenten als server_toolname (Streamable HTTP, statische Auth-Header).</div>
      <div class="glass-input-group">
        <label class="glass-label" for="m-name">Name (Tool-Präfix)</label>
        <input class="glass-input" id="m-name" type="text" placeholder="crm" aria-describedby="h-m-name" value="${d.name}" oninput="${(h, e) => setMcpDraft(h, "name", e.target.value)}" />
        <span class="glass-hint" id="h-m-name">Tools erscheinen als name_toolname (a–z, 0–9, _)</span>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="m-url">Server-URL (Streamable HTTP)</label>
        <input class="glass-input" id="m-url" type="url" placeholder="https://mcp.example.com/mcp" value="${d.url}" oninput="${(h, e) => setMcpDraft(h, "url", e.target.value)}" />
      </div>
      <div class="vo-fields">
        <div class="glass-input-group">
          <label class="glass-label" for="m-filter">Tool-Filter (optional, Komma-getrennt)</label>
          <input class="glass-input" id="m-filter" type="text" placeholder="leer = alle Tools des Servers" aria-describedby="h-m-filter" value="${d.toolFilter}" oninput="${(h, e) => setMcpDraft(h, "toolFilter", e.target.value)}" />
          <span class="glass-hint" id="h-m-filter">Unpräfixierte Tool-Namen, z. B. search_customer, book_slot</span>
        </div>
        <div class="glass-input-group">
          <label class="glass-label" for="m-timeout">Timeout (ms)</label>
          <input class="glass-input" id="m-timeout" type="number" min="500" max="30000" step="100" aria-describedby="h-m-timeout" value="${d.timeoutMs}" oninput="${(h, e) => setMcpDraft(h, "timeoutMs", e.target.value)}" />
          <span class="glass-hint" id="h-m-timeout">500–30000; gilt für Verbindung und Tool-Aufrufe</span>
        </div>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="m-context">Anrufkontext an den Server senden</label>
        <select class="glass-select" id="m-context" aria-describedby="h-m-context" onchange="${(h, e) => setMcpDraft(h, "callContext", e.target.value)}">
          ${opt("none", MCP_CONTEXT_LABELS.none, d.callContext)}
          ${opt("ids", MCP_CONTEXT_LABELS.ids, d.callContext)}
          ${opt("full", MCP_CONTEXT_LABELS.full, d.callContext)}
        </select>
        <span class="glass-hint" id="h-m-context">Kennungen: Gespräch, Agent, Richtung, Kanal. Mit Rufnummern: dazu Anrufer und gewählte Nummer. Eine Testsitzung erfährt der Server immer.</span>
      </div>
      ${headerRows(
        d.headers,
        setHeader,
        (h, i) => setMcpDraft(h, "headers", h.mcpDraft.headers.filter((_, j) => j !== i)),
        (h) => setMcpDraft(h, "headers", [...h.mcpDraft.headers, { k: "", v: "" }]),
        "Bearer ${ENV:MCP_API_KEY}",
      )}
      ${toggle("Aktiv", d.enabled, (h, e) => setMcpDraft(h, "enabled", e.target.checked))}
    `,
    html`
      ${editing && html`<button class="glass-modal__action glass-modal__action--danger" type="button" onclick="${removeMcpServer}">Entfernen</button>`}
      <button class="glass-modal__action" type="button" onclick="${closeModal}">Abbrechen</button>
      <button class="glass-modal__action glass-modal__action--primary" type="button" onclick="${saveMcpDraft}">Übernehmen</button>
    `,
  );
}

function voiceModal(host) {
  const f = host.form;
  return modalShell(
    "ElevenLabs – erweiterte Stimm-Einstellungen",
    html`
      <div class="glass-hint">Leer = Voice-Default aus dem ElevenLabs-Dashboard. Die Werte wirken in der nativen Kaskade; im Deepgram-Agent-Modus gelten immer die Dashboard-Defaults.</div>
      <div class="glass-input-group">
        <label class="glass-label" for="v-stab">Stabilität (0–1)</label>
        <input class="glass-input" id="v-stab" type="text" inputmode="decimal" placeholder="z. B. 0,5" aria-describedby="h-v-stab" value="${f.speakStability}" oninput="${onField("speakStability")}" />
        <span class="glass-hint" id="h-v-stab">Niedrig = lebendiger, hoch = gleichmäßiger</span>
      </div>
      <div class="glass-input-group">
        <label class="glass-label" for="v-sim">Similarity Boost (0–1)</label>
        <input class="glass-input" id="v-sim" type="text" inputmode="decimal" placeholder="z. B. 0,75" aria-describedby="h-v-sim" value="${f.speakSimilarity}" oninput="${onField("speakSimilarity")}" />
        <span class="glass-hint" id="h-v-sim">Wie eng die Synthese am Original der Stimme bleibt</span>
      </div>
    `,
    html`
      <button class="glass-modal__action" type="button" onclick="${(h) => {
        h.form = { ...h.form, speakStability: "", speakSimilarity: "" };
      }}">Zurücksetzen</button>
      <button class="glass-modal__action glass-modal__action--primary" type="button" onclick="${closeModal}">Fertig</button>
    `,
  );
}

function translationsModal(host) {
  const f = host.form;
  const t = host.translations;
  const langs = (t && t.languages) || [];
  const busy = host.translationsBusy;
  const current = langs.find((l) => l.lang === host.translationLang) || langs[0];
  const src = ((t && t.contentLanguage) || f.contentLanguage || "de").toUpperCase();
  const options = addableLanguages(t, f);
  const chosen = options.some((l) => l.code === host.translationNewLang) ? host.translationNewLang : options[0] && options[0].code;
  const addRow =
    t && options.length
      ? html`<div class="vo-tr-add">
          <div class="glass-input-group">
            <label class="glass-label" for="tr-new">Sprache anlegen</label>
            <select class="glass-select" id="tr-new" onchange="${(h, e) => {
              h.translationNewLang = e.target.value;
            }}">
              ${options.map((l) => opt(l.code, `${l.label} (${l.code})`, chosen))}
            </select>
          </div>
          <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" disabled="${busy}" onclick="${(h) => addTranslationLanguage(h, chosen)}">${busy ? "Übersetzt …" : "Anlegen"}</button>
        </div>`
      : "";
  return modalShell(
    "Übersetzte Ansagen",
    html`
      ${host.translationsError && html`<div class="glass-hint glass-hint--error" role="alert">${host.translationsError}</div>`}
      ${host.translationsNotice && html`<div class="vo-tr-notice" role="status">${host.translationsNotice}</div>`}
      ${!t && !host.translationsError && html`<div class="vo-note">Lädt …</div>`}
      ${t &&
      !langs.length &&
      html`<div class="glass-hint">Für diesen Agenten gibt es noch keine Übersetzungen. Sie entstehen automatisch, sobald jemand in einer anderen Sprache angerufen hat – oder hier vorab, damit schon der erste Anruf in dieser Sprache passend begrüßt wird.</div>`}
      ${current &&
      html`<div class="glass-input-group">
        <label class="glass-label" for="tr-lang">Sprache</label>
        <select class="glass-select" id="tr-lang" onchange="${(h, e) => {
          h.translationLang = e.target.value;
        }}">
          ${langs.map((l) => opt(l.lang, `${langLabel(l.lang)} (${l.lang})`, current.lang))}
        </select>
      </div>`}
      ${addRow}
      ${current &&
      (current.entries || []).map(
        (e) => html`<div class="vo-tr-entry">
          <div class="vo-tr-head">
            <strong>${e.label}</strong>
            ${e.stale && html`<span class="glass-badge glass-badge--warning">${e.translation ? "veraltet" : "fehlt"}</span>`}
          </div>
          <div class="vo-tr-line"><span class="vo-tr-lang">${src}</span><span>${e.source}</span></div>
          <div class="vo-tr-line">
            <label class="vo-tr-lang" for="${`tr-${e.key}`}">${current.lang.toUpperCase()}</label>
            <textarea
              class="glass-textarea vo-tr-edit"
              id="${`tr-${e.key}`}"
              rows="2"
              placeholder="– fehlt –"
              value="${e.translation}"
              onchange="${(h, ev) => saveTranslationEntry(h, current.lang, e.key, e.translation, ev.target.value)}"
            ></textarea>
          </div>
          ${e.stale &&
          html`<div class="glass-hint">${e.translation
            ? "Das Original wurde geändert. Bis zur Neuerzeugung spricht der Agent hier die Standardsprache."
            : "Noch nicht übersetzt – bis dahin spricht der Agent hier die Standardsprache."}</div>`}
        </div>`.key(`${current.lang}:${e.key}`),
      )}
    `,
    html`
      <button class="glass-modal__action" type="button" disabled="${busy || !current}" onclick="${regenerateTranslation}">${busy ? "Erzeugt …" : "Neu erzeugen"}</button>
      <button class="glass-modal__action glass-modal__action--primary" type="button" onclick="${closeModal}">Schließen</button>
    `,
  );
}

function modalView(host) {
  if (!host.form) return "";
  switch (host.modal) {
    case "tool":
      return host.toolDraft ? toolModal(host) : "";
    case "mcp":
      return host.mcpDraft ? mcpModal(host) : "";
    case "voice":
      return voiceModal(host);
    case "translations":
      return translationsModal(host);
    default:
      return "";
  }
}

// ---- Ansicht ------------------------------------------------------------------

function body(host, f, v) {
  if (host.notFound) {
    return html`<div class="glass-empty">
      <p class="vo-panel__t">Diesen Agenten gibt es nicht mehr</p>
      <p class="vo-note">Vielleicht wurde er gerade gelöscht.</p>
      <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => navigate(h, "agents")}">Zur Übersicht</button>
    </div>`;
  }
  if (!f) {
    return host.error
      ? html`<p class="vo-status vo-status--error" role="alert">${host.error}</p>`
      : html`<p class="vo-status">Lädt …</p>`;
  }
  const desk = host.layout.desk;
  const sums = summaries(host, f, v);
  return html`
    ${host.meta && host.meta.managedBy && managedNote(host.meta)}
    <div class="vo-form ${desk ? "vo-form--sec" : "vo-form--acc"}">
      ${desk && secnav(host, sums)}
      <div class="vo-blocks glass-accordion">${BLOCKS.map((def) => block(host, def, sums[def[0]], f, v))}</div>
    </div>
  `;
}

function render(host) {
  const { layout, form: f, agentId, loading } = host;
  const v = f ? voiceInfo(f, host.ttsProviders) : undefined;
  const split = `glass-split ${layout.wide ? "" : "glass-split--rail-folded"} ${layout.asideColumn ? "" : "glass-split--aside-sheet"}`;
  return html`
    <div class="${split}">
      ${layout.wide && railPane(host)}
      <div class="glass-split__pane glass-split__main">
        ${head(host)}
        <div class="glass-split__body" inert="${Boolean(loading && f)}">${body(host, f, v)}</div>
        ${layout.desk && f && foot(host)}
      </div>
      ${agentId && f && overviewOpen(host) && overview(host, f, v)}
    </div>
    ${host.modal && modalView(host)}
  `;
}

export default define({
  tag: "agent-form-view",
  agentId: {
    value: "",
    observe(host) {
      load(host);
    },
  },
  layout: layoutProperty,
  // Für die App-Shell: `await el.mayLeave()` vor einem Routenwechsel (true = weiter).
  mayLeave: { value: (host) => () => confirmLeave(host) },
  loading: true,
  busy: false,
  error: "",
  notFound: false,
  form: undefined,
  saved: undefined,
  meta: undefined,
  builtins: undefined,
  ambiencePresets: undefined,
  ttsProviders: undefined,
  agents: undefined,
  stats: undefined,
  recent: undefined,
  // Darstellung: gewählter Block (Desktop), aufgeklappte Blöcke (Akkordeon), Ansagen-Reiter.
  block: "ident",
  // Objekt-Vorgaben friert Hybrids ein; Änderungen setzen deshalb immer ein neues Objekt.
  openMap: { value: { ident: true } },
  annSeg: "filler",
  menuOpen: false,
  railPop: false,
  // Überblick: als Spalte anfangs offen, als Sheet anfangs zu (wie im Mockup).
  asideOpen: true,
  ovSheet: false,
  ddiDraft: "",
  orgDraft: "",
  preview: "",
  // Dialoge: höchstens einer offen ("tool" | "mcp" | "voice" | "translations").
  modal: {
    value: "",
    observe(host, value) {
      if (!value) return;
      // Hybrids kann denselben <dialog> für den nächsten Dialog weiterverwenden — dann ist er
      // schon offen und braucht nur die Einblendung zurück.
      requestAnimationFrame(() => {
        const dlg = host.querySelector("dialog.vo-modal");
        if (!dlg) return;
        if (!dlg.open) dlg.showModal();
        requestAnimationFrame(() => dlg.classList.add("is-active"));
      });
    },
  },
  toolEditIndex: -1,
  toolDraft: undefined,
  toolError: "",
  mcpEditIndex: -1,
  mcpDraft: undefined,
  mcpError: "",
  // Vorübersetzte Ansagen (eigener Endpoint, nicht Teil des Agenten).
  translations: undefined,
  translationLang: "",
  translationsBusy: false,
  translationNewLang: "",
  translationsNotice: "",
  translationsError: "",
  render: {
    value: render,
    shadow: false,
    connect(host) {
      loadSide(host);
      const offPop = dismissable(host, {
        isOpen: (h) => h.menuOpen || h.railPop,
        close: (h) => {
          const inMenu = h.querySelector(".vo-menu, .vo-railpop");
          const hadFocus = inMenu && inMenu.contains(document.activeElement);
          const trigger = h.menuOpen ? h.querySelector("[data-menu-btn]") : h.querySelector(".glass-split__railbutton");
          closeMenus(h);
          if (hadFocus && trigger) trigger.focus();
        },
        anchors: (h) => [...h.querySelectorAll(".vo-menu-anchor, .glass-popover-anchor")],
      });
      const onKey = (e) => {
        // Strg/Cmd+S speichert — das Formular ist lang, der Knopf oft außer Sicht.
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (!host.modal) save(host);
          return;
        }
        // Escape schließt den Überblick als Sheet, sofern nichts anderes das Ereignis hatte.
        if (e.key !== "Escape" || e.defaultPrevented || host.layout.asideColumn || !host.ovSheet) return;
        if (e.target && e.target.closest && e.target.closest("dialog")) return;
        host.ovSheet = false;
      };
      document.addEventListener("keydown", onKey);
      const onUnload = (e) => {
        if (!isDirty(host)) return;
        e.preventDefault();
        e.returnValue = "";
      };
      window.addEventListener("beforeunload", onUnload);
      return () => {
        offPop();
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("beforeunload", onUnload);
        stopPreview(host);
      };
    },
  },
});
