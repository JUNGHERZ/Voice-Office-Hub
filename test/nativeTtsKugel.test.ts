import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { WebSocketServer, type WebSocket as ServerSocket } from "ws";

import { kugelCanServe, kugelLanguage, kugelRestBase, kugelVoiceId, KugelTtsStream, type KugelTtsOptions } from "../src/native/ttsKugel.js";
import type { Logger } from "../src/util/logger.js";
import { waitFor } from "./helpers/fakes.js";

const PORT = 18102;

function makeOpts(over: Partial<KugelTtsOptions> = {}): KugelTtsOptions {
  return {
    baseUrl: `ws://127.0.0.1:${PORT}`,
    apiKey: "kugel-test-key",
    voiceId: "2835",
    modelId: "kugel-3.5",
    sampleRate: 8000,
    language: "de",
    ...over,
  };
}

function startServer() {
  const wss = new WebSocketServer({ port: PORT });
  const state: {
    connections: number;
    url?: string;
    auth?: string;
    socket?: ServerSocket;
    /** Alle empfangenen Nachrichten, geparst, über alle Verbindungen. */
    msgs: Array<Record<string, unknown>>;
  } = { connections: 0, msgs: [] };
  wss.on("connection", (socket, req) => {
    state.connections += 1;
    state.url = req.url ?? "";
    state.auth = String(req.headers.authorization ?? "");
    state.socket = socket;
    socket.on("message", (data: Buffer) => state.msgs.push(JSON.parse(data.toString()) as Record<string, unknown>));
  });
  const send = (m: Record<string, unknown>) => state.socket!.send(JSON.stringify(m));
  const audio = (bytes: number[]) => send({ audio: Buffer.from(bytes).toString("base64"), enc: "pcm_s16le", sr: 8000, chunk_id: 0 });
  return { wss, state, send, audio, close: () => new Promise<void>((r) => wss.close(() => r())) };
}

const kinds = (msgs: Array<Record<string, unknown>>) =>
  msgs.map((m) => (m.voice_id !== undefined ? "config" : m.text !== undefined ? "text" : Object.keys(m)[0]));

// 1 ─ Endpoint, Bearer-Auth, Config einmal (numerische voice_id), Text mit Trailing Space, Flush.
test("KugelTtsStream: URL, Auth, Config und Wire-Format", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts({ speed: 1.1 }), "call-1");
  await tts.start();

  assert.equal(srv.state.url, "/ws/tts/stream");
  assert.equal(srv.state.auth, "Bearer kugel-test-key");

  tts.sendText("Hallo Welt.");
  tts.sendText("Zweiter Satz. ");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 4);
  assert.deepEqual(srv.state.msgs[0], { voice_id: 2835, model_id: "kugel-3.5", sample_rate: 8000, language: "de", speed: 1.1 });
  assert.deepEqual(srv.state.msgs[1], { text: "Hallo Welt. " }, "Trailing Space");
  assert.deepEqual(srv.state.msgs[2], { text: "Zweiter Satz. " }, "kein doppeltes Leerzeichen");
  assert.deepEqual(srv.state.msgs[3], { flush: true });

  tts.close();
  await waitFor(() => srv.state.msgs.some((m) => m.close_socket === true));
  await srv.close();
});

