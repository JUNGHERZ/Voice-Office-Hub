/**
 * Management-API: Requests (Anrufe) lesen, Aufnahme-Download (GridFS) und — seit 0.19.0 —
 * einen laufenden Anruf beenden. Geschützt per requireAuth (Session-Cookie ODER API-Key).
 */
import type { FastifyInstance } from "fastify";
import type { PipelineStage, Types } from "mongoose";

import { config } from "../../config.js";
import { openRecordingDownload, recordingSize } from "../../db/gridfs.js";
import { Agent } from "../../db/models/Agent.js";
import { RequestModel } from "../../db/models/Request.js";
import { requestCancel } from "../../outbound/orderStore.js";
import { logger } from "../../util/logger.js";
import { requireAuth } from "../auth.js";
import { parseByteRange } from "../byteRange.js";
import {
  buildListFilter,
  dayExpr,
  DIRECTION_FILTERS,
  escapeRegex,
  listProjection,
  normalizeSort,
  parseDate,
  safeTimeZone,
  SORT_KEYS,
  sortStages,
  STATUS_FILTERS,
  type ListQuery,
} from "../requestQuery.js";

const log = logger.child({ mod: "admin-requests" });

const idParam = {
  type: "object",
  properties: { id: { type: "string", description: "Request-ObjectId" } },
  required: ["id"],
} as const;

const listQuery = {
  type: "object",
  properties: {
    limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
    skip: { type: "integer", minimum: 0, default: 0 },
    mode: { type: "string", enum: ["agent", "passthrough"] },
    direction: { type: "string", enum: [...DIRECTION_FILTERS], description: "Richtung (ohne Angabe: beide)" },
    status: {
      type: "string",
      enum: [...STATUS_FILTERS],
      description: "Gespeicherter Status; „ended“ = alle beendeten Anrufe",
    },
    from: { type: "string", description: "Beginn des Zeitraums (ISO, inklusive)" },
    to: { type: "string", description: "Ende des Zeitraums (ISO, exklusive)" },
    q: { type: "string", description: "Suche: Rufnummer (Ziffern, auch die Gegenseite), „web“ oder Agent-Name" },
    agentId: { type: "string" },
    sort: { type: "string", enum: [...SORT_KEYS], default: "time" },
    dir: { type: "string", enum: ["asc", "desc"] },
    withLast: { type: "boolean", description: "Letzte Äußerung je Anruf mitliefern (Live-Ansicht)" },
  },
} as const;

const daysQuery = {
  type: "object",
  properties: {
    from: { type: "string", description: "Beginn (ISO, inklusive)" },
    to: { type: "string", description: "Ende (ISO, exklusive)" },
    tz: { type: "string", description: "IANA-Zeitzone der Tagesgrenzen, z. B. Europe/Berlin" },
  },
  required: ["from", "to"],
} as const;

/** Agenten-Namen als Map (für die Zeilen) und alphabetische Reihenfolge (Sortierung). */
async function agentDirectory() {
  const agents = await Agent.find({}, { name: 1 })
    .collation({ locale: "de" })
    .sort({ name: 1 })
    .lean<Array<{ _id: Types.ObjectId; name: string }>>();
  return {
    list: agents,
    order: agents.map((a) => a._id),
    names: new Map(agents.map((a) => [String(a._id), a.name])),
  };
}

