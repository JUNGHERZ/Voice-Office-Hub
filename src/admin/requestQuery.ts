/**
 * Abfrage-Bausteine der Anrufliste und der Kennzahlen (0.19.0).
 *
 * Bewusst reine Funktionen: Filter, Sortierung, Zeiträume und Kennzahlen-Pipelines sind
 * damit ohne Datenbank testbar, und die Routen bleiben dünn.
 */
import { Types, type PipelineStage } from "mongoose";

/** Sortierschlüssel der Anrufliste (Spalten der Tabelle). */
export const SORT_KEYS = ["time", "agent", "dur", "first", "latency"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

/** Status-Filter: die gespeicherten Werte plus „ended" = alles, was nicht mehr läuft. */
export const STATUS_FILTERS = ["in_progress", "completed", "failed", "abandoned", "ended"] as const;

/** Richtungs-Filter (0.20.0). Alte Dokumente haben kein Feld — sie sind eingehend. */
export const DIRECTION_FILTERS = ["inbound", "outbound"] as const;

/** Eingehend = alles außer ausgehend (Dokumente vor 0.20.0 kennen das Feld nicht). */
export const INBOUND = { direction: { $ne: "outbound" } } as const;

/**
 * Keine Testsitzungen (0.21.0): Ein getesteter Entwurf ist kein Anruf — er zählt in keiner
 * Statistik. In der Anrufliste bleibt er sichtbar (markiert), dort sucht man ihn.
 */
export const NOT_TEST = { test: { $ne: true } } as const;

export interface ListQuery {
  mode?: string;
  status?: string;
  direction?: string;
  /** ISO-Zeitpunkte; der Client rechnet die Tagesgrenzen in seiner Zeitzone. */
  from?: string;
  to?: string;
  q?: string;
  agentId?: string;
  sort?: string;
  dir?: string;
}

/** Fehlende Messwerte ans Ende einer aufsteigenden Sortierung (wie im Mockup). */
const MISSING_LAST = 1e12;

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Gültiges Datum aus einem Query-Parameter oder undefined. */
export function parseDate(v: unknown): Date | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Gültige ObjectId oder undefined — ein Tippfehler in der URL soll keinen 500 werfen. */
export function toObjectId(v: unknown): Types.ObjectId | undefined {
  return typeof v === "string" && Types.ObjectId.isValid(v) ? new Types.ObjectId(v) : undefined;
}

/**
 * Suchbedingungen für das Suchfeld („Nummer oder Agent …"). Nummern sind ohne Leerzeichen
 * gespeichert, getippt werden sie meist mit („+49 151 …") — gesucht wird deshalb mit den
 * Ziffern allein. „web" findet Anrufe aus dem Web-Widget (Kennung web-…).
 */
export function searchClauses(q: string, agentIds: Types.ObjectId[] = []): Record<string, unknown>[] {
  const term = q.trim();
  if (!term) return [];
  const clauses: Record<string, unknown>[] = [];
  const digits = term.replace(/\D/g, "");
  if (digits.length >= 2) {
    const rx = new RegExp(escapeRegex(digits));
    // remoteNumber (0.20.0): die Gegenseite — bei ausgehenden Anrufen steht dort das Ziel.
    clauses.push({ callerNumber: rx }, { targetNumber: rx }, { remoteNumber: rx });
  }
  if (/^web/i.test(term)) clauses.push({ callerNumber: /^web-/ });
  if (agentIds.length) clauses.push({ agentId: { $in: agentIds } });
  return clauses;
}

/** Mongo-Filter der Anrufliste. `agentIdsByName` = Agenten, deren Name zur Suche passt. */
export function buildListFilter(q: ListQuery, agentIdsByName: Types.ObjectId[] = []): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (q.mode === "agent" || q.mode === "passthrough") filter.mode = q.mode;
  if (q.status === "ended") filter.status = { $ne: "in_progress" };
  else if (q.status && (STATUS_FILTERS as readonly string[]).includes(q.status)) filter.status = q.status;
  if (q.direction === "outbound") filter.direction = "outbound";
  else if (q.direction === "inbound") Object.assign(filter, INBOUND);
  const from = parseDate(q.from);
  const to = parseDate(q.to);
  // Ausgehende Aufträge, die nie gewählt wurden (wartend, verfallen, abgebrochen), haben kein
  // `startedAt` — sie waren nie ein Anruf und gehören nicht in die Liste (0.20.0).
  filter.startedAt = from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lt: to } : {}) } : { $ne: null };
  const agentId = toObjectId(q.agentId);
  if (agentId) filter.agentId = agentId;
  if (q.q?.trim()) {
    const clauses = searchClauses(q.q, agentIdsByName);
    // Suche ohne möglichen Treffer (z. B. ein einzelner Buchstabe, der zu keinem Agenten
    // passt): leeres Ergebnis statt der ungefilterten Liste.
    filter.$or = clauses.length ? clauses : [{ _id: null }];
  }
  return filter;
}