// 2 ─ Base64-Audio → PCM-Buffer; `final` ist das Turn-Ende (flushed), session_closed nicht.
test("KugelTtsStream: Audio dekodieren, final → flushed", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-2");
  const audio: Buffer[] = [];
  let flushed = 0;
  tts.on("audio", (b) => audio.push(b));
  tts.on("flushed", () => flushed++);
  await tts.start();
  tts.sendText("Ein Satz.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);

  srv.send({ generation_started: true, chunk_id: 0, text: "Ein Satz." });
  srv.audio([1, 2, 3, 4]);
  srv.send({ chunk_complete: true, chunk_id: 0, audio_seconds: 0.1 });
  srv.send({ final: true, total_audio_seconds: 0.1 });
  srv.send({ session_closed: true, usage: { audio_seconds: 0.1, characters: 9, cost_cents: 0.01, currency: "eur" } });
  await waitFor(() => flushed === 1);
  assert.equal(audio.length, 1);
  assert.deepEqual([...audio[0]!], [1, 2, 3, 4]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(flushed, 1, "session_closed meldet kein zweites Turn-Ende");

  tts.close();
  await srv.close();
});

// 3 ─ Barge-in: Cancel senden, Frames bis `interrupted` verwerfen, danach wieder durchlassen.
//     Der Socket bleibt offen (kein Reconnect, keine neue Config).
test("KugelTtsStream: clear() bricht serverseitig ab und verwirft Nachzügler", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-3");
  const audio: Buffer[] = [];
  tts.on("audio", (b) => audio.push(b));
  await tts.start();
  tts.sendText("Ein langer Satz, der unterbrochen wird.");
  await waitFor(() => srv.state.msgs.length === 2);
  srv.audio([1, 1]);
  await waitFor(() => audio.length === 1);

  tts.clear();
  await waitFor(() => srv.state.msgs.some((m) => m.cancel === true));
  srv.audio([9, 9]); // schon unterwegs gewesen → muss verworfen werden
  srv.send({ final: true }); // gehört zum abgebrochenen Turn → kein flushed
  tts.sendText("Neuer Turn.");
  tts.flush();
  await waitFor(() => srv.state.msgs.filter((m) => m.flush === true).length === 1);
  srv.send({ interrupted: true });
  srv.audio([2, 2]);
  await waitFor(() => audio.length === 2);
  assert.deepEqual(audio.map((b) => [...b]), [[1, 1], [2, 2]], "Frame zwischen Cancel und interrupted verworfen");
  assert.equal(srv.state.connections, 1, "kein Reconnect");
  assert.deepEqual(kinds(srv.state.msgs), ["config", "text", "cancel", "text", "flush"]);

  tts.close();
  await srv.close();
});

// 4 ─ Ohne laufenden Turn gibt es nichts abzubrechen: kein Cancel, keine Quarantäne.
test("KugelTtsStream: clear() ohne laufenden Turn sendet kein Cancel", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-4");
  const audio: Buffer[] = [];
  tts.on("audio", (b) => audio.push(b));
  await tts.start();
  tts.sendText("Satz.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  srv.send({ final: true });
  srv.send({ session_closed: true, usage: { audio_seconds: 0.5, cost_cents: 0.04 } });
  await new Promise((r) => setTimeout(r, 30));

  tts.clear();
  tts.sendText("Nächster.");
  await waitFor(() => srv.state.msgs.length === 4);
  srv.audio([5, 5]);
  await waitFor(() => audio.length === 1, 500);
  assert.ok(!srv.state.msgs.some((m) => m.cancel === true));

  tts.close();
  await srv.close();
});

// 5 ─ Ein Cancel trifft beim Server nur den laufenden Turn; ein zweiter, der schon dort liegt,
//     würde danach gesprochen (gemessen am 28.12.2026). Turn B wartet deshalb hier auf das
//     `final` von Turn A, und ein Barge-in in der Zwischenzeit verwirft ihn ganz.
test("KugelTtsStream: es liegt nie mehr als ein Turn beim Server", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-5");
  let flushed = 0;
  tts.on("flushed", () => flushed++);
  await tts.start();
  tts.sendText("Einen Moment bitte."); // Warteansage (Turn A)
  tts.flush();
  tts.sendText("Ich habe nachgesehen."); // Fortsetzung (Turn B), noch ohne Flush
  await waitFor(() => srv.state.msgs.length === 3);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(kinds(srv.state.msgs), ["config", "text", "flush"], "Turn B wartet");

  srv.send({ final: true }); // Turn A fertig → Turn B geht hinaus
  await waitFor(() => srv.state.msgs.length === 4);
  assert.deepEqual(srv.state.msgs[3], { text: "Ich habe nachgesehen. " });
  assert.equal(flushed, 1);

  tts.clear(); // Turn B läuft → abbrechbar
  await waitFor(() => srv.state.msgs.some((m) => m.cancel === true));
  tts.close();
  await srv.close();
});

