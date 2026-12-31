import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../src/config.js";
import { defaultAgent, fromDoc, resolveAgent } from "../src/ari/agentResolver.js";

// resolveAgent(undefined) nutzt keinen DB-Zugriff → reiner Default-Agent-Pfad.
test("resolveAgent: ohne DDI → Default-Agent aus Config", async () => {
  const a = await resolveAgent(undefined);
  assert.equal(a.name, "default");
  assert.equal(a.mode, "agent");
  assert.equal(a.voiceProvider, "deepgram");
  assert.equal(a.prompt, config.defaultAgent.prompt);
  assert.equal(a.greeting, config.defaultAgent.greeting);
  assert.equal(a.listen.model, config.defaultAgent.listenModel);
  assert.equal(a.speak.model, config.defaultAgent.speakModel);
  assert.equal(a.think.source, config.llm.provider);
  assert.ok(a.tools.includes("transfer_call"));
  assert.ok(a.tools.includes("end_call"));
  assert.equal(a.summary.enabled, config.summary.enabled);
  assert.equal(a.summary.prompt, config.summary.prompt);
  assert.equal(a.summary.model, config.summary.model);
  assert.deepEqual(a.ambience, { enabled: false, preset: "office", volume: 0.25 });
  // Filler und Stille-Ansagen sind Opt-in: der Default-Agent bleibt in beidem stumm.
  assert.deepEqual(a.fillers, {
    enabled: false,
    delayMs: config.native.fillerDelayMs,
    phrases: [],
  });
  assert.deepEqual(a.idlePrompts, {
    enabled: false,
    timeoutMs: config.idle.timeoutMs,
    maxPrompts: 2,
    phrases: [],
    hangupAfter: false,
  });
});

// ── contentLanguage / callerMemory (0.7.0) ───────────────────────────────────

test("contentLanguage: Default-Agent und leeres Doc fallen auf die Config zurück", () => {
  assert.equal(defaultAgent().contentLanguage, config.defaultAgent.contentLanguage);
  assert.equal(fromDoc({ _id: "x", name: "a" }).contentLanguage, config.defaultAgent.contentLanguage);
});

test("contentLanguage: gespeicherter Wert gewinnt", () => {
  assert.equal(fromDoc({ _id: "x", name: "a", contentLanguage: "en" }).contentLanguage, "en");
});

test("callerMemory: Default aus, gespeicherter Wert wird übernommen", () => {
  assert.equal(defaultAgent().callerMemory.language, false);
  assert.equal(fromDoc({ _id: "x", name: "a" }).callerMemory.language, false);
  assert.equal(
    fromDoc({ _id: "x", name: "a", callerMemory: { language: true } }).callerMemory.language,
    true,
  );
});

// ── Aufnahme (0.10.0) ────────────────────────────────────────────────────────

// Der Default trägt die Bestandsdokumente: Agents, die vor diesem Feld angelegt wurden,
// kennen es nicht — würde „fehlt" als „aus" gelesen, hörte eine bestehende Appliance nach
// dem Update stillschweigend auf aufzunehmen.
test("recording: fehlendes Feld gilt als aktiv, gespeichertes false gewinnt", () => {
  assert.equal(defaultAgent().recording.enabled, true);
  assert.equal(fromDoc({ _id: "x", name: "a" }).recording.enabled, true);
  assert.equal(fromDoc({ _id: "x", name: "a", recording: {} }).recording.enabled, true);
  assert.equal(
    fromDoc({ _id: "x", name: "a", recording: { enabled: false } }).recording.enabled,
    false,
  );
});

// Anrufkontext je MCP-Server (0.19.6): fehlend oder unbekannt heißt none — nie mehr als gewollt.
test("mcpServers.callContext: fehlend/unbekannt → none, ids/full bleiben", () => {
  const doc = (callContext?: string) => ({
    _id: "x",
    name: "Stub",
    mcpServers: [{ name: "crm", url: "https://mcp.example.com/mcp", ...(callContext ? { callContext } : {}) }],
  });
  assert.equal(fromDoc(doc() as never).mcpServers[0]?.callContext, "none");
  assert.equal(fromDoc(doc("alles") as never).mcpServers[0]?.callContext, "none");
  assert.equal(fromDoc(doc("ids") as never).mcpServers[0]?.callContext, "ids");
  assert.equal(fromDoc(doc("full") as never).mcpServers[0]?.callContext, "full");
});

// Erlaubte Weiterleitungsziele (0.19.7): Ohne Liste kein Schlüssel, ungültig öffnet nie etwas.
test("transferTargets: fehlt/null → kein Schlüssel, Liste geprüft, Unfug → leer", () => {
  const doc = (transferTargets?: unknown) => ({ _id: "x", name: "Stub", ...(transferTargets !== undefined ? { transferTargets } : {}) });
  assert.equal("transferTargets" in fromDoc(doc() as never), false, "fehlt → transfer_call wie bisher");
  assert.equal("transferTargets" in fromDoc(doc(null) as never), false, "null = Beschränkung aufgehoben");
  assert.equal("transferTargets" in defaultAgent(), false, "Default-Agent ohne Liste");
  assert.deepEqual(fromDoc(doc([]) as never).transferTargets, [], "leer bleibt leer = gesperrt");
  assert.deepEqual(
    fromDoc(doc([{ number: "101", label: "Technik" }, { number: "abc" }]) as never).transferTargets,
    [{ number: "101", label: "Technik" }],
  );
  assert.deepEqual(fromDoc(doc("101") as never).transferTargets, [], "kein Array → leer, nicht offen");
  assert.deepEqual(
    fromDoc(doc([{ number: "101", when: "Wenn jemand auf dem Weg ist." }, { number: "102", when: 5 }]) as never).transferTargets,
    [{ number: "101", when: "jemand auf dem Weg ist" }, { number: "102" }],
    "Anlass (0.21.12) bereinigt; ein ungültiger, am Schema vorbei gespeichert, entfällt allein",
  );
});
