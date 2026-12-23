import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import {
  buildCallToolset,
  McpUnavailableError,
  registerAllTools,
  registerTool,
  toolsetFieldErrors,
  type ToolContext,
} from "../src/tools/index.js";
import type { ResolvedCustomTool } from "../src/types.js";
import { createSafeFetch } from "../src/util/safeFetch.js";
import { testAgent } from "./helpers/fakes.js";

// ── Lokaler HTTP-Endpoint (kein Netz nach außen) ─────────────────────────────

interface SeenRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}
const seen: SeenRequest[] = [];

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
    const path = (req.url ?? "").split("?")[0];
    switch (path) {
      case "/echo":
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ received: JSON.parse(body || "{}") }));
        break;
      case "/text":
        res.setHeader("content-type", "text/plain");
        res.end("nur text");
        break;
      case "/big":
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ blob: "x".repeat(10_000) }));
        break;
      case "/fail":
        res.statusCode = 500;
        res.end("kaputt");
        break;
      case "/slow":
        setTimeout(() => res.end("{}"), 2_000).unref();
        break;
      default:
        res.statusCode = 404;
        res.end("not found");
    }
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(() => {
  server.closeAllConnections();
  server.close();
});

// ── Fixtures ─────────────────────────────────────────────────────────────────

type EndpointOverrides = Partial<ResolvedCustomTool["endpoint"]>;

function customTool(
  overrides: Partial<Omit<ResolvedCustomTool, "endpoint">> & { endpoint?: EndpointOverrides } = {},
): ResolvedCustomTool {
  const { endpoint, ...rest } = overrides;
  return {
    name: "crm_lookup",
    description: "Sucht einen Kunden",
    parameters: { type: "object", properties: { q: { type: "string" } } },
    enabled: true,
    ...rest,
    endpoint: { url: `${base}/echo`, method: "POST", headers: {}, timeoutMs: 3_000, ...endpoint },
  };
}

const ctx: ToolContext = {
  callId: "req-42",
  callerNumber: "+4915112345678",
  agentId: "agent-1",
  targetNumber: "120",
};

// ── Tests ────────────────────────────────────────────────────────────────────

test("HTTP-Tool POST: Envelope {arguments, call} + JSON-Ergebnis", async () => {
  const ts = await buildCallToolset(testAgent({ tools: [], customTools: [customTool()] }));
  assert.deepEqual(ts.definitions.map((d) => d.name), ["crm_lookup"]);

  const out = await ts.dispatch("crm_lookup", JSON.stringify({ q: "Meier" }), ctx);
  assert.equal(out.ok, true);
  const result = out.result as { received: { arguments: unknown; call: Record<string, unknown> } };
  assert.deepEqual(result.received.arguments, { q: "Meier" });
  assert.equal(result.received.call.callId, "req-42");
  assert.equal(result.received.call.callerNumber, "+4915112345678");
  assert.equal(result.received.call.agentId, "agent-1");
  assert.equal(result.received.call.targetNumber, "120");
});

// Kontext (0.19.6): Ohne die neuen Angaben bleibt der `call`-Block wie bisher — bestehende
// Empfänger sehen nur zusätzliche Felder, nie geänderte.
test("HTTP-Tool POST: Kontext agentRef/externalRef/direction/channel, test nur als true", async () => {
  const ts = await buildCallToolset(testAgent({ tools: [], customTools: [customTool()] }));
  const call = async (c: ToolContext) => {
    const out = await ts.dispatch("crm_lookup", "{}", c);
    assert.equal(out.ok, true);
    return (out.result as { received: { call: Record<string, unknown> } }).received.call;
  };

  assert.deepEqual(Object.keys(await call(ctx)).sort(), ["agentId", "callId", "callerNumber", "targetNumber"]);

  const full: ToolContext = { ...ctx, agentRef: "v7", externalRef: "ext-1", direction: "inbound", channel: "web" };
  assert.deepEqual(await call(full), {
    callId: "req-42",
    callerNumber: "+4915112345678",
    agentId: "agent-1",
    targetNumber: "120",
    agentRef: "v7",
    externalRef: "ext-1",
    direction: "inbound",
    channel: "web",
  });
  assert.equal((await call({ ...full, test: true })).test, true);
  assert.equal("test" in (await call({ ...full, test: false })), false, "false erscheint gar nicht");
});

