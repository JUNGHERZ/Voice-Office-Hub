import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAdminServer } from "../src/admin/server.js";
import { config } from "../src/config.js";

/**
 * `POST /api/calls` ohne Datenbank: Die Fälle hier entscheiden sich, bevor ein Agent oder
 * eine Nummer nachgeschlagen wird (buildAdminServer() öffnet keine Mongo-Verbindung).
 */
async function withServer(enabled: boolean, fn: (app: Awaited<ReturnType<typeof buildAdminServer>>) => Promise<void>) {
  const prevKey = config.admin.apiKey;
  const prevEnabled = config.outbound.enabled;
  config.admin.apiKey = "test-admin-key";
  config.outbound.enabled = enabled;
  const app = await buildAdminServer();
  try {
    await fn(app);
  } finally {
    await app.close();
    config.admin.apiKey = prevKey;
    config.outbound.enabled = prevEnabled;
  }
}

const auth = { "x-api-key": "test-admin-key" };

test("POST /api/calls: ohne Anmeldung 401", async () => {
  await withServer(true, async (app) => {
    const res = await app.inject({ method: "POST", url: "/api/calls", payload: { to: "+4915112345678" } });
    assert.equal(res.statusCode, 401);
  });
});

test("POST /api/calls: ausgeschaltet → 403 outbound_disabled", async () => {
  await withServer(false, async (app) => {
    const res = await app.inject({ method: "POST", url: "/api/calls", headers: auth, payload: { to: "+4915112345678" } });
    assert.equal(res.statusCode, 403);
    assert.equal(res.json().error, "outbound_disabled");
  });
});

// Kein Fastify-Body-Schema: Unbekannte Felder kommen ungefiltert bei der Prüfung an, und
// Zahlen werden nicht aus Zeichenketten gemacht.
test("POST /api/calls: unbekannte Felder und falsche Typen → 400 mit Feldnamen", async () => {
  await withServer(true, async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/calls",
      headers: auth,
      payload: { priority: "high", ringTimeoutSec: "20" },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error: string; fields: Array<{ field: string; reason: string }> };
    assert.equal(body.error, "invalid_order");
    assert.deepEqual(
      body.fields.map((f) => `${f.field}:${f.reason}`).sort(),
      ["agentId:required", "priority:unknown", "ringTimeoutSec:type", "to:required"],
    );
  });
});

test("POST /api/calls: kein Objekt → 400 body", async () => {
  await withServer(true, async (app) => {
    const res = await app.inject({ method: "POST", url: "/api/calls", headers: auth, payload: [1, 2] });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.json().fields, [{ field: "body", reason: "type" }]);
  });
});

test("GET /api/calls/:id: ungültige ID → 404 ohne Datenbank", async () => {
  await withServer(true, async (app) => {
    const res = await app.inject({ method: "GET", url: "/api/calls/kein-objectid", headers: auth });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, "not_found");
  });
});

// 0.20.1: Clients, die `content-type: application/json` pauschal setzen, schickten den
// Abbruch ohne Body und bekamen Fastifys 400 FST_ERR_CTP_EMPTY_JSON_BODY. Ein leerer Body
// gilt jetzt als fehlender Body — hier sichtbar daran, dass die Auftragsprüfung antwortet.
test("POST /api/calls: leerer Body mit content-type JSON erreicht die Prüfung", async () => {
  await withServer(true, async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/calls",
      headers: { ...auth, "content-type": "application/json" },
      payload: "",
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error: string; fields: Array<{ field: string; reason: string }> };
    assert.equal(body.error, "invalid_order", "die eigene Prüfung, nicht der Body-Parser");
    assert.deepEqual(body.fields, [{ field: "body", reason: "type" }]);
  });
});
