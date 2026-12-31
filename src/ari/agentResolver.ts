/**
 * Löst pro eingehendem Anruf den zuständigen Agent auf:
 *   1. Suche in der `agents`-Collection nach der gewählten DDI (targetNumber).
 *   2. Kein Treffer → Default-Agent aus der Config (heutiges ENV-Verhalten als Fallback).
 *
 * Beide Wege liefern einen normalisierten `ResolvedAgent`, mit dem der restliche Code arbeitet.
 */
import { config } from "../config.js";
import { languageHintsFor } from "../native/fluxLanguages.js";
import { Agent } from "../db/models/Agent.js";
import { resolveTransferTargets, sanitizeTransferTargets } from "../tools/transferTargets.js";
import type { ResolvedAgent, ThinkSource, VoiceProvider } from "../types.js";
import { logger } from "../util/logger.js";
import { normalizePhone } from "../util/phone.js";

const log = logger.child({ mod: "agentResolver" });

/**
 * Sucht den zur DDI passenden Agent. Liefert `null`, wenn keiner passt — die Entscheidung,
 * was dann passiert (ablehnen/Ansage/Default-Agent), trifft der callHandler anhand von
 * `config.unknownNumber.behavior`. So lösen Scanner-/Fehlanrufe nicht mehr automatisch eine
 * (kostenpflichtige) Default-Agent-Session aus.
 */
export async function findAgent(targetNumber?: string): Promise<ResolvedAgent | null> {
  if (targetNumber) {
    // 1. Exakte Übereinstimmung (schnellster Pfad, deckt Dev-Durchwahlen wie 120 ab).
    let doc = await Agent.findOne({ enabled: true, targetNumbers: targetNumber }).lean();

    // 2. Normalisierter Vergleich (E.164-Varianten: +49…/0049…/Trennzeichen). Erst bei Miss,
    //    daher selten; pro Appliance gibt es nur wenige Agents → vollständiger Scan vertretbar.
    if (!doc) {
      const want = normalizePhone(targetNumber);
      if (want) {
        const candidates = await Agent.find({ enabled: true }).lean();
        doc =
          candidates.find((a) =>
            (a.targetNumbers ?? []).some((n: string) => normalizePhone(n) === want),
          ) ?? null;
      }
    }

    if (doc) {
      log.info("Agent per DDI aufgelöst", { agent: doc.name, targetNumber });
      return fromDoc(doc);
    }
  }
  return null;
}

/**
 * Kompatibilitäts-Helfer: Agent zur DDI oder der Default-Agent als Fallback. Wird nur noch
 * im Modus `UNKNOWN_NUMBER_BEHAVIOR=agent` (Dev) verwendet.
 */
export async function resolveAgent(targetNumber?: string): Promise<ResolvedAgent> {
  const agent = await findAgent(targetNumber);
  if (agent) return agent;
  log.info("Kein Agent für DDI — Default-Agent", { targetNumber });
  return defaultAgent();
}

export function defaultAgent(): ResolvedAgent {
  const d = config.defaultAgent;
  return {
    name: "default",
    mode: (config.defaultAgent.mode === "passthrough" ? "passthrough" : "agent"),
    voiceProvider: "deepgram",
    passthroughTarget: config.transfer.passthroughTarget || undefined,
    targetNumbers: [],
    useTransferCallerId: false,
    language: d.language,
    contentLanguage: d.contentLanguage,
    greeting: d.greeting,
    prompt: d.prompt,
    listen: {
      model: d.listenModel,
      language_hints: languageHintsFor(d.contentLanguage),
      keyterms: [],
      smart_format: true,
    },
    think: {
      source: config.llm.provider,
      model: config.llm.model,
      temperature: 0.5,
    },
    speak: {
      provider: "deepgram",
      model: d.speakModel,
      sanitize: config.speech.sanitize,
    },
    tools: ["transfer_call", "end_call"],
    customTools: [],
    mcpServers: [],
    summary: {
      enabled: config.summary.enabled,
      prompt: config.summary.prompt,
      model: config.summary.model,
    },
    recording: { enabled: true },
    ambience: { enabled: false, preset: "office", volume: 0.25 },
    fillers: { enabled: false, delayMs: config.native.fillerDelayMs, phrases: [] },
    idlePrompts: {
      enabled: false,
      timeoutMs: config.idle.timeoutMs,
      maxPrompts: 2,
      phrases: [],
      hangupAfter: false,
    },
    callerMemory: { language: false },
    tags: [],
    mip_opt_out: false,
  };
}

