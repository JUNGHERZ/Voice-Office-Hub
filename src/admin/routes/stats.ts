/**
 * Management-API: Kennzahlen für Dashboard, Agentenkarten und den Überblick eines Agenten
 * (0.19.0). Nur Lesen, geschützt per requireAuth.
 *
 * Kosten fehlen bewusst: Pro Anruf liegen nur Mengen vor (Zeichen, Tokens, Sekunden), keine
 * Preise. Eine Kostenzahl aus geschätzten Tarifen sähe genauer aus, als sie ist.
 */
import type { FastifyInstance } from "fastify";
import type { PipelineStage, Types } from "mongoose";

import { Agent } from "../../db/models/Agent.js";
import { RequestModel } from "../../db/models/Request.js";
import { requireAuth } from "../auth.js";
import {
  agentStatsPipeline,
  dayKeys,
  listProjection,
  overviewPipeline,
  parseDate,
  safeTimeZone,
  shapeAgentStats,
  shapeOverview,
  type AgentFacets,
  type OverviewFacets,
} from "../requestQuery.js";

const periodQuery = {
  type: "object",
  properties: {
    from: { type: "string", description: "Beginn des ersten Tages (ISO, Mitternacht beim Client)" },
    to: { type: "string", description: "Ende des Zeitraums (ISO, exklusive: Mitternacht nach dem letzten Tag)" },
    days: { type: "integer", minimum: 1, maximum: 92, default: 7, description: "Ohne from/to: die letzten n Tage" },
    tz: { type: "string", description: "IANA-Zeitzone der Tagesgrenzen, z. B. Europe/Berlin" },
  },
} as const;

/** $facet liefert immer genau ein Dokument — der Rückfall hält nur den Typ ehrlich. */
const EMPTY_OVERVIEW: OverviewFacets = {
  daily: [],
  status: [],
  first: [],
  latency: [],
  latencyParts: [],
  byAgent: [],
  outbound: [],
};

type PeriodQuery = { from?: string; to?: string; days?: number; tz?: string };

/**
 * Zeitraum aus der Anfrage. Die Tagesgrenzen rechnet der Client in seiner Zeitzone und
 * schickt sie mit — der Server läuft womöglich in einer anderen. Ohne Angabe: die letzten
 * `days` × 24 Stunden.
 */
function period(q: PeriodQuery) {
  const tz = safeTimeZone(q.tz);
  const days = Math.min(Math.max(Number(q.days) || 7, 1), 92);
  const to = parseDate(q.to) ?? new Date();
  let from = parseDate(q.from) ?? new Date(to.getTime() - days * 86_400_000);
  // Mehr als ein Quartal am Stück rechnet keine Ansicht — und die Aggregation bleibt klein.
  if (to.getTime() - from.getTime() > 93 * 86_400_000) from = new Date(to.getTime() - 93 * 86_400_000);
  return { from, to, tz, days: dayKeys(from, to, tz) };
}

export async function statsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);

  // Dashboard: Anrufe pro Tag, Annahmequote, Erste Antwort, Antwortzeit, Agenten, letzte Anrufe.
  app.get(
    "/overview",
    { schema: { tags: ["stats"], summary: "Kennzahlen eines Zeitraums", querystring: periodQuery } },
    async (req) => {
      const p = period(req.query as PeriodQuery);
      const [facets] = await RequestModel.aggregate<OverviewFacets>(overviewPipeline(p.from, p.to, p.tz));
      const agents = await Agent.find({}, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>();
      const names = new Map(agents.map((a) => [String(a._id), a.name]));
      const recent = await RequestModel.aggregate([
        // Nie gewählte Aufträge (ohne startedAt) waren kein Anruf (0.20.0).
        { $match: { status: { $nin: ["in_progress", "queued", "preparing"] }, startedAt: { $ne: null } } },
        { $sort: { startedAt: -1 } },
        { $limit: 5 },
        { $project: listProjection() } as PipelineStage,
      ]);
      for (const r of recent as Array<{ agentId?: unknown }>) {
        if (r.agentId) r.agentId = { _id: String(r.agentId), name: names.get(String(r.agentId)) ?? "" };
      }
      return {
        from: p.from.toISOString(),
        to: p.to.toISOString(),
        tz: p.tz,
        ...shapeOverview(facets ?? EMPTY_OVERVIEW, p.days, names),
        recent,
      };
    },
  );

  // Je Agent: Anrufe pro Tag, Annahmequote und Ø Erste Antwort (Karten und Überblick).
  app.get(
    "/agents",
    { schema: { tags: ["stats"], summary: "Kennzahlen je Agent", querystring: periodQuery } },
    async (req) => {
      const p = period(req.query as PeriodQuery);
      const [facets] = await RequestModel.aggregate<AgentFacets>(agentStatsPipeline(p.from, p.to, p.tz));
      return {
        from: p.from.toISOString(),
        to: p.to.toISOString(),
        tz: p.tz,
        days: p.days,
        agents: shapeAgentStats(facets ?? { daily: [], totals: [] }, p.days),
      };
    },
  );
}
