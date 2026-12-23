/**
 * Per-Call-Toolset: vereinigt die eingebauten Tools (Registry, per agent.tools aktiviert)
 * mit den am Agent hinterlegten HTTP-Tools (agent.customTools). Der callHandler baut pro
 * Anruf EIN Toolset, reicht dessen definitions an den Voice-Provider und dispatcht darüber.
 *
 * Grundsätze:
 *   - Alle Tools laufen client_side: die Engine ruft Endpoints selbst auf; URLs/Header
 *     (inkl. `${ENV:}`-Secrets) verlassen den Server nie Richtung Voice-Provider.
 *   - dispatch() wirft nie — jeder Fehler wird zu {ok:false, result:{error}} und damit zu
 *     einer sprechbaren Antwort; ein kaputter Endpoint darf den Anruf nicht aufhängen.
 *   - close() räumt Call-gebundene Ressourcen auf (heute leer; MCP-Verbindungen folgen).
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import type { McpCallContext, ResolvedAgent, ResolvedCustomTool, ResolvedMcpServer } from "../types.js";
import { fetchWithTimeout, substituteEnvPlaceholders } from "../util/http.js";
import { logger } from "../util/logger.js";
import { BlockedAddressError, hostOf, redactUrl, safeFetch } from "../util/safeFetch.js";
import type { FunctionDefinition } from "../voice/types.js";
import { callMcpTool, connectMcp, listMcpTools } from "./mcp.js";
import { getTool, type ToolContext } from "./registry.js";

const log = logger.child({ mod: "toolset" });

/** Ergebnisse/Fehlertexte kappen, damit kein Endpoint das LLM-Kontextfenster flutet. */
const MAX_RESULT_CHARS = 4096;

/** Kontext-Parameter der GET-Tools seit 0.19.6 — nur die Engine darf sie setzen. */
const GET_CONTEXT_PARAMS = [
  "call_agent_ref",
  "call_external_ref",
  "call_direction",
  "call_channel",
  "call_test",
  "call_remote_number",
];

/**
 * Ein MCP-Server war beim Aufbau nicht erreichbar (strenger Modus). Die Meldung nennt nur den
 * Namen des Servers, nie seine Adresse — sie kann einen Schlüssel im Query-String tragen.
 */
export class McpUnavailableError extends Error {
  constructor(
    readonly server: string,
    /** Stelle in `mcpServers` des (überlagerten) Agenten. */
    readonly index: number,
    readonly origin?: "overlay",
  ) {
    super(`MCP-Server "${server}" nicht erreichbar`);
    this.name = "McpUnavailableError";
  }
}

/** Feldname für einen gescheiterten Werkzeugaufbau einer Testsitzung (0.21.0). */
export function toolsetFieldErrors(err: unknown): Array<{ field: string; reason: string }> {
  if (!(err instanceof McpUnavailableError)) return [];
  const prefix = err.origin === "overlay" ? "overlay.mcpServers" : "mcpServers";
  return [{ field: `${prefix}[${err.index}]`, reason: "unreachable" }];
}

export interface DispatchOutcome {
  ok: boolean;
  result: unknown;
}

export interface CallToolset {
  definitions: FunctionDefinition[];
  dispatch(name: string, rawArgs: string, ctx: ToolContext): Promise<DispatchOutcome>;
  close(): Promise<void>;
}

/** Baut das Toolset für einen Anruf (async: ab MCP kommen hier externe Tool-Listen dazu). */
export interface ToolsetOptions {
  /**
   * Ausgehende Anrufe (0.20.0): Ein nicht erreichbarer MCP-Server bricht die Vorbereitung ab,
   * statt übersprungen zu werden — gewählt wird nur mit vollständigem Werkzeugsatz.
   * Eingehend bleibt es beim Überspringen: Dort klingelt schon jemand.
   */
  strictMcp?: boolean;
  /** Abruf für Werkzeuge aus einem Overlay (0.21.0) — Tests lassen damit einen lokalen Server zu. */
  safeFetch?: typeof fetch;
}

