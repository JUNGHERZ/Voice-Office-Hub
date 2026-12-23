/**
 * Konfigurations-Overlay pro Anruf (0.9.0).
 *
 * Nach dem DDI-Treffer, aber VOR dem Answer, darf ein externer Dienst mitentscheiden:
 * den Anruf freigeben, auf eine kurze Ansage umleiten oder ablehnen — und dabei einen
 * Teil der Agent-Konfiguration für genau diesen Anruf ersetzen (typisch: der Systemprompt
 * mit eingesetzten Laufzeitwerten).
 *
 * Zwei Eigenschaften sind nicht verhandelbar:
 *   - **Fail-open.** Der Hook liegt auf dem Klingelpfad. Timeout, Verbindungsfehler,
 *     Nicht-200 oder unlesbare Antwort → der gespeicherte Agent gilt unverändert und der
 *     Anruf läuft. Ein Ausfall der Gegenstelle darf nicht alle Anschlüsse stumm schalten.
 *   - **Der Agent bleibt der gespeicherte Agent.** Das Overlay ersetzt Felder, nie die
 *     Identität: `id` entsteht ausschließlich aus dem Dokument (siehe applyOverlay).
 *
 * Ohne `RESOLVER_URL` entsteht kein ausgehender Verkehr und die Funktion ist inert.
 *
 * **Testsitzungen (0.21.0) sind fail-closed.** Wer einen Entwurf testet, muss den Entwurf
 * hören oder erfahren, warum nicht — der gespeicherte Agent darf dort nie stillschweigend
 * einspringen. Statt des Rückfalls liefert der Hook dann `kind: "fail"` mit einem Grund, und
 * ein ungültiges oder unbekanntes Feld im Overlay bricht mit seinem Namen ab, statt verworfen
 * zu werden. Das Overlay darf dort zusätzlich die Felder aus TEST_OVERLAY_FIELDS setzen.
 */
import { config } from "../config.js";
import { Agent } from "../db/models/Agent.js";
import type { ResolvedAgent } from "../types.js";
import { fetchWithTimeout } from "../util/http.js";
import { logger } from "../util/logger.js";
import { signBody } from "../util/signature.js";
import { OVERLAY_FIELDS, TEST_OVERLAY_FIELDS, resolveWithOverlay } from "./agentResolver.js";

const log = logger.child({ mod: "callResolver" });

/** Was der Hook über den eingehenden Anruf erfährt. */
export interface ResolveContext {
  /** "web" = Anruf aus dem eingebetteten Widget (Widget-Token am Kanal), sonst "phone". */
  channel: "phone" | "web";
  /** ARI-Channel-ID. Zum Zeitpunkt des Hooks gibt es noch KEIN `requests`-Dokument. */
  channelId: string;
  targetNumber?: string;
  callerNumber?: string;
  /**
   * Widget-Token des Web-Anrufs (0.10.3), sonst leer.
   *
   * Der einzige Griff, an dem ein Web-Anruf VOR dem Answer wiedererkennbar ist: `agentId`
   * ist bei jedem Besucher derselbe, `callerNumber` und `channelId` entstehen erst im
   * Moment des Anrufs. Wer pro Anruf anderen Kontext einsetzen will, korreliert darüber.
   */
  widgetToken?: string;
  /** Testsitzung (0.21.0): fail-closed, erweiterte Overlay-Felder, `test: true` im Umschlag. */
  test?: boolean;
  /** Eine Testsitzung kann einen ausgehenden Anruf nachstellen (0.21.0). */
  direction?: "outbound";
}

/** Warum eine Testsitzung endet, bevor gesprochen wird (0.21.0). */
export type TestFailReason = "resolver_unavailable" | "resolver_rejected" | "invalid_overlay" | "preparation_failed";

/** Ein Feld, das eine Testsitzung abbrach — nur der Name und die Art, nie der Wert. */
export interface FieldError {
  field: string;
  reason: string;
}

