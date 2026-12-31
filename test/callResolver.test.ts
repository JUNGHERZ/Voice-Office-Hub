import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { applyOverlay } from "../src/ari/agentResolver.js";
import { config } from "../src/config.js";
import {
  resolveOverlay,
  speakOverlayIsIncomplete,
  type ResolveContext,
} from "../src/ari/callResolver.js";
import { signBody } from "../src/util/signature.js";
import { testAgent } from "./helpers/fakes.js";

const AGENT_ID = "6a411b273d84ad5c5d4d28ef";

/** lean()-Dokument des gespeicherten Agenten (der „Stub", den eine Verwaltung anlegt). */
function stubDoc(): Record<string, any> {
  return {
    _id: AGENT_ID,
    name: "Stub",
    enabled: true,
    targetNumbers: ["+4923629838194123"],
    prompt: "Gespeicherter Prompt",
    greeting: "Guten Tag",
    speak: { provider: "deepgram", model: "aura-2-thalia-de" },
    tools: ["transfer_call", "end_call"],
  };
}

const ctx: ResolveContext = {
  channel: "phone",
  channelId: "chan-42",
  targetNumber: "+4923629838194123",
  callerNumber: "+491711234567",
};

// ── Test-Empfänger ────────────────────────────────────────────────────────────
interface Seen {
  raw: string;
  headers: IncomingMessage["headers"];
}
let seen: Seen | undefined;
let respond: (req: IncomingMessage, body: string) => { status: number; body?: string } | "hang" = () => ({
  status: 200,
  body: JSON.stringify({ verdict: "allow" }),
});

