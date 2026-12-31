import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { RequestModel } from "../src/db/models/Request.js";
import { callerIdCandidates, checkTargetNumber, chooseCallerId, isBlockedRange } from "../src/outbound/numbers.js";
import {
  checkOrder,
  DEFAULT_NOT_AFTER_MS,
  describeErrors,
  MAX_NOT_AFTER_MS,
  type OrderCheckDeps,
} from "../src/outbound/order.js";
import { DuplicateKeyError, type StoredOrder } from "../src/outbound/orderStore.js";
import {
  callLimits,
  cancelCallOrder,
  createCallOrder,
  findCallOrderByKey,
  getCallOrder,
  type ServiceDeps,
} from "../src/outbound/service.js";

const AGENT_ID = "65a000000000000000000001";
const NOW = new Date("2026-12-23T10:00:00Z");

const RULES = { allowedPrefixes: ["+49", "+43", "+41"], ownNumbers: ["+4930123456", "030999888"] };

// ── Nummern ───────────────────────────────────────────────────────────────────

test("Zielnummer: nur E.164 mit + und 8 bis 15 Ziffern", () => {
  for (const bad of ["015112345678", "112", "+49", "+0301234567", "+4915112345678901", 4915112345678, "+49 151 1234567"]) {
    assert.deepEqual(checkTargetNumber(bad, RULES), { ok: false, reason: "format" }, String(bad));
  }
  assert.deepEqual(checkTargetNumber("+4915112345678", RULES), { ok: true, number: "+4915112345678" });
});

test("Zielnummer: leere Freigabe erlaubt nichts, sonst nur freigegebene Vorwahlen", () => {
  assert.deepEqual(checkTargetNumber("+4915112345678", { ...RULES, allowedPrefixes: [] }), {
    ok: false,
    reason: "prefix_not_allowed",
  });
  assert.deepEqual(checkTargetNumber("+33612345678", RULES), { ok: false, reason: "prefix_not_allowed" });
  assert.equal(checkTargetNumber("+33612345678", { ...RULES, allowedPrefixes: ["+33"] }).ok, true);
});

test("Zielnummer: Deutschland nur 2–9 (ohne 700/900) und Mobilfunk 15/16/17", () => {
  for (const ok of ["+4930123456", "+49891234567", "+4915112345678", "+4916012345678", "+4917012345678"]) {
    assert.equal(isBlockedRange(ok.slice(1)), false, ok);
  }
  for (const blocked of ["+4990012345678", "+4970012345678", "+4913712345678", "+4918012345678", "+4919312345678", "+4911833000"]) {
    assert.equal(isBlockedRange(blocked.slice(1)), true, blocked);
    assert.deepEqual(checkTargetNumber(blocked, RULES), { ok: false, reason: "blocked_range" }, blocked);
  }
});

test("Zielnummer: Mehrwertbereiche in Österreich und der Schweiz gesperrt, andere Länder nicht", () => {
  assert.equal(isBlockedRange("43900123456"), true);
  assert.equal(isBlockedRange("43939123456"), true);
  assert.equal(isBlockedRange("436641234567"), false);
  assert.equal(isBlockedRange("41906123456"), true);
  assert.equal(isBlockedRange("41791234567"), false);
  assert.equal(isBlockedRange("33899123456"), false, "keine eingebaute Sperre für andere Länder");
});

test("Zielnummer: eigene Nummern der Appliance, auch national geschrieben", () => {
  assert.deepEqual(checkTargetNumber("+4930123456", RULES), { ok: false, reason: "own_number" });
  assert.deepEqual(checkTargetNumber("+4930999888", RULES), { ok: false, reason: "own_number" });
});

test("Absender: eigene externe Nummern und OUTBOUND_CALLER_ID, ohne Durchwahlen, ohne Dubletten", () => {
  assert.deepEqual(callerIdCandidates(["120", "030123456", "+4930123456"], "+4989000000"), ["+4930123456", "+4989000000"]);
  assert.deepEqual(callerIdCandidates(["120"], ""), []);
  const candidates = ["+4930123456", "+4989000000"];
  assert.deepEqual(chooseCallerId(undefined, candidates), { ok: true, callerId: "+4930123456" });
  assert.deepEqual(chooseCallerId("089000000", candidates), { ok: true, callerId: "+4989000000" });
  assert.deepEqual(chooseCallerId("+4940111222", candidates), { ok: false, reason: "not_allowed" });
  assert.deepEqual(chooseCallerId(undefined, []), { ok: false, reason: "unavailable" });
});

