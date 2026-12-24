import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import { resolveWithOverlay } from "../src/ari/agentResolver.js";
import { buildCallToolset, registerAllTools, type ToolContext } from "../src/tools/index.js";
import { MCP_CALL_META_KEY, resetMcpToolCache } from "../src/tools/mcp.js";
import type { ResolvedMcpServer } from "../src/types.js";
import { testAgent } from "./helpers/fakes.js";

registerAllTools();

// ── Mini-MCP-Server (stateless Streamable HTTP; frische Instanz pro Request) ──

/**
 * `tenant` kommt aus der Kopfzeile `x-tenant` (0.19.6): Mit ihr bietet der Server zusätzlich
 * `whoami_<tenant>` an, das den Anrufkontext aus `_meta` zurückgibt. Ohne die Kopfzeile bleibt
 * die Liste wie bisher — die älteren Tests zählen genau diese drei Tools.
 */
function buildMcp(tenant?: string): McpServer {
  const mcp = new McpServer({ name: "test-mcp", version: "1.0.0" });
  if (tenant) {
    mcp.registerTool(
      `whoami_${tenant}`,
      { description: "gibt den Anrufkontext aus _meta zurück", inputSchema: {} },
      async (_args, extra) => ({
        content: [{ type: "text", text: JSON.stringify(extra._meta?.[MCP_CALL_META_KEY] ?? null) }],
      }),
    );
  }
  mcp.registerTool(
    "say_hello",
    { description: "Grüßt eine Person", inputSchema: { name: z.string() } },
    async ({ name }) => ({ content: [{ type: "text", text: `Hallo ${name}!` }] }),
  );
  mcp.registerTool(
    "secret_tool",
    { description: "soll per toolFilter ausgeblendet werden", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: "geheim" }] }),
  );
  mcp.registerTool(
    "kaputt",
    { description: "wirft immer", inputSchema: {} },
    async () => {
      throw new Error("kaputt!");
    },
  );
  return mcp;
}

let httpRequests = 0;

const httpServer = createServer((req, res) => {
  httpRequests += 1;
  void (async () => {
    const tenant = req.headers["x-tenant"];
    const mcp = buildMcp(typeof tenant === "string" ? tenant : undefined);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res);
  })().catch(() => {
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  });
});

await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;

after(() => {
  httpServer.closeAllConnections();
  httpServer.close();
});

// ── Fixtures ─────────────────────────────────────────────────────────────────

function mcpServerCfg(overrides: Partial<ResolvedMcpServer> = {}): ResolvedMcpServer {
  return {
    name: "crm",
    url: base,
    headers: {},
    enabled: true,
    toolFilter: [],
    timeoutMs: 5_000,
    callContext: "none",
    ...overrides,
  };
}

const ctx: ToolContext = { callId: "req-99" };

// ── Tests ────────────────────────────────────────────────────────────────────

test("MCP: Tools erscheinen präfixiert im Toolset und sind aufrufbar", async () => {
  resetMcpToolCache();
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg()] }),
  );
  assert.deepEqual(
    ts.definitions.map((d) => d.name).sort(),
    ["crm_kaputt", "crm_say_hello", "crm_secret_tool"],
  );
  const def = ts.definitions.find((d) => d.name === "crm_say_hello");
  assert.equal((def?.parameters as { type?: string }).type, "object", "inputSchema → parameters");

  const out = await ts.dispatch("crm_say_hello", JSON.stringify({ name: "Marcel" }), ctx);
  assert.equal(out.ok, true);
  assert.match(String((out.result as { result: string }).result), /Hallo Marcel/);
  await ts.close();
});

test("MCP: Tool-Fehler (isError) → ok:false mit Fehlertext, Call-Toolset wirft nie", async () => {
  resetMcpToolCache();
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg()] }),
  );
  const out = await ts.dispatch("crm_kaputt", "{}", ctx);
  assert.equal(out.ok, false);
  assert.match(String((out.result as { error: string }).error), /kaputt/);
  await ts.close();
});

test("MCP: toolFilter begrenzt auf gelistete Tools", async () => {
  resetMcpToolCache();
  const ts = await buildCallToolset(
    testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg({ toolFilter: ["say_hello"] })] }),
  );
  assert.deepEqual(ts.definitions.map((d) => d.name), ["crm_say_hello"]);
  await ts.close();
});

test("MCP: Tool-Listen-Cache — zweites Toolset ohne neue HTTP-Anfragen", async () => {
  resetMcpToolCache();
  const first = await buildCallToolset(
    testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg()] }),
  );
  assert.equal(first.definitions.length, 3);
  await first.close();

  const before = httpRequests;
  const second = await buildCallToolset(
    testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg()] }),
  );
  assert.equal(second.definitions.length, 3);
  assert.equal(httpRequests, before, "Cache-Hit: kein initialize/tools-list übers Netz");
  await second.close();
});

test("MCP: unerreichbarer Server → Toolset ohne MCP-Tools, Call startet trotzdem", async () => {
  resetMcpToolCache();
  const ts = await buildCallToolset(
    testAgent({
      tools: ["end_call"],
      customTools: [],
      mcpServers: [mcpServerCfg({ name: "tot", url: "http://127.0.0.1:9/mcp", timeoutMs: 800 })],
    }),
  );
  assert.deepEqual(ts.definitions.map((d) => d.name), ["end_call"]);
  await ts.close();
});

