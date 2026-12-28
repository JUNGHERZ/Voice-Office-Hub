/**
 * Ausgehende Anrufe als Dienst (0.20.0): anlegen, lesen, abbrechen. Seit 0.21.1 dazu: einen
 * Auftrag über seinen `idempotencyKey` finden und die Grenzen vorab abfragen.
 *
 * Die REST-Route ist nur eine dünne Hülle darum — ein späterer Zugang (etwa MCP) nutzt
 * dieselben Funktionen und damit dieselben Schranken.
 */
import { config } from "../config.js";
import { logger } from "../util/logger.js";
import {
  DEFAULT_FIRST_SPEAKER_WAIT_MS,
  MAX_FIRST_SPEAKER_WAIT_MS,
  MIN_FIRST_SPEAKER_WAIT_MS,
} from "./firstSpeaker.js";
import {
  checkOrder,
  DEFAULT_NOT_AFTER_MS,
  describeErrors,
  MAX_NOT_AFTER_MS,
  MIN_RING_TIMEOUT_SEC,
  type FieldError,
  type OrderCheckDeps,
} from "./order.js";
import {
  DuplicateKeyError,
  findOrder,
  findOrderByKey,
  insertOrder,
  loadAgentDoc,
  ownNumbers,
  requestCancel,
  type StoredOrder,
} from "./orderStore.js";

const log = logger.child({ mod: "outbound-api" });

export type ServiceResult =
  | { status: 200 | 202; body: Record<string, unknown> }
  | { status: 400 | 403 | 404 | 409; body: { error: string; message: string; [k: string]: unknown } };

export interface ServiceDeps {
  enabled: () => boolean;
  check: OrderCheckDeps;
  insertOrder: typeof insertOrder;
  findOrder: typeof findOrder;
  findOrderByKey: typeof findOrderByKey;
  requestCancel: typeof requestCancel;
}

export const defaultServiceDeps = (): ServiceDeps => ({
  enabled: () => config.outbound.enabled,
  check: {
    loadAgentDoc,
    ownNumbers,
    now: () => new Date(),
    allowedPrefixes: config.outbound.allowedPrefixes,
    maxRingTimeoutSec: config.outbound.ringTimeoutSec,
    outboundCallerId: config.trunk.outboundCallerId,
  },
  insertOrder,
  findOrder,
  findOrderByKey,
  requestCancel,
});

/** Öffentliche Sicht eines Auftrags (`GET /api/calls/:id`). Das Overlay bleibt intern. */
export function publicOrder(o: StoredOrder): Record<string, unknown> {
  return {
    id: o.id,
    // Eine ID für Auftrag und Gespräch: dieselbe ID wie `call.id` und unter /api/requests.
    requestId: o.id,
    status: o.status,
    direction: "outbound",
    agentId: o.agentId,
    ...(o.agentRef ? { agentRef: o.agentRef } : {}),
    ...(o.externalRef ? { externalRef: o.externalRef } : {}),
    ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}),
    to: o.to,
    callerId: o.callerId,
    firstSpeaker: o.firstSpeaker,
    ...(o.firstSpeakerWaitMs !== undefined ? { firstSpeakerWaitMs: o.firstSpeakerWaitMs } : {}),
    recording: o.recording,
    ringTimeoutSec: o.ringTimeoutSec,
    notAfter: o.notAfter.toISOString(),
    createdAt: o.createdAt.toISOString(),
    ...(o.startedAt ? { startedAt: o.startedAt.toISOString() } : {}),
    ...(o.ringingAt ? { ringingAt: o.ringingAt.toISOString() } : {}),
    ...(o.answeredAt ? { answeredAt: o.answeredAt.toISOString() } : {}),
    ...(o.endedAt ? { endedAt: o.endedAt.toISOString() } : {}),
    ...(o.durationSec !== undefined ? { durationSec: o.durationSec } : {}),
    ...(o.ringSec !== undefined ? { ringSec: o.ringSec } : {}),
    ...(o.endedReason ? { endedReason: o.endedReason } : {}),
    ...(o.cancelRequestedAt ? { cancelRequestedAt: o.cancelRequestedAt.toISOString() } : {}),
    ...(o.contentExpiredAt ? { contentExpiredAt: o.contentExpiredAt.toISOString() } : {}),
  };
}

const DISABLED: ServiceResult = {
  status: 403,
  body: { error: "outbound_disabled", message: "Ausgehende Anrufe sind ausgeschaltet (OUTBOUND_ENABLED)." },
};

/**
 * Gleicher Schlüssel, gleicher Anruf: Passt der neue Auftrag zum bestehenden (Agent und
 * Ziel), kommt der bestehende zurück. Weicht er ab, ist das ein Fehler des Aufrufers — ein
 * zweiter Anruf unter demselben Schlüssel wäre genau der Doppelstart, den er verhindern soll.
 */
