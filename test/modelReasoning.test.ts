import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, beforeEach, test } from "node:test";

import { resolveWithOverlay } from "../src/ari/agentResolver.js";
import { config } from "../src/config.js";
import { RequestModel } from "../src/db/models/Request.js";
import { generateGreeting } from "../src/llm/greetingPrompt.js";
import { detectAndLocalize, translateCatalog } from "../src/llm/localize.js";
import { summarizeTranscript } from "../src/llm/summarize.js";
import { streamChatCompletion } from "../src/native/llmStream.js";

/**
 * Nachdenken je Stufe der Modellkette (0.21.8), geprüft an dem, was wirklich auf die Leitung
 * geht: für das Gespräch, die Zusammenfassung und die Lokalisierung. Ohne Angabe muss der
 * Request-Körper derselbe sein wie vorher.
 */

const CLAUDE = "bedrock/claude-haiku-4-5@eu-central-1";

let bodies: Array<Record<string, unknown>> = [];
let usage: Record<string, unknown> = { prompt_tokens: 100, completion_tokens: 20 };
let server: http.Server;
const saved = { baseUrl: config.llm.requestyBaseUrl, apiKey: config.llm.requestyApiKey, localize: config.localize.model };

before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      bodies.push(body);
      if (String(body.model).includes("kaputt")) {
        res.writeHead(502).end("Anbieter weg");
        return;
      }
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Gern." }, index: 0 }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop", index: 0 }], usage })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      const content = '{"language":"en","greeting":"Guten Tag.","phrases":{"filler.0":"One moment."}}';
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  config.llm.requestyBaseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  config.llm.requestyApiKey = "test-key";
});

after(async () => {
  config.llm.requestyBaseUrl = saved.baseUrl;
  config.llm.requestyApiKey = saved.apiKey;
  config.localize.model = saved.localize;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  bodies = [];
  usage = { prompt_tokens: 100, completion_tokens: 20 };
});

const stream = (extra: Partial<Parameters<typeof streamChatCompletion>[0]> = {}) =>
  streamChatCompletion(
    {
      baseUrl: config.llm.requestyBaseUrl,
      apiKey: "k",
      model: "a/b",
      messages: [{ role: "system", content: "Du hilfst." }, { role: "user", content: "Hallo" }],
      temperature: 0.5,
      signal: new AbortController().signal,
      ...extra,
    },
    () => {},
  );

const TRANSCRIPT = [{ t: 0, speaker: "agent", text: "Guten Tag" }, { t: 2, speaker: "caller", text: "Hallo" }];
const CATALOG = { "filler.0": "Einen Moment bitte." };

// ── Ohne Angabe: der Request von früher ─────────────────────────────────────

test("Gespräch ohne Angabe: Request-Körper wie bisher, kein reasoning_effort", async () => {
  await stream();
  assert.deepEqual(bodies[0], {
    model: "a/b",
    stream: true,
    messages: [{ role: "system", content: "Du hilfst." }, { role: "user", content: "Hallo" }],
    temperature: 0.5,
  });
});

test("Zusammenfassung ohne Angabe: Request-Körper wie bisher", async () => {
  await summarizeTranscript(TRANSCRIPT, "Fasse zusammen.", "a/b");
  assert.deepEqual(bodies[0], {
    model: "a/b",
    messages: [{ role: "system", content: "Fasse zusammen." }, { role: "user", content: "[0.0s] agent: Guten Tag\n[2.0s] caller: Hallo" }],
    temperature: 0.3,
  });
});

test("Lokalisierung ohne Angabe: Request-Körper wie bisher, samt max_tokens", async () => {
  await detectAndLocalize("caller: Hello", CATALOG, { model: "a/b" });
  await translateCatalog(CATALOG, "de", "en", { model: "a/b" });
  await generateGreeting("Begrüße freundlich.", "de", { model: "a/b" });
  assert.equal(bodies.length, 3);
  for (const body of bodies) {
    assert.deepEqual(Object.keys(body), ["model", "messages", "temperature", "max_tokens", "response_format"]);
    assert.equal(body.model, "a/b");
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 1000);
    assert.deepEqual(body.response_format, { type: "json_object" });
  }
});

// ── Mit Angabe: nur diese Stufe ─────────────────────────────────────────────

test("Gespräch mit Angabe: Der Wert geht genau so als reasoning_effort mit", async () => {
  for (const effort of ["none", "low", "medium", "high"] as const) await stream({ reasoningEffort: effort });
  assert.deepEqual(bodies.map((b) => b.reasoning_effort), ["none", "low", "medium", "high"]);
});

