import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { handleStasisStart, resetCallDedup, type CallHandlerDeps } from "../src/ari/callHandler.js";
import type { CallResolution } from "../src/ari/callResolver.js";
import { issueWidgetSession, consumeWidgetSession, memorySessionStore, type Admission } from "../src/db/widgetSessions.js";
import { McpUnavailableError, type CallToolset, type ToolContext } from "../src/tools/index.js";
import type { ResolvedAgent } from "../src/types.js";
import { OUTBOUND_SITUATION } from "../src/outbound/promptHint.js";
import {
  FakeChannel,
  FakeClient,
  FakeLocalizer,
  FakeMedia,
  FakeRepo,
  FakeVoiceAgentSession,
  settle,
  testAgent,
} from "./helpers/fakes.js";

/**
 * Testsitzungen (0.21.0) im Anrufablauf: fail-closed mit sichtbarem Grund, `test` am Gespräch
 * und im Umschlag der Werkzeuge, keine Spuren am gespeicherten Agenten, Aufnahme nur auf
 * Wunsch des Overlays, und ein nachgestellter ausgehender Anruf führt das Gespräch wie
 * ausgehend.
 */

const AGENT_ID = "6a411b273d84ad5c5d4d28ef";
const TOKEN = "a".repeat(32);
const WEB_ARGS = ["120", "web-1755769964.42", TOKEN];

function makeCall(
  admission: Admission,
  resolution: (agent: ResolvedAgent) => CallResolution,
  extra: Partial<CallHandlerDeps> = {},
) {
  resetCallDedup();
  const client = new FakeClient();
  const channel = new FakeChannel();
  const repo = new FakeRepo();
  const sessions: Array<{ agent: ResolvedAgent; opts: Record<string, unknown>; s: FakeVoiceAgentSession }> = [];
  const resolveCtx: unknown[] = [];
  const toolCtx: ToolContext[] = [];
  const remembered: string[] = [];
  const translated: string[] = [];
  const recordings: unknown[] = [];
  const toolset: CallToolset = {
    definitions: [{ name: "termin_buchen", description: "x", parameters: { type: "object", properties: {} } }],
    dispatch: async (_name, _raw, ctx) => {
      toolCtx.push(ctx);
      return { ok: true, result: {} };
    },
    close: async () => {},
  };
  const deps: Partial<CallHandlerDeps> = {
    findAgent: async () => testAgent({ id: AGENT_ID, voiceProvider: "native" }),
    consumeWidgetSession: async () => admission,
    resolveOverlay: async (agent, ctx) => {
      resolveCtx.push(ctx);
      return resolution(agent);
    },
    createMedia: () => new FakeMedia() as never,
    createSession: (agent, opts) => {
      const s = new FakeVoiceAgentSession();
      sessions.push({ agent, opts: opts as unknown as Record<string, unknown>, s });
      return s;
    },
    buildCallToolset: async () => toolset,
    repo,
    startBridgeRecording: async (...args: unknown[]) => {
      recordings.push(args);
      return null;
    },
    runPostCallSummary: async () => {},
    lookupLanguage: async () => null,
    loadTranslations: async () => ({}),
    rememberLanguage: async (_a, _n, lang) => {
      remembered.push(lang);
    },
    ensureTranslations: async (_a, lang) => {
      translated.push(lang);
    },
    ...extra,
  };
  return {
    client,
    channel,
    repo,
    sessions,
    resolveCtx,
    toolCtx,
    remembered,
    translated,
    recordings,
    start: () => handleStasisStart(client.asAri(), channel.asAri(), WEB_ARGS, deps),
  };
}

const run = (recordTest = false) => (agent: ResolvedAgent): CallResolution => ({
  kind: "run",
  agent,
  report: true,
  announce: false,
  resolverStatus: "ok",
  recordTest,
});

test("Sitzung: Test-Kennzeichen samt nachgestellter Richtung kommt beim Einlösen an", async () => {
  const store = memorySessionStore();
  const plain = await issueWidgetSession(AGENT_ID, { exten: "120" }, 60, Date.now(), store);
  const test = await issueWidgetSession(
    AGENT_ID,
    { exten: "120", test: { direction: "outbound", firstSpeaker: "callee" } },
    60,
    Date.now(),
    store,
  );
  assert.deepEqual(await consumeWidgetSession(plain, AGENT_ID, Date.now(), store), { ok: true });
  assert.deepEqual(await consumeWidgetSession(test, AGENT_ID, Date.now(), store), {
    ok: true,
    test: { direction: "outbound", firstSpeaker: "callee" },
  });
});

test("Hook nicht erreichbar: Gespräch angelegt und mit Grund beendet, nicht abgehoben, kein Agent spricht", async () => {
  const s = makeCall({ ok: true, test: {} }, () => ({ kind: "fail", reason: "resolver_unavailable", resolverStatus: "unavailable" }));
  await s.start();
  assert.deepEqual((s.resolveCtx[0] as { test?: boolean }).test, true);
  assert.equal(s.channel.answered, false);
  assert.equal(s.sessions.length, 0, "keine Voice-Session — der gespeicherte Agent spricht nicht");
  assert.equal(s.repo.requests.length, 1);
  assert.equal(s.repo.requests[0]?.test, true);
  assert.equal(s.repo.requests[0]?.widgetToken, TOKEN, "der Browser findet das Gespräch über sein Token");
  assert.deepEqual(s.repo.finalized, [{ id: "req-1", status: "failed", endedReason: "resolver_unavailable" }]);
  assert.deepEqual(s.channel.hangups, [{ reason: "rejected" }]);
});

