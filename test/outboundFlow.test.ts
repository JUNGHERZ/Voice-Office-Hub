import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import type { AriClient } from "ari-client";

import { config } from "../src/config.js";
import { runOutboundOrder, type OutboundCallDeps } from "../src/outbound/call.js";
import { dialOutbound, reasonFromCause, type DialOutcome } from "../src/outbound/dial.js";
import type { OrderCheckDeps } from "../src/outbound/order.js";
import type { StoredOrder } from "../src/outbound/orderStore.js";
import { startOutboundWorker, type OutboundWorkerDeps } from "../src/outbound/worker.js";
import { settle, waitFor } from "./helpers/fakes.js";

const AGENT_ID = "65a000000000000000000001";
const NOW = new Date("2026-12-23T10:00:00Z");

// ── Wählen ────────────────────────────────────────────────────────────────────

test("Wählen: Q.850-Code → Grund", () => {
  assert.equal(reasonFromCause(17), "busy");
  assert.equal(reasonFromCause(21), "rejected");
  assert.equal(reasonFromCause(16), "rejected");
  assert.equal(reasonFromCause(18), "no_answer");
  assert.equal(reasonFromCause(19), "no_answer");
  assert.equal(reasonFromCause(1), "unreachable");
  assert.equal(reasonFromCause(undefined), "unreachable");
});

class DialChannel {
  originated: Record<string, unknown> | undefined;
  hangups = 0;
  originateError?: Error;
  constructor(public readonly id = "out-1") {}
  async originate(opts: Record<string, unknown>) {
    if (this.originateError) throw this.originateError;
    this.originated = opts;
  }
  async hangup() {
    this.hangups++;
  }
}

function dial(channel: DialChannel, opts: { ringTimeoutSec?: number; signal?: AbortSignal; onRinging?: () => void } = {}) {
  const client = new EventEmitter();
  const promise = dialOutbound(client as unknown as AriClient, {
    channel: channel as never,
    to: "+4915112345678",
    callerId: "+4930123456",
    appArgs: "outbound,req-1",
    ringTimeoutSec: opts.ringTimeoutSec ?? 30,
    signal: opts.signal ?? new AbortController().signal,
    ...(opts.onRinging ? { onRinging: opts.onRinging } : {}),
  });
  return { client, promise };
}

test("Wählen: Originate über den Trunk mit Absender, Klingeln gemeldet, Annahme per StasisStart", async () => {
  const channel = new DialChannel();
  let ringing = 0;
  const { client, promise } = dial(channel, { onRinging: () => ringing++ });
  await settle();
  const o = channel.originated!;
  assert.equal(o.endpoint, `PJSIP/+4915112345678@${config.trunk.endpoint}`);
  assert.equal(o.app, config.ari.app);
  assert.equal(o.appArgs, "outbound,req-1");
  assert.equal(o.callerId, "4930123456");
  assert.equal(o.timeout, 40, "Asterisk-Netz unter der eigenen Uhr");
  assert.deepEqual(o.variables, {
    [`PJSIP_HEADER(add,${config.trunk.clipHeader})`]: `<sip:4930123456@${config.trunk.server}>`,
  });
  client.emit("ChannelStateChange", {}, { id: "anderer", state: "Ringing" });
  client.emit("ChannelStateChange", {}, { id: "out-1", state: "Ringing" });
  assert.equal(ringing, 1);
  client.emit("StasisStart", {}, { id: "out-1" });
  const res = await promise;
  assert.equal(res.kind, "answered");
  assert.equal(channel.hangups, 0);
  assert.equal(client.listenerCount("StasisStart"), 0, "Listener aufgeräumt");
});

test("Wählen: besetzt, abgelehnt, nicht erreichbar", async () => {
  for (const [cause, reason] of [[17, "busy"], [21, "rejected"], [34, "unreachable"]] as const) {
    const channel = new DialChannel();
    const { client, promise } = dial(channel);
    await settle();
    client.emit("ChannelDestroyed", { cause }, { id: "out-1" });
    assert.deepEqual(await promise, { kind: "failed", reason, cause });
  }
  const broken = new DialChannel();
  broken.originateError = new Error("Allocation failed");
  assert.deepEqual(await dial(broken).promise, { kind: "failed", reason: "unreachable" });
});

test("Wählen: eigene Klingeldauer → no_answer und auflegen", async () => {
  const channel = new DialChannel();
  const res = await dial(channel, { ringTimeoutSec: 0.03 }).promise;
  assert.deepEqual(res, { kind: "failed", reason: "no_answer" });
  await settle();
  assert.equal(channel.hangups, 1);
});