/**
 * Felder, die ein Overlay pro Anruf ersetzen darf (Whitelist, 0.9.0). Alles andere —
 * insbesondere `_id`/`id`, `name`, `targetNumbers` und die Tool-Anbindungen — bleibt
 * Sache des gespeicherten Agenten: Ein Anruf soll die Konfiguration überlagern, nicht
 * die Identität des Assistenten tauschen. `transferTargets` (0.19.7) gehört dazu, weil das
 * anbindende System die erlaubten Ziele je nach Uhrzeit wählt. Abschalten darf ein Overlay
 * die eigenen Werkzeuge und MCP-Server seit 0.21.4 trotzdem, siehe
 * `EMPTY_ONLY_OVERLAY_FIELDS`.
 */
export const OVERLAY_FIELDS = [
  "prompt",
  "greeting",
  "greetingPrompt",
  "maxDurationSec",
  "tools",
  "language",
  "speak",
  "think",
  "listen",
  "transferTargets",
] as const;

/**
 * Zusätzliche Felder einer Testsitzung (0.21.0): Ein Entwurf soll vollständig prüfbar sein,
 * samt eigener Werkzeuge. In normalen Anrufen und in ausgehenden Aufträgen bleiben sie dem
 * gespeicherten Agenten vorbehalten.
 *
 * Werkzeuge aus einem Overlay (`customTools`, `mcpServers`) bekommen eine Herkunft
 * (`origin: "overlay"`) und werden strenger behandelt als gespeicherte: keine
 * `${ENV:…}`-Platzhalter, keine internen Adressen (auch nicht nach Namensauflösung oder
 * Umleitung), Adresse und Kopfzeilen gelten als geheim — siehe util/safeFetch.ts.
 */
export const TEST_OVERLAY_FIELDS = [
  ...OVERLAY_FIELDS,
  "customTools",
  "mcpServers",
  "idlePrompts",
  "ambience",
  "summary",
  "recording",
] as const;

/**
 * Werkzeugquellen, die jedes Overlay abschalten darf (0.21.4), aber nur als LEERE Liste: Ein
 * Auftrag oder ein Anruf kann so auf die eingebauten Werkzeuge aus `tools` beschränkt werden,
 * ohne den gespeicherten Agenten zu ändern, und zu den MCP-Servern des Agenten wird keine
 * Verbindung aufgebaut. Eine Liste mit Inhalt brächte fremde Werkzeuge in den Anruf und bleibt
 * Testsitzungen vorbehalten (`TEST_OVERLAY_FIELDS`). Außerhalb davon gilt sie als unbekanntes
 * Feld, wie bisher.
 */
export const EMPTY_ONLY_OVERLAY_FIELDS = ["customTools", "mcpServers"] as const;
const EMPTY_ONLY = new Set<string>(EMPTY_ONLY_OVERLAY_FIELDS);

/**
 * Overlay auf das lean-Dokument legen, BEVOR `fromDoc()` läuft. Bewusst so herum:
 *   - es greifen exakt dieselben Normalisierungen und Defaults wie im gespeicherten Fall
 *     (ein Overlay `listen: {model:"flux-general-multi"}` bekommt so die üblichen
 *     Sprachhinweise und `smart_format`),
 *   - `id` entsteht ausschließlich aus `doc._id` und ist damit strukturell unantastbar.
 * Ersetzt wird flach je Top-Level-Feld: das Overlay-Feld gilt vollständig, nicht gemischt.
 * `customTools` und `mcpServers` übernimmt jedes Overlay als leere Liste (0.21.4), mit Inhalt
 * nur das einer Testsitzung.
 *
 * Jeder Wert wird gegen das Agent-Schema geprüft (0.19.8). Ein ungültiger Wert verwirft sein
 * Feld, es gilt der gespeicherte Wert — der Anruf läuft. Abbrechen werden später nur
 * Testsitzungen und ausgehende Anrufe, mit dem Namen des Feldes aus `invalid`.
 *
 * `transferTargets` (0.19.7) wird strenger behandelt als jedes andere Feld: Ist der Wert kein
 * Array (auch `null`), gilt eine LEERE Liste, also keine Weiterleitung. Einzelne ungültige
 * Einträge entfallen (gemeldet als `transferTargets[i]`), die gültigen bleiben. „Feld
 * verwerfen“ hieße hier, die gespeicherte Liste oder gar keine gelten zu lassen — genau die
 * offene Tür, die die Liste schließen soll. Ein ungültiger Anlass (`transferTargets[i].when`,
 * 0.21.12) entfällt allein, das Ziel bleibt erlaubt.
 */
