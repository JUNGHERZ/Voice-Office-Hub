import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { Types } from "mongoose";

import {
  agentStatsPipeline,
  buildListFilter,
  dayKeys,
  listProjection,
  overviewPipeline,
  normalizeSort,
  safeTimeZone,
  searchClauses,
  shapeAgentStats,
  shapeOverview,
  sortStages,
} from "../src/admin/requestQuery.js";

test("Anrufliste: Zeitraum, Modus und Status landen im Filter", () => {
  const f = buildListFilter({
    mode: "agent",
    status: "completed",
    from: "2026-12-01T23:00:00.000Z",
    to: "2026-12-08T23:00:00.000Z",
  });
  assert.equal(f.mode, "agent");
  assert.equal(f.status, "completed");
  assert.deepEqual(f.startedAt, {
    $gte: new Date("2026-12-01T23:00:00.000Z"),
    $lt: new Date("2026-12-08T23:00:00.000Z"),
  });
});

test("Anrufliste: „ended“ heißt alles außer laufend, Unbekanntes wird ignoriert", () => {
  assert.deepEqual(buildListFilter({ status: "ended" }).status, { $ne: "in_progress" });
  const f = buildListFilter({ status: "irgendwas", mode: "fax", from: "kein Datum", agentId: "123", direction: "seitwärts" });
  assert.deepEqual(
    f,
    { startedAt: { $ne: null } },
    "ungültige Werte führen zu keinem Filter und keinem Fehler — nur nie gewählte Aufträge bleiben draußen",
  );
});

test("Anrufliste: nie gewählte Aufträge (ohne startedAt) erscheinen nicht, Richtung filterbar (0.20.0)", () => {
  assert.deepEqual(buildListFilter({}).startedAt, { $ne: null });
  assert.equal(buildListFilter({ direction: "outbound" }).direction, "outbound");
  assert.deepEqual(buildListFilter({ direction: "inbound" }).direction, { $ne: "outbound" }, "alte Dokumente ohne Feld sind eingehend");
});

test("Suche: Nummern mit Leerzeichen finden die gespeicherte Ziffernfolge", () => {
  const clauses = searchClauses("+49 151 0004");
  const rx = (clauses[0] as { callerNumber: RegExp }).callerNumber;
  assert.ok(rx.test("+4915100041822"));
  assert.ok(!rx.test("+4930100041822"));
  assert.equal(clauses.length, 3, "Anrufer, Ziel und Gegenseite");
  assert.ok((clauses[2] as { remoteNumber: RegExp }).remoteNumber.test("+4915100041822"));
});

test("Suche: „web“ findet Widget-Anrufe, Agent-Namen über ihre IDs", () => {
  const id = new Types.ObjectId();
  const clauses = searchClauses("Web", [id]);
  assert.deepEqual(clauses, [{ callerNumber: /^web-/ }, { agentId: { $in: [id] } }]);
});

test("Suche ohne möglichen Treffer → leeres Ergebnis statt ungefilterter Liste", () => {
  const f = buildListFilter({ q: "x" });
  assert.deepEqual(f.$or, [{ _id: null }]);
});

test("Sortierung: Voreinstellung wie im Mockup, unbekannter Schlüssel → Zeit", () => {
  assert.deepEqual(normalizeSort(), { key: "time", dir: -1 });
  assert.deepEqual(normalizeSort("agent"), { key: "agent", dir: 1 });
  assert.deepEqual(normalizeSort("first"), { key: "first", dir: 1 });
  assert.deepEqual(normalizeSort("dur"), { key: "dur", dir: -1 });
  assert.deepEqual(normalizeSort("dur", "asc"), { key: "dur", dir: 1 });
  assert.deepEqual(normalizeSort("kosten", "asc"), { key: "time", dir: 1 });
});

test("Sortierung: fehlende Messwerte ans Ende, Agent über die Namensreihenfolge", () => {
  const first = sortStages("first", 1);
  assert.deepEqual(first[0], {
    $addFields: { _sortKey: { $ifNull: ["$metrics.timeToFirstAudioMs", 1e12] } },
  });
  const order = [new Types.ObjectId(), new Types.ObjectId()];
  const agent = sortStages("agent", -1, order);
  assert.deepEqual(agent[0], { $addFields: { _sortKey: { $indexOfArray: [order, "$agentId"] } } });
  assert.deepEqual((agent[1] as { $sort: Record<string, number> }).$sort, { _sortKey: -1, startedAt: -1, _id: -1 });
});