test("HTTP-Tool: ${ENV:}-Platzhalter in URL und Headern werden aufgelöst", async () => {
  process.env.TOOLSET_TEST_KEY = "geheim-123";
  process.env.TOOLSET_TEST_PATH = "echo";
  const ts = await buildCallToolset(
    testAgent({
      tools: [],
      customTools: [
        customTool({
          endpoint: {
            url: `${base}/\${ENV:TOOLSET_TEST_PATH}`,
            headers: {
              authorization: "Bearer ${ENV:TOOLSET_TEST_KEY}",
              "x-fehlt": "${ENV:TOOLSET_TEST_GIBTS_NICHT}",
            },
          },
        }),
      ],
    }),
  );
  const out = await ts.dispatch("crm_lookup", "{}", ctx);
  assert.equal(out.ok, true);
  const req = seen.at(-1)!;
  assert.equal(req.url, "/echo", "Platzhalter in der URL aufgelöst");
  assert.equal(req.headers.authorization, "Bearer geheim-123");
  assert.equal(req.headers["x-fehlt"], "", "unauflösbarer Platzhalter wird leer");
});

test("HTTP-Tool GET: Argumente als Query-Parameter + call_id/caller_number", async () => {
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { method: "GET" } })] }),
  );
  const out = await ts.dispatch("crm_lookup", JSON.stringify({ q: "Meier", limit: 5 }), ctx);
  assert.equal(out.ok, true);
  const url = new URL(base + seen.at(-1)!.url);
  assert.equal(url.searchParams.get("q"), "Meier");
  assert.equal(url.searchParams.get("limit"), "5", "Nicht-Strings werden JSON-serialisiert");
  assert.equal(url.searchParams.get("call_id"), "req-42");
  assert.equal(url.searchParams.get("caller_number"), "+4915112345678");
});

// Kontext für GET (0.19.6): eigene Argumente gleichen Namens bleiben unangetastet, und was das
// Modell unter den neuen `call_`-Namen selbst mitschickt, kommt nie beim Empfänger an.
test("HTTP-Tool GET: Kontext mit Präfix call_, ohne Kollision und ohne Unterschieben", async () => {
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { method: "GET" } })] }),
  );
  const query = async (args: Record<string, unknown>, c: ToolContext) => {
    const out = await ts.dispatch("crm_lookup", JSON.stringify(args), c);
    assert.equal(out.ok, true);
    return new URL(base + seen.at(-1)!.url).searchParams;
  };
  const own = { direction: "nord", channel: "c1", call_agent_ref: "untergeschoben", call_test: "true" };

  let q = await query(own, { ...ctx, externalRef: "ext-1", direction: "inbound", channel: "phone" });
  assert.equal(q.get("direction"), "nord", "eigenes Argument bleibt");
  assert.equal(q.get("channel"), "c1", "eigenes Argument bleibt");
  assert.equal(q.get("call_agent_ref"), null, "ohne agentRef im Anruf: Wert des Modells verworfen");
  assert.equal(q.get("call_test"), null, "keine Testsitzung: Wert des Modells verworfen");
  assert.equal(q.get("call_external_ref"), "ext-1");
  assert.equal(q.get("call_direction"), "inbound");
  assert.equal(q.get("call_channel"), "phone");

  q = await query({}, { ...ctx, agentRef: "v7", direction: "inbound", channel: "web", test: true });
  assert.equal(q.get("call_agent_ref"), "v7");
  assert.equal(q.get("call_channel"), "web");
  assert.equal(q.get("call_test"), "true");
});