test("KugelTtsStream: Barge-in in die Warteansage verwirft auch die wartende Fortsetzung", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-5b");
  await tts.start();
  tts.sendText("Einen Moment bitte.");
  tts.flush();
  tts.sendText("Ich habe nachgesehen.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  tts.clear();
  await waitFor(() => srv.state.msgs.some((m) => m.cancel === true));
  srv.send({ interrupted: true });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(kinds(srv.state.msgs), ["config", "text", "flush", "cancel"], "die Fortsetzung wird nie gesprochen");
  assert.equal(tts.usage().characters, "Einen Moment bitte.".length, "und nicht gezählt");
  tts.close();
  await srv.close();
});

// 6 ─ Lazy Reconnect: Server schließt in der Hörphase → nächster Satz verbindet neu und
//     schickt die Config erneut vor dem gepufferten Text (samt ausstehendem Flush).
test("KugelTtsStream: Reconnect sendet Config erneut, Text und Flush bleiben erhalten", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-6");
  await tts.start();
  srv.state.socket!.close();
  await new Promise((r) => setTimeout(r, 50));

  tts.sendText("Nach der Pause.");
  tts.flush();
  await waitFor(() => srv.state.connections === 2);
  await waitFor(() => srv.state.msgs.length === 4);
  assert.deepEqual(kinds(srv.state.msgs), ["config", "config", "text", "flush"]);

  tts.close();
  await srv.close();
});

// 7 ─ usage(): gesendete Zeichen (ohne Trailing Space); ein gedroppter pending-Text zählt nicht.
test("KugelTtsStream: usage() zählt gesendete Zeichen", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-7");
  await tts.start();
  tts.sendText("Hallo Welt."); // 11
  tts.sendText("Noch einer."); // 11
  await waitFor(() => srv.state.msgs.length === 3);
  const u = tts.usage();
  // Ohne gemeldeten Turn ist die Audiozeit 0 und nicht undefined: KugelAudio rechnet nach Zeit ab.
  assert.deepEqual(u, { provider: "kugelaudio", model: "kugel-3.5", characters: 22, audioSeconds: 0 });
  tts.close();
  await srv.close();
});

/** Ersetzt den Logger des Adapters durch einen Spion; die Teststufe `error` verschluckt Info-Zeilen. */
function spyLog(tts: KugelTtsStream): Array<{ msg: string; meta?: Record<string, unknown> }> {
  const lines: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
  const push = (msg: string, meta?: Record<string, unknown>) => {
    lines.push({ msg, meta });
  };
  const spy: Logger = { debug: push, info: push, warn: push, error: push, child: () => spy };
  (tts as unknown as { log: Logger }).log = spy;
  return lines;
}