// ── Auftragsprüfung ───────────────────────────────────────────────────────────

function agentDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: AGENT_ID,
    name: "Aussendienst",
    mode: "agent",
    enabled: true,
    voiceProvider: "native",
    targetNumbers: ["+4930123456"],
    greeting: "Guten Tag",
    prompt: "Du rufst an.",
    ...overrides,
  };
}

function deps(overrides: Partial<OrderCheckDeps> = {}, doc: Record<string, unknown> | null = agentDoc()): OrderCheckDeps {
  return {
    loadAgentDoc: async (id) => (id === AGENT_ID ? doc : null),
    ownNumbers: async () => ["+4930123456"],
    now: () => NOW,
    allowedPrefixes: ["+49"],
    maxRingTimeoutSec: 30,
    outboundCallerId: "",
    ...overrides,
  };
}

test("Auftrag: gültig mit Vorgaben (15 Minuten, Klingeldauer, Agent zuerst, keine Aufnahme)", async () => {
  const res = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678" }, deps());
  assert.ok(res.ok);
  assert.equal(res.order.to, "+4915112345678");
  assert.equal(res.order.callerId, "+4930123456");
  assert.equal(res.order.ringTimeoutSec, 30);
  assert.equal(res.order.notAfter.getTime(), NOW.getTime() + DEFAULT_NOT_AFTER_MS);
  assert.equal(res.order.firstSpeaker, "agent");
  assert.equal(res.order.recording, false);
  assert.equal(res.order.overlay, undefined);
  assert.equal(res.order.agent.name, "Aussendienst");
});

test("Auftrag: unbekannte Felder werden abgelehnt — oben und im Overlay, mit Namen", async () => {
  const res = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", priority: 1, overlay: { greating: "Hallo" } },
    deps(),
  );
  assert.equal(res.ok, false);
  assert.ok(!res.ok);
  assert.deepEqual(
    res.errors.map((e) => `${e.field}:${e.reason}`).sort(),
    ["overlay.greating:unknown", "priority:unknown"],
  );
  assert.match(describeErrors(res.errors), /overlay\.greating \(unknown\)/);
});

test("Auftrag: managedBy lässt sich nicht über das Overlay setzen (0.20.4)", async () => {
  const res = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", overlay: { managedBy: "Fremd" } }, deps());
  assert.ok(!res.ok);
  assert.deepEqual(
    res.errors.map((e) => `${e.field}:${e.reason}`),
    ["overlay.managedBy:unknown"],
  );
});

test("Auftrag: alle Fehler auf einmal, ohne Werte im Grund", async () => {
  const res = await checkOrder(
    {
      to: "+4990012345678",
      ringTimeoutSec: 120,
      notAfter: new Date(NOW.getTime() - 1000).toISOString(),
      firstSpeaker: "both",
      recording: "yes",
      agentRef: "",
    },
    deps(),
  );
  assert.ok(!res.ok);
  const got = Object.fromEntries(res.errors.map((e) => [e.field, e.reason]));
  assert.deepEqual(got, {
    to: "blocked_range",
    agentRef: "type",
    ringTimeoutSec: "range",
    notAfter: "past",
    firstSpeaker: "enum",
    recording: "type",
    agentId: "required",
  });
});

test("Auftrag: notAfter höchstens 24 Stunden voraus, ringTimeoutSec ganzzahlig ab 5", async () => {
  const far = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", notAfter: new Date(NOW.getTime() + MAX_NOT_AFTER_MS + 1000).toISOString() },
    deps(),
  );
  assert.ok(!far.ok && far.errors.some((e) => e.field === "notAfter" && e.reason === "too_far"));
  const short = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", ringTimeoutSec: 4 }, deps());
  assert.ok(!short.ok && short.errors[0]?.reason === "range");
  const str = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", ringTimeoutSec: "20" }, deps());
  assert.ok(!str.ok && str.errors[0]?.reason === "type", "keine Umwandlung von Zeichenketten");
  const ok = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", ringTimeoutSec: 20, notAfter: "2026-12-23T12:00:00Z" },
    deps(),
  );
  assert.ok(ok.ok);
  assert.equal(ok.order.ringTimeoutSec, 20);
  assert.equal(ok.order.notAfter.toISOString(), "2026-12-23T12:00:00.000Z");
});

