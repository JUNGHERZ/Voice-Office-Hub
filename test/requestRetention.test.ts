import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { Types } from "mongoose";

import {
  ENDED_STATUSES,
  expiredFilter,
  sweepRequests,
  type ExpiredCall,
  type RequestRetentionDeps,
  type RetentionKind,
} from "../src/db/requestRetention.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2027-12-24T12:00:00.000Z");

interface FakeCall {
  id: Types.ObjectId;
  endedDaysAgo: number;
  functionCalls?: boolean;
  recording?: boolean;
  contentExpiredAt?: Date;
  functionCallsExpiredAt?: Date;
}

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, "0"));
}

function call(n: number, endedDaysAgo: number, extra: Partial<FakeCall> = {}): FakeCall {
  return { id: oid(n), endedDaysAgo, ...extra };
}

/**
 * Datenbank-Attrappe: Sie wählt wie die echte Abfrage nach Ende, Art und Ausschluss. Wie die
 * Abfrage die Gespräche in Mongo trifft (Status, Ende, Anlage, Index), prüft der Lauf gegen eine
 * echte Datenbank; hier geht es um den Ablauf.
 */
function fakes(calls: FakeCall[], opts: { pending?: string[]; failRecording?: Set<string>; stuck?: Set<string> } = {}) {
  const seen = {
    finds: [] as Array<{ kind: RetentionKind; cutoff: Date; exclude: string[]; limit: number }>,
    deletedRecordings: [] as string[],
    clearedContent: [] as string[],
    clearedFunctionCalls: [] as string[],
    returned: [] as string[],
    pendingAsked: 0,
  };
  const byId = (id: Types.ObjectId) => calls.find((c) => c.id.equals(id)) as FakeCall;
  const deps: RequestRetentionDeps = {
    pendingCallIds: () => {
      seen.pendingAsked += 1;
      return opts.pending ?? [];
    },
    findExpired: async (kind, cutoff, exclude, limit) => {
      seen.finds.push({ kind, cutoff, exclude: exclude.map(String), limit });
      const skip = new Set(exclude.map(String));
      const rows = calls
        .filter((c) => NOW.getTime() - c.endedDaysAgo * DAY < cutoff.getTime())
        .filter((c) => (kind === "content" ? !c.contentExpiredAt : !c.functionCallsExpiredAt && c.functionCalls))
        .filter((c) => !skip.has(String(c.id)))
        .slice(0, limit);
      seen.returned.push(...rows.map((c) => String(c.id)));
      return rows.map((c) => ({ _id: c.id, ...(c.recording ? { recordingId: c.id } : {}), hasFunctionCalls: !!c.functionCalls }));
    },
    deleteRecording: async (id) => {
      if (opts.failRecording?.has(String(id))) throw new Error("GridFS nicht erreichbar");
      seen.deletedRecordings.push(String(id));
    },
    clearContent: async (batch: ExpiredCall[], now: Date) => {
      let n = 0;
      for (const b of batch) {
        if (opts.stuck?.has(String(b._id))) continue;
        const c = byId(b._id);
        c.contentExpiredAt = now;
        if (c.functionCalls) c.functionCallsExpiredAt ??= now;
        seen.clearedContent.push(String(b._id));
        n += 1;
      }
      return n;
    },
    clearFunctionCalls: async (ids, now) => {
      for (const id of ids) {
        byId(id).functionCallsExpiredAt = now;
        seen.clearedFunctionCalls.push(String(id));
      }
      return ids.length;
    },
  };
  return { deps, seen };
}

// Ohne Frist wird nicht einmal gelesen: das Verhalten von heute und der Standard.
test("Ohne REQUEST_TTL_DAYS und FUNCTION_CALL_TTL_DAYS passiert nichts", async () => {
  const f = fakes([call(1, 999, { functionCalls: true, recording: true })]);
  const res = await sweepRequests({ ttlDays: 0, functionCallTtlDays: 0, now: NOW, deps: f.deps });
  assert.deepEqual(res, { cleared: 0, functionCalls: 0, recordings: 0, failed: 0 });
  assert.equal(f.seen.finds.length, 0, "kein Zugriff auf die Datenbank");
  assert.equal(f.seen.pendingAsked, 0);
});

test("Abgelaufene Gespräche werden geleert, junge bleiben; der Stichtag liegt genau die Frist zurück", async () => {
  const calls = [call(1, 400), call(2, 366), call(3, 364), call(4, 10)];
  const f = fakes(calls);
  const res = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.deepEqual(f.seen.clearedContent, [String(oid(1)), String(oid(2))]);
  assert.equal(res.cleared, 2);
  assert.equal(f.seen.finds[0]?.kind, "content");
  assert.equal(f.seen.finds[0]?.cutoff.getTime(), NOW.getTime() - 365 * DAY);
  assert.equal(calls[2]?.contentExpiredAt, undefined, "einen Tag vor der Frist bleibt alles");
});