test("Wählen: Abbruch während des Klingelns → cancelled und auflegen", async () => {
  const channel = new DialChannel();
  const ctrl = new AbortController();
  const { promise } = dial(channel, { signal: ctrl.signal });
  await settle();
  ctrl.abort();
  assert.deepEqual(await promise, { kind: "failed", reason: "cancelled" });
  await settle();
  assert.equal(channel.hangups, 1);
  const already = new DialChannel();
  assert.deepEqual(await dial(already, { signal: AbortSignal.abort() }).promise, { kind: "failed", reason: "cancelled" });
  assert.equal(already.originated, undefined, "abgebrochen vor dem Wählen: kein Originate");
});

// ── Auftrag ausführen ─────────────────────────────────────────────────────────

function order(overrides: Partial<StoredOrder> = {}): StoredOrder {
  return {
    id: "req-1",
    status: "preparing",
    agentId: AGENT_ID,
    to: "+4915112345678",
    callerId: "+4930123456",
    firstSpeaker: "agent",
    recording: false,
    ringTimeoutSec: 30,
    notAfter: new Date(NOW.getTime() + 15 * 60_000),
    createdAt: NOW,
    ...overrides,
  };
}

function checkDeps(doc: Record<string, unknown> | null = {
  _id: AGENT_ID,
  name: "Aussendienst",
  mode: "agent",
  voiceProvider: "native",
  targetNumbers: ["+4930123456"],
  greeting: "Guten Tag",
  prompt: "Du rufst an.",
}): OrderCheckDeps {
  return {
    loadAgentDoc: async () => doc,
    ownNumbers: async () => ["+4930123456"],
    now: () => NOW,
    allowedPrefixes: ["+49"],
    maxRingTimeoutSec: 30,
    outboundCallerId: "",
  };
}

function flow(overrides: Partial<OutboundCallDeps> = {}, dialResult: DialOutcome = { kind: "failed", reason: "busy", cause: 17 }) {
  const log: string[] = [];
  let disposed = 0;
  const runs: unknown[] = [];
  const deps: Partial<OutboundCallDeps> = {
    now: () => NOW,
    check: () => checkDeps(),
    repo: {
      markDialing: async (id, channelId) => {
        log.push(`dialing:${id}:${channelId}`);
        return NOW;
      },
      markRinging: async () => {
        log.push("ringing");
        return true;
      },
      markAnswered: async () => {
        log.push("answered");
        return new Date(NOW.getTime() + 5000);
      },
      failOrder: async (id, reason) => {
        log.push(`fail:${reason}`);
        return true;
      },
      finalizeRequest: async (_id, status, _m, reason) => {
        log.push(`final:${status}:${reason}`);
      },
    },
    prepare: async () => ({
      localizer: { close() {} } as never,
      greeting: { agent: {} as never, text: "Guten Tag" },
      toolset: { definitions: [], dispatch: async () => ({ ok: true, result: {} }), close: async () => {} },
      metrics: {},
      dispose: async () => {
        disposed++;
      },
    }),
    dial: async (_client, opts) => {
      log.push(`dial:${opts.to}:${opts.appArgs}`);
      opts.onRinging?.();
      return dialResult;
    },
    runCall: async (_c, _ch, _agent, call, run) => {
      runs.push({ call, run });
      setTimeout(() => run.onEnded?.(), 5);
    },
    ...overrides,
  };
  const client = { Channel: () => ({ id: "out-1" }) } as unknown as AriClient;
  return { deps, client, log, runs, disposed: () => disposed };
}

test("Auftrag: abgebrochen oder verfallen, bevor etwas passiert → nur call.failed", async () => {
  const a = flow();
  await runOutboundOrder(a.client, order(), AbortSignal.abort(), a.deps);
  assert.deepEqual(a.log, ["fail:cancelled"]);
  const b = flow();
  await runOutboundOrder(b.client, order({ notAfter: NOW }), new AbortController().signal, b.deps);
  assert.deepEqual(b.log, ["fail:expired"]);
});

test("Auftrag: vor dem Wählen ungültig oder Vorbereitung gescheitert → preparation_failed, nie gewählt", async () => {
  const off = flow({ check: () => checkDeps(null) });
  await runOutboundOrder(off.client, order(), new AbortController().signal, off.deps);
  assert.deepEqual(off.log, ["fail:preparation_failed"]);

  const prep = flow({
    prepare: async () => {
      throw new Error('MCP-Server "crm" nicht erreichbar');
    },
  });
  await runOutboundOrder(prep.client, order(), new AbortController().signal, prep.deps);
  assert.deepEqual(prep.log, ["fail:preparation_failed"]);
});