test("Auftrag: Agent fehlt, ist aus oder leitet nur durch", async () => {
  const reason = async (doc: Record<string, unknown> | null) => {
    const res = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678" }, deps({}, doc));
    assert.ok(!res.ok);
    return res.errors.find((e) => e.field === "agentId")?.reason;
  };
  assert.equal(await reason(null), "not_found");
  assert.equal(await reason(agentDoc({ enabled: false })), "disabled");
  assert.equal(await reason(agentDoc({ mode: "passthrough" })), "passthrough");
  const bad = await checkOrder({ agentId: "kein-objectid", to: "+4915112345678" }, deps());
  assert.ok(!bad.ok && bad.errors[0]?.field === "agentId" && bad.errors[0].reason === "type");
});

test("Auftrag: Absender muss eine eigene Nummer sein; ohne jede Nummer wird abgelehnt", async () => {
  const foreign = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", callerId: "+4940111222" }, deps());
  assert.ok(!foreign.ok && foreign.errors[0]?.field === "callerId" && foreign.errors[0].reason === "not_allowed");
  const none = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678" }, deps({}, agentDoc({ targetNumbers: ["121"] })));
  assert.ok(!none.ok && none.errors[0]?.reason === "unavailable");
  const fallback = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678" },
    deps({ outboundCallerId: "+4989000000" }, agentDoc({ targetNumbers: ["121"] })),
  );
  assert.ok(fallback.ok);
  assert.equal(fallback.order.callerId, "+4989000000");
});

test("Auftrag: Aufnahme nur, wenn der Agent sie erlaubt; erst zuhören nicht beim gebündelten Provider", async () => {
  const rec = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", recording: true },
    deps({}, agentDoc({ recording: { enabled: false } })),
  );
  assert.ok(!rec.ok && rec.errors[0]?.field === "recording" && rec.errors[0].reason === "disabled_for_agent");
  const dg = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", firstSpeaker: "callee" },
    deps({}, agentDoc({ voiceProvider: "deepgram" })),
  );
  assert.ok(!dg.ok && dg.errors[0]?.field === "firstSpeaker" && dg.errors[0].reason === "unsupported");
  const native = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", firstSpeaker: "callee", recording: true }, deps());
  assert.ok(native.ok);
  assert.equal(native.order.firstSpeaker, "callee");
  assert.equal(native.order.recording, true);
});

test("Auftrag: Overlay wird angewendet und übernommen, ungültige Werte mit Pfad abgelehnt", async () => {
  const ok = await checkOrder(
    {
      agentId: AGENT_ID,
      to: "+4915112345678",
      overlay: { greeting: "Hallo Frau Muster", transferTargets: [{ number: "+4930555666", label: "Zentrale" }] },
    },
    deps(),
  );
  assert.ok(ok.ok);
  assert.equal(ok.order.agent.greeting, "Hallo Frau Muster");
  assert.deepEqual(ok.order.overlay?.transferTargets, [{ number: "+4930555666", label: "Zentrale" }]);
  const entry = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", overlay: { transferTargets: ["+4930555666"] } },
    deps(),
  );
  assert.ok(!entry.ok && entry.errors[0]?.field === "overlay.transferTargets[0]", "ein ungültiger Eintrag lehnt ab");
  // Anlass je Ziel (0.21.12): Anders als eingehend lehnt ein ungültiger den Auftrag ab, wie jedes Feld.
  const withWhen = (when: unknown) =>
    checkOrder(
      { agentId: AGENT_ID, to: "+4915112345678", overlay: { transferTargets: [{ number: "+4930555666", label: "Zentrale", when }] } },
      deps(),
    );
  const occasion = await withWhen("Wenn die Person den Termin absagen will.");
  assert.ok(occasion.ok);
  const expected = [{ number: "+4930555666", label: "Zentrale", when: "die Person den Termin absagen will" }];
  assert.deepEqual(occasion.order.overlay?.transferTargets, expected, "so steht er im Auftrag");
  assert.deepEqual(occasion.order.agent.transferTargets, expected, "und so gilt er im Gespräch");
  const tooLong = await withWhen("x".repeat(201));
  assert.ok(!tooLong.ok);
  assert.deepEqual(tooLong.errors, [{ field: "overlay.transferTargets[0].when", reason: "maxlength" }]);
  const bad = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", overlay: { maxDurationSec: "lang" } }, deps());
  assert.ok(!bad.ok);
  assert.equal(bad.errors[0]?.field, "overlay.maxDurationSec");
  const notObject = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", overlay: "x" }, deps());
  assert.ok(!notObject.ok && notObject.errors[0]?.field === "overlay");
});