test("Die Aufnahme geht mit dem Inhalt; lässt sie sich nicht löschen, wartet das Gespräch", async () => {
  const calls = [call(1, 400, { recording: true }), call(2, 400, { recording: true }), call(3, 400)];
  const failing = new Set([String(oid(2))]);
  const f = fakes(calls, { failRecording: failing });
  const res = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.deepEqual(f.seen.deletedRecordings, [String(oid(1))]);
  assert.deepEqual(f.seen.clearedContent, [String(oid(1)), String(oid(3))]);
  assert.deepEqual(res, { cleared: 2, functionCalls: 0, recordings: 1, failed: 1 });
  assert.equal(calls[1]?.contentExpiredAt, undefined, "kein geleerter Inhalt neben einer Aufnahme");

  failing.clear();
  const again = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.deepEqual(again, { cleared: 1, functionCalls: 0, recordings: 1, failed: 0 });
});

test("Ein Gespräch, dessen Ereignis noch zugestellt wird, wartet bis nach der Zustellung", async () => {
  const calls = [call(1, 400), call(2, 400)];
  const pending = [String(oid(1)), "req-ohne-objectid"];
  const f = fakes(calls, { pending });
  await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.deepEqual(f.seen.finds[0]?.exclude, [String(oid(1))], "nur gültige Kennungen gehen in die Abfrage");
  assert.deepEqual(f.seen.clearedContent, [String(oid(2))]);

  pending.length = 0;
  await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.ok(calls[0]?.contentExpiredAt, "nach der Zustellung im nächsten Lauf");
});

test("Werkzeugdaten mit eigener, kürzerer Frist; der Rest des Gesprächs bleibt", async () => {
  const calls = [call(1, 40, { functionCalls: true }), call(2, 10, { functionCalls: true }), call(3, 40)];
  const f = fakes(calls);
  const res = await sweepRequests({ ttlDays: 365, functionCallTtlDays: 30, now: NOW, deps: f.deps });
  assert.deepEqual(f.seen.clearedFunctionCalls, [String(oid(1))]);
  assert.deepEqual(f.seen.clearedContent, []);
  assert.equal(res.functionCalls, 1);
  const fcFind = f.seen.finds.find((x) => x.kind === "functionCalls");
  assert.equal(fcFind?.cutoff.getTime(), NOW.getTime() - 30 * DAY);
});

test("Die eigene Frist wirkt nur, wenn sie kürzer ist, und auch ohne Frist für den Inhalt", async () => {
  const longer = fakes([call(1, 400, { functionCalls: true })]);
  await sweepRequests({ ttlDays: 30, functionCallTtlDays: 60, now: NOW, deps: longer.deps });
  assert.deepEqual([...new Set(longer.seen.finds.map((x) => x.kind))], ["content"]);
  assert.deepEqual(longer.seen.clearedContent, [String(oid(1))], "die Werkzeugdaten gehen mit dem Inhalt");

  const alone = fakes([call(1, 400, { functionCalls: true })]);
  const res = await sweepRequests({ ttlDays: 0, functionCallTtlDays: 30, now: NOW, deps: alone.deps });
  assert.deepEqual([...new Set(alone.seen.finds.map((x) => x.kind))], ["functionCalls"]);
  assert.deepEqual(res, { cleared: 0, functionCalls: 1, recordings: 0, failed: 0 });
});

test("Viele abgelaufene Gespräche: in Portionen, keines doppelt, höchstens 2000 je Lauf", async () => {
  const calls = Array.from({ length: 2500 }, (_, i) => call(i + 1, 400));
  const f = fakes(calls);
  const first = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.equal(first.cleared, 2000);
  assert.ok(f.seen.finds.every((x) => x.limit <= 200), "höchstens 200 je Abfrage");
  assert.equal(new Set(f.seen.clearedContent).size, f.seen.clearedContent.length, "keines doppelt");
  const second = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.equal(second.cleared, 500, "der Rest im nächsten Lauf");
});

test("Bleibt ein Gespräch beim Leeren stehen, kommt es im selben Lauf nicht wieder", async () => {
  // Volle erste Portion, damit eine zweite Abfrage folgt: Ohne Ausschluss käme es dort wieder.
  const calls = Array.from({ length: 201 }, (_, i) => call(i + 1, 400));
  const f = fakes(calls, { stuck: new Set([String(oid(1))]) });
  const res = await sweepRequests({ ttlDays: 365, now: NOW, deps: f.deps });
  assert.equal(res.cleared, 200);
  assert.equal(f.seen.finds.length, 2);
  assert.equal(f.seen.returned.filter((id) => id === String(oid(1))).length, 1, "nur einmal gelesen");
});

test("Abfrage: nur beendete Gespräche, Ende vor dem Stichtag, ohne Ende die Anlage davor", () => {
  const cutoff = new Date(NOW.getTime() - 365 * DAY);
  assert.deepEqual(ENDED_STATUSES, ["completed", "failed", "abandoned"], "queued, preparing und in_progress bleiben");
  assert.deepEqual(expiredFilter("content", cutoff), {
    contentExpiredAt: null,
    createdAt: { $lt: cutoff },
    $or: [{ endedAt: { $lt: cutoff } }, { endedAt: null }],
    status: { $in: ENDED_STATUSES },
  });
  const fc = expiredFilter("functionCalls", cutoff, [oid(7)]);
  assert.equal(fc.functionCallsExpiredAt, null);
  assert.deepEqual(fc["functionCalls.name"], { $exists: true }, "passt zum Teilindex");
  assert.deepEqual(fc._id, { $nin: [oid(7)] });
});
