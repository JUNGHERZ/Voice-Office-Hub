import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  prepareOutboundCall,
  runOutboundCall,
  type CallHandlerDeps,
  type OutboundRun,
} from "../src/ari/callHandler.js";
import { OUTBOUND_BOUNDARIES, outboundPromptHint } from "../src/outbound/promptHint.js";
import type { ToolContext } from "../src/tools/index.js";
import type { ResolvedAgent } from "../src/types.js";
import {
  FakeChannel,
  FakeClient,
  FakeLocalizer,
  FakeMedia,
  FakeRepo,
  FakeVoiceAgentSession,
  settle,
  testAgent,
  waitFor,
} from "./helpers/fakes.js";

const REMOTE = "+4915112345678";
const OWN = "+4930123456";

// ── Vorbereitung ──────────────────────────────────────────────────────────────

function prepDeps(overrides: Partial<CallHandlerDeps> = {}) {
  const localizer = new FakeLocalizer();
  const seen: { lookup?: string; direction?: string; strict?: boolean } = {};
  const deps: Partial<CallHandlerDeps> = {
    createLocalizer: () => localizer,
    lookupLanguage: async (_agent, number) => {
      seen.lookup = number;
      return null;
    },
    loadTranslations: async () => ({}),
    generateGreeting: async (_p, _l, opts) => {
      seen.direction = opts?.direction;
      return "Guten Tag, hier ist die Praxis Muster.";
    },
    buildCallToolset: async (_agent, opts) => {
      seen.strict = opts?.strictMcp;
      return { definitions: [], dispatch: async () => ({ ok: true, result: {} }), close: async () => {} };
    },
    ...overrides,
  };
  return { deps, localizer, seen };
}

const prepOpts = (fixedGreeting = false) => ({
  requestId: "req-1",
  remoteNumber: REMOTE,
  callerNumber: OWN,
  fixedGreeting,
  signal: new AbortController().signal,
});

test("Vorbereitung: Begrüßung für ausgehend erzeugt, Gedächtnis der Gegenseite, Werkzeuge streng", async () => {
  const p = prepDeps();
  const prepared = await prepareOutboundCall(testAgent({ greetingPrompt: "Stell dich vor." }), prepOpts(), p.deps);
  assert.equal(prepared.greeting.text, "Guten Tag, hier ist die Praxis Muster.");
  assert.equal(p.seen.direction, "outbound");
  assert.equal(p.seen.lookup, REMOTE, "Sprache der angerufenen Nummer, nicht der eigenen");
  assert.equal(p.seen.strict, true, "ein nicht erreichbarer MCP-Server verhindert das Wählen");
  assert.equal(p.localizer.closed, false);
  await prepared.dispose();
  assert.equal(p.localizer.closed, true);
});

test("Vorbereitung: misslungene Begrüßung ohne festen Text → kein Anruf; mit festem Text → dieser Text", async () => {
  const fail = prepDeps({ generateGreeting: async () => { throw new Error("LLM aus"); } });
  const agent = testAgent({ greetingPrompt: "Stell dich vor.", greeting: "Danke für Ihren Anruf" });
  await assert.rejects(prepareOutboundCall(agent, prepOpts(false), fail.deps), /Begrüßung/);
  assert.equal(fail.localizer.closed, true, "aufgeräumt");

  const fixed = prepDeps({ generateGreeting: async () => undefined });
  const overlaid = testAgent({ greetingPrompt: "Stell dich vor.", greeting: "Hallo Frau Muster" });
  const prepared = await prepareOutboundCall(overlaid, prepOpts(true), fixed.deps);
  assert.equal(prepared.greeting.text, "Hallo Frau Muster");
});

test("Vorbereitung: Werkzeuge nicht ladbar → kein Anruf", async () => {
  const p = prepDeps({
    buildCallToolset: async () => {
      throw new Error('MCP-Server "crm" nicht erreichbar');
    },
  });
  await assert.rejects(prepareOutboundCall(testAgent(), prepOpts(), p.deps), /crm/);
  assert.equal(p.localizer.closed, true);
});

