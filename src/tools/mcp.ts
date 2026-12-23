/**
 * MCP-Anbindung (Model Context Protocol) als Tool-Quelle pro Agent, Transport
 * Streamable HTTP. Zwei Zugriffsmuster:
 *
 *   - listMcpTools(): Tool-Liste eines Servers mit prozessweitem Cache (TTL ~5 min),
 *     damit der Call-Aufbau (Greeting-Pfad!) nicht pro Anruf auf tools/list wartet.
 *   - connectMcp(): frische Client-Verbindung — das Toolset verbindet lazy beim ersten
 *     Dispatch und hält die Verbindung für die Call-Dauer (close() im Teardown).
 *
 * Auth v1: statische Header (mit `${ENV:NAME}`-Platzhaltern), kein OAuth.
 *
 * Anrufkontext (0.19.6): Je nach `server.callContext` trägt jeder Tool-Aufruf in `_meta` unter
 * MCP_CALL_META_KEY dieselben Felder wie der `call`-Block der HTTP-Tools. Der Schlüssel hat
 * ein Reverse-DNS-Präfix, wie es die MCP-Spezifikation (2025-11-25, „General fields“) für
 * eigene Schlüssel empfiehlt; Präfixe mit `mcp`/`modelcontextprotocol` als zweitem Label sind
 * dem Protokoll vorbehalten.
 */
import { createHash } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { ResolvedMcpServer } from "../types.js";
import { appVersion } from "../util/banner.js";
import { substituteEnvPlaceholders } from "../util/http.js";
import { logger } from "../util/logger.js";
import { safeFetch } from "../util/safeFetch.js";

const log = logger.child({ mod: "mcp" });

export interface McpToolInfo {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Schlüssel des Anrufkontexts in `_meta` eines Tool-Aufrufs (0.19.6). */
export const MCP_CALL_META_KEY = "com.jungherz.voice-office-hub/call";

const listCache = new Map<string, { at: number; tools: McpToolInfo[] }>();
const LIST_CACHE_TTL_MS = 5 * 60_000;

/** Nur für Tests: Tool-Listen-Cache leeren. */
export function resetMcpToolCache(): void {
  listCache.clear();
}

/**
 * Platzhalter auflösen — nur bei gespeicherten Servern. Einer aus einem Overlay (0.21.0) löst
 * keine `${ENV:…}` auf: Sonst schickte ein Entwurf Zugangsdaten der Instanz an eine Adresse
 * seiner Wahl.
 */
function expand(server: ResolvedMcpServer, value: string): string {
  return server.origin === "overlay" ? value : substituteEnvPlaceholders(value);
}

function resolvedHeaders(server: ResolvedMcpServer): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(server.headers)) headers[k] = expand(server, v);
  return headers;
}

/**
 * Cache-Schlüssel der Tool-Liste (0.19.6): aufgelöste URL plus Hash der aufgelösten Kopfzeilen.
 * Zwei Agenten mit derselben URL, aber anderem Schlüssel oder Mandanten-Header sehen beim
 * Server womöglich verschiedene Tools — vorher teilten sie sich fünf Minuten lang eine Liste.
 * Gehasht, damit kein Geheimnis im Speicher als Klartext-Schlüssel liegt.
 */
export function mcpListCacheKey(server: ResolvedMcpServer): string {
  const headers = resolvedHeaders(server);
  const canonical = JSON.stringify(
    Object.keys(headers)
      .map((k) => [k.toLowerCase(), headers[k]] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const digest = createHash("sha256").update(canonical).digest("hex").slice(0, 32);
  return `${expand(server, server.url)}#${digest}`;
}

/** Baut eine verbundene MCP-Client-Session zum Server auf (Timeout = server.timeoutMs). */
export async function connectMcp(server: ResolvedMcpServer): Promise<Client> {
  const client = new Client({ name: "voice-office-hub", version: appVersion() });
  const transport = new StreamableHTTPClientTransport(new URL(expand(server, server.url)), {
    requestInit: { headers: resolvedHeaders(server) },
    // Aus einem Overlay (0.21.0) nur öffentliche Ziele — geprüft je Verbindung, also auch
    // nach jeder Umleitung (util/safeFetch.ts).
    ...(server.origin === "overlay" ? { fetch: safeFetch } : {}),
  });
  await client.connect(transport, { timeout: server.timeoutMs });
  return client;
}

/**
 * Tool-Liste eines MCP-Servers (gecacht pro URL und Kopfzeilen). Wirft bei unerreichbarem
 * Server — der Aufrufer (Toolset) überspringt den Server dann mit Warn-Log.
 */
export async function listMcpTools(server: ResolvedMcpServer): Promise<McpToolInfo[]> {
  const key = mcpListCacheKey(server);
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.at < LIST_CACHE_TTL_MS) return hit.tools;

  const client = await connectMcp(server);
  try {
    const res = await client.listTools(undefined, { timeout: server.timeoutMs });
    const tools: McpToolInfo[] = (res.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description ?? "",
      parameters: (t.inputSchema as Record<string, unknown>) ?? { type: "object", properties: {} },
    }));
    listCache.set(key, { at: Date.now(), tools });
    return tools;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** Text-Teile einer MCP-Antwort konkatenisieren (andere Content-Typen werden ignoriert). */
export function mcpContentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((c): c is { type: string; text: string } => !!c && (c as { type?: string }).type === "text")
    .map((c) => c.text)
    .join("\n");
}

/**
 * Ruft ein Tool über eine bestehende Client-Verbindung auf und normalisiert das Ergebnis.
 * `callMeta` ist der Anrufkontext für `_meta` (fehlt, wenn der Server keinen bekommt).
 */
export async function callMcpTool(
  client: Client,
  server: ResolvedMcpServer,
  toolName: string,
  args: Record<string, unknown>,
  callMeta?: Record<string, unknown>,
): Promise<unknown> {
  const res = await client.callTool(
    {
      name: toolName,
      arguments: args,
      ...(callMeta ? { _meta: { [MCP_CALL_META_KEY]: callMeta } } : {}),
    },
    undefined,
    { timeout: server.timeoutMs },
  );
  const text = mcpContentText(res.content);
  if (res.isError) {
    log.warn("MCP-Tool meldet Fehler", { server: server.name, tool: toolName });
    throw new Error(text || "MCP-Tool meldet einen Fehler");
  }
  if (res.structuredContent !== undefined) return res.structuredContent;
  return { result: text };
}