export interface ResolverOptions {
  url?: string;
  secret?: string;
  timeoutMs?: number;
  /**
   * Lädt das Agent-Dokument, auf das das Overlay gelegt wird. Nur nötig, wenn tatsächlich
   * ein Overlay ankommt — ein Lesevorgang, den der Normalbetrieb ohne Hook nie zahlt.
   * Injizierbar, damit die Tests ohne Datenbank auskommen.
   */
  loadDoc?: (id: string) => Promise<Record<string, any> | null>;
}

/**
 * Ergebnis der Entscheidung. `reject` ist bewusst eine eigene Form: „abgelehnt" darf nicht
 * mit „keine DDI-Zuordnung" (findAgent → null) verwechselt werden, sonst würde
 * `UNKNOWN_NUMBER_BEHAVIOR=agent` einen abgelehnten Anruf doch noch beantworten.
 */
export type CallResolution =
  | {
      kind: "run";
      agent: ResolvedAgent;
      /** Opake Kennung des Aufrufers; wird am Request vermerkt und in allen Ereignissen gespiegelt. */
      agentRef?: string;
      /** Fehlt, wenn kein Hook konfiguriert ist. */
      resolverStatus?: "ok" | "unavailable";
      /** false = kein `requests`-Dokument, keine Aufnahme, keine Ereignisse. */
      report: boolean;
      /** true = nur die Begrüßung ausspielen, danach auflegen. */
      announce: boolean;
      /**
       * Nur Testsitzungen (0.21.0): Hat das Overlay die Aufnahme eingeschaltet? Aufgenommen
       * wird dort nur dann — die Einstellung des gespeicherten Agenten gilt nicht.
       */
      recordTest?: boolean;
    }
  | { kind: "reject" }
  | {
      /** Nur Testsitzungen (0.21.0): Ende mit Grund, bevor gesprochen wird. */
      kind: "fail";
      reason: TestFailReason;
      errors?: FieldError[];
      agentRef?: string;
      resolverStatus: "ok" | "unavailable";
    };

function passthrough(agent: ResolvedAgent, resolverStatus?: "ok" | "unavailable"): CallResolution {
  return { kind: "run", agent, report: true, announce: false, ...(resolverStatus ? { resolverStatus } : {}) };
}