// Ausgehend (0.20.0): `callerNumber` bleibt „wer anruft“ (die eigene Nummer), die Gegenseite
// steht in `remoteNumber` — POST im Umschlag, GET als call_remote_number.
test("HTTP-Tool: ausgehend mit remoteNumber im Umschlag und als call_remote_number", async () => {
  const outbound: ToolContext = {
    callId: "req-9",
    callerNumber: "+4930123456",
    targetNumber: "+4915112345678",
    remoteNumber: "+4915112345678",
    agentId: "agent-1",
    direction: "outbound",
    channel: "phone",
  };
  const post = await buildCallToolset(testAgent({ tools: [], customTools: [customTool()] }));
  const out = await post.dispatch("crm_lookup", "{}", outbound);
  const call = (out.result as { received: { call: Record<string, unknown> } }).received.call;
  assert.equal(call.callerNumber, "+4930123456");
  assert.equal(call.remoteNumber, "+4915112345678");
  assert.equal(call.direction, "outbound");

  const get = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { method: "GET" } })] }),
  );
  await get.dispatch("crm_lookup", JSON.stringify({ call_remote_number: "untergeschoben" }), outbound);
  const q = new URL(base + seen.at(-1)!.url).searchParams;
  assert.equal(q.get("call_remote_number"), "+4915112345678");
  assert.equal(q.get("call_direction"), "outbound");
  await get.dispatch("crm_lookup", JSON.stringify({ call_remote_number: "untergeschoben" }), ctx);
  assert.equal(
    new URL(base + seen.at(-1)!.url).searchParams.get("call_remote_number"),
    null,
    "ohne Gegenseite im Kontext: Wert des Modells verworfen",
  );
});

test("HTTP-Tool: Text-Antwort wird als {result} gekapselt", async () => {
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { url: `${base}/text` } })] }),
  );
  const out = await ts.dispatch("crm_lookup", "{}", ctx);
  assert.equal(out.ok, true);
  assert.deepEqual(out.result, { result: "nur text" });
});

test("HTTP-Tool: 5xx → ok:false mit Fehlertext, dispatch wirft nie", async () => {
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { url: `${base}/fail` } })] }),
  );
  const out = await ts.dispatch("crm_lookup", "{}", ctx);
  assert.equal(out.ok, false);
  assert.match(String((out.result as { error: string }).error), /500/);
});

test("HTTP-Tool: Timeout bricht ab → ok:false", async () => {
  const ts = await buildCallToolset(
    testAgent({
      tools: [],
      customTools: [customTool({ endpoint: { url: `${base}/slow`, timeoutMs: 500 } })],
    }),
  );
  const started = Date.now();
  const out = await ts.dispatch("crm_lookup", "{}", ctx);
  assert.equal(out.ok, false);
  assert.ok(Date.now() - started < 1_800, "bricht deutlich vor den 2 s des Endpoints ab");
});

test("HTTP-Tool: übergroße Ergebnisse werden gekappt (truncated)", async () => {
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [customTool({ endpoint: { url: `${base}/big` } })] }),
  );
  const out = await ts.dispatch("crm_lookup", "{}", ctx);
  assert.equal(out.ok, true);
  const r = out.result as { truncated?: boolean; result?: string };
  assert.equal(r.truncated, true);
  assert.ok((r.result ?? "").length <= 4_096);
});

test("Toolset-Merge: Built-ins + Custom; Kollision und disabled werden übersprungen", async () => {
  registerAllTools();
  const ts = await buildCallToolset(
    testAgent({
      tools: ["end_call", "unbekanntes_builtin"],
      customTools: [
        customTool(),
        customTool({ name: "end_call" }), // Kollision mit aktivem Built-in → Netz greift
        customTool({ name: "deaktiviert", enabled: false }),
      ],
    }),
  );
  assert.deepEqual(ts.definitions.map((d) => d.name).sort(), ["crm_lookup", "end_call"]);
});

test("Dispatch: werfender Handler → ok:false, Fehler wird sprechbares Ergebnis", async () => {
  registerTool({
    name: "kaputt",
    description: "wirft",
    parameters: { type: "object", properties: {} },
    handler: async () => {
      throw new Error("boom");
    },
  });
  const ts = await buildCallToolset(testAgent({ tools: ["kaputt"], customTools: [] }));
  const out = await ts.dispatch("kaputt", "{}", ctx);
  assert.equal(out.ok, false);
  assert.match(String((out.result as { error: string }).error), /boom/);
});

