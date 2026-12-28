/**
 * Ausgehender Auftrag: Prüfung (0.20.0).
 *
 * Anders als eingehend gilt hier **fail-closed**: Ein Feld, das nicht stimmt, lehnt den
 * ganzen Auftrag ab — mit dem Namen des Feldes, damit der Aufrufer weiß, was er ändern muss.
 * Das gilt auch für Felder, die es nicht gibt (`overlay.greating`): Ein Tippfehler darf nicht
 * dazu führen, dass ein Anruf mit der gespeicherten Begrüßung hinausgeht.
 *
 * Die Prüfung ist eine reine Funktion mit eingeschobenen Lesern. Die API ruft sie beim
 * Anlegen auf, die Engine noch einmal vor dem Wählen — dazwischen kann der Agent geändert
 * oder abgeschaltet worden sein.
 */
import { Types } from "mongoose";

import { resolveWithOverlay } from "../ari/agentResolver.js";
import type { ResolvedAgent } from "../types.js";
import { MAX_FIRST_SPEAKER_WAIT_MS, MIN_FIRST_SPEAKER_WAIT_MS } from "./firstSpeaker.js";
import { callerIdCandidates, checkTargetNumber, chooseCallerId } from "./numbers.js";
import { MAX_VOICEMAIL_MESSAGE_LENGTH, type VoicemailPlan } from "./voicemail.js";

/** Felder eines Auftrags. Jedes andere Feld lehnt ihn ab. */
export const ORDER_FIELDS = [
  "agentId",
  "to",
  "callerId",
  "overlay",
  "agentRef",
  "idempotencyKey",
  "ringTimeoutSec",
  "notAfter",
  "firstSpeaker",
  "firstSpeakerWaitMs",
  "recording",
  "voicemail",
] as const;

/** Ohne `notAfter` verfällt ein Auftrag nach 15 Minuten — nach einem Ausfall wird nicht nachts nachgewählt. */
export const DEFAULT_NOT_AFTER_MS = 15 * 60_000;
/** Obergrenze für `notAfter`: Ein vertippter Zeitpunkt soll nicht Tage später klingeln. */
export const MAX_NOT_AFTER_MS = 24 * 60 * 60_000;
/** Kürzeste Klingeldauer — darunter kommt kaum jemand ans Telefon. */
export const MIN_RING_TIMEOUT_SEC = 5;
/** Längste Kennung (agentRef, idempotencyKey). */
const MAX_REF_LENGTH = 200;

export type FirstSpeaker = "agent" | "callee";

export interface FieldError {
  /** Feldname wie im Auftrag, im Overlay mit Pfad: `to`, `overlay.speak.provider`, `overlay.greating`. */
  field: string;
  /** Maschinenlesbarer Grund, nie der Wert selbst (ein Overlay kann Personenbezogenes tragen). */
  reason: string;
}

export interface ValidOrder {
  agentId: string;
  /** Gespeicherter Agent mit angewendetem Overlay. */
  agent: ResolvedAgent;
  to: string;
  callerId: string;
  /** Die übernommenen, umgewandelten Overlay-Werte (leer = kein Overlay). */
  overlay?: Record<string, unknown>;
  agentRef?: string;
  idempotencyKey?: string;
  ringTimeoutSec: number;
  notAfter: Date;
  firstSpeaker: FirstSpeaker;
  /** Frist bis zur Begrüßung, wenn die Gegenseite schweigt (0.21.7). Fehlt = Standard. */
  firstSpeakerWaitMs?: number;
  recording: boolean;
  /** Mailbox (0.21.2): Nachricht hinterlassen (`message`) oder auflegen (`null`). */
  voicemail?: VoicemailPlan;
}

export interface OrderCheckDeps {
  loadAgentDoc: (id: string) => Promise<Record<string, any> | null>;
  /** Alle Nummern der Appliance (Agenten und `OUTBOUND_CALLER_ID`) — keine davon ist ein Ziel. */
  ownNumbers: () => Promise<string[]>;
  now: () => Date;
  allowedPrefixes: readonly string[];
  /** `OUTBOUND_RING_TIMEOUT`: Vorgabe und Obergrenze der Klingeldauer. */
  maxRingTimeoutSec: number;
  outboundCallerId: string;
}

export type OrderCheck = { ok: true; order: ValidOrder } | { ok: false; errors: FieldError[] };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function optionalRef(value: unknown, field: string, errors: FieldError[]): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    errors.push({ field, reason: "type" });
    return undefined;
  }
  if (value.length > MAX_REF_LENGTH) {
    errors.push({ field, reason: "length" });
    return undefined;
  }
  return value;
}