export function normalizeSort(sort?: string, dir?: string): { key: SortKey; dir: 1 | -1 } {
  const key = (SORT_KEYS as readonly string[]).includes(sort ?? "") ? (sort as SortKey) : "time";
  // Ohne Angabe wie im Mockup: Namen und Antwortzeiten aufsteigend, sonst das Neueste zuerst.
  const fallback = key === "agent" || key === "first" || key === "latency" ? 1 : -1;
  const d = dir === "asc" ? 1 : dir === "desc" ? -1 : fallback;
  return { key, dir: d };
}

/**
 * Aggregations-Schritte für die Sortierung. Nach Agent wird über die Reihenfolge der
 * Namen sortiert (`agentOrder`, alphabetisch vorsortiert) — ohne $lookup über jedes
 * Anrufdokument. Fehlende Messwerte rutschen bei aufsteigender Sortierung ans Ende.
 */
export function sortStages(
  key: SortKey,
  dir: 1 | -1,
  agentOrder: Types.ObjectId[] = [],
): PipelineStage[] {
  const tie = { startedAt: -1, _id: -1 } as const;
  switch (key) {
    case "agent":
      return [
        { $addFields: { _sortKey: { $indexOfArray: [agentOrder, "$agentId"] } } },
        { $sort: { _sortKey: dir, ...tie } },
      ];
    case "dur":
      return [{ $sort: { durationSec: dir, ...tie } }];
    case "first":
      return [
        { $addFields: { _sortKey: { $ifNull: ["$metrics.timeToFirstAudioMs", MISSING_LAST] } } },
        { $sort: { _sortKey: dir, ...tie } },
      ];
    case "latency":
      return [
        { $addFields: { _sortKey: { $ifNull: ["$metrics.turnLatencyMs", MISSING_LAST] } } },
        { $sort: { _sortKey: dir, ...tie } },
      ];
    default:
      return [{ $sort: { startedAt: dir, _id: dir } }];
  }
}

/** Felder der Listenzeilen — ohne Transkript; mit `withLast` die letzte Äußerung (Live). */
export function listProjection(withLast = false): Record<string, unknown> {
  return {
    mode: 1,
    direction: 1,
    callerNumber: 1,
    targetNumber: 1,
    remoteNumber: 1,
    status: 1,
    startedAt: 1,
    answeredAt: 1,
    endedAt: 1,
    durationSec: 1,
    transcriptionStatus: 1,
    "recording.gridFsId": 1,
    "recording.durationSec": 1,
    "summary.status": 1,
    agentId: 1,
    language: 1,
    forwardedTo: 1,
    endedReason: 1,
    test: 1,
    // Aufbewahrungsfrist (0.21.6): Die Liste sagt „Nummer gelöscht" statt „unbekannt".
    contentExpiredAt: 1,
    "metrics.timeToFirstAudioMs": 1,
    "metrics.turnLatencyMs": 1,
    ...(withLast ? { lastTurn: { $arrayElemAt: ["$transcript", -1] } } : {}),
  };
}

/** Zeitzone für die Tagesgruppierung prüfen — Mongo bricht bei einer unbekannten ab. */
export function safeTimeZone(tz: unknown): string {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  if (typeof tz !== "string" || !tz.trim()) return fallback;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

/**
 * Kalendertage im Zeitraum [from, to) als YYYY-MM-DD in der Zeitzone `tz`. Gezählt wird
 * ab dem Mittag des ersten Tages: Ein Sommerzeit-Wechsel verschiebt ihn nie über eine
 * Tagesgrenze, anders als Mitternacht.
 */
export function dayKeys(from: Date, to: Date, tz: string): string[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const last = fmt.format(new Date(to.getTime() - 1));
  const keys: string[] = [];
  for (let t = from.getTime() + 12 * 3600_000; keys.length < 400; t += 86_400_000) {
    const key = fmt.format(new Date(t));
    if (key > last) break;
    if (keys[keys.length - 1] !== key) keys.push(key);
  }
  return keys;
}

/** Tagesschlüssel eines Zeitpunkts in der Aggregation. */
export function dayExpr(tz: string): Record<string, unknown> {
  return { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: tz } };
}