test("Vorbereitung: ohne greetingPrompt gilt der gespeicherte Text, kein Modellaufruf", async () => {
  let calls = 0;
  const p = prepDeps({ generateGreeting: async () => { calls++; return "x"; } });
  const prepared = await prepareOutboundCall(testAgent({ greeting: "Guten Tag" }), prepOpts(), p.deps);
  assert.equal(calls, 0);
  assert.equal(prepared.greeting.text, "Guten Tag");
});

// ── Gespräch ──────────────────────────────────────────────────────────────────

function outboundCall(opts: { agent?: ResolvedAgent; run?: Partial<OutboundRun>; deps?: Partial<CallHandlerDeps> } = {}) {
  const client = new FakeClient();
  const channel = new FakeChannel("out-1");
  const media = new FakeMedia();
  const session = new FakeVoiceAgentSession();
  const repo = new FakeRepo();
  const agent = opts.agent ?? testAgent({ voiceProvider: "native" });
  const localizer = new FakeLocalizer();
  const sessionOpts: Array<Record<string, unknown>> = [];
  const sessionAgents: ResolvedAgent[] = [];
  const contexts: ToolContext[] = [];
  let ended = 0;
  let recordings = 0;
  const transfers: Array<{ target: string; caller?: string }> = [];
  const deps: Partial<CallHandlerDeps> = {
    createMedia: () => media,
    createSession: (a, o) => {
      sessionAgents.push(a);
      sessionOpts.push(o as unknown as Record<string, unknown>);
      return session;
    },
    repo,
    startBridgeRecording: async () => {
      recordings++;
      return null;
    },
    runPostCallSummary: async () => {},
    resolveOutboundTransfer: (_agent, target, caller) => {
      transfers.push({ target, ...(caller ? { caller } : {}) });
      return { target };
    },
    transferIntoBridge: async () => ({ connected: false }),
    lookupLanguage: async () => null,
    loadTranslations: async () => ({}),
    rememberLanguage: async () => {},
    ensureTranslations: async () => {},
    ...opts.deps,
  };
  const run: OutboundRun = {
    requestId: "req-out",
    localizer,
    greeting: { agent, text: agent.greeting },
    toolset: {
      definitions: [],
      dispatch: async (name, _raw, ctx) => {
        contexts.push(ctx);
        // Wie das echte transfer_call: über den Kontext des Anrufs weiterleiten.
        if (name === "transfer_call") await ctx.requestTransfer?.("121");
        return { ok: true, result: { ok: true } };
      },
      close: async () => {},
    },
    metrics: { greetingLanguage: "en", priorSource: "profile" },
    answeredAt: Date.now(),
    firstSpeaker: "agent",
    recording: false,
    onEnded: () => {
      ended++;
    },
    ...opts.run,
  };
  const start = () =>
    runOutboundCall(client.asAri(), channel.asAri(), agent, { callerNumber: OWN, remoteNumber: REMOTE }, run, deps);
  return { client, channel, media, session, repo, run, sessionOpts, sessionAgents, contexts, transfers, start, ended: () => ended, recordings: () => recordings };
}

test("Gespräch: kein Rufton, kein answer(), kein neuer Request — die Vorbereitung gilt", async () => {
  const s = outboundCall();
  await s.start();
  assert.equal(s.channel.ringing, false);
  assert.equal(s.channel.answered, false);
  assert.equal(s.repo.requests.length, 0, "der Auftrag ist der Request");
  assert.equal(s.session.started, true);
  assert.ok(s.client.bridge.channels.includes("out-1"));
  assert.equal(s.sessionOpts[0]?.firstSpeaker, undefined, "Agent spricht zuerst");
  assert.equal(s.recordings(), 0, "Aufnahme nur auf Auftrag — auch wenn der Agent sie erlaubt");
});