test("Auftrag: Wählen scheitert → call.failed mit Grund, Vorbereitung aufgeräumt", async () => {
  const f = flow();
  await runOutboundOrder(f.client, order(), new AbortController().signal, f.deps);
  assert.deepEqual(f.log, ["dialing:req-1:out-1", "dial:+4915112345678:outbound,req-1", "ringing", "final:failed:busy"]);
  assert.equal(f.disposed(), 1);
});

test("Auftrag: Wählen scheitert und das Ende lässt sich nicht schreiben → kehrt trotzdem zurück, Ende nachgeholt (0.20.5)", async () => {
  let attempts = 0;
  const f = flow({ endWriteRetryMs: [5] });
  const repo = f.deps.repo!;
  f.deps.repo = {
    ...repo,
    finalizeRequest: async (id, status, metrics, reason, endedAt) => {
      attempts++;
      if (attempts === 1) throw new Error("MongoNetworkError");
      return repo.finalizeRequest(id, status, metrics, reason, endedAt);
    },
  };
  await runOutboundOrder(f.client, order(), new AbortController().signal, f.deps);
  assert.equal(f.disposed(), 1);
  assert.ok(!f.log.includes("final:failed:busy"), "erster Versuch gescheitert");
  await waitFor(() => f.log.includes("final:failed:busy"));
  assert.equal(attempts, 2);
});

test("Auftrag: Annahme nicht vermerkt → Gespräch läuft trotzdem (0.20.5)", async () => {
  const f = flow({}, { kind: "answered", channel: { id: "out-1" } as never });
  const repo = f.deps.repo!;
  f.deps.repo = {
    ...repo,
    markAnswered: async () => {
      throw new Error("MongoNetworkError");
    },
  };
  await runOutboundOrder(f.client, order(), new AbortController().signal, f.deps);
  assert.equal(f.runs.length, 1, "Gespräch geführt");
  const run = (f.runs[0] as { run: { answeredAt: number } }).run;
  assert.equal(run.answeredAt, NOW.getTime(), "Annahmezeit aus der Uhr der Engine");
});

test("Auftrag: Wählbeginn nicht vermerkt → Vorbereitung abgebaut, nicht gewählt (0.20.5)", async () => {
  const f = flow();
  const repo = f.deps.repo!;
  f.deps.repo = {
    ...repo,
    markDialing: async () => {
      throw new Error("MongoNetworkError");
    },
  };
  await assert.rejects(runOutboundOrder(f.client, order(), new AbortController().signal, f.deps), /MongoNetworkError/);
  assert.equal(f.disposed(), 1);
  assert.ok(!f.log.some((l) => l.startsWith("dial:")), "nicht gewählt");
});

test("Auftrag: schon anderweitig beendet (markDialing ohne Treffer) → nicht gewählt", async () => {
  const f = flow();
  f.deps.repo = { ...f.deps.repo!, markDialing: async () => null };
  await runOutboundOrder(f.client, order(), new AbortController().signal, f.deps);
  assert.deepEqual(f.log, []);
  assert.equal(f.disposed(), 1);
});

test("Auftrag: angenommen → Gespräch mit Vorbereitung, kehrt erst nach dem Ende zurück", async () => {
  const f = flow({}, { kind: "answered", channel: { id: "out-1" } as never });
  const ctrl = new AbortController();
  await runOutboundOrder(f.client, order({ firstSpeaker: "callee", recording: true }), ctrl.signal, f.deps);
  assert.deepEqual(f.log.slice(-1), ["answered"]);
  assert.equal(f.runs.length, 1);
  const { call, run } = f.runs[0] as { call: Record<string, unknown>; run: Record<string, unknown> };
  assert.deepEqual(call, { callerNumber: "+4930123456", remoteNumber: "+4915112345678" });
  assert.equal(run.requestId, "req-1");
  assert.equal(run.firstSpeaker, "callee");
  assert.equal(run.recording, true);
  assert.equal(run.cancelSignal, ctrl.signal);
  assert.equal(run.answeredAt, NOW.getTime() + 5000);
  assert.equal(f.disposed(), 0, "die Vorbereitung gehört jetzt dem Gespräch");
});