// 7b ─ Audiozeit (0.19.5): usage() summiert die gemeldeten Sekunden, auch eine Meldung, die erst
//      in der Quarantäne eines Barge-ins eintrifft (der Turn war fertig, abgerechnet ist er).
//      Metrik und Protokollzeile beim Schließen zeigen dieselbe gerundete Zahl.
test("KugelTtsStream: usage() meldet die abgerechnete Audiozeit, gleich der Protokollzeile", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-7b");
  const lines = spyLog(tts);
  await tts.start();

  tts.sendText("Erster Satz.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  srv.send({ final: true });
  srv.send({ session_closed: true, usage: { audio_seconds: 1.234, cost_cents: 0.11 } });
  await waitFor(() => tts.usage().audioSeconds === 1.23);

  // Zweiter Turn: fertig erzeugt, aber der Anrufer fällt ins Wort, bevor `final` hier ankommt.
  tts.sendText("Zweiter Satz.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 5);
  tts.clear();
  await waitFor(() => srv.state.msgs.some((m) => m.cancel === true));
  srv.send({ final: true }); // gehört zum abgebrochenen Turn → kein Turn-Ende
  srv.send({ session_closed: true, usage: { audio_seconds: 0.5, cost_cents: 0.04 } });
  srv.send({ interrupted: true });
  await waitFor(() => tts.usage().audioSeconds === 1.73);

  const u = tts.usage();
  tts.close();
  const line = lines.find((l) => l.msg === "KugelAudio-Verbrauch laut Anbieter");
  assert.ok(line, "Protokollzeile beim Schließen");
  assert.equal(line.meta?.audioSeconds, u.audioSeconds, "Metrik = Protokollzeile");
  assert.equal(line.meta?.turns, 2);
  assert.equal(u.audioSeconds, 1.73, "1,234 + 0,5 auf zwei Stellen");
  await srv.close();
});

// 8 ─ Sprache je Text (0.21.11): Der Server liest Zahlen in der eingestellten Sprache vor, und
//     sie gilt für einen ganzen Turn.
test("KugelTtsStream: Sprache wechselt vor dem ersten Text der nächsten Antwort", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-9");
  await tts.start();
  tts.sendText("Guten Tag.", "de");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  srv.send({ final: true });
  tts.sendText("We are open from 8:30.", "en");
  tts.sendText("See you then.", "en");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 7);
  assert.deepEqual(srv.state.msgs.slice(3), [
    { update_settings: { language: "en" } },
    { text: "We are open from 8:30. " },
    { text: "See you then. " },
    { flush: true },
  ], "einmal umgestellt, dieselbe Sprache nicht noch einmal");
  tts.close();
  await srv.close();
});

test("KugelTtsStream: Sprachwechsel mitten in der Antwort teilt den Turn, gemeldet wird nur das echte Ende", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-10");
  let flushed = 0;
  tts.on("flushed", () => flushed++);
  await tts.start();
  tts.sendText("Sure, happy to help.", "de"); // verrät die Sprache noch nicht
  tts.sendText("We are open from 8:30 to 14:30.", "en");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(kinds(srv.state.msgs), ["config", "text", "flush"], "erst den ersten Teil zu Ende bringen");
  srv.send({ final: true });
  await waitFor(() => srv.state.msgs.length === 6);
  assert.equal(flushed, 0, "die Teilung bleibt nach außen unsichtbar");
  assert.deepEqual(srv.state.msgs.slice(3), [
    { update_settings: { language: "en" } },
    { text: "We are open from 8:30 to 14:30. " },
    { flush: true },
  ]);
  srv.send({ final: true });
  await waitFor(() => flushed === 1);
  tts.close();
  await srv.close();
});

test("KugelTtsStream: unbekannte Sprachen ändern nichts, verwandte Codes werden übersetzt", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-11");
  await tts.start();
  tts.sendText("Mirëdita.", "sq"); // Albanisch kennt KugelAudio nicht; der Code wäre ein Fehler
  tts.sendText("Ohne Angabe.");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 4);
  assert.deepEqual(kinds(srv.state.msgs), ["config", "text", "text", "flush"]);
  tts.close();
  await srv.close();
  assert.equal(kugelLanguage("en-US"), "en");
  assert.equal(kugelLanguage("nb"), "no");
  assert.equal(kugelLanguage("bs"), "hr");
  assert.equal(kugelLanguage("yue"), "yue");
  for (const none of ["multi", "sq", "xx", "", undefined]) assert.equal(kugelLanguage(none), undefined);
});