export async function resolveOverlay(
  agent: ResolvedAgent,
  ctx: ResolveContext,
  opts: ResolverOptions = {},
): Promise<CallResolution> {
  const url = opts.url ?? config.resolver.url;
  if (!url) {
    // Ohne Hook gibt es keinen Entwurf — eine Testsitzung hörte sonst den gespeicherten Agenten.
    if (ctx.test) return { kind: "fail", reason: "resolver_unavailable", resolverStatus: "unavailable" };
    return passthrough(agent);
  }

  const secret = opts.secret ?? config.resolver.secret;
  const timeoutMs = opts.timeoutMs ?? config.resolver.timeoutMs;
  // Einmal serialisieren: signiert und gesendet wird exakt dieselbe Zeichenkette.
  const body = JSON.stringify({
    event: "agent.resolve",
    channel: ctx.channel,
    agentId: agent.id,
    to: ctx.targetNumber,
    from: ctx.callerNumber,
    channelId: ctx.channelId,
    // Veraltet, nur aus Kompatibilität gesetzt: `callId` heißt im Custom-Tool-Envelope
    // die Request-_id — die es hier noch nicht gibt. Neue Empfänger lesen `channelId`.
    callId: ctx.channelId,
    // Nur bei Web-Anrufen. Bewusst weggelassen statt leer gesetzt, damit ein Telefonat
    // exakt denselben Umschlag wie bisher schickt.
    ...(ctx.widgetToken ? { widgetToken: ctx.widgetToken } : {}),
    // Testsitzung (0.21.0) — fehlt sonst, damit ein normaler Anruf denselben Umschlag schickt.
    ...(ctx.test ? { test: true } : {}),
    ...(ctx.test && ctx.direction === "outbound" ? { direction: "outbound" } : {}),
    receivedAt: new Date().toISOString(),
  });

  let answer: Record<string, any>;
  try {
    const res = await fetchWithTimeout(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "x-voh-signature": signBody(body, secret) } : {}),
      },
      body,
      timeoutMs,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    answer = (await res.json()) as Record<string, any>;
  } catch (err) {
    if (ctx.test) {
      log.warn("Overlay-Hook nicht erreichbar — Testsitzung endet", { err: String(err), agent: agent.name });
      return { kind: "fail", reason: "resolver_unavailable", resolverStatus: "unavailable" };
    }
    // Fail-open: der Aufrufer erkennt am resolverStatus, dass sein Overlay nicht griff.
    log.warn("Overlay-Hook nicht erreichbar — gespeicherter Agent gilt", {
      err: String(err),
      agent: agent.name,
    });
    return passthrough(agent, "unavailable");
  }

  const agentRef = typeof answer?.agentRef === "string" && answer.agentRef ? answer.agentRef : undefined;
  const verdict = String(answer?.verdict ?? "");
  if (verdict === "reject") {
    // Eine Testsitzung braucht einen sichtbaren Abschluss — ein Auflegen vor dem Abheben
    // hinterließe im Browser nur einen SIP-Fehler ohne Grund.
    if (ctx.test) {
      return { kind: "fail", reason: "resolver_rejected", resolverStatus: "ok", ...(agentRef ? { agentRef } : {}) };
    }
    return { kind: "reject" };
  }
  if (verdict !== "allow" && verdict !== "announce") {
    if (ctx.test) {
      log.warn("Unbekanntes verdict — Testsitzung endet", { verdict });
      return { kind: "fail", reason: "resolver_unavailable", resolverStatus: "unavailable" };
    }
    log.warn("Unbekanntes verdict — gespeicherter Agent gilt", { verdict });
    return passthrough(agent, "unavailable");
  }

  const merged = await mergeOverlay(agent, answer.overlay, opts, !!ctx.test);
  if ("fail" in merged) {
    return {
      kind: "fail",
      reason: merged.fail,
      resolverStatus: "ok",
      ...(merged.errors.length ? { errors: merged.errors } : {}),
      ...(agentRef ? { agentRef } : {}),
    };
  }
  return {
    kind: "run",
    agent: merged.agent,
    ...(agentRef ? { agentRef } : {}),
    resolverStatus: "ok",
    report: answer.report !== false,
    announce: verdict === "announce",
    ...(ctx.test ? { recordTest: merged.recordTest } : {}),
  };
}

async function loadAgentDoc(id: string): Promise<Record<string, any> | null> {
  return (await Agent.findById(id).lean()) as Record<string, any> | null;
}

/**
 * Overlay anwenden. Der Weg führt über das gespeicherte Dokument und `fromDoc()`, damit
 * überlagerte Felder dieselben Normalisierungen und Defaults bekommen wie gespeicherte.
 */
type MergeResult =
  | { agent: ResolvedAgent; recordTest: boolean }
  | { fail: "invalid_overlay" | "preparation_failed"; errors: FieldError[] };