test("Auftrag: firstSpeakerWaitMs übersteht die Prüfung vor dem Wählen und erreicht das Gespräch (0.21.7)", async () => {
  const f = flow({}, { kind: "answered", channel: { id: "out-1" } as never });
  await runOutboundOrder(f.client, order({ firstSpeaker: "callee", firstSpeakerWaitMs: 2000 }), new AbortController().signal, f.deps);
  assert.equal((f.runs[0] as { run: Record<string, unknown> }).run.firstSpeakerWaitMs, 2000);

  const mailbox = flow({}, { kind: "answered", channel: { id: "out-1" } as never });
  await runOutboundOrder(
    mailbox.client,
    order({ firstSpeaker: "callee", voicemail: { message: null }, firstSpeakerWaitMs: 2000 }),
    new AbortController().signal,
    mailbox.deps,
  );
  assert.equal((mailbox.runs[0] as { run: Record<string, unknown> }).run.firstSpeakerWaitMs, 2000);

  const plain = flow({}, { kind: "answered", channel: { id: "out-1" } as never });
  await runOutboundOrder(plain.client, order({ firstSpeaker: "callee" }), new AbortController().signal, plain.deps);
  assert.equal("firstSpeakerWaitMs" in (plain.runs[0] as { run: Record<string, unknown> }).run, false);
});

test("Auftrag: fester Text im Overlay erlaubt den Rückfall bei misslungener Begrüßung", async () => {
  let fixed: boolean | undefined;
  const f = flow({
    prepare: async (_agent, opts) => {
      fixed = opts.fixedGreeting;
      throw new Error("egal");
    },
  });
  await runOutboundOrder(f.client, order({ overlay: { greeting: "Hallo Frau Muster" } }), new AbortController().signal, f.deps);
  assert.equal(fixed, true);
  await runOutboundOrder(f.client, order(), new AbortController().signal, f.deps);
  assert.equal(fixed, false);
});

// ── Auftragstakt ──────────────────────────────────────────────────────────────

function worker(overrides: Partial<OutboundWorkerDeps> = {}) {
  const queue = [order({ id: "a" }), order({ id: "b" }), order({ id: "c" })];
  const failed: string[] = [];
  const signals = new Map<string, AbortSignal>();
  const finish = new Map<string, () => void>();
  const w = startOutboundWorker(
    {} as AriClient,
    {
      now: () => NOW,
      maxConcurrent: 2,
      claimNext: async () => queue.shift() ?? null,
      expiredIds: async () => [],
      cancelledQueuedIds: async () => [],
      cancelRequestedAmong: async () => [],
      failOrder: async (id, reason) => {
        failed.push(`${id}:${reason}`);
        return true;
      },
      runOrder: (_c, o, signal) => {
        signals.set(o.id, signal);
        return new Promise<void>((resolve) => finish.set(o.id, resolve));
      },
      ...overrides,
    },
    { autoStart: false },
  );
  return { w, queue, failed, signals, finish };
}

test("Takt: höchstens OUTBOUND_MAX_CONCURRENT gleichzeitig, frei erst nach dem Ende", async () => {
  const t = worker();
  await t.w.tick();
  assert.equal(t.w.active(), 2);
  assert.deepEqual([...t.signals.keys()], ["a", "b"]);
  await t.w.tick();
  assert.equal(t.w.active(), 2, "kein dritter, solange zwei laufen");
  t.finish.get("a")!();
  await settle();
  assert.equal(t.w.active(), 1);
  await t.w.tick();
  assert.deepEqual([...t.signals.keys()], ["a", "b", "c"]);
  t.w.stop();
});

test("Takt: verfallene und abgebrochene wartende Aufträge beenden, laufende abbrechen", async () => {
  const t = worker({
    expiredIds: async () => ["x"],
    cancelledQueuedIds: async () => ["y"],
  });
  await t.w.tick();
  assert.deepEqual(t.failed, ["x:expired", "y:cancelled"]);
  assert.equal(t.signals.get("a")!.aborted, false);

  t.w.stop();

  let asked: string[] = [];
  const t2 = worker({ cancelRequestedAmong: async (ids) => ((asked = ids), ids.filter((id) => id === "b")) });
  await t2.w.tick(); // startet a und b
  await t2.w.tick(); // fragt nach Abbrüchen der laufenden
  assert.deepEqual(asked.sort(), ["a", "b"]);
  assert.equal(t2.signals.get("b")!.aborted, true);
  assert.equal(t2.signals.get("a")!.aborted, false);
  t2.w.stop();
});

test("Takt: ein Fehler der Datenbank beendet den Takt nicht", async () => {
  let calls = 0;
  const t = worker({
    expiredIds: async () => {
      calls++;
      if (calls === 1) throw new Error("Mongo weg");
      return [];
    },
  });
  await t.w.tick();
  assert.equal(t.w.active(), 0);
  await t.w.tick();
  assert.equal(t.w.active(), 2);
  t.w.stop();
});