test("Tage: Zeitraum in der Zeitzone des Clients, auch über die Zeitumstellung", () => {
  // Berlin, 2.–8. Dezember: Mitternacht lokal = 23:00 UTC am Vortag.
  const keys = dayKeys(new Date("2026-12-01T23:00:00Z"), new Date("2026-12-08T23:00:00Z"), "Europe/Berlin");
  assert.deepEqual(keys, ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
  // Ende März: Der Sonntag der Umstellung hat 23 Stunden — kein Tag fällt aus, keiner doppelt.
  const spring = dayKeys(new Date("2026-03-27T23:00:00Z"), new Date("2026-03-31T22:00:00Z"), "Europe/Berlin");
  assert.deepEqual(spring, ["2026-03-28", "2026-03-29", "2026-03-30", "2026-03-31"]);
});

test("Zeitzone: unbekannte Angabe fällt auf die des Servers zurück", () => {
  assert.equal(safeTimeZone("Europe/Berlin"), "Europe/Berlin");
  assert.notEqual(safeTimeZone("Mars/Olympus"), "Mars/Olympus");
  assert.ok(safeTimeZone(undefined));
});

test("Kennzahlen: Tage ohne Anruf als 0, Annahmequote ohne laufende Anrufe", () => {
  const a1 = new Types.ObjectId();
  const a2 = new Types.ObjectId();
  const names = new Map([[String(a1), "Empfang"], [String(a2), "Hotline"]]);
  const out = shapeOverview(
    {
      daily: [{ _id: "2026-12-02", count: 3 }, { _id: "2026-12-04", count: 1 }],
      status: [
        { _id: "completed", count: 3 },
        { _id: "abandoned", count: 1 },
        { _id: "in_progress", count: 2 },
      ],
      first: [{ n: 4, avg: 612.4, fast: 3, slow: 0 }],
      latency: [{ n: 4, avg: 900 }],
      latencyParts: [{ n: 3, total: 1000, think: 300, tts: 150 }],
      byAgent: [{ _id: a1, count: 4 }, { _id: a2, count: 1 }, { _id: null, count: 1 }],
    },
    ["2026-12-02", "2026-12-03", "2026-12-04"],
    names,
    1,
  );
  assert.deepEqual(out.daily.map((d) => d.count), [3, 0, 1]);
  assert.equal(out.total, 4);
  assert.deepEqual(out.answered, { completed: 3, ended: 4, pct: 75 });
  assert.equal(out.firstAnswer.avgMs, 612);
  assert.deepEqual(out.firstAnswer.buckets.map((b) => b.count), [3, 1, 0]);
  assert.deepEqual(out.latency.parts, [
    { key: "think", ms: 300 },
    { key: "sentence", ms: 550 },
    { key: "tts", ms: 150 },
  ]);
  assert.deepEqual(out.byAgent.map((a) => [a.name, a.count]), [["Empfang", 4], ["Weitere", 2]]);
});

test("Kennzahlen: leerer Zeitraum ergibt Nullen statt Fehler", () => {
  const out = shapeOverview(
    { daily: [], status: [], first: [], latency: [], latencyParts: [], byAgent: [] },
    ["2026-12-08"],
    new Map(),
  );
  assert.equal(out.total, 0);
  assert.equal(out.answered.pct, null);
  assert.equal(out.firstAnswer.avgMs, null);
  assert.deepEqual(out.latency.parts, []);
  assert.deepEqual(out.outbound, { total: 0, ended: 0, answered: 0, pct: null });
});

test("Kennzahlen: ausgehende Anrufe eigens gezählt, die bisherigen nur eingehend (0.20.0)", () => {
  const out = shapeOverview(
    {
      daily: [],
      status: [],
      first: [],
      latency: [],
      latencyParts: [],
      byAgent: [],
      outbound: [{ total: 5, ended: 4, answered: 3 }],
    },
    ["2026-12-08"],
    new Map(),
  );
  assert.deepEqual(out.outbound, { total: 5, ended: 4, answered: 3, pct: 75 });

  const pipeline = overviewPipeline(new Date("2026-12-01"), new Date("2026-12-08"), "Europe/Berlin");
  const facet = (pipeline[1] as { $facet: Record<string, Array<Record<string, unknown>>> }).$facet;
  for (const key of ["daily", "status", "first", "latency", "latencyParts", "byAgent"]) {
    assert.deepEqual(facet[key]?.[0], { $match: { direction: { $ne: "outbound" } } }, key);
  }
  assert.deepEqual(facet.outbound?.[0], { $match: { direction: "outbound" } });
  const agents = agentStatsPipeline(new Date("2026-12-01"), new Date("2026-12-08"), "Europe/Berlin");
  assert.deepEqual((agents[0] as { $match: Record<string, unknown> }).$match.direction, { $ne: "outbound" });
});

test("Kennzahlen je Agent: Tagesreihe, Quote, Ø Erste Antwort und Ø Antwortzeit", () => {
  const a1 = new Types.ObjectId();
  const a2 = new Types.ObjectId();
  const out = shapeAgentStats(
    {
      daily: [{ _id: { agent: a1, day: "2026-12-03" }, count: 2 }],
      totals: [
        { _id: a1, total: 2, completed: 1, ended: 2, firstAvg: 580.6, latencyAvg: 912.4 },
        { _id: a2, total: 1, completed: 0, ended: 0, firstAvg: null },
      ],
    },
    ["2026-12-02", "2026-12-03"],
  );
  assert.deepEqual(out[String(a1)], { daily: [0, 2], total: 2, answeredPct: 50, firstAvgMs: 581, latencyAvgMs: 912 });
  assert.deepEqual(
    out[String(a2)],
    { daily: [0, 0], total: 1, answeredPct: null, firstAvgMs: null, latencyAvgMs: null },
    "nur laufende Anrufe: keine Quote, keine Mittelwerte",
  );
});

test("Statistik ohne Testsitzungen (0.21.0): Übersicht und Agenten filtern test aus", () => {
  const pipeline = overviewPipeline(new Date("2026-12-01"), new Date("2026-12-08"), "Europe/Berlin");
  assert.deepEqual((pipeline[0] as { $match: Record<string, unknown> }).$match.test, { $ne: true });
  const agents = agentStatsPipeline(new Date("2026-12-01"), new Date("2026-12-08"), "Europe/Berlin");
  assert.deepEqual((agents[0] as { $match: Record<string, unknown> }).$match.test, { $ne: true });
  assert.equal(listProjection().test, 1, "die Anrufliste zeigt Testsitzungen markiert");
});
