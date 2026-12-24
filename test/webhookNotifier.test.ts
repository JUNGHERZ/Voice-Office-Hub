import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { createEventRepo } from "../src/db/callRepo.js";
import * as repo from "../src/db/repository.js";
import { createNotifier, type Notifier } from "../src/webhooks/notifier.js";

// ── Test-Empfänger ────────────────────────────────────────────────────────────
interface Seen {
  raw: string;
  headers: IncomingMessage["headers"];
}
let seen: Seen[] = [];
let respond: (n: number) => { status: number } | "hang" = () => ({ status: 200 });

const server: Server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    seen.push({ raw, headers: req.headers });
    const out = respond(seen.length);
    if (out === "hang") return;
    res.writeHead(out.status);
    res.end("{}");
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`;
after(() => server.close());

function notifier(extra: Record<string, unknown> = {}): Notifier {
  seen = [];
  return createNotifier({ url, timeoutMs: 300, maxRetries: 3, backoffMs: () => 0, ...extra });
}

// 1 ─ Ohne WEBHOOK_URL entsteht kein ausgehender Verkehr.
test("Ohne URL kein ausgehender Verkehr", async () => {
  const n = notifier({ url: "" });
  n.emit("call.started", { call: { id: "req-1" } });
  await n.flush(100);
  assert.equal(seen.length, 0);
  assert.equal(n.pending(), 0);
});

// 2 ─ Header-Vertrag: Ereignisname, Zustell-ID und Signatur über den rohen Body.
test("Umschlag: X-VOH-Event, X-VOH-Delivery und Signatur", async () => {
  const n = notifier({ secret: "s3cr3t" });
  n.emit("call.started", { seq: 0, call: { id: "req-1" } });
  await n.flush(2000);
  assert.equal(seen.length, 1);
  const [ev] = seen;
  assert.equal(ev?.headers["x-voh-event"], "call.started");
  assert.ok(ev?.headers["x-voh-delivery"], "Zustell-ID vorhanden");
  const body = JSON.parse(ev?.raw ?? "{}");
  assert.equal(body.event, "call.started");
  assert.equal(body.call.id, "req-1");
  assert.ok(body.sentAt);
  const { signBody } = await import("../src/util/signature.js");
  assert.equal(ev?.headers["x-voh-signature"], signBody(ev?.raw ?? "", "s3cr3t"));
});

// 3 ─ 5xx wird wiederholt — mit identischer Zustell-ID, damit der Empfänger dedupliziert.
test("500 → Wiederholung mit gleicher X-VOH-Delivery, danach Erfolg", async () => {
  const n = notifier();
  respond = (i) => ({ status: i === 1 ? 500 : 200 });
  n.emit("call.ended", { seq: 1, call: { id: "req-2" } });
  await n.flush(2000);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.headers["x-voh-delivery"], seen[1]?.headers["x-voh-delivery"]);
  assert.equal(seen[0]?.raw, seen[1]?.raw, "identischer Body → identische Signatur");
});

// 4 ─ 4xx ist ein Vertragsfehler: nicht wiederholen.
test("400 → keine Wiederholung", async () => {
  const n = notifier();
  respond = () => ({ status: 400 });
  n.emit("call.ended", { seq: 1, call: { id: "req-3" } });
  await n.flush(1000);
  assert.equal(seen.length, 1);
});

// 5 ─ 429 gilt als „später nochmal", nicht als Vertragsfehler.
test("429 → Wiederholung", async () => {
  const n = notifier();
  respond = (i) => ({ status: i === 1 ? 429 : 200 });
  n.emit("call.ended", { seq: 1, call: { id: "req-4" } });
  await n.flush(2000);
  assert.equal(seen.length, 2);
});

// 6 ─ Die Warteschlange staut nicht, sie verwirft (und protokolliert das).
test("Warteschlangen-Limit verwirft statt zu stauen", async () => {
  const n = notifier({ queueLimit: 1, maxRetries: 0, timeoutMs: 60 });
  respond = () => "hang";
  for (let i = 0; i < 6; i++) n.emit("tool.called", { seq: i, call: { id: "req-5" } });
  // 4 Arbeiter laufen, genau EINES wartet — das sechste hat das fünfte verdrängt.
  assert.equal(n.pending(), 5);
  await n.flush(2000);
  respond = () => ({ status: 200 });
});

// 7 ─ Offene Zustellungen je Gespräch (0.21.6): Die Aufbewahrungsfrist wartet auf sie.
test("Offene Zustellung je Gespräch: vom Einreihen über die Wiederholung bis zur Zustellung", async () => {
  const n = notifier({ backoffMs: () => 150 });
  respond = (i) => ({ status: i === 1 ? 500 : 200 });
  n.emit("call.ended", { seq: 1, call: { id: "65c000000000000000000001" } });
  assert.deepEqual(n.pendingCallIds(), ["65c000000000000000000001"], "eingereiht");
  while (seen.length < 1) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(n.pendingCallIds(), ["65c000000000000000000001"], "wartet auf die Wiederholung");
  await n.flush(2000);
  assert.equal(seen.length, 2);
  assert.deepEqual(n.pendingCallIds(), [], "zugestellt");
  respond = () => ({ status: 200 });
});

test("Offene Zustellung endet auch mit Ablehnung, Aufgeben und Verwerfen", async () => {
  const rejected = notifier();
  respond = () => ({ status: 400 });
  rejected.emit("call.ended", { seq: 1, call: { id: "abgelehnt" } });
  await rejected.flush(1000);
  assert.deepEqual(rejected.pendingCallIds(), []);

  const givenUp = notifier({ maxRetries: 1 });
  respond = () => ({ status: 503 });
  givenUp.emit("call.ended", { seq: 1, call: { id: "aufgegeben" } });
  await givenUp.flush(1000);
  assert.equal(seen.length, 2, "erster Versuch und eine Wiederholung");
  assert.deepEqual(givenUp.pendingCallIds(), []);

  // 4 Arbeiter hängen, eines wartet: Das fünfte Ereignis wird vom sechsten verdrängt.
  const dropped = notifier({ queueLimit: 1, maxRetries: 0, timeoutMs: 60 });
  respond = () => "hang";
  for (let i = 0; i < 6; i++) dropped.emit("call.ended", { seq: 1, call: { id: `c-${i}` } });
  assert.deepEqual(dropped.pendingCallIds().sort(), ["c-0", "c-1", "c-2", "c-3", "c-5"]);
  await dropped.flush(2000);
  assert.deepEqual(dropped.pendingCallIds(), [], "nach dem letzten Versuch frei");
  respond = () => ({ status: 200 });
});

test("Zwei Ereignisse eines Gesprächs: offen, bis beide durch sind", async () => {
  const n = notifier();
  respond = (i) => (i === 1 ? { status: 200 } : "hang");
  n.emit("call.answered", { seq: 1, call: { id: "zwei" } });
  n.emit("call.ended", { seq: 2, call: { id: "zwei" } });
  while (seen.length < 2) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(n.pendingCallIds(), ["zwei"], "eines ist zugestellt, das andere hängt noch");
  respond = () => ({ status: 200 }); // die Wiederholung nach dem Timeout kommt durch
  await n.flush(2000);
  assert.deepEqual(n.pendingCallIds(), []);
});

// ── Repo-Dekorator ────────────────────────────────────────────────────────────

interface Recorded {
  event: string;
  payload: Record<string, any>;
}

function fakeSink(): { sink: Notifier; events: Recorded[] } {
  const events: Recorded[] = [];
  return {
    events,
    sink: {
      emit: (event, payload) => events.push({ event, payload }),
      flush: async () => {},
      pending: () => 0,
      pendingCallIds: () => [],
    },
  };
}

/** Repo-Attrappe mit derselben Modul-Form; nur die dekorierten Pfade werden aufgerufen. */
function fakeBase(): typeof repo {
  return {
    ...repo,
    createRequest: async () => "req-9",
    appendTranscript: async () => {},
    appendFunctionCall: async () => {},
    setRecording: async () => {},
    finalizeRequest: async () => {},
  } as typeof repo;
}

const endedDoc = {
  channelId: "chan-9",
  mode: "agent",
  callerNumber: "+49171",
  targetNumber: "+49236",
  agentRef: "cust-7",
  externalRef: "crm-42",
  resolverStatus: "ok",
  endedReason: "transfer",
  greetingText: "Guten Morgen bei Musterfirma.",
  startedAt: new Date("2026-08-21T09:00:00.000Z"),
  endedAt: new Date("2026-08-21T09:03:33.000Z"),
  durationSec: 213,
  language: "en",
  transcript: [{ t: 0, end: 2.4, speaker: "agent", text: "Hallo" }],
  functionCalls: [{ name: "transfer_call", status: "ok" }],
  transfer: { attempted: true, target: "+4930", connected: true },
  recording: { gridFsId: "abc", durationSec: 213 },
  metrics: { bargeIns: 1, toolCalls: 1, toolErrors: 0 },
};

// 7 ─ Ein Anruf: genau ein call.started und ein call.ended, aufsteigende seq, call.id überall.
test("Ein Anruf erzeugt call.started … call.ended mit aufsteigendem seq", async () => {
  const { sink, events } = fakeSink();
  const r = createEventRepo(fakeBase(), sink, { enabled: true, loadRequest: async () => endedDoc });

  const id = await r.createRequest({
    channelId: "chan-9",
    mode: "agent",
    callerNumber: "+49171",
    targetNumber: "+49236",
    agentRef: "cust-7",
    externalRef: "crm-42",
    resolverStatus: "ok",
  });
  await r.appendFunctionCall(id, {
    name: "transfer_call",
    status: "ok",
    requestedAt: new Date("2026-08-21T09:01:00.000Z"),
    completedAt: new Date("2026-08-21T09:01:02.000Z"),
  });
  await r.setRecording(id, { gridFsId: "abc" as never, filename: "req-9.wav", durationSec: 213 });
  await r.appendTranscript(id, { t: 0, speaker: "agent", text: "Hallo" });
  await r.finalizeRequest(id, "completed", { bargeIns: 1, toolCalls: 1, toolErrors: 0 });

  assert.deepEqual(
    events.map((e) => e.event),
    ["call.started", "tool.called", "recording.ready", "call.ended"],
    "kein Ereignis für appendTranscript",
  );
  assert.deepEqual(events.map((e) => e.payload.seq), [0, 1, 2, 3]);
  for (const e of events) {
    assert.equal(e.payload.call.id, "req-9", `call.id fehlt in ${e.event}`);
    assert.equal(e.payload.agentRef, "cust-7");
    // Anders als agentRef gilt externalRef immer — auch ohne Overlay-Hook (0.10.0).
    assert.equal(e.payload.externalRef, "crm-42", `externalRef fehlt in ${e.event}`);
  }
  const ended = events[3]?.payload as Record<string, any>;
  assert.equal(ended.call.durationSec, 213);
  assert.equal(ended.call.language, "en");
  assert.equal(ended.call.resolverStatus, "ok");
  assert.equal(ended.transcript.length, 1);
  assert.equal(ended.transfer.connected, true);
  assert.deepEqual(ended.recording, { available: true, durationSec: 213 });
  assert.equal(ended.metrics.bargeIns, 1);
  // Warum das Gespräch endete und was der Assistent eröffnet hat (0.10.0) — beides ist im
  // Nachhinein sonst nicht mehr belegbar.
  assert.equal(ended.call.endedReason, "transfer");
  assert.equal(ended.greetingText, "Guten Morgen bei Musterfirma.");
});

// 8 ─ Fehlgeschlagener Anruf meldet sich als eigenes Ereignis.
test("finalizeRequest(failed) → call.failed", async () => {
  const { sink, events } = fakeSink();
  const r = createEventRepo(fakeBase(), sink, { enabled: true, loadRequest: async () => endedDoc });
  const id = await r.createRequest({ channelId: "chan-9", mode: "agent" });
  await r.finalizeRequest(id, "failed", undefined, "failed");
  assert.deepEqual(events.map((e) => e.event), ["call.started", "call.failed"]);
});

// 8b ─ Vor der Annahme aufgelegt: KEIN call.failed. Der Empfänger würde daraus sonst eine
// Störung ableiten, obwohl nur jemand den Hörer aufgelegt hat. Das Ereignis entfällt aber
// auch nicht — call.started ist längst draußen und bliebe sonst unbeantwortet.
test("finalizeRequest(abandoned) → call.ended, erkennbar am endedReason", async () => {
  const { sink, events } = fakeSink();
  const r = createEventRepo(fakeBase(), sink, {
    enabled: true,
    loadRequest: async () => ({ ...endedDoc, endedReason: "abandoned", transcript: [] }),
  });
  const id = await r.createRequest({ channelId: "chan-10", mode: "agent" });
  await r.finalizeRequest(id, "abandoned", undefined, "abandoned");
  assert.deepEqual(events.map((e) => e.event), ["call.started", "call.ended"]);
  const ended = events[1].payload as any;
  assert.equal(ended.call.endedReason, "abandoned");
  assert.deepEqual(ended.transcript, []);
});

// 9 ─ Ohne konfigurierte URL ist der Dekorator gar nicht erst im Weg.
test("Ohne URL reicht der Dekorator das Repo unverändert durch", async () => {
  const { sink, events } = fakeSink();
  const base = fakeBase();
  const r = createEventRepo(base, sink, { enabled: false });
  assert.equal(r, base, "identische Referenz — kein Dekorator, kein Nachlesen");
  await r.createRequest({ channelId: "chan-9", mode: "agent" });
  assert.equal(events.length, 0);
});

// ── Ausgehende Anrufe (0.20.0) ───────────────────────────────────────────────

const outboundDoc = (extra: Record<string, unknown> = {}) => ({
  _id: "req-out",
  direction: "outbound",
  mode: "agent",
  status: "in_progress",
  agentId: "agent-1",
  callerNumber: "+4930123456",
  targetNumber: "+4915112345678",
  remoteNumber: "+4915112345678",
  agentRef: "lead-7",
  createdAt: new Date("2026-12-23T10:00:00.000Z"),
  outbound: { idempotencyKey: "k-1" },
  ...extra,
});

function outboundBase(over: Partial<typeof repo> = {}): typeof repo {
  return {
    ...fakeBase(),
    markDialing: async () => new Date("2026-12-23T10:00:05.000Z"),
    markRinging: async () => true,
    markAnswered: async () => new Date("2026-12-23T10:00:12.000Z"),
    failOrder: async () => true,
    failOrphanedRequests: async () => ["req-a", "req-b"],
    ...over,
  } as typeof repo;
}

test("Ausgehend: call.started beim Wählen, dann ringing, answered und ended — mit allen Zeitpunkten", async () => {
  const { sink, events } = fakeSink();
  let doc: Record<string, unknown> = outboundDoc();
  const r = createEventRepo(outboundBase(), sink, { enabled: true, loadRequest: async () => doc });

  await r.markDialing("req-out", "out-1");
  await r.markRinging("req-out");
  await r.markAnswered("req-out");
  doc = outboundDoc({
    status: "completed",
    startedAt: new Date("2026-12-23T10:00:05.000Z"),
    answeredAt: new Date("2026-12-23T10:00:12.000Z"),
    endedAt: new Date("2026-12-23T10:01:12.000Z"),
    durationSec: 60,
    ringSec: 7,
    endedReason: "callee",
  });
  await r.finalizeRequest("req-out", "completed", undefined, "callee");

  assert.deepEqual(events.map((e) => e.event), ["call.started", "call.ringing", "call.answered", "call.ended"]);
  assert.deepEqual(events.map((e) => e.payload.seq), [0, 1, 2, 3]);
  const started = events[0]!.payload;
  assert.equal(started.call.direction, "outbound");
  assert.equal(started.call.from, "+4930123456", "from = wer anruft (die eigene Nummer)");
  assert.equal(started.call.to, "+4915112345678");
  assert.equal(started.call.remoteNumber, "+4915112345678");
  assert.equal(started.call.channelId, "out-1");
  assert.equal(started.call.startedAt, "2026-12-23T10:00:05.000Z");
  assert.equal(started.agentRef, "lead-7");
  assert.ok(events[1]!.payload.call.ringingAt);
  assert.equal(events[2]!.payload.call.answeredAt, "2026-12-23T10:00:12.000Z");
  const ended = events[3]!.payload.call;
  assert.equal(ended.createdAt, "2026-12-23T10:00:00.000Z");
  assert.equal(ended.startedAt, "2026-12-23T10:00:05.000Z");
  assert.equal(ended.answeredAt, "2026-12-23T10:00:12.000Z");
  assert.equal(ended.durationSec, 60, "Dauer ab Annahme");
  assert.equal(ended.ringSec, 7);
  assert.equal(ended.endedReason, "callee");
  assert.equal(ended.idempotencyKey, "k-1");
});

test("Ausgehend: nicht angenommen → call.failed mit Grund, ohne answeredAt", async () => {
  const { sink, events } = fakeSink();
  let doc: Record<string, unknown> = outboundDoc();
  const r = createEventRepo(outboundBase(), sink, { enabled: true, loadRequest: async () => doc });
  await r.markDialing("req-out", "out-1");
  doc = outboundDoc({ status: "failed", startedAt: new Date("2026-12-23T10:00:05.000Z"), endedReason: "busy", durationSec: 0, ringSec: 3 });
  await r.finalizeRequest("req-out", "failed", undefined, "busy");
  assert.deepEqual(events.map((e) => e.event), ["call.started", "call.failed"]);
  const failed = events[1]!.payload.call;
  assert.equal(failed.endedReason, "busy");
  assert.equal("answeredAt" in failed, false);
  assert.equal(failed.startedAt, "2026-12-23T10:00:05.000Z");
});

test("Ausgehend: nie gewählt → nur call.failed, ohne call.started und ohne startedAt", async () => {
  const { sink, events } = fakeSink();
  const doc = outboundDoc({ status: "failed", endedReason: "expired" });
  const r = createEventRepo(outboundBase(), sink, { enabled: true, loadRequest: async () => doc });
  await r.failOrder("req-out", "expired");
  assert.deepEqual(events.map((e) => e.event), ["call.failed"]);
  const call = events[0]!.payload.call;
  assert.equal(call.endedReason, "expired");
  assert.equal(call.direction, "outbound");
  assert.equal(call.createdAt, "2026-12-23T10:00:00.000Z");
  assert.equal("startedAt" in call, false);
  assert.equal(call.idempotencyKey, "k-1");
  assert.equal(events[0]!.payload.seq, 0);

  const { sink: s2, events: e2 } = fakeSink();
  const noop = createEventRepo(outboundBase({ failOrder: async () => false }), s2, { enabled: true, loadRequest: async () => doc });
  assert.equal(await noop.failOrder("req-out", "expired"), false);
  assert.equal(e2.length, 0, "schon anderweitig beendet: kein zweites Ereignis");
});

test("Neustart: laufende Anrufe enden mit engine_restart und je einem call.failed", async () => {
  const { sink, events } = fakeSink();
  const r = createEventRepo(outboundBase(), sink, {
    enabled: true,
    loadRequest: async (id) => outboundDoc({ _id: id, status: "failed", endedReason: "engine_restart", startedAt: new Date("2026-12-23T10:00:05.000Z") }),
  });
  const ids = await r.failOrphanedRequests();
  assert.deepEqual(ids, ["req-a", "req-b"]);
  assert.deepEqual(events.map((e) => `${e.event}:${e.payload.call.id}:${e.payload.call.endedReason}`), [
    "call.failed:req-a:engine_restart",
    "call.failed:req-b:engine_restart",
  ]);
});

test("Eingehend: direction inbound und remoteNumber = Anrufer im Umschlag", async () => {
  const { sink, events } = fakeSink();
  const r = createEventRepo(fakeBase(), sink, { enabled: true, loadRequest: async () => endedDoc });
  await r.createRequest({ channelId: "chan-9", mode: "agent", callerNumber: "+49171", targetNumber: "+49236" });
  assert.equal(events[0]!.payload.call.direction, "inbound");
  assert.equal(events[0]!.payload.call.remoteNumber, "+49171");
});

// ── Testsitzungen (0.21.0) ──────────────────────────────────────────────────────────

test("Testsitzung: test steht in jedem Ereignis, Felder im call.failed — normale Anrufe ohne", async () => {
  const { sink, events } = fakeSink();
  const failedDoc = {
    ...endedDoc,
    test: true,
    endedReason: "invalid_overlay",
    fieldErrors: [{ field: "overlay.speak.provider", reason: "enum" }],
  };
  const r = createEventRepo(fakeBase(), sink, { enabled: true, loadRequest: async () => failedDoc });
  const id = await r.createRequest({ channelId: "chan-9", mode: "agent", test: true });
  await r.appendFunctionCall(id, { name: "termin_buchen", status: "ok" });
  await r.setRecording(id, { gridFsId: "abc" as never, filename: "req-9.wav", durationSec: 3 });
  await r.finalizeRequest(id, "failed", undefined, "invalid_overlay");
  assert.deepEqual(events.map((e) => e.event), ["call.started", "tool.called", "recording.ready", "call.failed"]);
  for (const e of events) assert.equal(e.payload.call.test, true, `test fehlt in ${e.event}`);
  const failed = events.at(-1)!.payload;
  assert.equal(failed.call.endedReason, "invalid_overlay");
  assert.deepEqual(failed.call.errors, [{ field: "overlay.speak.provider", reason: "enum" }]);

  // Nach einem Neustart rekonstruiert: das Kennzeichen kommt aus dem Dokument.
  const { sink: s2, events: e2 } = fakeSink();
  const rebuilt = createEventRepo(fakeBase(), s2, { enabled: true, loadRequest: async () => failedDoc });
  await rebuilt.finalizeRequest("req-x", "failed", undefined, "invalid_overlay");
  assert.equal(e2.at(-1)?.payload.call.test, true);

  const { sink: s3, events: e3 } = fakeSink();
  const plain = createEventRepo(fakeBase(), s3, { enabled: true, loadRequest: async () => endedDoc });
  const pid = await plain.createRequest({ channelId: "chan-9", mode: "agent" });
  await plain.finalizeRequest(pid, "completed");
  for (const e of e3) assert.equal("test" in e.payload.call, false, `${e.event} ohne test`);
  assert.equal("errors" in e3.at(-1)!.payload.call, false);
});