/** Grenzen der Verteilung „Erste Antwort" in Millisekunden. */
export const FIRST_BUCKETS = { fast: 800, slow: 1500 } as const;

/**
 * Kennzahlen eines Zeitraums in einem Durchlauf ($facet). Alle bisherigen Kennzahlen zählen
 * nur eingehende Anrufe (0.20.0): Ein nicht angenommener ausgehender Anruf ist kein verpasster
 * Anrufer, und die Erste Antwort enthält dort das Warten auf die Gegenseite. Ausgehende
 * Anrufe bekommen eine eigene Zusammenfassung.
 */
export function overviewPipeline(from: Date, to: Date, tz: string): PipelineStage[] {
  const first = "$metrics.timeToFirstAudioMs";
  const inbound = { $match: INBOUND };
  const answered = { $eq: [{ $type: "$answeredAt" }, "date"] };
  const ended = { $ne: ["$status", "in_progress"] };
  return [
    { $match: { startedAt: { $gte: from, $lt: to }, ...NOT_TEST } },
    {
      $facet: {
        daily: [inbound, { $group: { _id: dayExpr(tz), count: { $sum: 1 } } }],
        status: [inbound, { $group: { _id: "$status", count: { $sum: 1 } } }],
        first: [
          inbound,
          { $match: { "metrics.timeToFirstAudioMs": { $gt: 0 } } },
          {
            $group: {
              _id: null,
              n: { $sum: 1 },
              avg: { $avg: first },
              fast: { $sum: { $cond: [{ $lt: [first, FIRST_BUCKETS.fast] }, 1, 0] } },
              slow: { $sum: { $cond: [{ $gt: [first, FIRST_BUCKETS.slow] }, 1, 0] } },
            },
          },
        ],
        latency: [
          inbound,
          { $match: { "metrics.turnLatencyMs": { $gt: 0 } } },
          { $group: { _id: null, n: { $sum: 1 }, avg: { $avg: "$metrics.turnLatencyMs" } } },
        ],
        // Aufschlüsselung nur über Anrufe, die alle drei Anteile kennen — sonst ergäben die
        // Teile nicht die Summe (der gebündelte Voice-Agent meldet nur die Gesamtzeit).
        latencyParts: [
          inbound,
          {
            $match: {
              "metrics.turnLatencyMs": { $gt: 0 },
              "metrics.turnThinkMs": { $gte: 0 },
              "metrics.turnTtsMs": { $gte: 0 },
            },
          },
          {
            $group: {
              _id: null,
              n: { $sum: 1 },
              total: { $avg: "$metrics.turnLatencyMs" },
              think: { $avg: "$metrics.turnThinkMs" },
              tts: { $avg: "$metrics.turnTtsMs" },
            },
          },
        ],
        byAgent: [inbound, { $group: { _id: "$agentId", count: { $sum: 1 } } }, { $sort: { count: -1 } }],
        // Ausgehend: gewählt, beendet, davon angenommen (laufende haben noch kein Ergebnis).
        outbound: [
          { $match: { direction: "outbound" } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              ended: { $sum: { $cond: [ended, 1, 0] } },
              answered: { $sum: { $cond: [{ $and: [answered, ended] }, 1, 0] } },
            },
          },
        ],
      },
    },
  ];
}

/** Kennzahlen je Agent: Anrufe pro Tag, Annahmequote, Ø Erste Antwort. */
export function agentStatsPipeline(from: Date, to: Date, tz: string): PipelineStage[] {
  return [
    // Nur eingehend (0.20.0) — die Annahmequote meint verpasste Anrufer.
    { $match: { startedAt: { $gte: from, $lt: to }, agentId: { $ne: null }, ...INBOUND, ...NOT_TEST } },
    {
      $facet: {
        daily: [{ $group: { _id: { agent: "$agentId", day: dayExpr(tz) }, count: { $sum: 1 } } }],
        totals: [
          {
            $group: {
              _id: "$agentId",
              total: { $sum: 1 },
              completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
              ended: { $sum: { $cond: [{ $ne: ["$status", "in_progress"] }, 1, 0] } },
              firstAvg: { $avg: "$metrics.timeToFirstAudioMs" },
              latencyAvg: { $avg: "$metrics.turnLatencyMs" },
            },
          },
        ],
      },
    },
  ];
}

/** Anteil in ganzen Prozent; null, wenn es nichts zu teilen gibt. */
export function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

interface FacetCount {
  _id: unknown;
  count: number;
}

