/**
 * Datenbankzugriff für ausgehende Aufträge (0.20.0).
 *
 * Der Auftrag IST das spätere Gespräch: ein `requests`-Dokument mit `direction: "outbound"`,
 * angelegt mit Status `queued` und ohne `startedAt`. API und Engine teilen nur die
 * Datenbank — die API legt an, liest und setzt höchstens `cancelRequestedAt`, alle
 * Zustandswechsel macht die Engine (Übergänge mit Ereignissen: db/repository.ts).
 */
import { Types } from "mongoose";

import { config } from "../config.js";
import { Agent } from "../db/models/Agent.js";
import { RequestModel } from "../db/models/Request.js";
import type { FirstSpeaker, ValidOrder } from "./order.js";
import type { VoicemailPlan } from "./voicemail.js";

/** Ein Auftrag, wie API und Engine ihn sehen. */
export interface StoredOrder {
  id: string;
  status: string;
  agentId: string;
  to: string;
  callerId: string;
  agentRef?: string;
  externalRef?: string;
  idempotencyKey?: string;
  overlay?: Record<string, unknown>;
  firstSpeaker: FirstSpeaker;
  /** Wartezeit auf das erste Wort (0.21.7), nur wenn der Auftrag sie nennt. */
  firstSpeakerWaitMs?: number;
  recording: boolean;
  /** Mailbox (0.21.2). Wie das Overlay nur, solange die Engine es braucht. */
  voicemail?: VoicemailPlan;
  ringTimeoutSec: number;
  notAfter: Date;
  createdAt: Date;
  startedAt?: Date;
  ringingAt?: Date;
  answeredAt?: Date;
  endedAt?: Date;
  durationSec?: number;
  ringSec?: number;
  endedReason?: string;
  cancelRequestedAt?: Date;
  /** Aufbewahrungsfrist abgelaufen (0.21.6): Ziel und Absender sind dann gelöscht. */
  contentExpiredAt?: Date;
}

function toStored(doc: Record<string, any>): StoredOrder {
  const o = doc.outbound ?? {};
  return {
    id: String(doc._id),
    status: doc.status,
    agentId: doc.agentId ? String(doc.agentId) : "",
    // Nach der Aufbewahrungsfrist (0.21.6) fehlen beide, `contentExpiredAt` sagt warum.
    to: doc.targetNumber,
    callerId: doc.callerNumber,
    ...(doc.agentRef ? { agentRef: doc.agentRef } : {}),
    ...(doc.externalRef ? { externalRef: doc.externalRef } : {}),
    ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}),
    ...(o.overlay && typeof o.overlay === "object" ? { overlay: o.overlay } : {}),
    firstSpeaker: o.firstSpeaker === "callee" ? "callee" : "agent",
    ...(typeof o.firstSpeakerWaitMs === "number" ? { firstSpeakerWaitMs: o.firstSpeakerWaitMs } : {}),
    recording: o.recording === true,
    ...(o.voicemail && typeof o.voicemail === "object"
      ? { voicemail: { message: typeof o.voicemail.message === "string" ? o.voicemail.message : null } }
      : {}),
    ringTimeoutSec: o.ringTimeoutSec ?? config.outbound.ringTimeoutSec,
    notAfter: new Date(o.notAfter),
    createdAt: new Date(doc.createdAt),
    ...(doc.startedAt ? { startedAt: new Date(doc.startedAt) } : {}),
    ...(o.ringingAt ? { ringingAt: new Date(o.ringingAt) } : {}),
    ...(doc.answeredAt ? { answeredAt: new Date(doc.answeredAt) } : {}),
    ...(doc.endedAt ? { endedAt: new Date(doc.endedAt) } : {}),
    ...(doc.durationSec !== undefined ? { durationSec: doc.durationSec } : {}),
    ...(doc.ringSec !== undefined ? { ringSec: doc.ringSec } : {}),
    ...(doc.endedReason ? { endedReason: doc.endedReason } : {}),
    ...(o.cancelRequestedAt ? { cancelRequestedAt: new Date(o.cancelRequestedAt) } : {}),
    ...(doc.contentExpiredAt ? { contentExpiredAt: new Date(doc.contentExpiredAt) } : {}),
  };
}

// ── Leser für die Prüfung ────────────────────────────────────────────────────

export async function loadAgentDoc(id: string): Promise<Record<string, any> | null> {
  return (await Agent.findById(id).lean()) as Record<string, any> | null;
}

/** Alle Nummern der Appliance: die Nummern sämtlicher Agenten und `OUTBOUND_CALLER_ID`. */
export async function ownNumbers(): Promise<string[]> {
  const numbers = (await Agent.distinct("targetNumbers")) as unknown[];
  return [...numbers, config.trunk.outboundCallerId].filter(
    (n): n is string => typeof n === "string" && n.length > 0,
  );
}