// 0.20.1: Das Modell muss wissen, dass es selbst angerufen hat — im Dev-Test antwortete es
// sonst auf die Meldung der Gegenseite mit „Wie kann ich Ihnen helfen?".
test("Gespräch: Prompt mit Lagehinweis, Session weiß, dass es ausgehend ist", async () => {
  const agent = testAgent({ voiceProvider: "native", prompt: "Du bist Fred." });
  const s = outboundCall({ agent });
  await s.start();
  const prompt = s.sessionAgents[0]!.prompt;
  assert.ok(prompt.startsWith("Du bist Fred.\n\n"), "der eigene Prompt bleibt vorn");
  assert.ok(prompt.endsWith(outboundPromptHint("Hallo")));
  assert.ok(prompt.includes("Du stellst dich so vor: „Hallo“."), "die eigene Begrüßung als Vorstellung");
  assert.equal(agent.prompt, "Du bist Fred.", "der Agent selbst bleibt unverändert");
  assert.equal(s.sessionOpts[0]?.outbound, true);
});

// 0.20.2: Im Dev-Test nahm eine KI-Assistentin ab, die Begrüßung kam nie an, und das Modell
// stellte sich mit dem Namen der Assistentin vor. Der Hinweis nennt deshalb die Begrüßung, die
// tatsächlich gesprochen wird: eine erzeugte oder per Overlay gesetzte, nicht die gespeicherte.
test("Gespräch: Lagehinweis nennt die tatsächlich gesprochene Begrüßung", async () => {
  const agent = testAgent({ voiceProvider: "native", greeting: "Danke für Ihren Anruf" });
  const spoken = { ...agent, greeting: "Guten Tag, hier ist die Praxis Muster." };
  const s = outboundCall({ agent, run: { greeting: { agent: spoken, text: spoken.greeting } } });
  await s.start();
  const prompt = s.sessionAgents[0]!.prompt;
  assert.ok(prompt.includes("Du stellst dich so vor: „Guten Tag, hier ist die Praxis Muster.“ "));
  assert.ok(!prompt.includes("Danke für Ihren Anruf"), "nicht die gespeicherte Begrüßung");
  assert.ok(prompt.endsWith(OUTBOUND_BOUNDARIES));
});

test("Gespräch: erst zuhören und Aufnahme, wenn der Auftrag es sagt", async () => {
  const s = outboundCall({ run: { firstSpeaker: "callee", recording: true } });
  await s.start();
  assert.equal(s.sessionOpts[0]?.firstSpeaker, "callee");
  assert.equal(s.recordings(), 1);
});

test("Gespräch: Die Wartezeit des Auftrags geht an die Sitzung, ohne Angabe fehlt sie (0.21.7)", async () => {
  const s = outboundCall({ run: { firstSpeaker: "callee", firstSpeakerWaitMs: 2000 } });
  await s.start();
  assert.equal(s.sessionOpts[0]?.firstSpeakerWaitMs, 2000);
  const plain = outboundCall({ run: { firstSpeaker: "callee" } });
  await plain.start();
  assert.equal("firstSpeakerWaitMs" in plain.sessionOpts[0]!, false, "die Kaskade nimmt ihre Vorgabe");
});

test("Gespräch: Werkzeuge sehen Richtung und Gegenseite", async () => {
  const s = outboundCall();
  await s.start();
  await s.session.emitFunctionCall([{ name: "lookup_customer" }]);
  const ctx = s.contexts[0]!;
  assert.equal(ctx.direction, "outbound");
  assert.equal(ctx.callerNumber, OWN, "callerNumber bleibt „wer anruft“");
  assert.equal(ctx.remoteNumber, REMOTE);
  assert.equal(ctx.targetNumber, REMOTE);
  assert.equal(ctx.callId, "req-out");
});

