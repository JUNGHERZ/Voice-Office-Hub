import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import Fastify from "fastify";

import { acceptEmptyJsonBody } from "../src/admin/jsonBody.js";

async function echoServer() {
  const app = Fastify({ logger: false });
  acceptEmptyJsonBody(app);
  app.post("/echo", async (req) => ({ body: req.body ?? null }));
  app.post(
    "/strict",
    { schema: { body: { type: "object", required: ["a"], properties: { a: { type: "string" } } } } },
    async (req) => ({ body: req.body }),
  );
  await app.ready();
  return app;
}

const json = { "content-type": "application/json" };

test("leerer JSON-Body: gilt als fehlender Body statt 400", async () => {
  const app = await echoServer();
  for (const payload of ["", "  \n"]) {
    const res = await app.inject({ method: "POST", url: "/echo", headers: json, payload });
    assert.equal(res.statusCode, 200, JSON.stringify(payload));
    assert.deepEqual(res.json(), { body: null });
  }
  await app.close();
});

test("JSON-Body: gültiges JSON wird wie bisher gelesen, kaputtes abgelehnt", async () => {
  const app = await echoServer();
  const ok = await app.inject({ method: "POST", url: "/echo", headers: json, payload: '{"a":"x"}' });
  assert.deepEqual(ok.json(), { body: { a: "x" } });
  const bad = await app.inject({ method: "POST", url: "/echo", headers: json, payload: "{a:" });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, "FST_ERR_CTP_INVALID_JSON_BODY");
  await app.close();
});

test("JSON-Body: Schutz vor __proto__ und constructor bleibt", async () => {
  const app = await echoServer();
  for (const payload of ['{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{"admin":true}}}']) {
    const res = await app.inject({ method: "POST", url: "/echo", headers: json, payload });
    assert.equal(res.statusCode, 400, payload);
  }
  await app.close();
});

test("JSON-Body: Routen mit Body-Schema lehnen den fehlenden Body selbst ab", async () => {
  const app = await echoServer();
  const res = await app.inject({ method: "POST", url: "/strict", headers: json, payload: "" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().code, "FST_ERR_VALIDATION");
  await app.close();
});