export async function buildCallToolset(agent: ResolvedAgent, opts: ToolsetOptions = {}): Promise<CallToolset> {
  const definitions: FunctionDefinition[] = [];
  const dispatchers = new Map<string, (rawArgs: string, ctx: ToolContext) => Promise<unknown>>();
  // Werkzeugname → Adresse, die in keinem Fehlertext stehen darf (Overlay-Werkzeuge, 0.21.0).
  const secretUrls = new Map<string, string>();

  for (const name of agent.tools) {
    const tool = getTool(name);
    if (!tool) {
      log.warn("Unbekanntes eingebautes Tool am Agent — übersprungen", { agent: agent.name, name });
      continue;
    }
    const parts = tool.definitionFor
      ? tool.definitionFor(agent)
      : { description: tool.description, parameters: tool.parameters };
    if (!parts) {
      // Bewusst auch nicht dispatchbar: Ruft das Modell es trotzdem, kommt „Unbekanntes Tool“.
      log.info("Eingebautes Tool in diesem Anruf nicht angeboten", { agent: agent.name, name });
      continue;
    }
    definitions.push({ name: tool.name, ...parts });
    dispatchers.set(tool.name, (rawArgs, ctx) => tool.handler(parseArgs(rawArgs), ctx));
  }

  for (const tool of agent.customTools) {
    if (!tool.enabled) continue;
    // Schema-Validierung verhindert Built-in-Kollisionen bereits beim Speichern; hier nur Netz.
    // Eingebaute Namen bleiben auch dann reserviert, wenn das Tool in diesem Anruf nicht
    // angeboten wird (0.19.7: transfer_call bei leerer Zielliste) — sonst könnte ein
    // gleichnamiges HTTP-Tool genau die gesperrte Weiterleitung ersetzen.
    if (dispatchers.has(tool.name) || getTool(tool.name)) {
      log.warn("Custom-Tool kollidiert mit aktivem Tool — übersprungen", { agent: agent.name, name: tool.name });
      continue;
    }
    definitions.push({ name: tool.name, description: tool.description, parameters: tool.parameters });
    dispatchers.set(tool.name, (rawArgs, ctx) =>
      executeHttpTool(tool, parseArgs(rawArgs), ctx, opts.safeFetch ?? safeFetch),
    );
    if (tool.origin === "overlay") secretUrls.set(tool.name, tool.endpoint.url);
  }

  // MCP-Server des Agenten: Tool-Listen (gecacht) einsammeln, Tools präfixiert anbieten.
  // Verbindungen entstehen lazy beim ersten Dispatch und leben bis toolset.close().
  const mcpConnections = new Map<string, Promise<Client>>();
  for (const [index, server] of agent.mcpServers.entries()) {
    if (!server.enabled) continue;
    let tools;
    try {
      tools = await listMcpTools(server);
    } catch (err) {
      // Aus einem Overlay (0.21.0) nur der Host: Adresse und Fehlertext können Schlüssel tragen.
      const where = server.origin === "overlay"
        ? { host: hostOf(server.url), err: redactUrl(errorText(err), server.url) }
        : { err: String(err) };
      if (opts.strictMcp) {
        log.warn("MCP-Server nicht erreichbar — Vorbereitung abgebrochen", { server: server.name, ...where });
        // Ohne Adresse im Text: Sie kann einen Schlüssel im Query-String tragen.
        throw new McpUnavailableError(server.name, index, server.origin);
      }
      // Server nicht erreichbar → ohne dessen Tools starten; der Greeting-Pfad blockiert nie.
      log.warn("MCP-Server nicht erreichbar — übersprungen", { server: server.name, ...where });
      continue;
    }
    for (const t of tools) {
      if (server.toolFilter.length && !server.toolFilter.includes(t.name)) continue;
      const prefixed = `${server.name}_${t.name}`;
      if (dispatchers.has(prefixed)) {
        log.warn("MCP-Tool kollidiert mit aktivem Tool — übersprungen", { name: prefixed });
        continue;
      }
      definitions.push({ name: prefixed, description: t.description, parameters: t.parameters });
      dispatchers.set(prefixed, (rawArgs, ctx) =>
        dispatchMcpTool(server, t.name, parseArgs(rawArgs), mcpConnections, mcpCallMeta(ctx, server.callContext)),
      );
      if (server.origin === "overlay") secretUrls.set(prefixed, server.url);
    }
  }

  return {
    definitions,
    async dispatch(name, rawArgs, ctx) {
      const run = dispatchers.get(name);
      if (!run) return { ok: false, result: { error: `Unbekanntes Tool: ${name}` } };
      try {
        return { ok: true, result: capResult(await run(rawArgs, ctx)) };
      } catch (err) {
        // Werkzeuge aus einem Overlay (0.21.0): Fehlertext ohne Adresse — er landet im
        // Protokoll, am Gespräch (functionCalls) und im Ereignis `tool.called`.
        const url = secretUrls.get(name);
        const text = url ? redactUrl(errorText(err), url) : trimError(err);
        log.warn("Tool-Dispatch fehlgeschlagen", { name, err: url ? text : String(err) });
        return { ok: false, result: { error: `Tool "${name}" fehlgeschlagen: ${text.slice(0, 300)}` } };
      }
    },
    async close() {
      // Call-gebundene MCP-Verbindungen schließen (lazy aufgebaute, siehe dispatchMcpTool).
      await Promise.all(
        [...mcpConnections.values()].map(async (pending) => {
          try {
            const client = await pending;
            await client.close();
          } catch {
            /* ignore — Verbindung kam nie zustande */
          }
        }),
      );
    },
  };
}