function parseNotAfter(value: unknown, now: Date, errors: FieldError[]): Date {
  if (value === undefined || value === null) return new Date(now.getTime() + DEFAULT_NOT_AFTER_MS);
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (!date || Number.isNaN(date.getTime())) {
    errors.push({ field: "notAfter", reason: "type" });
  } else if (date.getTime() <= now.getTime()) {
    errors.push({ field: "notAfter", reason: "past" });
  } else if (date.getTime() > now.getTime() + MAX_NOT_AFTER_MS) {
    errors.push({ field: "notAfter", reason: "too_far" });
  } else {
    return date;
  }
  return new Date(now.getTime() + DEFAULT_NOT_AFTER_MS);
}

/**
 * `voicemail: { message }` (0.21.2). `message: null` heißt auflegen ohne Nachricht, darum ist
 * der Schlüssel Pflicht: Ein vergessenes `message` soll nicht stillschweigend auflegen.
 */
function parseVoicemail(value: unknown, errors: FieldError[]): VoicemailPlan | undefined {
  if (!isPlainObject(value)) {
    errors.push({ field: "voicemail", reason: "type" });
    return undefined;
  }
  let ok = true;
  for (const key of Object.keys(value)) {
    if (key !== "message") {
      errors.push({ field: `voicemail.${key}`, reason: "unknown" });
      ok = false;
    }
  }
  if (!("message" in value)) {
    errors.push({ field: "voicemail.message", reason: "required" });
    return undefined;
  }
  const message = value.message;
  if (message === null) return ok ? { message: null } : undefined;
  if (typeof message !== "string" || !message.trim()) {
    errors.push({ field: "voicemail.message", reason: "type" });
    return undefined;
  }
  if (message.length > MAX_VOICEMAIL_MESSAGE_LENGTH) {
    errors.push({ field: "voicemail.message", reason: "length" });
    return undefined;
  }
  return ok ? { message: message.trim() } : undefined;
}

/**
 * Prüft einen Auftrag vollständig und sammelt ALLE Fehler — ein Aufrufer soll nicht Feld für
 * Feld nachbessern müssen. Felder, die den Agenten brauchen (Absender, Overlay, Aufnahme),
 * werden nur geprüft, wenn es ihn gibt.
 */