// ── API ──────────────────────────────────────────────────────────────────────

export class DuplicateKeyError extends Error {}

/** Legt den Auftrag an. Wirft DuplicateKeyError, wenn der `idempotencyKey` schon vergeben ist. */
export async function insertOrder(order: ValidOrder): Promise<StoredOrder> {
  try {
    const doc = await RequestModel.create({
      direction: "outbound",
      status: "queued",
      mode: "agent",
      agentId: new Types.ObjectId(order.agentId),
      // „Wer anruft“ bleibt die eigene Nummer, die Gegenseite ist das Ziel.
      callerNumber: order.callerId,
      targetNumber: order.to,
      remoteNumber: order.to,
      ...(order.agentRef ? { agentRef: order.agentRef } : {}),
      ...(order.agent.externalRef ? { externalRef: order.agent.externalRef } : {}),
      outbound: {
        ...(order.idempotencyKey ? { idempotencyKey: order.idempotencyKey } : {}),
        ...(order.overlay ? { overlay: order.overlay } : {}),
        firstSpeaker: order.firstSpeaker,
        ...(order.firstSpeakerWaitMs !== undefined ? { firstSpeakerWaitMs: order.firstSpeakerWaitMs } : {}),
        recording: order.recording,
        ...(order.voicemail ? { voicemail: { message: order.voicemail.message } } : {}),
        ringTimeoutSec: order.ringTimeoutSec,
        notAfter: order.notAfter,
      },
    });
    return toStored(doc.toObject());
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new DuplicateKeyError("idempotencyKey vergeben");
    throw err;
  }
}

export async function findOrder(id: string): Promise<StoredOrder | null> {
  if (!Types.ObjectId.isValid(id)) return null;
  const doc = await RequestModel.findOne({ _id: id, direction: "outbound" }).lean();
  return doc ? toStored(doc as Record<string, any>) : null;
}

export async function findOrderByKey(key: string): Promise<StoredOrder | null> {
  const doc = await RequestModel.findOne({ direction: "outbound", "outbound.idempotencyKey": key }).lean();
  return doc ? toStored(doc as Record<string, any>) : null;
}

/** Status, in denen ein Auftrag noch abgebrochen werden kann. */
const CANCELLABLE = ["queued", "preparing", "in_progress"];

/**
 * Abbruch anfordern: setzt nur `cancelRequestedAt`. Beendet wird in der Engine — sie hält
 * den Kanal und schreibt den Abschluss samt Ereignis.
 */
export async function requestCancel(
  id: string,
): Promise<{ found: false } | { found: true; accepted: boolean; order: StoredOrder }> {
  const order = await findOrder(id);
  if (!order) return { found: false };
  if (!CANCELLABLE.includes(order.status)) return { found: true, accepted: false, order };
  if (!order.cancelRequestedAt) {
    await RequestModel.updateOne(
      { _id: id, status: { $in: CANCELLABLE }, "outbound.cancelRequestedAt": null },
      { $set: { "outbound.cancelRequestedAt": new Date() } },
    );
  }
  return { found: true, accepted: true, order: (await findOrder(id)) ?? order };
}

// ── Engine ───────────────────────────────────────────────────────────────────

/** Den ältesten fälligen Auftrag atomar beanspruchen (`queued` → `preparing`). */
export async function claimNextOrder(now: Date): Promise<StoredOrder | null> {
  const doc = await RequestModel.findOneAndUpdate(
    {
      direction: "outbound",
      status: "queued",
      "outbound.notAfter": { $gt: now },
      "outbound.cancelRequestedAt": null,
    },
    { $set: { status: "preparing", "outbound.claimedAt": now } },
    { sort: { createdAt: 1 }, new: true },
  ).lean();
  return doc ? toStored(doc as Record<string, any>) : null;
}

/** Wartende Aufträge, deren Frist abgelaufen ist. */
export async function expiredOrderIds(now: Date): Promise<string[]> {
  const docs = await RequestModel.find(
    { direction: "outbound", status: "queued", "outbound.notAfter": { $lte: now } },
    { _id: 1 },
  ).lean();
  return docs.map((d) => String(d._id));
}

/** Wartende Aufträge mit angefordertem Abbruch. */
export async function cancelledQueuedIds(): Promise<string[]> {
  const docs = await RequestModel.find(
    { direction: "outbound", status: "queued", "outbound.cancelRequestedAt": { $ne: null } },
    { _id: 1 },
  ).lean();
  return docs.map((d) => String(d._id));
}

/** Welche der laufenden Aufträge sollen abgebrochen werden? */
export async function cancelRequestedAmong(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const docs = await RequestModel.find(
    { _id: { $in: ids }, "outbound.cancelRequestedAt": { $ne: null } },
    { _id: 1 },
  ).lean();
  return docs.map((d) => String(d._id));
}