export function applyOverlay(
  doc: Record<string, any>,
  overlay: Record<string, unknown> | undefined,
  fields: readonly string[] = OVERLAY_FIELDS,
): OverlayResult {
  if (!overlay || typeof overlay !== "object") return { doc, ignored: [], invalid: [], reasons: {}, accepted: {} };
  const allowed = new Set<string>(fields);
  const merged = { ...doc };
  const ignored: string[] = [];
  const invalid: string[] = [];
  const reasons: Record<string, string> = {};
  const accepted: Record<string, unknown> = {};
  const reject = (path: string, reason: string) => {
    invalid.push(path);
    reasons[path] = reason;
  };
  for (const [key, value] of Object.entries(overlay)) {
    if (!allowed.has(key) && EMPTY_ONLY.has(key) && Array.isArray(value) && value.length === 0) {
      merged[key] = accepted[key] = [];
      continue;
    }
    if (!allowed.has(key) || value === undefined) {
      ignored.push(key);
      continue;
    }
    if (key === "transferTargets") {
      if (!Array.isArray(value)) {
        reject(key, "type");
        merged[key] = accepted[key] = [];
        continue;
      }
      const { targets, dropped, droppedWhen } = sanitizeTransferTargets(value);
      for (const i of dropped) reject(`${key}[${i}]`, "entry");
      for (const { index, reason } of droppedWhen) reject(`${key}[${index}].when`, reason);
      merged[key] = accepted[key] = targets;
      continue;
    }
    const checked = checkOverlayValue(key, value);
    if (!checked.ok) {
      for (const [path, reason] of checked.errors) reject(path, reason);
      continue;
    }
    merged[key] = accepted[key] = checked.value;
  }
  return { doc: merged, ignored, invalid, reasons, accepted };
}

/**
 * Overlay anwenden und den Agenten daraus auflösen — der gemeinsame Weg eingehender Anrufe
 * (Hook, verwirft ungültige Felder) und ausgehender Aufträge (0.20.0, lehnen sie ab).
 *
 * Eine ausdrücklich leere Tool-Liste bleibt leer: `fromDoc` setzt bei leerem Array die
 * Defaults (transfer_call/end_call), genau das würde eine reine Ansage aushebeln. Gelesen wird
 * der übernommene Wert, nie der rohe — ein verworfenes `tools` darf nicht auf diesem Umweg
 * doch wirken.
 */
export function resolveWithOverlay(
  doc: Record<string, any>,
  overlay: Record<string, unknown> | undefined,
  fields: readonly string[] = OVERLAY_FIELDS,
): OverlayResult & { agent: ResolvedAgent } {
  const result = applyOverlay(doc, overlay, fields);
  const agent = fromDoc(result.doc);
  const tools = result.accepted.tools;
  if (Array.isArray(tools)) agent.tools = tools.map(String);
  // Werkzeuge aus dem Overlay (nur Testsitzungen, 0.21.0) tragen ihre Herkunft: Das Toolset
  // ruft sie über den abgesicherten Weg auf und nennt ihre Adresse nirgends.
  if (result.accepted.customTools !== undefined) {
    agent.customTools = agent.customTools.map((t) => ({ ...t, origin: "overlay" as const }));
  }
  if (result.accepted.mcpServers !== undefined) {
    agent.mcpServers = agent.mcpServers.map((s) => ({ ...s, origin: "overlay" as const }));
  }
  return { ...result, agent };
}

export interface OverlayResult {
  /** Gespeichertes Dokument mit den übernommenen Overlay-Werten. */
  doc: Record<string, any>;
  /** Schlüssel, die ein Overlay nicht setzen darf. */
  ignored: string[];
  /** Ungültige Werte als Feldnamen (`speak.provider`, `tools[0]`, `transferTargets[2]`, `transferTargets[0].when`). */
  invalid: string[];
  /** Grund je Eintrag in `invalid`, ohne den Wert selbst: `type`, `enum`, `min`, `entry` … */
  reasons: Record<string, string>;
  /** Die tatsächlich übernommenen Overlay-Werte (ohne verworfene Felder). */
  accepted: Record<string, unknown>;
}

/**
 * Prüft EINEN Overlay-Wert gegen das Agent-Schema (0.19.8) und liefert den zu übernehmenden
 * Wert — immer den umgewandelten, damit weiterläuft, was geprüft wurde: Aus `5` als Prompt
 * wird `"5"`, aus `"20"` als Gesprächsdauer `20`, aus `speak.stability: "0.5"` die Zahl 0.5.
 * Vorher kam alles roh an.
 *
 * Bei `speak`, `listen` und `think` nur für die Schlüssel, die das Overlay selbst setzt: Die
 * Unterschemas tragen eigene Mongoose-Vorgaben (etwa `speak.model`), die sonst die
 * Config-Vorgaben in fromDoc verdrängten, und das strenge Schema striche Schlüssel wie
 * `listen.language`, die fromDoc liest — die bleiben roh.
 */