// Eigene Werkzeuge und MCP-Server abschalten (0.21.4): als leere Liste in jedem Auftrag.
const withTools = () =>
  agentDoc({
    tools: ["end_call"],
    customTools: [{ name: "termin_buchen", description: "Termin buchen", endpoint: { url: "https://crm.example/termin" } }],
    mcpServers: [{ name: "crm", url: "https://mcp.example.com/mcp" }],
  });

test("Auftrag: leere customTools und mcpServers schalten die Werkzeuge des Agenten ab (0.21.4)", async () => {
  const res = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", overlay: { customTools: [], mcpServers: [] } },
    deps({}, withTools()),
  );
  assert.ok(res.ok);
  assert.deepEqual(res.order.agent.customTools, []);
  assert.deepEqual(res.order.agent.mcpServers, []);
  assert.deepEqual(res.order.agent.tools, ["end_call"], "die eingebauten Werkzeuge aus tools bleiben");
  assert.deepEqual(res.order.overlay, { customTools: [], mcpServers: [] }, "so gespeichert, wie vor dem Wählen erneut geprüft");

  // Vor dem Wählen läuft dieselbe Prüfung mit dem gespeicherten Overlay noch einmal.
  const again = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", overlay: res.order.overlay },
    deps({}, withTools()),
  );
  assert.ok(again.ok);
  assert.deepEqual(again.order.agent.mcpServers, []);

  const one = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", overlay: { mcpServers: [] } },
    deps({}, withTools()),
  );
  assert.ok(one.ok);
  assert.deepEqual(one.order.agent.mcpServers, []);
  assert.deepEqual(one.order.agent.customTools.map((t) => t.name), ["termin_buchen"], "nur die genannte Liste entfällt");

  const none = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678" }, deps({}, withTools()));
  assert.ok(none.ok);
  assert.equal(none.order.agent.customTools.length, 1, "ohne die Felder unverändert");
  assert.equal(none.order.agent.mcpServers.length, 1);
});

test("Auftrag: customTools und mcpServers mit Inhalt oder ohne Liste werden abgelehnt wie bisher (0.21.4)", async () => {
  const filled = await checkOrder(
    {
      agentId: AGENT_ID,
      to: "+4915112345678",
      overlay: {
        customTools: [{ name: "x", description: "x", endpoint: { url: "https://a.example" } }],
        mcpServers: [{ name: "y", url: "https://b.example/mcp" }],
      },
    },
    deps({}, withTools()),
  );
  assert.ok(!filled.ok);
  assert.deepEqual(
    filled.errors.map((e) => `${e.field}:${e.reason}`).sort(),
    ["overlay.customTools:unknown", "overlay.mcpServers:unknown"],
  );
  for (const value of [null, {}, "", false]) {
    const res = await checkOrder(
      { agentId: AGENT_ID, to: "+4915112345678", overlay: { customTools: value } },
      deps({}, withTools()),
    );
    assert.ok(!res.ok, `customTools: ${JSON.stringify(value)}`);
    assert.deepEqual(res.errors.map((e) => `${e.field}:${e.reason}`), ["overlay.customTools:unknown"]);
  }
});

test("Auftrag: kein Objekt → body", async () => {
  for (const body of [undefined, null, "x", [1]]) {
    const res = await checkOrder(body, deps());
    assert.deepEqual(res, { ok: false, errors: [{ field: "body", reason: "type" }] });
  }
});