export async function requestRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);

  // Liste: gefiltert, sortiert, paginiert — kompakte Projektion ohne volles Transkript.
  app.get("/", { schema: { tags: ["requests"], summary: "Anrufe auflisten", querystring: listQuery } }, async (req) => {
    const q = req.query as ListQuery & { limit?: number; skip?: number; withLast?: boolean };
    const limit = Math.min(Number(q.limit) || 50, 200);
    const skip = Math.max(Number(q.skip) || 0, 0);

    const dir = await agentDirectory();
    const term = q.q?.trim();
    const nameRx = term ? new RegExp(escapeRegex(term), "i") : undefined;
    const byName = nameRx ? dir.list.filter((a) => nameRx.test(a.name)).map((a) => a._id) : [];
    const filter = buildListFilter(q, byName);
    const sort = normalizeSort(q.sort, q.dir);

    const [items, total] = await Promise.all([
      RequestModel.aggregate([
        { $match: filter } as PipelineStage,
        ...sortStages(sort.key, sort.dir, dir.order),
        { $skip: skip },
        { $limit: limit },
        { $project: listProjection(Boolean(q.withLast)) } as PipelineStage,
      ]),
      RequestModel.countDocuments(filter),
    ]);
    // Wie früher populate("agentId", "name"): die Zeilen tragen { _id, name } des Agenten.
    for (const item of items as Array<{ agentId?: unknown }>) {
      if (item.agentId) {
        const id = String(item.agentId);
        item.agentId = { _id: id, name: dir.names.get(id) ?? "" };
      }
    }
    return { items, total, limit, skip, sort: sort.key, dir: sort.dir === 1 ? "asc" : "desc" };
  });

  // Tage mit Anrufen (Markierungen im Kalender des Zeitraum-Filters).
  app.get(
    "/days",
    { schema: { tags: ["requests"], summary: "Tage mit Anrufen", querystring: daysQuery } },
    async (req, reply) => {
      const q = req.query as { from?: string; to?: string; tz?: string };
      const from = parseDate(q.from);
      const to = parseDate(q.to);
      if (!from || !to) return reply.code(400).send({ error: "from/to fehlen oder sind ungültig" });
      const tz = safeTimeZone(q.tz);
      const rows = await RequestModel.aggregate<{ _id: string }>([
        { $match: { startedAt: { $gte: from, $lt: to } } },
        { $group: { _id: dayExpr(tz) } },
        { $sort: { _id: 1 } },
      ]);
      return { days: rows.map((r) => r._id), tz };
    },
  );

  // Detail (vollständig)
  app.get("/:id", { schema: { tags: ["requests"], summary: "Anruf (Detail)", params: idParam } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // recording.enabled: Das Detail erklärt eine fehlende Aufnahme („für diesen Agenten aus").
    const request = await RequestModel.findById(id).populate("agentId", "name recording").lean();
    if (!request) return reply.code(404).send({ error: "not found" });
    return { request };
  });

  // Laufenden Anruf beenden: legt den Kanal des Anrufers über ARI auf. Der Engine-Prozess
  // sieht das wie ein Auflegen des Anrufers und räumt regulär auf (Transkript, Abschluss).
  app.post(
    "/:id/hangup",
    { schema: { tags: ["requests"], summary: "Laufenden Anruf beenden", params: idParam } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const doc = await RequestModel.findById(id, { status: 1, channelId: 1, direction: 1 }).lean<{
        status?: string;
        channelId?: string;
        direction?: string;
      }>();
      if (!doc) return reply.code(404).send({ error: "not found" });
      if (doc.status !== "in_progress" || !doc.channelId) {
        return reply.code(409).send({ error: "Der Anruf läuft nicht mehr." });
      }
      // Ausgehend (0.20.0): über den Abbruch der Engine — sie hält den Kanal, legt im Gespräch
      // wie beim Klingeln auf und vermerkt `cancelled` statt eines geratenen Grundes.
      if (doc.direction === "outbound") {
        const res = await requestCancel(id);
        if (!res.found || !res.accepted) return reply.code(409).send({ error: "Der Anruf läuft nicht mehr." });
        log.info("Ausgehender Anruf aus der Verwaltung abgebrochen", { id });
        return { ok: true };
      }
      const url = `${config.ari.url.replace(/\/$/, "")}/ari/channels/${encodeURIComponent(doc.channelId)}`;
      const auth = Buffer.from(`${config.ari.username}:${config.ari.password}`).toString("base64");
      let res: Response;
      try {
        res = await fetch(url, {
          method: "DELETE",
          headers: { authorization: `Basic ${auth}` },
          signal: AbortSignal.timeout(5000),
        });
      } catch (err) {
        log.warn("Auflegen über ARI nicht erreichbar", { id, err: String(err) });
        return reply.code(502).send({ error: "Telefonanlage nicht erreichbar." });
      }
      if (res.status === 404) return reply.code(409).send({ error: "Der Anruf läuft nicht mehr." });
      if (!res.ok) {
        log.warn("Auflegen über ARI abgelehnt", { id, status: res.status });
        return reply.code(502).send({ error: `Telefonanlage lehnt ab (HTTP ${res.status}).` });
      }
      log.info("Anruf aus der Verwaltung beendet", { id, channelId: doc.channelId });
      return { ok: true };
    },
  );

  // Aufnahme als WAV streamen, auch in Teilabrufen (0.21.5): Ohne `206` auf `Range` spielt Safari
  // auf iPhone und iPad nichts ab (siehe byteRange.ts).
  app.get(
    "/:id/recording",
    {
      schema: {
        tags: ["requests"],
        summary: "Aufnahme (WAV) streamen",
        description:
          "Beantwortet `Range` mit `206` und `Content-Range` (ein Bereich), einen Bereich hinter dem Dateiende mit `416`.",
        params: idParam,
        produces: ["audio/wav"],
      },
    },
    async (req, reply) => {
    const { id } = req.params as { id: string };
    const doc = await RequestModel.findById(id, { recording: 1 }).lean();
    const gridFsId = doc?.recording?.gridFsId as unknown as Types.ObjectId | undefined;
    if (!gridFsId) return reply.code(404).send({ error: "no recording" });
    const size = await recordingSize(gridFsId);
    if (size === null) return reply.code(404).send({ error: "no recording" });

    const range = parseByteRange(req.headers.range, size);
    if (range === "unsatisfiable") {
      return reply.code(416).header("Content-Range", `bytes */${size}`).send({ error: "range not satisfiable" });
    }
    reply.header("Content-Type", "audio/wav");
    reply.header("Content-Disposition", `inline; filename="${id}.wav"`);
    reply.header("Accept-Ranges", "bytes");
    if (!range) {
      reply.header("Content-Length", size);
      return reply.send(openRecordingDownload(gridFsId));
    }
    reply.code(206);
    reply.header("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    reply.header("Content-Length", range.end - range.start + 1);
    return reply.send(openRecordingDownload(gridFsId, range));
  });
}