test("Gespräch: Gegenseite legt auf → completed/callee, Metriken der Vorbereitung, onEnded", async () => {
  const s = outboundCall();
  await s.start();
  assert.equal(s.ended(), 0, "läuft noch");
  s.client.emitStasisEnd(s.channel);
  await settle(6);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "callee" }]);
  assert.equal(s.repo.metrics?.greetingLanguage, "en");
  assert.equal(s.repo.metrics?.priorSource, "profile");
  assert.equal(s.ended(), 1);
});

// ── Abschluss scheitert (0.20.5) ──────────────────────────────────────────────
// Gemeldet in Issue #5: Warf der letzte Schreibvorgang, kam `onEnded` nie — der Platz blieb
// bis zum Neustart belegt, der Auftrag auf `in_progress`, ein Ende-Ereignis kam nicht.

/** Die ersten `failures` Abschlüsse werfen; merkt sich die Endezeit jedes Versuchs. */
function failingFinalize(repo: FakeRepo, failures: number) {
  const finalize = repo.finalizeRequest;
  const endedAts: Array<Date | undefined> = [];
  repo.finalizeRequest = async (id, status, metrics, endedReason, endedAt) => {
    endedAts.push(endedAt);
    if (endedAts.length <= failures) throw new Error("MongoNetworkError: connection closed");
    return finalize(id, status, metrics, endedReason, endedAt);
  };
  return endedAts;
}

test("Abschluss: letzter Schreibvorgang scheitert → Platz frei (onEnded genau einmal), Ende nachgeholt", async () => {
  const s = outboundCall({ deps: { endWriteRetryMs: [5, 5] } });
  const attempts = failingFinalize(s.repo, 1);
  await s.start();
  s.client.emitStasisEnd(s.channel);
  await settle(8);
  assert.equal(s.ended(), 1, "Platz frei, obwohl das Schreiben scheiterte");
  assert.deepEqual(s.repo.finalized, [], "noch nicht geschrieben");
  await waitFor(() => s.repo.finalized.length === 1);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "callee" }]);
  assert.equal(s.repo.metrics?.greetingLanguage, "en", "mit den Metriken des Gesprächs");
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0] instanceof Date);
  assert.equal(attempts[1], attempts[0], "dieselbe Endezeit beim Nachholen");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.ended(), 1, "kein zweites onEnded");
});

test("Abschluss: Ende kommt nie an → Platz trotzdem frei, keine Zusammenfassung ohne Ende", async () => {
  let summaries = 0;
  const s = outboundCall({
    agent: testAgent({ voiceProvider: "native", summary: { enabled: true, prompt: "", model: "openai/gpt-4.1-mini" } }),
    deps: {
      endWriteRetryMs: [2, 2],
      runPostCallSummary: async () => {
        summaries++;
      },
    },
  });
  const attempts = failingFinalize(s.repo, 99);
  await s.start();
  s.client.emitStasisEnd(s.channel);
  await settle(8);
  assert.equal(s.ended(), 1);
  await waitFor(() => attempts.length === 3);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(summaries, 0, "Zusammenfassung erst nach dem Ende");
  assert.deepEqual(s.repo.finalized, []);
});

test("Abschluss: nachgeholtes Ende startet die Zusammenfassung erst danach", async () => {
  let summaries = 0;
  const s = outboundCall({
    agent: testAgent({ voiceProvider: "native", summary: { enabled: true, prompt: "", model: "openai/gpt-4.1-mini" } }),
    deps: {
      // Großzügig: Unter hoher Last dauern die acht settle-Runden länger als 5 ms, dann
      // käme die Wiederholung samt Zusammenfassung vor der ersten Prüfung.
      endWriteRetryMs: [250],
      runPostCallSummary: async () => {
        summaries++;
      },
    },
  });
  failingFinalize(s.repo, 1);
  await s.start();
  s.client.emitStasisEnd(s.channel);
  await settle(8);
  assert.equal(summaries, 0);
  await waitFor(() => summaries === 1);
  assert.equal(s.repo.finalized.length, 1);
});