// ── Dienst (API) ──────────────────────────────────────────────────────────────

function stored(overrides: Partial<StoredOrder> = {}): StoredOrder {
  return {
    id: "65b000000000000000000001",
    status: "queued",
    agentId: AGENT_ID,
    to: "+4915112345678",
    callerId: "+4930123456",
    firstSpeaker: "agent",
    recording: false,
    ringTimeoutSec: 30,
    notAfter: new Date(NOW.getTime() + DEFAULT_NOT_AFTER_MS),
    createdAt: NOW,
    ...overrides,
  };
}

function service(overrides: Partial<ServiceDeps> = {}) {
  const inserted: unknown[] = [];
  const s: ServiceDeps = {
    enabled: () => true,
    check: deps(),
    insertOrder: async (order) => {
      inserted.push(order);
      return stored({ ...(order.idempotencyKey ? { idempotencyKey: order.idempotencyKey } : {}) });
    },
    findOrder: async () => null,
    findOrderByKey: async () => null,
    requestCancel: async () => ({ found: false }),
    ...overrides,
  };
  return { s, inserted };
}

test("API: ausgeschaltet → 403 outbound_disabled, ohne Prüfung", async () => {
  const { s, inserted } = service({ enabled: () => false });
  const res = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678" }, s);
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "outbound_disabled");
  assert.equal(inserted.length, 0);
});

test("API: gültiger Auftrag → 202 { id, status: queued }", async () => {
  const { s, inserted } = service();
  const res = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678" }, s);
  assert.equal(res.status, 202);
  assert.deepEqual(res.body, { id: "65b000000000000000000001", status: "queued" });
  assert.equal(inserted.length, 1);
});

test("API: unbekanntes Feld → 400 invalid_order mit Feldnamen, nichts angelegt", async () => {
  const { s, inserted } = service();
  const res = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678", overlay: { greating: "Hi" } }, s);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "invalid_order");
  assert.deepEqual(res.body.fields, [{ field: "overlay.greating", reason: "unknown" }]);
  assert.match(String(res.body.message), /overlay\.greating/);
  assert.equal(inserted.length, 0);
});

test("API: gleicher idempotencyKey → bestehender Auftrag (200); anderes Ziel → 409", async () => {
  const existing = stored({ idempotencyKey: "k-1", status: "in_progress" });
  const { s, inserted } = service({ findOrderByKey: async (k) => (k === "k-1" ? existing : null) });
  const same = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678", idempotencyKey: "k-1" }, s);
  assert.equal(same.status, 200);
  assert.deepEqual(same.body, { id: existing.id, status: "in_progress" });
  const other = await createCallOrder({ agentId: AGENT_ID, to: "+4915199999999", idempotencyKey: "k-1" }, s);
  assert.equal(other.status, 409);
  assert.equal(other.body.error, "idempotency_conflict");
  assert.equal(inserted.length, 0);
});

test("API: Wettlauf um denselben idempotencyKey → der zweite bekommt den ersten", async () => {
  let lookups = 0;
  const winner = stored({ idempotencyKey: "k-2" });
  const { s } = service({
    findOrderByKey: async () => (lookups++ === 0 ? null : winner),
    insertOrder: async () => {
      throw new DuplicateKeyError("vergeben");
    },
  });
  const res = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678", idempotencyKey: "k-2" }, s);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { id: winner.id, status: "queued" });
});

test("API: lesen und abbrechen", async () => {
  const order = stored({ status: "completed", answeredAt: NOW, endedReason: "callee", durationSec: 42, overlay: { greeting: "x" } });
  const { s } = service({
    findOrder: async (id) => (id === order.id ? order : null),
    requestCancel: async (id) =>
      id === order.id ? { found: true, accepted: false, order } : { found: false },
  });
  const got = await getCallOrder(order.id, s);
  assert.equal(got.status, 200);
  assert.equal(got.body.requestId, order.id);
  assert.equal(got.body.endedReason, "callee");
  assert.equal(got.body.direction, "outbound");
  assert.equal("overlay" in got.body, false, "das Overlay bleibt intern");
  assert.equal((await getCallOrder("65b0000000000000000000ff", s)).status, 404);
  const late = await cancelCallOrder(order.id, s);
  assert.equal(late.status, 409);
  assert.equal(late.body.error, "already_ended");
  assert.equal((await cancelCallOrder("65b0000000000000000000ff", s)).status, 404);

  const queued = stored();
  const { s: s2 } = service({
    requestCancel: async () => ({ found: true, accepted: true, order: { ...queued, cancelRequestedAt: NOW } }),
  });
  const ok = await cancelCallOrder(queued.id, s2);
  assert.equal(ok.status, 202);
  assert.equal(ok.body.cancelRequested, true);
});