async function mergeOverlay(
  agent: ResolvedAgent,
  overlay: unknown,
  opts: ResolverOptions,
  test: boolean,
): Promise<MergeResult> {
  if (overlay !== undefined && overlay !== null && (typeof overlay !== "object" || Array.isArray(overlay))) {
    // Testsitzung: Ein Overlay, das kein Objekt ist, ist ein Fehler des Aufrufers — und kein
    // Grund, den gespeicherten Agenten sprechen zu lassen.
    if (test) return { fail: "invalid_overlay", errors: [{ field: "overlay", reason: "type" }] };
    return { agent, recordTest: false };
  }
  if (!overlay || !Object.keys(overlay).length) return { agent, recordTest: false };
  if (!agent.id) return { agent, recordTest: false }; // Default-Agent hat kein Dokument — Hook läuft nur auf DB-Treffern.

  const doc = await (opts.loadDoc ?? loadAgentDoc)(agent.id).catch(() => null);
  if (!doc) {
    if (test) {
      log.warn("Agent-Dokument nicht lesbar — Testsitzung endet", { agent: agent.name });
      return { fail: "preparation_failed", errors: [] };
    }
    log.warn("Agent-Dokument nicht lesbar — Overlay verworfen", { agent: agent.name });
    return { agent, recordTest: false };
  }

  const { agent: resolved, ignored, invalid, reasons, accepted } = resolveWithOverlay(
    doc,
    overlay as Record<string, unknown>,
    test ? TEST_OVERLAY_FIELDS : OVERLAY_FIELDS,
  );
  if (test && (ignored.length || invalid.length)) {
    // Fail-closed mit dem Namen jedes Feldes — wie beim ausgehenden Auftrag, nie mit dem Wert.
    const errors: FieldError[] = [
      ...ignored.map((key) => ({ field: `overlay.${key}`, reason: "unknown" })),
      ...invalid.map((path) => ({ field: `overlay.${path}`, reason: reasons[path] ?? "invalid" })),
    ];
    log.warn("Overlay ungültig — Testsitzung endet", { fields: errors.map((e) => e.field), agent: agent.name });
    return { fail: "invalid_overlay", errors };
  }
  // Einmal pro Anruf, nicht je Feld — und nie ein Abbruch: ein unbekannter Schlüssel ist
  // ein Vertragsfehler des Aufrufers, kein Grund, einen Anruf fallen zu lassen.
  if (ignored.length) log.warn("Overlay-Felder ignoriert", { keys: ignored, agent: agent.name });
  // Ungültige Werte (0.19.8): Das Feld ist verworfen, es gilt der gespeicherte Wert — bei
  // transferTargets bleibt die Liste dabei zu. Gründe ohne Werte: Ein Overlay darf Geheimes
  // tragen, und das gehört nicht ins Protokoll.
  if (invalid.length) {
    log.warn("Overlay-Werte ungültig — verworfen", { keys: invalid, reasons, agent: agent.name });
  }

  const speak = accepted.speak;
  if (speakOverlayIsIncomplete(speak, agent.speak.provider, resolved.speak.provider)) {
    log.warn(
      "Overlay wechselt speak.provider ohne speak.model — das Modell gehört noch zum vorherigen Anbieter",
      { agent: agent.name, provider: resolved.speak.provider, model: resolved.speak.model },
    );
  }
  const rec = accepted.recording as { enabled?: unknown } | undefined;
  return { agent: resolved, recordTest: rec?.enabled === true };
}

/**
 * Ein `speak`-Overlay ersetzt das Feld **vollständig** (flach je Top-Level-Feld). Wer darin
 * nur den Anbieter tauscht, erbt kein passendes Modell: `fromDoc` füllt `speak.model` aus dem
 * Dokument bzw. `DEFAULT_SPEAK_MODEL`, und dieser Default ist anbieter-unabhängig. Heraus käme
 * etwa `provider: "azure"` mit einem Aura-Modellnamen — bei Azure **ist** der Modellname aber
 * die Stimme. Das ist ein Konfigurationsfehler des Aufrufers, kein Grund, den Anruf fallen zu
 * lassen: einmal warnen, weiterlaufen (die TTS-Auswahl fällt im Zweifel auf Aura zurück).
 */
export function speakOverlayIsIncomplete(
  overlaySpeak: unknown,
  previousProvider: string,
  effectiveProvider: string,
): boolean {
  if (!overlaySpeak || typeof overlaySpeak !== "object") return false;
  if ((overlaySpeak as Record<string, unknown>).model) return false;
  return effectiveProvider !== previousProvider;
}