test("Ungültiges Overlay: Feldnamen am Gespräch, Ende mit invalid_overlay", async () => {
  const s = makeCall({ ok: true, test: {} }, () => ({
    kind: "fail",
    reason: "invalid_overlay",
    resolverStatus: "ok",
    agentRef: "draft-9",
    errors: [{ field: "overlay.speak.provider", reason: "enum" }],
  }));
  await s.start();
  assert.deepEqual(s.repo.requests[0]?.fieldErrors, [{ field: "overlay.speak.provider", reason: "enum" }]);
  assert.equal(s.repo.requests[0]?.agentRef, "draft-9");
  assert.equal(s.repo.finalized[0]?.endedReason, "invalid_overlay");
  assert.equal(s.channel.answered, false);
});

test("Entwurf spricht: test am Gespräch und im Werkzeug-Umschlag, keine Übersetzungen, kein Gedächtnis, keine Aufnahme", async () => {
  const localizer = new FakeLocalizer();
  // Sprache bestätigt, als hätte das Modell sie erkannt — trotzdem wird nichts zurückgeschrieben.
  localizer.state = { lang: "en", confirmed: true };
  const s = makeCall({ ok: true, test: {} }, run(false), { createLocalizer: () => localizer });
  await s.start();
  assert.equal(s.channel.answered, true);
  assert.equal(s.repo.requests[0]?.test, true);
  const session = s.sessions[0]!.s;
  await session.emitFunctionCall([{ name: "termin_buchen" }]);
  await settle(5);
  assert.equal(s.toolCtx[0]?.test, true);
  assert.equal(s.toolCtx[0]?.channel, "web");
  assert.equal(s.toolCtx[0]?.direction, "inbound");
  assert.equal(s.recordings.length, 0, "ohne recording im Overlay keine Aufnahme, egal was der Agent sagt");
  s.client.emitStasisEnd(s.channel);
  await settle(10);
  assert.equal(s.repo.finalized[0]?.status, "completed");
  assert.deepEqual(s.remembered, []);
  assert.deepEqual(s.translated, []);
});

test("Overlay schaltet die Aufnahme ein → aufgenommen", async () => {
  const s = makeCall({ ok: true, test: {} }, run(true));
  await s.start();
  await settle(5);
  assert.equal(s.recordings.length, 1);
});

test("Normaler Web-Anruf: kein test, Werkzeuge ohne Kennzeichen", async () => {
  const s = makeCall({ ok: true }, (agent) => ({ kind: "run", agent, report: true, announce: false }));
  await s.start();
  assert.equal("test" in (s.resolveCtx[0] as object), false);
  assert.equal(s.repo.requests[0]?.test, undefined);
  await s.sessions[0]!.s.emitFunctionCall([{ name: "termin_buchen" }]);
  await settle(5);
  assert.equal(s.toolCtx[0]?.test, undefined);
});

test("MCP-Server des Entwurfs nicht erreichbar: Ende vor dem Abheben mit Feldnamen", async () => {
  const s = makeCall({ ok: true, test: {} }, run(false), {
    buildCallToolset: async (_agent, opts) => {
      assert.equal(opts?.strictMcp, true, "streng wie beim ausgehenden Anruf");
      throw new McpUnavailableError("crm", 0, "overlay");
    },
  });
  await s.start();
  await settle(5);
  assert.equal(s.channel.answered, false);
  assert.equal(s.sessions.length, 0);
  assert.deepEqual(s.repo.fieldErrors, [{ field: "overlay.mcpServers[0]", reason: "unreachable" }]);
  assert.deepEqual(s.repo.finalized, [{ id: "req-1", status: "failed", endedReason: "preparation_failed" }]);
});

test("Nachgestellter ausgehender Anruf: Lagehinweis, Begrüßung muss ankommen, Browser spricht zuerst, Auflegen = callee", async () => {
  const s = makeCall({ ok: true, test: { direction: "outbound", firstSpeaker: "callee" } }, run(false));
  await s.start();
  assert.equal((s.resolveCtx[0] as { direction?: string }).direction, "outbound");
  const { agent, opts, s: session } = s.sessions[0]!;
  assert.ok(agent.prompt.includes(OUTBOUND_SITUATION), "Lagehinweis im Prompt");
  assert.equal(opts.outbound, true);
  assert.equal(opts.firstSpeaker, "callee");
  await session.emitFunctionCall([{ name: "termin_buchen" }]);
  await settle(5);
  assert.equal(s.toolCtx[0]?.direction, "outbound");
  assert.equal(s.toolCtx[0]?.test, true);
  s.client.emitStasisEnd(s.channel);
  await settle(10);
  assert.equal(s.repo.finalized[0]?.endedReason, "callee");
  assert.equal(s.repo.requests[0]?.test, true);
});

test("Durchleitung in einer Testsitzung: kein Durchstellen, Ende mit Grund", async () => {
  let passthrough = 0;
  const s = makeCall({ ok: true, test: {} }, (agent) => run(false)({ ...agent, mode: "passthrough" }), {
    handlePassthrough: async () => {
      passthrough++;
    },
  });
  await s.start();
  assert.equal(passthrough, 0);
  assert.equal(s.repo.finalized[0]?.endedReason, "preparation_failed");
  assert.deepEqual(s.repo.requests[0]?.fieldErrors, [{ field: "mode", reason: "unsupported" }]);
});