test("KugelTtsStream: nach einem Verbindungsabbruch spricht die neue Verbindung gleich die richtige Sprache", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-12");
  await tts.start();
  srv.state.socket!.close();
  await new Promise((r) => setTimeout(r, 50));
  tts.sendText("We are open from 8:30.", "en");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 4);
  assert.deepEqual(kinds(srv.state.msgs), ["config", "config", "text", "flush"], "keine Umstellung hinterher");
  assert.equal(srv.state.msgs[1]!.language, "en");
  tts.close();
  await srv.close();
});

// 9 ─ Fällt die Verbindung weg, während ein Teil auf das Ende des vorigen wartet, geht er über
//      eine neue hinaus. Ohne das bliebe die Antwort mitten im Satz stehen.
test("KugelTtsStream: wartender Text übersteht einen Verbindungsabbruch", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-13");
  await tts.start();
  tts.sendText("Sure, happy to help.", "de");
  tts.sendText("We are open from 8:30.", "en");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  srv.state.socket!.close();
  await waitFor(() => srv.state.connections === 2 && srv.state.msgs.length === 6);
  assert.deepEqual(srv.state.msgs.slice(4), [{ text: "We are open from 8:30. " }, { flush: true }]);
  assert.equal(srv.state.msgs[3]!.language, "en");
  tts.close();
  await srv.close();
});

test("KugelTtsStream: bleibt das Turn-Ende aus, verbindet der Adapter neu statt zu verstummen", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-14", 150);
  await tts.start();
  tts.sendText("Sure, happy to help.", "de");
  tts.sendText("We are open from 8:30.", "en");
  tts.flush();
  await waitFor(() => srv.state.msgs.length === 3);
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 60));
    srv.audio([1, 1]); // der Server spricht noch: Jede Nachricht verlängert die Frist
  }
  assert.equal(srv.state.connections, 1, "solange etwas kommt, wird gewartet");
  await waitFor(() => srv.state.connections === 2 && srv.state.msgs.length === 6);
  assert.deepEqual(srv.state.msgs.slice(4), [{ text: "We are open from 8:30. " }, { flush: true }]);
  tts.close();
  await srv.close();
});

test("KugelTtsStream: ein nicht erreichbarer Anbieter löst keine Verbindungsschleife aus", async () => {
  const srv = startServer();
  const tts = new KugelTtsStream(makeOpts(), "call-15");
  const errors: string[] = [];
  tts.on("error", (e) => errors.push(e));
  await tts.start();
  for (const c of srv.wss.clients) c.terminate();
  await srv.close();
  await new Promise((r) => setTimeout(r, 30));
  tts.sendText("Hallo.");
  tts.flush();
  await waitFor(() => errors.length > 0);
  await new Promise((r) => setTimeout(r, 250));
  const attempts = errors.filter((e) => e.includes("Verbindung fehlgeschlagen")).length;
  assert.equal(attempts, 1, "ein Versuch je Text, nicht endlos viele");
  tts.close();
});

// 10 ─ Hilfsfunktionen: speed geklemmt, ohne Sprache keine language, IDs und Raten.
test("KugelTtsStream: Config-Details und Hilfsfunktionen", () => {
  const slow = new KugelTtsStream(makeOpts({ speed: 0.5, language: undefined }), "call-8");
  assert.deepEqual(slow.configMessage(), { voice_id: 2835, model_id: "kugel-3.5", sample_rate: 8000, speed: 0.8 });
  const fast = new KugelTtsStream(makeOpts({ speed: 3 }), "call-8b");
  assert.equal(fast.configMessage().speed, 1.2);
  assert.equal(kugelVoiceId("2835"), 2835);
  assert.equal(kugelVoiceId("5953d700-5266"), "5953d700-5266");
  assert.equal(kugelRestBase("wss://api.eu.elbic.com/"), "https://api.eu.elbic.com");
  assert.equal(kugelRestBase("ws://127.0.0.1:1"), "http://127.0.0.1:1");
  assert.ok(kugelCanServe(8000) && kugelCanServe(16000));
  assert.ok(!kugelCanServe(11025));
});
