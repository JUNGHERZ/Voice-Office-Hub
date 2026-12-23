import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { writeCallEnd, type CallEndStore } from "../src/db/callEnd.js";
import type { CallEndStatus, CallMetrics } from "../src/db/repository.js";
import type { Logger } from "../src/util/logger.js";
import { waitFor } from "./helpers/fakes.js";

/**
 * Abschluss-Schreibvorgang (0.20.5): Der erste Versuch kehrt immer zurück, ein gescheiterter
 * wird mit derselben Endezeit nachgeholt, die Nacharbeit läuft genau einmal danach.
 */

function memLog() {
  const lines: Array<{ level: string; msg: string }> = [];
  const make = (): Logger => ({
    debug: (msg) => lines.push({ level: "debug", msg }),
    info: (msg) => lines.push({ level: "info", msg }),
    warn: (msg) => lines.push({ level: "warn", msg }),
    error: (msg) => lines.push({ level: "error", msg }),
    child: () => make(),
  });
  return { log: make(), lines };
}

/** Store, dessen erste `failures` Versuche scheitern. */
function store(failures: number) {
  const calls: Array<{ id: string; status: CallEndStatus; metrics?: CallMetrics; endedReason?: string; endedAt?: Date }> = [];
  let attempts = 0;
  const s: CallEndStore = {
    finalizeRequest: async (id, status, metrics, endedReason, endedAt) => {
      attempts++;
      if (attempts <= failures) throw new Error("MongoNetworkError: connection closed");
      calls.push({ id, status, metrics, endedReason, endedAt });
    },
  };
  return { s, calls, attempts: () => attempts };
}

const END = new Date("2026-12-23T19:00:00Z");

test("writeCallEnd: gelingt sofort → true, Endezeit übergeben, Nacharbeit einmal", async () => {
  const st = store(0);
  const { log } = memLog();
  let after = 0;
  const ok = await writeCallEnd(st.s, "r1", "completed", {
    metrics: { bargeIns: 2 } as CallMetrics,
    endedReason: "caller",
    log,
    now: () => END,
    onWritten: () => after++,
  });
  assert.equal(ok, true);
  assert.equal(after, 1);
  assert.deepEqual(st.calls, [{ id: "r1", status: "completed", metrics: { bargeIns: 2 }, endedReason: "caller", endedAt: END }]);
});

test("writeCallEnd: erster Versuch scheitert → false sofort, Nachholen mit derselben Endezeit", async () => {
  const st = store(2);
  const { log, lines } = memLog();
  let after = 0;
  const ok = await writeCallEnd(st.s, "r2", "failed", {
    endedReason: "busy",
    log,
    now: () => END,
    retryMs: [5, 5, 5],
    onWritten: () => after++,
  });
  assert.equal(ok, false, "kehrt zurück, ohne zu warten");
  assert.equal(after, 0, "Nacharbeit erst, wenn das Ende steht");
  await waitFor(() => after === 1);
  assert.equal(st.attempts(), 3);
  assert.equal(st.calls.length, 1);
  assert.equal(st.calls[0]?.endedAt, END, "Endezeit des ersten Versuchs");
  assert.ok(lines.some((l) => l.level === "info" && /nachgeholt/.test(l.msg)));
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(after, 1, "genau einmal");
});

test("writeCallEnd: scheitert jedes Mal → Fehler im Protokoll, keine Nacharbeit, wirft nie", async () => {
  const st = store(99);
  const { log, lines } = memLog();
  let after = 0;
  const ok = await writeCallEnd(st.s, "r3", "completed", { log, retryMs: [2, 2], onWritten: () => after++ });
  assert.equal(ok, false);
  await waitFor(() => lines.some((l) => l.level === "error"));
  assert.equal(st.attempts(), 3, "erster Versuch plus zwei Wiederholungen");
  assert.equal(after, 0);
});

test("writeCallEnd: eine werfende Nacharbeit bricht nichts ab", async () => {
  const st = store(0);
  const { log, lines } = memLog();
  const ok = await writeCallEnd(st.s, "r4", "completed", {
    log,
    onWritten: () => {
      throw new Error("kaputt");
    },
  });
  assert.equal(ok, true);
  assert.ok(lines.some((l) => l.level === "warn" && /Nacharbeit/.test(l.msg)));
});