function replay(existing: StoredOrder, body: Record<string, unknown>): ServiceResult {
  // Nach der Aufbewahrungsfrist (0.21.6) ist das Ziel gelöscht und nicht mehr vergleichbar.
  // Der Schlüssel bleibt vergeben: Ein zweiter Anruf darunter wäre wieder der Doppelstart.
  if (existing.contentExpiredAt) {
    return {
      status: 409,
      body: {
        error: "idempotency_conflict",
        message: "Der idempotencyKey gehört zu einem Auftrag, dessen Aufbewahrungsfrist abgelaufen ist; das Ziel ist gelöscht und nicht mehr vergleichbar.",
        id: existing.id,
      },
    };
  }
  if (existing.agentId === body.agentId && existing.to === body.to) {
    return { status: 200, body: { id: existing.id, status: existing.status } };
  }
  return {
    status: 409,
    body: {
      error: "idempotency_conflict",
      message: "Der idempotencyKey gehört zu einem Auftrag mit anderem Agenten oder Ziel.",
      id: existing.id,
    },
  };
}

function rejected(errors: FieldError[]): ServiceResult {
  return {
    status: 400,
    body: { error: "invalid_order", message: `Auftrag abgelehnt: ${describeErrors(errors)}`, fields: errors },
  };
}

export async function createCallOrder(body: unknown, deps: ServiceDeps = defaultServiceDeps()): Promise<ServiceResult> {
  if (!deps.enabled()) return DISABLED;
  const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  const key = typeof raw?.idempotencyKey === "string" && raw.idempotencyKey.trim() ? raw.idempotencyKey : undefined;
  if (raw && key) {
    const existing = await deps.findOrderByKey(key);
    if (existing) return replay(existing, raw);
  }

  const check = await checkOrder(body, deps.check);
  if (!check.ok) {
    log.info("Auftrag abgelehnt", { fields: describeErrors(check.errors) });
    return rejected(check.errors);
  }

  try {
    const order = await deps.insertOrder(check.order);
    log.info("Auftrag angelegt", {
      id: order.id,
      agent: check.order.agent.name,
      firstSpeaker: order.firstSpeaker,
      notAfter: order.notAfter.toISOString(),
    });
    return { status: 202, body: { id: order.id, status: order.status } };
  } catch (err) {
    // Zwei gleichzeitige Aufträge mit demselben Schlüssel: Der zweite bekommt den ersten.
    if (err instanceof DuplicateKeyError && key && raw) {
      const existing = await deps.findOrderByKey(key);
      if (existing) return replay(existing, raw);
    }
    throw err;
  }
}

export async function getCallOrder(id: string, deps: ServiceDeps = defaultServiceDeps()): Promise<ServiceResult> {
  const order = await deps.findOrder(id);
  if (!order) return { status: 404, body: { error: "not_found", message: "Kein ausgehender Auftrag mit dieser ID." } };
  return { status: 200, body: publicOrder(order) };
}

/**
 * Auftrag über seinen Schlüssel (0.21.1). Wer die Antwort auf `POST /api/calls` verloren hat,
 * fragt hier nach — anders als ein zweiter `POST` legt das nie etwas an. Gesucht wird der
 * Schlüssel genau so, wie er beim Anlegen kam.
 */
export async function findCallOrderByKey(key: unknown, deps: ServiceDeps = defaultServiceDeps()): Promise<ServiceResult> {
  if (typeof key !== "string" || !key.trim()) {
    return {
      status: 400,
      body: {
        error: "invalid_query",
        message: "idempotencyKey fehlt.",
        fields: [{ field: "idempotencyKey", reason: "required" }],
      },
    };
  }
  const order = await deps.findOrderByKey(key);
  if (!order) {
    return { status: 404, body: { error: "not_found", message: "Kein ausgehender Auftrag mit diesem idempotencyKey." } };
  }
  return { status: 200, body: publicOrder(order) };
}

/**
 * Grenzen für Aufträge (0.21.1), damit ein Auftraggeber sie schon beim Anlegen nennen kann
 * und nicht erst aus einer Ablehnung zur Uhrzeit des Anrufs erfährt. Dieselben Werte, gegen
 * die `checkOrder` prüft.
 */
export function callLimits(cfg: Pick<typeof config.outbound, "enabled" | "allowedPrefixes" | "maxConcurrent" | "ringTimeoutSec"> = config.outbound): Record<string, unknown> {
  return {
    enabled: cfg.enabled,
    allowedPrefixes: [...cfg.allowedPrefixes],
    maxConcurrent: cfg.maxConcurrent,
    minRingTimeoutSec: MIN_RING_TIMEOUT_SEC,
    maxRingTimeoutSec: cfg.ringTimeoutSec,
    minFirstSpeakerWaitMs: MIN_FIRST_SPEAKER_WAIT_MS,
    maxFirstSpeakerWaitMs: MAX_FIRST_SPEAKER_WAIT_MS,
    defaultFirstSpeakerWaitMs: DEFAULT_FIRST_SPEAKER_WAIT_MS,
    defaultNotAfterSec: DEFAULT_NOT_AFTER_MS / 1000,
    maxNotAfterSec: MAX_NOT_AFTER_MS / 1000,
  };
}

export async function cancelCallOrder(id: string, deps: ServiceDeps = defaultServiceDeps()): Promise<ServiceResult> {
  const res = await deps.requestCancel(id);
  if (!res.found) return { status: 404, body: { error: "not_found", message: "Kein ausgehender Auftrag mit dieser ID." } };
  if (!res.accepted) {
    return {
      status: 409,
      body: { error: "already_ended", message: "Der Auftrag ist bereits beendet.", status: res.order.status },
    };
  }
  log.info("Abbruch angefordert", { id });
  return { status: 202, body: { ...publicOrder(res.order), cancelRequested: true } };
}