export async function checkOrder(body: unknown, deps: OrderCheckDeps): Promise<OrderCheck> {
  if (!isPlainObject(body)) return { ok: false, errors: [{ field: "body", reason: "type" }] };
  const errors: FieldError[] = [];
  const allowed = new Set<string>(ORDER_FIELDS);
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) errors.push({ field: key, reason: "unknown" });
  }
  const now = deps.now();

  // Ziel
  let to = "";
  if (body.to === undefined || body.to === null || body.to === "") {
    errors.push({ field: "to", reason: "required" });
  } else {
    const ownNumbers = await deps.ownNumbers();
    const target = checkTargetNumber(body.to, { allowedPrefixes: deps.allowedPrefixes, ownNumbers });
    if (target.ok) to = target.number;
    else errors.push({ field: "to", reason: target.reason });
  }

  const agentRef = optionalRef(body.agentRef, "agentRef", errors);
  const idempotencyKey = optionalRef(body.idempotencyKey, "idempotencyKey", errors);

  let ringTimeoutSec = deps.maxRingTimeoutSec;
  if (body.ringTimeoutSec !== undefined && body.ringTimeoutSec !== null) {
    const v = body.ringTimeoutSec;
    if (typeof v !== "number" || !Number.isInteger(v)) {
      errors.push({ field: "ringTimeoutSec", reason: "type" });
    } else if (v < MIN_RING_TIMEOUT_SEC || v > deps.maxRingTimeoutSec) {
      errors.push({ field: "ringTimeoutSec", reason: "range" });
    } else {
      ringTimeoutSec = v;
    }
  }

  const notAfter = parseNotAfter(body.notAfter, now, errors);

  let firstSpeaker: FirstSpeaker = "agent";
  if (body.firstSpeaker !== undefined && body.firstSpeaker !== null) {
    if (body.firstSpeaker === "agent" || body.firstSpeaker === "callee") firstSpeaker = body.firstSpeaker;
    else errors.push({ field: "firstSpeaker", reason: "enum" });
  }

  // Mailbox (0.21.2): Erkannt wird sie an dem, was die Gegenseite vor der Begrüßung sagt —
  // der Agent hört also zuerst zu. Ein ausdrückliches `firstSpeaker: "agent"` widerspricht dem.
  let voicemail: VoicemailPlan | undefined;
  if (body.voicemail !== undefined && body.voicemail !== null) {
    voicemail = parseVoicemail(body.voicemail, errors);
    if (body.firstSpeaker === "agent") errors.push({ field: "firstSpeaker", reason: "conflict" });
    else firstSpeaker = "callee";
  }

  // Wartezeit auf das erste Wort (0.21.7): Sie gilt nur, wenn der Agent zuerst zuhört. Ohne das
  // hätte sie keine Wirkung, und der Auftraggeber hielte sie für gesetzt.
  let firstSpeakerWaitMs: number | undefined;
  if (body.firstSpeakerWaitMs !== undefined && body.firstSpeakerWaitMs !== null) {
    const v = body.firstSpeakerWaitMs;
    if (typeof v !== "number" || !Number.isInteger(v)) {
      errors.push({ field: "firstSpeakerWaitMs", reason: "type" });
    } else if (v < MIN_FIRST_SPEAKER_WAIT_MS || v > MAX_FIRST_SPEAKER_WAIT_MS) {
      errors.push({ field: "firstSpeakerWaitMs", reason: "range" });
    } else {
      firstSpeakerWaitMs = v;
    }
    // Steht `firstSpeaker` selbst schon als Fehler da, genügt dieser eine Hinweis.
    if (firstSpeaker === "agent" && !errors.some((e) => e.field === "firstSpeaker")) {
      errors.push({ field: "firstSpeakerWaitMs", reason: "conflict" });
    }
  }

  let recording = false;
  if (body.recording !== undefined && body.recording !== null) {
    if (typeof body.recording === "boolean") recording = body.recording;
    else errors.push({ field: "recording", reason: "type" });
  }

  let overlayInput: Record<string, unknown> | undefined;
  if (body.overlay !== undefined && body.overlay !== null) {
    if (isPlainObject(body.overlay)) overlayInput = body.overlay;
    else errors.push({ field: "overlay", reason: "type" });
  }

  // Agent und alles, was von ihm abhängt
  let agent: ResolvedAgent | undefined;
  let overlay: Record<string, unknown> | undefined;
  let callerId = "";
  const agentId = body.agentId;
  if (agentId === undefined || agentId === null || agentId === "") {
    errors.push({ field: "agentId", reason: "required" });
  } else if (typeof agentId !== "string" || !Types.ObjectId.isValid(agentId)) {
    errors.push({ field: "agentId", reason: "type" });
  } else {
    const doc = await deps.loadAgentDoc(agentId);
    if (!doc) errors.push({ field: "agentId", reason: "not_found" });
    else if (doc.enabled === false) errors.push({ field: "agentId", reason: "disabled" });
    else if ((doc.mode ?? "agent") !== "agent") errors.push({ field: "agentId", reason: "passthrough" });
    else {
      const resolved = resolveWithOverlay(doc, overlayInput);
      for (const key of resolved.ignored) errors.push({ field: `overlay.${key}`, reason: "unknown" });
      for (const path of resolved.invalid) {
        errors.push({ field: `overlay.${path}`, reason: resolved.reasons[path] ?? "invalid" });
      }
      agent = resolved.agent;
      if (Object.keys(resolved.accepted).length) overlay = resolved.accepted;

      const caller = chooseCallerId(
        body.callerId,
        callerIdCandidates(agent.targetNumbers, deps.outboundCallerId),
      );
      if (caller.ok) callerId = caller.callerId;
      else errors.push({ field: "callerId", reason: caller.reason });

      // Der gebündelte Voice-Agent spricht seine Begrüßung selbst, sobald die Verbindung
      // steht — „erst zuhören“ lässt sich dort nicht steuern, also auch keine Mailbox erkennen.
      if (agent.voiceProvider === "deepgram") {
        if (body.voicemail !== undefined && body.voicemail !== null) {
          errors.push({ field: "voicemail", reason: "unsupported" });
        }
        if (body.firstSpeaker === "callee") errors.push({ field: "firstSpeaker", reason: "unsupported" });
      }
      // Ein Auftrag darf eine Aufnahme nicht gegen die Entscheidung am Agenten erzwingen.
      if (recording && !agent.recording.enabled) {
        errors.push({ field: "recording", reason: "disabled_for_agent" });
      }
    }
  }

  if (errors.length || !agent) return { ok: false, errors };
  return {
    ok: true,
    order: {
      agentId: agentId as string,
      agent,
      to,
      callerId,
      ...(overlay ? { overlay } : {}),
      ...(agentRef ? { agentRef } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ringTimeoutSec,
      notAfter,
      firstSpeaker,
      ...(firstSpeakerWaitMs !== undefined ? { firstSpeakerWaitMs } : {}),
      recording,
      ...(voicemail ? { voicemail } : {}),
    },
  };
}

/** Kurzfassung der Fehler für Protokoll und `message` der API-Antwort. */
export function describeErrors(errors: FieldError[]): string {
  return errors.map((e) => `${e.field} (${e.reason})`).join(", ");
}