function checkOverlayValue(
  key: string,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; errors: Array<[path: string, reason: string]> } {
  try {
    const probe = new Agent({ [key]: value });
    const err = probe.validateSync([key]);
    if (err) {
      return {
        ok: false,
        errors: Object.entries(err.errors).map(([path, e]) => [
          overlayPath(path),
          e.name === "CastError" ? "type" : (e as { kind?: string }).kind || "invalid",
        ]),
      };
    }
    const cast = (probe.toObject() as Record<string, unknown>)[key];
    const nested = (Agent.schema.path(key) as { $isSingleNested?: boolean } | undefined)?.$isSingleNested;
    return { ok: true, value: nested ? castGivenKeys(value, cast) : cast };
  } catch {
    // Ein Overlay darf nie einen Anruf abbrechen — auch nicht über einen Wurf beim Prüfen.
    return { ok: false, errors: [[key, "invalid"]] };
  }
}

/** Umgewandelte Werte nur für die gesetzten Schlüssel eines Unterdokuments, Rest roh. */
function castGivenKeys(raw: unknown, cast: unknown): unknown {
  if (!isPlainObject(raw) || !isPlainObject(cast)) return raw;
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v !== undefined && k in cast ? cast[k] : v]),
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Mongoose-Pfad → Feldname, wie ihn ein API-Nutzer liest: `tools.0` → `tools[0]`. */
function overlayPath(path: string): string {
  return path.replace(/\.(\d+)(?=\.|$)/g, "[$1]");
}

/** `{ transferTargets }` nur, wenn eine Liste gesetzt ist — sonst kein Schlüssel (0.19.7). */
function transferTargetsField(value: unknown): Pick<ResolvedAgent, "transferTargets"> {
  const targets = resolveTransferTargets(value);
  return targets ? { transferTargets: targets } : {};
}

/** Mongoose-Map | Plain-Object → Plain-Object (lean() liefert je nach Pfad beides). */
function toPlainStringRecord(value: unknown): Record<string, string> {
  if (!value) return {};
  if (value instanceof Map) return Object.fromEntries(value) as Record<string, string>;
  return { ...(value as Record<string, string>) };
}

/**
 * `doc` ist ein lean()-Ergebnis des Agent-Schemas. Exportiert, weil auch die Admin-Routen einen
 * aufgelösten Agenten brauchen (Katalog bauen, Übersetzungen erzeugen) — ohne das würden dort
 * die Default-Fallbacks fehlen und der Katalog anders aussehen als im Anruf.
 */