/**
 * Anrufkontext für Werkzeuge (0.19.6) — EINE Quelle für den `call`-Block der HTTP-Tools und
 * `_meta` der MCP-Aufrufe, damit beide Empfänger dieselben Felder sehen. `full` enthält die
 * Rufnummern, `ids` nicht. Optionale Felder fehlen, statt leer zu sein; `test` erscheint nur
 * als `true`. Bestehende Empfänger sehen nur zusätzliche Felder.
 */
export function callEnvelope(ctx: ToolContext, level: Exclude<McpCallContext, "none">): Record<string, unknown> {
  const full = level === "full";
  return {
    callId: ctx.callId,
    ...(full && ctx.callerNumber ? { callerNumber: ctx.callerNumber } : {}),
    ...(ctx.agentId ? { agentId: ctx.agentId } : {}),
    ...(full && ctx.targetNumber ? { targetNumber: ctx.targetNumber } : {}),
    ...(full && ctx.remoteNumber ? { remoteNumber: ctx.remoteNumber } : {}),
    ...(ctx.agentRef ? { agentRef: ctx.agentRef } : {}),
    ...(ctx.externalRef ? { externalRef: ctx.externalRef } : {}),
    ...(ctx.direction ? { direction: ctx.direction } : {}),
    ...(ctx.channel ? { channel: ctx.channel } : {}),
    ...(ctx.test ? { test: true } : {}),
  };
}

/**
 * `_meta`-Inhalt eines MCP-Aufrufs nach der Stufe des Servers. `none` schickt nichts — außer in
 * einer Testsitzung das Kennzeichen selbst: Nur der Empfänger kann verhindern, dass ein Test
 * einen echten Termin bucht, und das Kennzeichen ist keine personenbezogene Angabe.
 */
export function mcpCallMeta(ctx: ToolContext, level: McpCallContext): Record<string, unknown> | undefined {
  if (level === "ids" || level === "full") return callEnvelope(ctx, level);
  return ctx.test ? { test: true } : undefined;
}

/**
 * MCP-Dispatch mit lazy Verbindungsaufbau: erste Nutzung eines Servers verbindet,
 * weitere Aufrufe teilen die Verbindung (Promise im Map). Ein fehlgeschlagener
 * Aufbau wird entfernt, damit der nächste Aufruf neu verbinden kann.
 */
async function dispatchMcpTool(
  server: ResolvedMcpServer,
  toolName: string,
  args: Record<string, unknown>,
  connections: Map<string, Promise<Client>>,
  callMeta: Record<string, unknown> | undefined,
): Promise<unknown> {
  let pending = connections.get(server.name);
  if (!pending) {
    pending = connectMcp(server);
    connections.set(server.name, pending);
  }
  let client: Client;
  try {
    client = await pending;
  } catch (err) {
    connections.delete(server.name);
    throw err;
  }
  return callMcpTool(client, server, toolName, args, callMeta);
}