test("API: nach der Aufbewahrungsfrist — Sicht ohne Nummern mit contentExpiredAt, Schlüssel bleibt vergeben (0.21.6)", async () => {
  const expiredAt = new Date("2027-12-24T03:00:00Z");
  const order = stored({
    idempotencyKey: "k-alt",
    status: "completed",
    endedReason: "callee",
    durationSec: 42,
    to: undefined as unknown as string,
    callerId: undefined as unknown as string,
    contentExpiredAt: expiredAt,
  });
  const { s, inserted } = service({
    findOrder: async (id) => (id === order.id ? order : null),
    findOrderByKey: async (k) => (k === "k-alt" ? order : null),
  });
  const got = await getCallOrder(order.id, s);
  assert.equal(got.status, 200);
  assert.equal(got.body.contentExpiredAt, expiredAt.toISOString());
  assert.equal(got.body.durationSec, 42, "Dauer bleibt");
  assert.equal(JSON.parse(JSON.stringify(got.body)).to, undefined, "kein Ziel mehr");

  // Gleicher Schlüssel, gleiches Ziel: nicht mehr vergleichbar, aber auch kein zweiter Anruf.
  const replay = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678", idempotencyKey: "k-alt" }, s);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, "idempotency_conflict");
  assert.match(String(replay.body.message), /Aufbewahrungsfrist/);
  assert.equal(inserted.length, 0);
});

// ── Nachfragen ohne Nebenwirkung (0.21.1) ─────────────────────────────────────────────

test("API: Auftrag über den idempotencyKey finden — gefunden, 404 oder 400, nie angelegt", async () => {
  const order = stored({ idempotencyKey: "termin-4711", status: "in_progress", overlay: { greeting: "x" } });
  const keys: string[] = [];
  const { s, inserted } = service({
    findOrderByKey: async (k) => {
      keys.push(k);
      return k === "termin-4711" ? order : null;
    },
  });
  const found = await findCallOrderByKey("termin-4711", s);
  assert.equal(found.status, 200);
  assert.equal(found.body.id, order.id);
  assert.equal(found.body.idempotencyKey, "termin-4711");
  assert.equal(found.body.status, "in_progress");
  assert.equal("overlay" in found.body, false, "das Overlay bleibt intern");

  const missing = await findCallOrderByKey("termin-0815", s);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, "not_found");

  for (const bad of [undefined, "", "   ", ["a", "b"], { $ne: "x" }]) {
    const res = await findCallOrderByKey(bad, s);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(res.body.error, "invalid_query");
  }
  assert.deepEqual(keys, ["termin-4711", "termin-0815"], "ungültige Schlüssel erreichen die Datenbank nicht");
  assert.equal(inserted.length, 0, "nichts angelegt");
});

test("API: Grenzen entsprechen der Prüfung — auch ausgeschaltet lesbar", () => {
  const limits = callLimits({ enabled: false, allowedPrefixes: ["+49", "+43"], maxConcurrent: 2, ringTimeoutSec: 30 });
  assert.deepEqual(limits, {
    enabled: false,
    allowedPrefixes: ["+49", "+43"],
    maxConcurrent: 2,
    minRingTimeoutSec: 5,
    maxRingTimeoutSec: 30,
    minFirstSpeakerWaitMs: 1000,
    maxFirstSpeakerWaitMs: 5000,
    defaultFirstSpeakerWaitMs: 3000,
    defaultNotAfterSec: 900,
    maxNotAfterSec: 86_400,
  });
});

// ── Mailbox (0.21.2) ──────────────────────────────────────────────────────────────────