export function fromDoc(doc: Record<string, any>): ResolvedAgent {
  return {
    id: String(doc._id),
    name: doc.name,
    externalRef: doc.externalRef || undefined,
    mode: doc.mode ?? "agent",
    voiceProvider: (doc.voiceProvider as VoiceProvider) ?? "deepgram",
    passthroughTarget: doc.passthroughTarget ?? config.transfer.passthroughTarget ?? undefined,
    targetNumbers: doc.targetNumbers ?? [],
    useTransferCallerId: doc.useTransferCallerId ?? false,
    // Nur gesetzt, wenn es eine Liste gibt: Fehlt der Schlüssel, wählt transfer_call wie bisher.
    ...transferTargetsField(doc.transferTargets),
    language: doc.language ?? doc.listen?.language ?? config.defaultAgent.language,
    // Leer bedeutet „noch nie gespeichert/erkannt" — für den Anruf reicht der Config-Default;
    // der konkrete Wert entsteht beim nächsten Speichern über den Agent-Endpoint.
    contentLanguage: doc.contentLanguage || config.defaultAgent.contentLanguage,
    greeting: doc.greeting ?? config.defaultAgent.greeting,
    greetingPrompt: doc.greetingPrompt || undefined,
    maxDurationSec: doc.maxDurationSec || undefined,
    prompt: doc.prompt ?? config.defaultAgent.prompt,
    listen: {
      model: doc.listen?.model ?? config.defaultAgent.listenModel,
      // Abgeleitet aus der Sprache der Agent-Texte, nicht gespeichert — siehe fluxLanguages.ts.
      language_hints: languageHintsFor(doc.contentLanguage || config.defaultAgent.contentLanguage),
      keyterms: doc.listen?.keyterms ?? [],
      smart_format: doc.listen?.smart_format ?? true,
      eot_threshold: doc.listen?.eot_threshold,
      eot_timeout_ms: doc.listen?.eot_timeout_ms,
    },
    think: {
      source: (doc.think?.source ?? config.llm.provider) as ThinkSource,
      model: doc.think?.model ?? config.llm.model,
      temperature: doc.think?.temperature ?? 0.5,
      reasoning_mode: doc.think?.reasoning_mode,
      context_length: doc.think?.context_length,
    },
    speak: {
      provider: doc.speak?.provider ?? "deepgram",
      model: doc.speak?.model ?? config.defaultAgent.speakModel,
      voice: doc.speak?.voice,
      language: doc.speak?.language,
      speed: doc.speak?.speed,
      volume: doc.speak?.volume,
      stability: doc.speak?.stability,
      similarityBoost: doc.speak?.similarityBoost,
      temperature: doc.speak?.temperature,
      topP: doc.speak?.topP,
      latencyMode: doc.speak?.latencyMode,
      // Der `??`-Default trägt die Bestandsdokumente: Ein Agent, der vor diesem Feld
      // angelegt wurde, soll geputzt sprechen und nicht plötzlich Sternchen vorlesen.
      sanitize: doc.speak?.sanitize ?? config.speech.sanitize,
    },
    // Leere/fehlende Tools → sinnvolle Defaults (sonst kennt das LLM weder transfer_call noch
    // end_call; ein über die UI ohne Tools angelegter Agent würde nie weiterleiten/auflegen).
    tools: Array.isArray(doc.tools) && doc.tools.length ? doc.tools : ["transfer_call", "end_call"],
    customTools: (doc.customTools ?? []).map((t: Record<string, any>) => ({
      name: String(t.name ?? ""),
      description: String(t.description ?? ""),
      parameters: t.parameters ?? { type: "object", properties: {} },
      endpoint: {
        url: String(t.endpoint?.url ?? ""),
        method: (t.endpoint?.method === "GET" ? "GET" : "POST") as "GET" | "POST",
        headers: toPlainStringRecord(t.endpoint?.headers),
        timeoutMs: t.endpoint?.timeoutMs ?? 8000,
      },
      enabled: t.enabled ?? true,
      fillerPhrase: t.fillerPhrase || undefined,
    })),
    mcpServers: (doc.mcpServers ?? []).map((s: Record<string, any>) => ({
      name: String(s.name ?? ""),
      url: String(s.url ?? ""),
      headers: toPlainStringRecord(s.headers),
      enabled: s.enabled ?? true,
      toolFilter: Array.isArray(s.toolFilter) ? s.toolFilter.map(String) : [],
      timeoutMs: s.timeoutMs ?? 8000,
      callContext: s.callContext === "ids" || s.callContext === "full" ? s.callContext : "none",
    })),
    summary: {
      enabled: doc.summary?.enabled ?? config.summary.enabled,
      prompt: doc.summary?.prompt || config.summary.prompt,
      model: doc.summary?.model || config.summary.model,
    },
    // Fehlendes Feld = aufnehmen (Bestandsdokumente kennen es nicht) — deshalb `??`
    // und ausdrücklich KEIN `||`: ein gespeichertes `false` muss gewinnen.
    recording: { enabled: doc.recording?.enabled ?? true },
    ambience: {
      enabled: doc.ambience?.enabled ?? false,
      preset: doc.ambience?.preset ?? "office",
      volume: doc.ambience?.volume ?? 0.25,
    },
    fillers: {
      enabled: doc.fillers?.enabled ?? false,
      delayMs: doc.fillers?.delayMs ?? config.native.fillerDelayMs,
      phrases: Array.isArray(doc.fillers?.phrases) ? doc.fillers.phrases.map(String) : [],
    },
    idlePrompts: {
      enabled: doc.idlePrompts?.enabled ?? false,
      timeoutMs: doc.idlePrompts?.timeoutMs ?? config.idle.timeoutMs,
      maxPrompts: doc.idlePrompts?.maxPrompts ?? 2,
      phrases: Array.isArray(doc.idlePrompts?.phrases) ? doc.idlePrompts.phrases.map(String) : [],
      hangupAfter: doc.idlePrompts?.hangupAfter ?? false,
      hangupAnnouncement: doc.idlePrompts?.hangupAnnouncement || undefined,
    },
    callerMemory: { language: doc.callerMemory?.language ?? false },
    transferFailedAnnouncement: doc.transferFailedAnnouncement || undefined,
    tags: doc.tags ?? [],
    mip_opt_out: doc.mip_opt_out ?? false,
  };
}