// Ausgehend (0.20.0) zählt ein nicht erreichbarer MCP-Server als gescheiterte Vorbereitung:
// Lieber nicht anrufen als ein Gespräch ohne die Werkzeuge, für die es geführt wird.
test("MCP: strikt (ausgehend) → unerreichbarer Server verhindert das Toolset, ohne URL im Fehler", async () => {
  resetMcpToolCache();
  const agent = testAgent({
    tools: ["end_call"],
    customTools: [],
    mcpServers: [mcpServerCfg({ name: "tot", url: "http://127.0.0.1:9/mcp", timeoutMs: 800 })],
  });
  await assert.rejects(buildCallToolset(agent, { strictMcp: true }), (err: Error) => {
    assert.match(err.message, /"tot" nicht erreichbar/);
    assert.doesNotMatch(err.message, /127\.0\.0\.1/);
    return true;
  });
});

// ── Kontext für Werkzeuge (0.19.6) ───────────────────────────────────────────

const callCtx: ToolContext = {
  callId: "req-7",
  callerNumber: "+4915112345678",
  agentId: "agent-1",
  targetNumber: "120",
  agentRef: "v7",
  externalRef: "ext-1",
  direction: "inbound",
  channel: "phone",
};

async function whoami(callContext: ResolvedMcpServer["callContext"], c: ToolContext): Promise<unknown> {
  const ts = await buildCallToolset(
    testAgent({
      tools: [],
      customTools: [],
      mcpServers: [mcpServerCfg({ headers: { "x-tenant": "a" }, callContext })],
    }),
  );
  try {
    const out = await ts.dispatch("crm_whoami_a", "{}", c);
    assert.equal(out.ok, true);
    return JSON.parse(String((out.result as { result: string }).result));
  } finally {
    await ts.close();
  }
}

test("MCP: Anrufkontext in _meta je nach Stufe des Servers, test in jeder Stufe", async () => {
  resetMcpToolCache();
  assert.equal(await whoami("none", callCtx), null, "Vorgabe: nichts");
  assert.deepEqual(await whoami("none", { ...callCtx, test: true }), { test: true });
  assert.deepEqual(await whoami("ids", callCtx), {
    callId: "req-7",
    agentId: "agent-1",
    agentRef: "v7",
    externalRef: "ext-1",
    direction: "inbound",
    channel: "phone",
  }, "ids: keine Rufnummern");
  assert.deepEqual(await whoami("full", { ...callCtx, test: true }), {
    callId: "req-7",
    callerNumber: "+4915112345678",
    agentId: "agent-1",
    targetNumber: "120",
    agentRef: "v7",
    externalRef: "ext-1",
    direction: "inbound",
    channel: "phone",
    test: true,
  });
});

test("MCP: gleiche URL, verschiedene Kopfzeilen → getrennte Werkzeuglisten", async () => {
  resetMcpToolCache();
  const names = async (tenant: string) => {
    const ts = await buildCallToolset(
      testAgent({ tools: [], customTools: [], mcpServers: [mcpServerCfg({ headers: { "x-tenant": tenant } })] }),
    );
    await ts.close();
    return ts.definitions.map((d) => d.name);
  };
  assert.ok((await names("a")).includes("crm_whoami_a"));
  const b = await names("b");
  assert.ok(b.includes("crm_whoami_b"), "eigene Liste statt der zwischengespeicherten von a");
  assert.ok(!b.includes("crm_whoami_a"));

  const before = httpRequests;
  assert.ok((await names("a")).includes("crm_whoami_a"));
  assert.equal(httpRequests, before, "dieselben Kopfzeilen: weiterhin aus dem Zwischenspeicher");
});

// Ein Auftrag oder Anruf schaltet die Werkzeuge des Agenten mit leeren Listen ab (0.21.4).
test("Overlay mit leeren Listen: nur die eingebauten Werkzeuge, keine Verbindung zum MCP-Server des Agenten", async () => {
  const doc = {
    _id: "65a000000000000000000009",
    name: "Aussendienst",
    tools: ["end_call"],
    customTools: [{ name: "termin_buchen", description: "Termin buchen", endpoint: { url: "https://crm.example/termin" } }],
    mcpServers: [{ name: "crm", url: base }],
  };

  // Gegenprobe: Ohne Overlay holt der Bau die Werkzeugliste des Servers.
  resetMcpToolCache();
  let before = httpRequests;
  const plain = await buildCallToolset(resolveWithOverlay(doc, undefined).agent, { strictMcp: true });
  assert.ok(plain.definitions.some((d) => d.name === "crm_say_hello"));
  assert.ok(plain.definitions.some((d) => d.name === "termin_buchen"));
  assert.ok(httpRequests > before);
  await plain.close();

  resetMcpToolCache();
  before = httpRequests;
  const { agent } = resolveWithOverlay(doc, { customTools: [], mcpServers: [] });
  const ts = await buildCallToolset(agent, { strictMcp: true });
  assert.deepEqual(ts.definitions.map((d) => d.name), ["end_call"]);
  assert.equal(httpRequests, before, "keine Verbindung zum MCP-Server des Agenten");
  await ts.close();

  // Ausgehend bricht ein nicht erreichbarer Server die Vorbereitung ab, abgeschaltet nicht mehr.
  const down = { ...doc, mcpServers: [{ name: "tot", url: "http://127.0.0.1:9/mcp", timeoutMs: 800 }] };
  const off = await buildCallToolset(resolveWithOverlay(down, { mcpServers: [] }).agent, { strictMcp: true });
  assert.deepEqual(off.definitions.map((d) => d.name).sort(), ["end_call", "termin_buchen"]);
  await off.close();
});