export interface OverviewFacets {
  daily: FacetCount[];
  status: FacetCount[];
  first: Array<{ n: number; avg: number; fast: number; slow: number }>;
  latency: Array<{ n: number; avg: number }>;
  latencyParts: Array<{ n: number; total: number; think: number; tts: number }>;
  byAgent: FacetCount[];
  /** Fehlt bei Antworten älterer Aufrufer (Tests) — dann 0. */
  outbound?: Array<{ total: number; ended: number; answered: number }>;
}

/**
 * Rohdaten des $facet in die Antwort der Kennzahlen-API übersetzen. „Angenommen" zählt
 * die abgeschlossenen unter den beendeten Anrufen — laufende fließen nicht ein, sie haben
 * noch kein Ergebnis.
 */
export function shapeOverview(
  facets: OverviewFacets,
  days: string[],
  agentNames: Map<string, string>,
  topAgents = 3,
) {
  const perDay = new Map(facets.daily.map((d) => [String(d._id), d.count]));
  const daily = days.map((date) => ({ date, count: perDay.get(date) ?? 0 }));
  const total = daily.reduce((s, d) => s + d.count, 0);

  const byStatus = new Map(facets.status.map((s) => [String(s._id), s.count]));
  const completed = byStatus.get("completed") ?? 0;
  const ended = completed + (byStatus.get("failed") ?? 0) + (byStatus.get("abandoned") ?? 0);

  const f = facets.first[0];
  const firstAnswer = f
    ? {
        n: f.n,
        avgMs: Math.round(f.avg),
        buckets: [
          { key: "fast", count: f.fast },
          { key: "mid", count: f.n - f.fast - f.slow },
          { key: "slow", count: f.slow },
        ],
      }
    : { n: 0, avgMs: null, buckets: [] };

  const l = facets.latency[0];
  const p = facets.latencyParts[0];
  const parts = p
    ? (() => {
        const think = Math.max(0, p.think);
        const tts = Math.max(0, p.tts);
        const sentence = Math.max(0, p.total - think - tts);
        return [
          { key: "think", ms: Math.round(think) },
          { key: "sentence", ms: Math.round(sentence) },
          { key: "tts", ms: Math.round(tts) },
        ];
      })()
    : [];

  const ranked = facets.byAgent.map((a) => ({
    agentId: a._id ? String(a._id) : null,
    name: (a._id && agentNames.get(String(a._id))) || "Ohne Agent",
    count: a.count,
  }));
  const byAgent = ranked.slice(0, topAgents);
  const rest = ranked.slice(topAgents).reduce((s, a) => s + a.count, 0);
  if (rest > 0) byAgent.push({ agentId: null, name: "Weitere", count: rest });

  const o = facets.outbound?.[0];
  return {
    total,
    daily,
    answered: { completed, ended, pct: pct(completed, ended) },
    firstAnswer,
    latency: { n: l?.n ?? 0, avgMs: l ? Math.round(l.avg) : null, parts },
    byAgent,
    outbound: {
      total: o?.total ?? 0,
      ended: o?.ended ?? 0,
      answered: o?.answered ?? 0,
      pct: pct(o?.answered ?? 0, o?.ended ?? 0),
    },
  };
}

export interface AgentFacets {
  daily: Array<{ _id: { agent: unknown; day: string }; count: number }>;
  totals: Array<{
    _id: unknown;
    total: number;
    completed: number;
    ended: number;
    firstAvg: number | null;
    latencyAvg?: number | null;
  }>;
}

/** Kennzahlen je Agent als Map agentId → Werte (Tage ohne Anruf als 0). */
export function shapeAgentStats(facets: AgentFacets, days: string[]) {
  const out: Record<
    string,
    { daily: number[]; total: number; answeredPct: number | null; firstAvgMs: number | null; latencyAvgMs: number | null }
  > = {};
  const index = new Map(days.map((d, i) => [d, i]));
  for (const t of facets.totals) {
    out[String(t._id)] = {
      daily: days.map(() => 0),
      total: t.total,
      answeredPct: pct(t.completed, t.ended),
      firstAvgMs: typeof t.firstAvg === "number" ? Math.round(t.firstAvg) : null,
      latencyAvgMs: typeof t.latencyAvg === "number" ? Math.round(t.latencyAvg) : null,
    };
  }
  for (const d of facets.daily) {
    const row = out[String(d._id.agent)];
    const i = index.get(d._id.day);
    if (row && i !== undefined) row.daily[i] = d.count;
  }
  return out;
}