/**
 * HTTP-Ausführung eines Custom-Tools.
 *   POST: JSON-Envelope {arguments, call} — `call` siehe callEnvelope() (Stufe `full`).
 *   GET:  Argumente flach als Query-Parameter + call_id/caller_number, seit 0.19.6 dazu
 *         call_agent_ref, call_external_ref, call_direction, call_channel, call_test,
 *         seit 0.20.0 call_remote_number.
 * Antwort: JSON → Objekt als Tool-Result; sonst Text (gekappt) unter {result}.
 */
async function executeHttpTool(
  tool: ResolvedCustomTool,
  args: Record<string, unknown>,
  ctx: ToolContext,
  guardedFetch: typeof fetch,
): Promise<unknown> {
  // Aus einem Overlay (0.21.0): keine `${ENV:…}`-Platzhalter — sonst schickte ein Entwurf
  // Zugangsdaten der Instanz an eine Adresse seiner Wahl — und nur öffentliche Ziele.
  const fromOverlay = tool.origin === "overlay";
  const expand = fromOverlay ? (v: string) => v : substituteEnvPlaceholders;
  const url = new URL(expand(tool.endpoint.url));
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(tool.endpoint.headers)) headers[k] = expand(v);
  const send = (target: string, init: RequestInit & { timeoutMs?: number }) =>
    fromOverlay
      ? guardedFetch(target, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 8000) })
      : fetchWithTimeout(target, init);

  let res: Response;
  if (tool.endpoint.method === "GET") {
    for (const [k, v] of Object.entries(args)) url.searchParams.set(k, stringifyParam(v));
    url.searchParams.set("call_id", ctx.callId);
    if (ctx.callerNumber) url.searchParams.set("caller_number", ctx.callerNumber);
    // Neue Felder (0.19.6) mit Präfix `call_`: Namen wie `direction`, `channel` oder
    // `external_ref` kommen als eigene Argumente eines Werkzeugs vor und würden sonst
    // überschrieben — bestehende Empfänger müssen ohne Anpassung weiterlaufen. Was das Modell
    // unter diesen Namen selbst mitschickt, fliegt vorher raus: Sonst ließe sich ein fehlender
    // Wert (kein agentRef, keine Testsitzung) per Prompt unterschieben.
    for (const name of GET_CONTEXT_PARAMS) url.searchParams.delete(name);
    if (ctx.agentRef) url.searchParams.set("call_agent_ref", ctx.agentRef);
    if (ctx.externalRef) url.searchParams.set("call_external_ref", ctx.externalRef);
    if (ctx.direction) url.searchParams.set("call_direction", ctx.direction);
    if (ctx.channel) url.searchParams.set("call_channel", ctx.channel);
    if (ctx.test) url.searchParams.set("call_test", "true");
    if (ctx.remoteNumber) url.searchParams.set("call_remote_number", ctx.remoteNumber);
    res = await send(url.toString(), {
      method: "GET",
      headers,
      timeoutMs: tool.endpoint.timeoutMs,
    });
  } else {
    const call = callEnvelope(ctx, "full");
    res = await send(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ arguments: args, call }),
      timeoutMs: tool.endpoint.timeoutMs,
    });
  }

  const text = await res.text();
  if (!res.ok) throw new Error(`Endpoint antwortete ${res.status}: ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return { result: text.slice(0, MAX_RESULT_CHARS) };
  }
}

function parseArgs(rawArgs: string): Record<string, unknown> {
  if (!rawArgs) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArgs);
  } catch {
    throw new Error("Ungültige Argumente (kein JSON)");
  }
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

function stringifyParam(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function capResult(result: unknown): unknown {
  if (typeof result === "string") return result.slice(0, MAX_RESULT_CHARS);
  try {
    const json = JSON.stringify(result);
    if (json && json.length > MAX_RESULT_CHARS)
      return { truncated: true, result: json.slice(0, MAX_RESULT_CHARS) };
  } catch {
    /* zirkulär o. Ä. — unverändert durchreichen */
  }
  return result;
}

function trimError(err: unknown): string {
  return errorText(err).slice(0, 300);
}

/**
 * Meldung eines Fehlers samt Ursache: `fetch` meldet nur „fetch failed“, der eigentliche Grund
 * (gesperrte Adresse, Zeitüberschreitung) steckt in `cause`.
 */
function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof BlockedAddressError) return cause.message;
  if (cause instanceof Error && cause.message && cause.message !== err.message) return `${err.message}: ${cause.message}`;
  return err.message;
}