test("Gespräch: Ein Claude-Modell mit Angabe behält den Cache-Breakpoint", async () => {
  await stream({ model: CLAUDE, promptCache: true, reasoningEffort: "low" });
  assert.equal(bodies[0]!.reasoning_effort, "low");
  assert.deepEqual((bodies[0]!.messages as Array<{ content: unknown }>)[0]!.content, [
    { type: "text", text: "Du hilfst.", cache_control: { type: "ephemeral" } },
  ]);
});

test("Zusammenfassung: Stufe 1 schickt das Feld, die Ausweichstufe nicht, gemeldet wird der reine Name", async () => {
  const res = await summarizeTranscript(TRANSCRIPT, "Fasse zusammen.", `a/kaputt?reasoning=none,${CLAUDE}`);
  assert.deepEqual(bodies.map((b) => b.model), ["a/kaputt", CLAUDE], "kein Anhang auf der Leitung");
  assert.equal(bodies[0]!.reasoning_effort, "none");
  assert.equal("reasoning_effort" in bodies[1]!, false);
  assert.equal(res.model, CLAUDE);
  const single = await summarizeTranscript(TRANSCRIPT, "Fasse zusammen.", "a/b?reasoning=low");
  assert.equal(single.model, "a/b");
});

// Denk-Token zählen in max_tokens mit, und Claude lehnt ein Denkbudget oberhalb der Grenze ab.
// Eine aus LLM_MODEL kopierte Kette soll hier trotzdem laufen.
test("Lokalisierung: Mit Angabe entfällt max_tokens, die Ausweichstufe ohne Angabe hat es wieder", async () => {
  config.localize.model = "a/kaputt?reasoning=low,c/d";
  try {
    const res = await detectAndLocalize("caller: Hello", CATALOG);
    assert.equal(res.language, "en");
  } finally {
    config.localize.model = saved.localize;
  }
  assert.deepEqual(bodies.map((b) => b.model), ["a/kaputt", "c/d"]);
  assert.equal(bodies[0]!.reasoning_effort, "low");
  assert.equal("max_tokens" in bodies[0]!, false);
  assert.equal("reasoning_effort" in bodies[1]!, false);
  assert.equal(bodies[1]!.max_tokens, 1000);
});

test("Unbekannter Wert: Die Stufe läuft mit reinem Namen und ohne das Feld", async () => {
  await summarizeTranscript(TRANSCRIPT, "Fasse zusammen.", "a/b?reasoning=turbo");
  await detectAndLocalize("caller: Hello", CATALOG, { model: "a/b?resoning=none" });
  for (const body of bodies) {
    assert.equal(body.model, "a/b");
    assert.equal("reasoning_effort" in body, false);
  }
  assert.equal(bodies[1]!.max_tokens, 1000);
});

// ── Verbrauch ───────────────────────────────────────────────────────────────

test("Nutzung: Denk-Token werden gelesen; 0, null oder kein Bericht lassen das Feld weg", async () => {
  usage = { prompt_tokens: 100, completion_tokens: 433, completion_tokens_details: { reasoning_tokens: 408 } };
  const thinking = await stream();
  assert.equal(thinking.usage?.reasoningTokens, 408);
  assert.equal(thinking.usage?.completionTokens, 433, "Teilmenge, nicht zusätzlich");
  for (const details of [{ reasoning_tokens: 0 }, {}, null, undefined]) {
    usage = { prompt_tokens: 100, completion_tokens: 20, ...(details === undefined ? {} : { completion_tokens_details: details }) };
    const res = await stream();
    assert.equal("reasoningTokens" in res.usage!, false, JSON.stringify(details));
  }
});

// Ein im Schema fehlendes Feld fiele beim Schreiben still heraus — und damit auch in call.ended,
// das die Kennzahlen aus dem Dokument liest.
test("Kennzahl: Das Schema am Request kennt llmReasoningTokens", () => {
  const doc = new RequestModel({ metrics: { llmReasoningTokens: 408 } }).toObject() as { metrics: Record<string, unknown> };
  assert.equal(doc.metrics.llmReasoningTokens, 408);
});

// ── Agent und Overlay ───────────────────────────────────────────────────────

test("think.model am Agenten und im Overlay darf die Angabe tragen, sie kommt unverändert an", () => {
  const doc = { _id: "65a000000000000000000001", name: "a", voiceProvider: "native", think: { model: "x/y?reasoning=low" } };
  assert.equal(resolveWithOverlay(doc, undefined).agent.think.model, "x/y?reasoning=low");
  const value = `a/b?reasoning=none,${CLAUDE}`;
  const overlaid = resolveWithOverlay(doc, { think: { model: value } });
  assert.deepEqual(overlaid.invalid, []);
  assert.deepEqual(overlaid.ignored, []);
  assert.equal(overlaid.agent.think.model, value);
});
