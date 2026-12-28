/**
 * Ausgehende Anrufe (0.20.0): `POST /api/calls` legt einen Auftrag an, `GET /api/calls/:id`
 * liest ihn, `POST /api/calls/:id/cancel` bricht ihn ab. Seit 0.21.1 findet
 * `GET /api/calls?idempotencyKey=…` einen Auftrag über seinen Schlüssel, und
 * `GET /api/calls/limits` nennt die Grenzen. Geschützt per requireAuth.
 *
 * Bewusst OHNE Fastify-Body-Schema: Dessen Prüfung würde Werte umwandeln (`"30"` → 30) und
 * Felder ergänzen — und ein Tippfehler wie `overlay.greating` fiele nicht auf. Geprüft wird
 * vollständig in outbound/order.ts: Unbekannte Felder werden abgelehnt, mit ihrem Namen in
 * der Antwort.
 */
import type { FastifyInstance } from "fastify";

import {
  callLimits,
  cancelCallOrder,
  createCallOrder,
  findCallOrderByKey,
  getCallOrder,
} from "../../outbound/service.js";
import { requireAuth } from "../auth.js";

const idParam = {
  type: "object",
  properties: { id: { type: "string", description: "Auftrags-ID (= Request-ID)" } },
  required: ["id"],
} as const;

const CREATE_DESCRIPTION = [
  "Legt einen ausgehenden Anruf an (Status `queued`). Die Engine wählt, sobald ein Platz frei ist.",
  "",
  "Felder: `agentId` (Pflicht), `to` (Pflicht, E.164), `callerId`, `overlay` (dieselben Felder wie bei",
  "agent.resolve, dazu `transferTargets`; `customTools: []` und `mcpServers: []` schalten die eigenen",
  "Werkzeuge und MCP-Server des Agenten für diesen Anruf ab, nur als leere Liste), `agentRef`, `idempotencyKey`,",
  "`ringTimeoutSec`, `notAfter` (ISO-Zeit, Standard jetzt + 15 Minuten, höchstens 24 Stunden),",
  "`firstSpeaker` (`agent` | `callee`), `firstSpeakerWaitMs` (mit `callee` oder `voicemail`: so lange auf",
  "das erste Wort warten, dann begrüßen; 1000 bis 5000, Standard 3000),",
  "`recording` (Standard false), `voicemail` (`{ message }`: bei einer Mailbox nach ihrer Ansage die",
  "Nachricht sprechen und auflegen, `message: null` = ohne Nachricht auflegen; Ende `endedReason: \"voicemail\"`).",
  "",
  "Unbekannte Felder — auch im Overlay — werden abgelehnt: 400 `invalid_order` mit `fields: [{ field, reason }]`.",
  "Derselbe `idempotencyKey` liefert den bestehenden Auftrag (200); mit anderem Agenten oder Ziel 409.",
].join("\n");

export async function callRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/",
    { schema: { tags: ["calls"], summary: "Ausgehenden Anruf beauftragen", description: CREATE_DESCRIPTION }, preHandler: requireAuth },
    async (req, reply) => {
      const res = await createCallOrder(req.body);
      return reply.code(res.status).send(res.body);
    },
  );

  // Bewusst ohne `required` im Schema: Ein fehlender Schlüssel bekommt dieselbe Fehlerform wie
  // ein abgelehnter Auftrag, nicht die allgemeine von Fastify.
  app.get<{ Querystring: { idempotencyKey?: string } }>(
    "/",
    {
      schema: {
        tags: ["calls"],
        summary: "Ausgehenden Anruf über seinen idempotencyKey finden",
        description:
          "Liefert den Auftrag wie `GET /api/calls/:id` oder 404 `not_found`. Legt nie etwas an — der sichere " +
          "Weg, nachzufragen, wenn die Antwort auf `POST /api/calls` verloren ging. Ohne Schlüssel 400 `invalid_query`.",
        querystring: {
          type: "object",
          properties: { idempotencyKey: { type: "string", description: "Schlüssel wie beim Anlegen" } },
        },
      },
      preHandler: requireAuth,
    },
    async (req, reply) => {
      const res = await findCallOrderByKey(req.query.idempotencyKey);
      return reply.code(res.status).send(res.body);
    },
  );

  app.get(
    "/limits",
    {
      schema: {
        tags: ["calls"],
        summary: "Grenzen für ausgehende Anrufe",
        description:
          "`enabled` (OUTBOUND_ENABLED), `allowedPrefixes`, `maxConcurrent`, `minRingTimeoutSec`/`maxRingTimeoutSec` " +
          "(Spanne für `ringTimeoutSec`, ohne Angabe gilt das Maximum), " +
          "`minFirstSpeakerWaitMs`/`maxFirstSpeakerWaitMs`/`defaultFirstSpeakerWaitMs` (Spanne und Vorgabe für " +
          "`firstSpeakerWaitMs`) und `defaultNotAfterSec`/`maxNotAfterSec` " +
          "(Frist für `notAfter` ab jetzt). Dieselben Werte, gegen die ein Auftrag geprüft wird.",
      },
      preHandler: requireAuth,
    },
    async () => callLimits(),
  );

  app.get<{ Params: { id: string } }>(
    "/:id",
    {
      schema: {
        tags: ["calls"],
        summary: "Ausgehenden Anruf lesen",
        description: "Status, Zeitpunkte und `endedReason`. Die ID ist zugleich die Request-ID unter /api/requests.",
        params: idParam,
      },
      preHandler: requireAuth,
    },
    async (req, reply) => {
      const res = await getCallOrder(req.params.id);
      return reply.code(res.status).send(res.body);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/:id/cancel",
    {
      schema: {
        tags: ["calls"],
        summary: "Ausgehenden Anruf abbrechen",
        description:
          "Wartend: wird nicht gewählt (`cancelled`). Klingelnd: Klingeln endet (`cancelled`). Im Gespräch: " +
          "Die Engine legt auf (`endedReason: cancelled`). Bereits beendet: 409 `already_ended`.",
        params: idParam,
      },
      preHandler: requireAuth,
    },
    async (req, reply) => {
      const res = await cancelCallOrder(req.params.id);
      return reply.code(res.status).send(res.body);
    },
  );
}