test("Auftrag mit voicemail: Nachricht oder null, der Agent hört zuerst zu", async () => {
  const msg = await checkOrder(
    { agentId: AGENT_ID, to: "+4915112345678", voicemail: { message: "  Hier ist die Praxis Muster, bitte rufen Sie zurück.  " } },
    deps(),
  );
  assert.ok(msg.ok);
  assert.deepEqual(msg.order.voicemail, { message: "Hier ist die Praxis Muster, bitte rufen Sie zurück." });
  assert.equal(msg.order.firstSpeaker, "callee", "erkannt wird an der Ansage — also erst zuhören");

  const hangup = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", voicemail: { message: null } }, deps());
  assert.ok(hangup.ok);
  assert.deepEqual(hangup.order.voicemail, { message: null });

  const without = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", voicemail: null }, deps());
  assert.ok(without.ok);
  assert.equal("voicemail" in without.order, false, "null = wie ohne Feld");
  assert.equal(without.order.firstSpeaker, "agent");
});

test("Auftrag mit voicemail: falsche Form, fehlende Nachricht, Widerspruch und gebündelter Provider → Feldnamen", async () => {
  const fields = async (body: Record<string, unknown>, doc = agentDoc()) => {
    const res = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", ...body }, deps({}, doc));
    assert.equal(res.ok, false, JSON.stringify(body));
    return res.ok ? [] : res.errors.map((e) => `${e.field}:${e.reason}`).sort();
  };
  assert.deepEqual(await fields({ voicemail: "Bitte zurückrufen" }), ["voicemail:type"]);
  assert.deepEqual(await fields({ voicemail: {} }), ["voicemail.message:required"]);
  assert.deepEqual(await fields({ voicemail: { message: "" } }), ["voicemail.message:type"]);
  assert.deepEqual(await fields({ voicemail: { message: 42 } }), ["voicemail.message:type"]);
  assert.deepEqual(await fields({ voicemail: { message: "x".repeat(1001) } }), ["voicemail.message:length"]);
  assert.deepEqual(await fields({ voicemail: { message: "Hallo", mesage: "Tippfehler" } }), ["voicemail.mesage:unknown"]);
  assert.deepEqual(await fields({ voicemail: { message: "Hallo" }, firstSpeaker: "agent" }), ["firstSpeaker:conflict"]);
  assert.deepEqual(await fields({ voicemail: { message: "Hallo" } }, agentDoc({ voiceProvider: "deepgram" })), [
    "voicemail:unsupported",
  ]);
  assert.deepEqual(
    await fields({ voicemail: { message: "Hallo" }, firstSpeaker: "callee" }, agentDoc({ voiceProvider: "deepgram" })),
    ["firstSpeaker:unsupported", "voicemail:unsupported"],
  );
});

// ── Wartezeit auf das erste Wort (0.21.7) ─────────────────────────────────────────────

test("Auftrag mit firstSpeakerWaitMs: gilt mit callee und mit voicemail, ohne Angabe fehlt sie", async () => {
  const base = { agentId: AGENT_ID, to: "+4915112345678" };
  const callee = await checkOrder({ ...base, firstSpeaker: "callee", firstSpeakerWaitMs: 2000 }, deps());
  assert.ok(callee.ok);
  assert.equal(callee.order.firstSpeakerWaitMs, 2000);

  const mailbox = await checkOrder({ ...base, voicemail: { message: null }, firstSpeakerWaitMs: 2000 }, deps());
  assert.ok(mailbox.ok, "voicemail hört von selbst zuerst zu, firstSpeaker muss nicht dabeistehen");
  assert.equal(mailbox.order.firstSpeakerWaitMs, 2000);

  for (const edge of [1000, 5000]) {
    const res = await checkOrder({ ...base, firstSpeaker: "callee", firstSpeakerWaitMs: edge }, deps());
    assert.ok(res.ok, `${edge} liegt noch in der Spanne`);
  }
  for (const body of [{ ...base, firstSpeaker: "callee" }, { ...base, firstSpeaker: "callee", firstSpeakerWaitMs: null }, { ...base, firstSpeakerWaitMs: null }]) {
    const res = await checkOrder(body, deps());
    assert.ok(res.ok);
    assert.equal("firstSpeakerWaitMs" in res.order, false, "ohne Angabe gilt die Vorgabe der Engine");
  }
});