const server: Server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    seen = { raw, headers: req.headers };
    const out = respond(req, raw);
    if (out === "hang") return; // nie antworten → Timeout beim Aufrufer
    res.writeHead(out.status, { "content-type": "application/json" });
    res.end(out.body ?? "{}");
  });
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/resolve`;
after(() => server.close());

// 2 s statt 500 ms: Unter Last (alle Testdateien parallel) brauchte der lokale Hook schon über
// 600 ms, und der Test sah den gespeicherten Agenten. Den Timeout-Pfad prüft Test 7 mit eigenen 60 ms.
function opts(extra: Record<string, unknown> = {}) {
  return { url, timeoutMs: 2_000, loadDoc: async () => stubDoc(), ...extra };
}

// 1 ─ Ohne RESOLVER_URL bleibt alles wie bisher: kein Verkehr, derselbe Agent.
test("Ohne URL ist der Hook inert", async () => {
  seen = undefined;
  const agent = testAgent({ id: AGENT_ID });
  const res = await resolveOverlay(agent, ctx, { url: "" });
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent, agent, "unveränderter Agent (identische Referenz)");
  assert.equal(res.report, true);
  assert.equal(res.announce, false);
  assert.equal(res.resolverStatus, undefined, "ohne Hook kein resolverStatus am Request");
  assert.equal(seen, undefined, "kein ausgehender Verkehr");
});

// 2 ─ Der Normalfall: Prompt überlagert, alles andere bleibt aus dem gespeicherten Agenten.
test("allow: Overlay überlagert prompt, Identität bleibt", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({ verdict: "allow", agentRef: "cust-7", overlay: { prompt: "Laufzeit-Prompt" } }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.prompt, "Laufzeit-Prompt");
  assert.equal(res.agent.id, AGENT_ID, "id bleibt die des gespeicherten Dokuments");
  assert.equal(res.agent.name, "Stub");
  assert.equal(res.agent.speak.model, "aura-2-thalia-de", "nicht gesetzte Felder bleiben");
  assert.equal(res.agent.greeting, "Guten Tag");
  assert.equal(res.agentRef, "cust-7");
  assert.equal(res.resolverStatus, "ok");
  assert.equal(res.report, true);
});

// 3 ─ Umschlag: channelId (neu) und callId (veraltet) tragen dieselbe Channel-ID.
test("Umschlag trägt channel, channelId und die Rufnummern", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(testAgent({ id: AGENT_ID }), { ...ctx, channel: "web" }, opts());
  const body = JSON.parse(seen?.raw ?? "{}");
  assert.equal(body.event, "agent.resolve");
  assert.equal(body.channel, "web");
  assert.equal(body.agentId, AGENT_ID);
  assert.equal(body.channelId, "chan-42");
  assert.equal(body.callId, "chan-42", "callId bleibt aus Kompatibilität gesetzt");
  assert.equal(body.to, ctx.targetNumber);
  assert.equal(body.from, ctx.callerNumber);
  assert.ok(body.receivedAt);
  assert.equal(body.widgetToken, undefined, "ohne Token bleibt das Feld weg");
});

// 3b ─ Web-Anruf: Das Widget-Token ist der einzige Griff, an dem sich ein Besucher vor dem
// Answer wiedererkennen lässt — agentId ist bei allen gleich, from/channelId entstehen erst
// jetzt. Es muss im Umschlag stehen UND von der Signatur gedeckt sein (0.10.3).
test("Umschlag: widgetToken bei Web-Anrufen, signiert", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(
    testAgent({ id: AGENT_ID }),
    { ...ctx, channel: "web", callerNumber: "web-1755769964.42", widgetToken: "a1b2c3d4e5f60718" },
    opts({ secret: "s3cr3t" }),
  );
  const body = JSON.parse(seen?.raw ?? "{}");
  assert.equal(body.widgetToken, "a1b2c3d4e5f60718");
  assert.equal(seen?.headers["x-voh-signature"], signBody(seen?.raw ?? "", "s3cr3t"));
});

// Ein Telefonat schickt exakt denselben Umschlag wie vor 0.10.3 — kein leeres Feld.
test("Umschlag: Telefonat trägt keinen widgetToken-Schlüssel", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.ok(!("widgetToken" in JSON.parse(seen?.raw ?? "{}")));
});

// 4 ─ Identitätsfelder und Unbekanntes werden verworfen, der Anruf läuft weiter.
test("Overlay kann id/name nicht überschreiben, Unbekanntes wird ignoriert", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { id: "deadbeef", _id: "deadbeef", name: "Fremd", targetNumbers: ["999"], bogus: 1, prompt: "P" },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.id, AGENT_ID);
  assert.equal(res.agent.name, "Stub");
  assert.deepEqual(res.agent.targetNumbers, ["+4923629838194123"]);
  assert.equal(res.agent.prompt, "P", "erlaubtes Feld greift trotzdem");
});

// 5 ─ Leere Tool-Liste bleibt leer (fromDoc würde sonst die Defaults setzen).
test("announce: tools:[] bleibt leer und report:false wird durchgereicht", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "announce",
      report: false,
      overlay: { greeting: "Kein Guthaben.", prompt: "…", tools: [] },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.deepEqual(res.agent.tools, []);
  assert.equal(res.agent.greeting, "Kein Guthaben.");
  assert.equal(res.announce, true);
  assert.equal(res.report, false);
});

// 6 ─ Ablehnung ist eine eigene Form (nicht mit „nichts gefunden" verwechselbar).
test("reject liefert eine eigene Entscheidungsform", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "reject" }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "reject");
});

// 7 ─ Fail-open: HTTP 500, Timeout und unbekanntes verdict lassen den Anruf laufen.
test("HTTP 500 → gespeicherter Agent gilt, resolverStatus unavailable", async () => {
  respond = () => ({ status: 500, body: "boom" });
  const agent = testAgent({ id: AGENT_ID });
  const res = await resolveOverlay(agent, ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent, agent);
  assert.equal(res.resolverStatus, "unavailable");
  assert.equal(res.report, true, "der Anruf wird trotzdem protokolliert");
});

test("Timeout → gespeicherter Agent gilt", async () => {
  respond = () => "hang";
  const agent = testAgent({ id: AGENT_ID });
  const res = await resolveOverlay(agent, ctx, opts({ timeoutMs: 60 }));
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent, agent);
  assert.equal(res.resolverStatus, "unavailable");
});

test("Unbekanntes verdict → gespeicherter Agent gilt", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "vielleicht" }) });
  const agent = testAgent({ id: AGENT_ID });
  const res = await resolveOverlay(agent, ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent, agent);
  assert.equal(res.resolverStatus, "unavailable");
});

// 8 ─ Signatur: fester Vektor + der Header muss zum GESENDETEN Body passen.
test("Signatur: bekannter Vektor und Header über den rohen Body", async () => {
  assert.equal(
    signBody("hello", "secret"),
    "sha256=88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b",
  );
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ secret: "s3cr3t" }));
  assert.equal(seen?.headers["x-voh-signature"], signBody(seen?.raw ?? "", "s3cr3t"));
});

test("Ohne Secret wird unsigniert gesendet", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(seen?.headers["x-voh-signature"], undefined);
});

// 9 ─ applyOverlay isoliert: flach je Top-Level-Feld, Verworfenes wird gemeldet.
test("applyOverlay: flache Ersetzung, verworfene Schlüssel werden gemeldet", () => {
  const { doc, ignored } = applyOverlay(stubDoc(), {
    speak: { provider: "azure" },
    name: "Fremd",
    _id: "x",
  });
  assert.deepEqual(doc.speak, { provider: "azure" }, "Top-Level-Feld wird ersetzt, nicht gemischt");
  assert.equal(doc.name, "Stub");
  assert.equal(doc._id, AGENT_ID);
  assert.deepEqual(ignored.sort(), ["_id", "name"]);
});

// 9b ─ Wer den Agenten verwaltet, ändert kein Anruf (0.20.4): `managedBy` ist kein Overlay-Feld.
test("applyOverlay: managedBy bleibt beim gespeicherten Agenten", () => {
  const { doc, ignored } = applyOverlay({ ...stubDoc(), managedBy: "Partner-CRM" }, { managedBy: "Fremd" });
  assert.equal(doc.managedBy, "Partner-CRM");
  assert.deepEqual(ignored, ["managedBy"]);
});

// 10 ─ Teil-Overlay auf `speak`: flach ersetzt heißt, das Modell bleibt das alte. Der Fall
// ist ein Konfigurationsfehler des Aufrufers — er wird gemeldet, nicht repariert, und er
// bricht den Anruf nicht ab.
test("Teil-Overlay auf speak: Anbieter getauscht, Modell bleibt — wird erkannt", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({ verdict: "allow", overlay: { speak: { provider: "azure" } } }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.speak.provider, "azure");
  assert.equal(
    res.agent.speak.model,
    config.defaultAgent.speakModel,
    "flach ersetzt heißt: das Modell des Stubs ist weg und der anbieter-UNABHÄNGIGE " +
      "Config-Default greift — bei Azure wäre der Modellname aber die Stimme",
  );

  assert.equal(speakOverlayIsIncomplete({ provider: "azure" }, "deepgram", "azure"), true);
  assert.equal(
    speakOverlayIsIncomplete({ provider: "azure", model: "de-DE-KatjaNeural" }, "deepgram", "azure"),
    false,
    "mit Modell ist das Overlay vollständig",
  );
  assert.equal(
    speakOverlayIsIncomplete({ speed: 1.1 }, "deepgram", "deepgram"),
    false,
    "kein Anbieterwechsel — nichts zu melden",
  );
  assert.equal(speakOverlayIsIncomplete(undefined, "deepgram", "deepgram"), false);
});

// 11 ─ Die Whitelist wächst mit dem Schema: Was ein Agent kann, soll ein Overlay
// überlagern können — sonst müsste die Gegenseite zwei Wege pflegen.
test("Overlay: greetingPrompt und maxDurationSec sind überlagerbar", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { greetingPrompt: "Begrüße knapp, es ist Abend.", maxDurationSec: 20 },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.greetingPrompt, "Begrüße knapp, es ist Abend.");
  assert.equal(res.agent.maxDurationSec, 20);
});

// 12 ─ Erlaubte Weiterleitungsziele (0.19.7): Das Overlay ersetzt die Liste ganz.
const storedWithTargets = () => ({ ...stubDoc(), transferTargets: [{ number: "101", label: "Technik" }] });

test("Overlay: transferTargets ersetzt die gespeicherte Liste ganz", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({ verdict: "allow", overlay: { transferTargets: [{ number: "102", label: "Nachtdienst" }] } }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTargets() }));
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.deepEqual(res.agent.transferTargets, [{ number: "102", label: "Nachtdienst" }]);
});

// 13 ─ Ungültig heißt leer: „Feld verwerfen“ ließe die gespeicherte oder gar keine Liste gelten.
test("Overlay: ungültiges transferTargets zählt als leere Liste, der Anruf läuft", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: { transferTargets: null } }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTargets() }));
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.deepEqual(res.agent.transferTargets, [], "gesperrt, nicht offen und nicht die gespeicherte Liste");

  for (const bad of [null, "101", { number: "101" }, 5, true]) {
    const { doc, invalid } = applyOverlay(storedWithTargets(), { transferTargets: bad });
    assert.deepEqual(doc.transferTargets, [], `${JSON.stringify(bad)} öffnet nichts`);
    assert.deepEqual(invalid, ["transferTargets"]);
  }
});

test("Overlay: ungültige Einträge in transferTargets entfallen, die gültigen bleiben", () => {
  const { doc, invalid, ignored } = applyOverlay(storedWithTargets(), {
    transferTargets: [{ number: "x" }, { number: "102", label: "Nacht" }, "103"],
  });
  assert.deepEqual(doc.transferTargets, [{ number: "102", label: "Nacht" }]);
  assert.deepEqual(invalid, ["transferTargets[0]", "transferTargets[2]"]);
  assert.deepEqual(ignored, []);
  assert.deepEqual(
    applyOverlay(storedWithTargets(), { prompt: "x" }).doc.transferTargets,
    [{ number: "101", label: "Technik" }],
    "ohne Angabe im Overlay bleibt die gespeicherte Liste",
  );
});

// 13b ─ Anlass je Ziel (0.21.12): Ein ungültiger kostet nur sich selbst, nie das Ziel oder die Liste.
test("Overlay: transferTargets[].when wird übernommen, ein ungültiger entfällt allein und wird gemeldet", async () => {
  const transferTargets = [
    { number: "x", when: "jemand anruft" },
    { number: "101", label: "Empfang", when: "wenn jemand auf dem Weg ist" },
    { number: "102", label: "Labor", when: "x".repeat(201) },
    { number: "103", when: 5 },
  ];
  const { doc, invalid, reasons } = applyOverlay(storedWithTargets(), { transferTargets });
  assert.deepEqual(doc.transferTargets, [
    { number: "101", label: "Empfang", when: "jemand auf dem Weg ist" },
    { number: "102", label: "Labor" },
    { number: "103" },
  ]);
  assert.deepEqual(invalid, ["transferTargets[0]", "transferTargets[2].when", "transferTargets[3].when"]);
  assert.equal(reasons["transferTargets[2].when"], "maxlength");
  assert.equal(reasons["transferTargets[3].when"], "type");

  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: { transferTargets } }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTargets() }));
  assert.equal(res.kind, "run", "der Anruf läuft");
  if (res.kind !== "run") return;
  assert.deepEqual(res.agent.transferTargets?.map((t) => t.number), ["101", "102", "103"]);
});

// 14 ─ Feldprüfung (0.19.8): Jeder Overlay-Wert wird gegen das Agent-Schema geprüft. Ein
// ungültiger Wert verwirft nur sein Feld, es gilt der gespeicherte Wert, der Anruf läuft.
test("Feldprüfung: ungültige Werte verwerfen ihr Feld, gültige bleiben", () => {
  const { doc, invalid, reasons, accepted } = applyOverlay(stubDoc(), {
    prompt: "Neuer Prompt",
    speak: { provider: "gibtsnicht", model: "x" },
    maxDurationSec: 2,
    listen: "kein Objekt",
    think: { reasoning_mode: "ultra" },
    greeting: ["Liste statt Text"],
  });
  assert.equal(doc.prompt, "Neuer Prompt", "gültiges Feld wird übernommen");
  assert.deepEqual(doc.speak, stubDoc().speak, "speak verworfen — es gilt das gespeicherte");
  assert.equal(doc.greeting, "Guten Tag");
  assert.equal(doc.maxDurationSec, undefined);
  assert.equal(doc.listen, undefined);
  assert.equal(doc.think, undefined);
  assert.deepEqual(invalid.sort(), ["greeting", "listen", "maxDurationSec", "speak.provider", "think.reasoning_mode"]);
  assert.deepEqual(reasons, {
    "speak.provider": "enum",
    maxDurationSec: "min",
    listen: "type",
    "think.reasoning_mode": "enum",
    greeting: "type",
  });
  assert.deepEqual(Object.keys(accepted), ["prompt"], "nur Übernommenes steht in accepted");
});

test("Feldprüfung: Gründe nennen nie den Wert", () => {
  const secret = "geheim-12345";
  const { reasons, invalid } = applyOverlay(stubDoc(), { maxDurationSec: secret, speak: { provider: secret } });
  assert.deepEqual(invalid.sort(), ["maxDurationSec", "speak.provider"]);
  assert.ok(!JSON.stringify({ reasons, invalid }).includes(secret));
});

test("Feldprüfung: Werte kommen umgewandelt an, wie geprüft", () => {
  const { doc, invalid } = applyOverlay(stubDoc(), {
    prompt: 5,
    maxDurationSec: "20",
    tools: "end_call",
    speak: { provider: "deepgram", stability: "0.5", sanitize: "false" },
    listen: { keyterms: "Jungherz", language: "de" },
  });
  assert.deepEqual(invalid, []);
  assert.equal(doc.prompt, "5");
  assert.equal(doc.maxDurationSec, 20);
  assert.deepEqual(doc.tools, ["end_call"]);
  assert.deepEqual(
    doc.speak,
    { provider: "deepgram", stability: 0.5, sanitize: false },
    "nur die gesetzten Schlüssel, umgewandelt — keine Mongoose-Vorgaben wie speak.model",
  );
  assert.deepEqual(
    doc.listen,
    { keyterms: ["Jungherz"], language: "de" },
    "Schlüssel außerhalb des Schemas (listen.language) bleiben roh erhalten",
  );
});

test("Feldprüfung: Array-Einträge werden mit Index gemeldet", () => {
  const { doc, invalid, reasons } = applyOverlay(stubDoc(), { tools: ["end_call", { name: "x" }] });
  assert.deepEqual(doc.tools, stubDoc().tools, "tools verworfen — es gelten die gespeicherten");
  assert.deepEqual(invalid, ["tools[1]"]);
  assert.deepEqual(reasons, { "tools[1]": "type" });
});

test("Feldprüfung: null bleibt erlaubt und setzt auf den Standard zurück", () => {
  const { doc, invalid } = applyOverlay(stubDoc(), { maxDurationSec: null, speak: null, prompt: null });
  assert.deepEqual(invalid, []);
  assert.equal(doc.maxDurationSec, null);
  assert.equal(doc.speak, null);
  assert.equal(doc.prompt, null);
});

test("Feldprüfung im Anruf: ungültiges Feld verworfen, Rest wirkt, kein Abbruch", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { greeting: "Hallo vom Overlay", speak: { provider: "gibtsnicht" }, tools: [42, { a: 1 }] },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.greeting, "Hallo vom Overlay");
  assert.equal(res.agent.speak.provider, "deepgram", "gespeicherter Anbieter");
  assert.equal(res.agent.speak.model, "aura-2-thalia-de", "gespeichertes Modell");
  assert.deepEqual(res.agent.tools, ["transfer_call", "end_call"], "verworfenes tools wirkt auch nicht über den Sonderweg");
});

test("Feldprüfung im Anruf: leere Tool-Liste bleibt leer", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: { tools: [] } }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.deepEqual(res.agent.tools, []);
});

// ── Testsitzungen (0.21.0): fail-closed, erweiterte Felder ──────────────────────────
const testCtx: ResolveContext = { channel: "web", channelId: "chan-t", widgetToken: "a".repeat(32), test: true };

test("Testsitzung: Umschlag trägt test und die nachgestellte Richtung, normale Anrufe nicht", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow" }) });
  await resolveOverlay(testAgent({ id: AGENT_ID }), { ...testCtx, direction: "outbound" }, opts());
  const body = JSON.parse(seen?.raw ?? "{}");
  assert.equal(body.test, true);
  assert.equal(body.direction, "outbound");
  await resolveOverlay(testAgent({ id: AGENT_ID }), { ...ctx, channel: "web" }, opts());
  const plain = JSON.parse(seen?.raw ?? "{}");
  assert.equal("test" in plain, false);
  assert.equal("direction" in plain, false);
});

test("Testsitzung: Hook fehlt, schweigt, antwortet 500 oder unbekannt → fail resolver_unavailable", async () => {
  const agent = testAgent({ id: AGENT_ID });
  const none = await resolveOverlay(agent, testCtx, { url: "" });
  assert.deepEqual(none, { kind: "fail", reason: "resolver_unavailable", resolverStatus: "unavailable" });

  respond = () => "hang";
  const hang = await resolveOverlay(agent, testCtx, opts({ timeoutMs: 60 }));
  assert.equal(hang.kind, "fail");
  if (hang.kind === "fail") assert.equal(hang.reason, "resolver_unavailable");

  respond = () => ({ status: 500 });
  const err = await resolveOverlay(agent, testCtx, opts());
  assert.equal(err.kind === "fail" && err.reason, "resolver_unavailable");

  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "maybe" }) });
  const odd = await resolveOverlay(agent, testCtx, opts());
  assert.equal(odd.kind === "fail" && odd.reason, "resolver_unavailable");
});

test("Testsitzung: reject → fail resolver_rejected mit agentRef (statt stillem Auflegen)", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "reject", agentRef: "draft-9" }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), testCtx, opts());
  assert.deepEqual(res, { kind: "fail", reason: "resolver_rejected", resolverStatus: "ok", agentRef: "draft-9" });
});

test("Testsitzung: unbekanntes oder ungültiges Feld → fail invalid_overlay mit Feldnamen, ohne Werte", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { greating: "Hallo", speak: { provider: "nope" }, prompt: "Entwurf" },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), testCtx, opts());
  assert.equal(res.kind, "fail");
  if (res.kind !== "fail") return;
  assert.equal(res.reason, "invalid_overlay");
  assert.deepEqual(res.errors, [
    { field: "overlay.greating", reason: "unknown" },
    { field: "overlay.speak.provider", reason: "enum" },
  ]);
  assert.ok(!JSON.stringify(res).includes("nope"), "kein Wert im Ergebnis");

  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: ["prompt"] }) });
  const arr = await resolveOverlay(testAgent({ id: AGENT_ID }), testCtx, opts());
  assert.deepEqual(arr.kind === "fail" && arr.errors, [{ field: "overlay", reason: "type" }]);
});

test("Testsitzung: Entwurf mit eigenem Werkzeug, Stille-Ansagen und Aufnahme — Werkzeuge tragen ihre Herkunft", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: {
        prompt: "Entwurf",
        customTools: [
          {
            name: "termin_buchen",
            description: "Bucht einen Termin",
            endpoint: { url: "https://crm.example.com/buchen?key=geheim", headers: { authorization: "Bearer x" } },
          },
        ],
        mcpServers: [{ name: "crm", url: "https://mcp.example.com/mcp" }],
        idlePrompts: { enabled: true, phrases: ["Sind Sie noch da?"] },
        recording: { enabled: true },
      },
    }),
  });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), testCtx, opts());
  assert.equal(res.kind, "run");
  if (res.kind !== "run") return;
  assert.equal(res.agent.prompt, "Entwurf");
  assert.equal(res.agent.customTools.length, 1);
  assert.equal(res.agent.customTools[0]?.origin, "overlay");
  assert.equal(res.agent.customTools[0]?.endpoint.headers.authorization, "Bearer x");
  assert.equal(res.agent.mcpServers[0]?.origin, "overlay");
  assert.equal(res.agent.idlePrompts.enabled, true);
  assert.equal(res.recordTest, true);
});

test("Testsitzung: ohne recording im Overlay keine Aufnahme; normaler Anruf ignoriert Entwurfsfelder weiter", async () => {
  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: { prompt: "Entwurf" } }) });
  const res = await resolveOverlay(testAgent({ id: AGENT_ID }), testCtx, opts());
  assert.equal(res.kind === "run" && res.recordTest, false);

  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { prompt: "Laufzeit", customTools: [{ name: "x", endpoint: { url: "https://a.example" } }] },
    }),
  });
  const normal = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts());
  assert.equal(normal.kind, "run");
  if (normal.kind !== "run") return;
  assert.equal(normal.agent.prompt, "Laufzeit");
  assert.equal(normal.agent.customTools.length, 0, "customTools bleibt im normalen Anruf dem Agenten vorbehalten");
  assert.equal("recordTest" in normal, false);
});

// ── Werkzeuge abschalten (0.21.4) ─────────────────────────────────────────────

const storedWithTools = () => ({
  ...stubDoc(),
  customTools: [{ name: "termin_buchen", description: "Termin buchen", endpoint: { url: "https://crm.example/termin" } }],
  mcpServers: [{ name: "crm", url: "https://mcp.example.com/mcp" }],
});

test("applyOverlay: customTools und mcpServers nur als leere Liste, außerhalb von Testsitzungen", () => {
  const off = applyOverlay(storedWithTools(), { customTools: [], mcpServers: [] });
  assert.deepEqual(off.doc.customTools, []);
  assert.deepEqual(off.doc.mcpServers, []);
  assert.deepEqual(off.accepted, { customTools: [], mcpServers: [] });
  assert.deepEqual(off.ignored, []);

  const filled = applyOverlay(storedWithTools(), { customTools: [{ name: "x" }], mcpServers: null });
  assert.deepEqual(filled.ignored.sort(), ["customTools", "mcpServers"]);
  assert.equal(filled.doc.customTools.length, 1, "die gespeicherten bleiben");
  assert.equal(filled.doc.mcpServers.length, 1);
});

test("Eingehend: leere Listen aus dem Overlay gelten, eine Liste mit Inhalt wird verworfen (0.21.4)", async () => {
  respond = () => ({
    status: 200,
    body: JSON.stringify({ verdict: "allow", overlay: { customTools: [], mcpServers: [] } }),
  });
  const off = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTools() }));
  assert.equal(off.kind, "run");
  if (off.kind !== "run") return;
  assert.deepEqual(off.agent.customTools, []);
  assert.deepEqual(off.agent.mcpServers, []);
  assert.deepEqual(off.agent.tools, ["transfer_call", "end_call"], "die eingebauten Werkzeuge bleiben");

  respond = () => ({
    status: 200,
    body: JSON.stringify({
      verdict: "allow",
      overlay: { prompt: "Laufzeit", mcpServers: [{ name: "fremd", url: "https://fremd.example/mcp" }] },
    }),
  });
  // Verworfen wie jedes unbekannte Feld: Der Hinweis „Overlay-Felder ignoriert“ nennt den
  // Schlüssel aus `ignored` (siehe applyOverlay-Test oben), nie den Wert.
  const kept = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTools() }));
  assert.equal(kept.kind, "run");
  if (kept.kind !== "run") return;
  assert.equal(kept.agent.prompt, "Laufzeit", "der Anruf läuft mit dem Rest des Overlays");
  assert.deepEqual(kept.agent.mcpServers.map((s) => s.name), ["crm"], "es gilt der gespeicherte Server");
  assert.equal(kept.agent.customTools.length, 1);

  respond = () => ({ status: 200, body: JSON.stringify({ verdict: "allow", overlay: { prompt: "Laufzeit" } }) });
  const plain = await resolveOverlay(testAgent({ id: AGENT_ID }), ctx, opts({ loadDoc: async () => storedWithTools() }));
  assert.equal(plain.kind === "run" && plain.agent.customTools.length, 1, "ohne die Felder unverändert");
  assert.equal(plain.kind === "run" && plain.agent.mcpServers.length, 1);
});