test("Gespräch: Abbruch über die API → sofort auflegen, endedReason cancelled", async () => {
  const ctrl = new AbortController();
  const s = outboundCall({ run: { cancelSignal: ctrl.signal } });
  await s.start();
  ctrl.abort();
  await settle();
  assert.equal(s.channel.hangups.length, 1);
  s.client.emitStasisEnd(s.channel);
  await settle(6);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "cancelled" }]);
});

test("Gespräch: gleich wieder aufgelegt zählt als angenommen (completed), nicht abandoned", async () => {
  const s = outboundCall();
  s.channel.gone = true; // Kanal schon weg, bevor er in die Bridge kommt
  (s.client as unknown as { goneChannels: Set<string> }).goneChannels.add("out-1");
  await s.start();
  await settle(6);
  assert.equal(s.repo.finalized[0]?.status, "completed");
  assert.equal(s.repo.finalized[0]?.endedReason, "callee");
  assert.equal(s.ended(), 1);
});

test("Gespräch: Weiterleitung mit useTransferCallerId zeigt die Gegenseite als Absender", async () => {
  const s = outboundCall({ agent: testAgent({ voiceProvider: "native", useTransferCallerId: true }) });
  await s.start();
  await s.session.emitFunctionCall([{ name: "transfer_call" }]);
  await settle(6);
  assert.equal(s.transfers[0]?.caller, REMOTE);
});

// ── Mailbox (0.21.2) ──────────────────────────────────────────────────────────

test("Mailbox: Der Plan des Auftrags geht an die Sitzung", async () => {
  const s = outboundCall({ run: { firstSpeaker: "callee", voicemail: { message: "Bitte rufen Sie zurück." } } });
  await s.start();
  assert.deepEqual(s.sessionOpts[0]?.voicemail, { message: "Bitte rufen Sie zurück." });
  const plain = outboundCall();
  await plain.start();
  assert.equal(plain.sessionOpts[0]?.voicemail, undefined, "ohne Feld wie bisher");
});

test("Mailbox mit Nachricht: Nachricht ausspielen, dann auflegen → completed/voicemail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 100_000 });
  const s = outboundCall({ run: { firstSpeaker: "callee", voicemail: { message: "Bitte rufen Sie zurück." } } });
  await s.start();
  s.session.emit("voicemail", "detected");
  s.session.emit("voicemail", "message");
  assert.equal(s.channel.hangups.length, 0, "erst die Nachricht ausspielen");
  s.session.emitAudio(); // die Nachricht fließt
  s.media.pending = 0;
  t.mock.timers.tick(150);
  await settle();
  assert.equal(s.channel.hangups.length, 0);
  t.mock.timers.tick(900); // Puffer leer, > 800 ms kein Audio, Nachricht gespielt → auflegen
  await settle();
  assert.equal(s.channel.hangups.length, 1);
  s.client.emitStasisEnd(s.channel);
  await settle(6);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "voicemail" }]);
  assert.equal(s.ended(), 1);
});

test("Mailbox ohne Nachricht: sofort auflegen → completed/voicemail", async () => {
  const s = outboundCall({ run: { firstSpeaker: "callee", voicemail: { message: null } } });
  await s.start();
  s.session.emit("voicemail", "detected");
  s.session.emit("voicemail", "hangup");
  await settle();
  assert.equal(s.channel.hangups.length, 1);
  s.client.emitStasisEnd(s.channel);
  await settle(6);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "voicemail" }]);
});

test("Mailbox legt selbst auf, bevor die Nachricht lief: trotzdem voicemail, nicht callee", async () => {
  const s = outboundCall({ run: { firstSpeaker: "callee", voicemail: { message: "Bitte rufen Sie zurück." } } });
  await s.start();
  s.session.emit("voicemail", "detected");
  s.client.emitStasisEnd(s.channel);
  await settle(6);
  assert.deepEqual(s.repo.finalized, [{ id: "req-out", status: "completed", endedReason: "voicemail" }]);
});