test("Auftrag mit firstSpeakerWaitMs: Spanne, Typ und Widerspruch → Feldnamen", async () => {
  const fields = async (body: Record<string, unknown>, doc = agentDoc()) => {
    const res = await checkOrder({ agentId: AGENT_ID, to: "+4915112345678", ...body }, deps({}, doc));
    assert.equal(res.ok, false, JSON.stringify(body));
    return res.ok ? [] : res.errors.map((e) => `${e.field}:${e.reason}`).sort();
  };
  for (const v of [999, 5001, 0, -2000]) {
    assert.deepEqual(await fields({ firstSpeaker: "callee", firstSpeakerWaitMs: v }), ["firstSpeakerWaitMs:range"], String(v));
  }
  for (const v of ["2000", 2000.5, true, {}]) {
    assert.deepEqual(await fields({ firstSpeaker: "callee", firstSpeakerWaitMs: v }), ["firstSpeakerWaitMs:type"], String(v));
  }
  // Spricht der Agent zuerst, hätte die Angabe keine Wirkung — abgelehnt statt übergangen.
  assert.deepEqual(await fields({ firstSpeakerWaitMs: 2000 }), ["firstSpeakerWaitMs:conflict"]);
  assert.deepEqual(await fields({ firstSpeaker: "agent", firstSpeakerWaitMs: 2000 }), ["firstSpeakerWaitMs:conflict"]);
  assert.deepEqual(await fields({ firstSpeakerWaitMs: 9000 }), ["firstSpeakerWaitMs:conflict", "firstSpeakerWaitMs:range"], "alle Fehler auf einmal");
  // Ist firstSpeaker selbst falsch, steht nur das da.
  assert.deepEqual(await fields({ firstSpeaker: "both", firstSpeakerWaitMs: 2000 }), ["firstSpeaker:enum"]);
  assert.deepEqual(await fields({ firstSpeaker: "agent", voicemail: { message: null }, firstSpeakerWaitMs: 2000 }), ["firstSpeaker:conflict"]);
  assert.deepEqual(
    await fields({ firstSpeaker: "callee", firstSpeakerWaitMs: 2000 }, agentDoc({ voiceProvider: "deepgram" })),
    ["firstSpeaker:unsupported"],
  );
});

test("API: firstSpeakerWaitMs geht an die Ablage und steht in GET /api/calls/:id, sonst fehlt das Feld", async () => {
  const { s, inserted } = service();
  const res = await createCallOrder({ agentId: AGENT_ID, to: "+4915112345678", firstSpeaker: "callee", firstSpeakerWaitMs: 2000 }, s);
  assert.equal(res.status, 202);
  assert.equal((inserted[0] as { firstSpeakerWaitMs?: number }).firstSpeakerWaitMs, 2000);

  const withWait = stored({ firstSpeaker: "callee", firstSpeakerWaitMs: 2000 });
  const { s: s2 } = service({ findOrder: async () => withWait });
  assert.equal((await getCallOrder(withWait.id, s2)).body.firstSpeakerWaitMs, 2000);
  const { s: s3 } = service({ findOrder: async () => stored({ firstSpeaker: "callee" }) });
  assert.equal("firstSpeakerWaitMs" in (await getCallOrder(withWait.id, s3)).body, false);
});

// Die Ablage läuft durch das Schema: Ein dort unbekanntes Feld fiele beim Speichern still heraus,
// und die Engine wartete drei Sekunden, obwohl der Auftrag zwei verlangt.
test("Auftrag: das Schema behält firstSpeakerWaitMs und setzt keinen Standard", () => {
  const doc = (outbound: Record<string, unknown>) =>
    new RequestModel({ direction: "outbound", status: "queued", outbound }).toObject() as { outbound: Record<string, unknown> };
  assert.equal(doc({ firstSpeaker: "callee", firstSpeakerWaitMs: 2000 }).outbound.firstSpeakerWaitMs, 2000);
  assert.equal("firstSpeakerWaitMs" in doc({ firstSpeaker: "callee" }).outbound, false);
});