test("Dispatch: unbekanntes Tool und kaputtes JSON → ok:false", async () => {
  const ts = await buildCallToolset(testAgent({ tools: [], customTools: [customTool()] }));

  const unknown = await ts.dispatch("gibts_nicht", "{}", ctx);
  assert.equal(unknown.ok, false);
  assert.match(String((unknown.result as { error: string }).error), /Unbekanntes Tool/);

  const badJson = await ts.dispatch("crm_lookup", "{kein json", ctx);
  assert.equal(badJson.ok, false);
  assert.match(String((badJson.result as { error: string }).error), /kein JSON/);
});

// ── Werkzeuge aus dem Overlay einer Testsitzung (0.21.0) ─────────────────────────────

test("Overlay-Werkzeug: interne Adresse wird nicht aufgerufen, der Fehler nennt keine Adresse", async () => {
  const before = seen.length;
  const ts = await buildCallToolset(
    testAgent({
      tools: [],
      customTools: [
        customTool({ origin: "overlay", endpoint: { url: `${base}/echo?key=geheim-999`, headers: { authorization: "Bearer x" } } }),
      ],
    }),
  );
  const out = await ts.dispatch("crm_lookup", "{}", { ...ctx, test: true });
  assert.equal(out.ok, false);
  assert.equal(seen.length, before, "kein Aufruf");
  const text = JSON.stringify(out.result);
  assert.match(text, /Ziel nicht erlaubt/);
  assert.ok(!text.includes("geheim-999") && !text.includes("127.0.0.1"), "weder Schlüssel noch Adresse im Ergebnis");
});

test("Overlay-Werkzeug: ${ENV:}-Platzhalter bleiben unaufgelöst, test steht im Umschlag", async () => {
  process.env.TOOLSET_TEST_KEY = "geheim-123";
  const ts = await buildCallToolset(
    testAgent({
      tools: [],
      customTools: [
        customTool({
          origin: "overlay",
          endpoint: { headers: { authorization: "Bearer ${ENV:TOOLSET_TEST_KEY}" } },
        }),
      ],
    }),
    // Nur für den Test: den lokalen Server zulassen, sonst gilt dieselbe Prüfung.
    { safeFetch: createSafeFetch({ isBlocked: () => false }) },
  );
  const out = await ts.dispatch("crm_lookup", JSON.stringify({ q: "x" }), { ...ctx, test: true });
  assert.equal(out.ok, true);
  const req = seen.at(-1)!;
  assert.equal(req.headers.authorization, "Bearer ${ENV:TOOLSET_TEST_KEY}", "kein Geheimnis der Instanz");
  assert.equal(JSON.parse(req.body).call.test, true);
});

test("Overlay-MCP-Server: interne Adresse → übersprungen, streng mit Feldnamen; gespeicherter Server bleibt ohne Herkunft", async () => {
  const mcp = { name: "crm", url: `${base}/mcp?key=geheim-777`, headers: {}, enabled: true, toolFilter: [], timeoutMs: 2_000, callContext: "none" as const };
  const lenient = await buildCallToolset(testAgent({ tools: [], mcpServers: [{ ...mcp, origin: "overlay" }] }));
  assert.equal(lenient.definitions.length, 0);
  await assert.rejects(
    buildCallToolset(testAgent({ tools: [], mcpServers: [{ ...mcp, origin: "overlay" }] }), { strictMcp: true }),
    (err: unknown) => {
      assert.ok(err instanceof McpUnavailableError);
      assert.deepEqual(toolsetFieldErrors(err), [{ field: "overlay.mcpServers[0]", reason: "unreachable" }]);
      assert.ok(!String(err).includes("geheim-777"));
      return true;
    },
  );
  await assert.rejects(buildCallToolset(testAgent({ tools: [], mcpServers: [mcp] }), { strictMcp: true }), (err: unknown) => {
    assert.deepEqual(toolsetFieldErrors(err), [{ field: "mcpServers[0]", reason: "unreachable" }]);
    return true;
  });
});
