import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { config } from "../src/config.js";
import { createTurnGate, type TurnGate } from "../src/duplex/controller.js";
import {
  CALLEE_FIRST_SPEECH_CAP_MS,
  CALLEE_FIRST_WAIT_MS,
  COLLISION_PAUSE_MAX_MS,
  COLLISION_PAUSE_MIN_MS,
  NativeSession,
  VOICEMAIL_CONTINUE_MS,
  VOICEMAIL_QUIET_AFTER_CUE_MS,
  VOICEMAIL_QUIET_MS,
  VOICEMAIL_SPEECH_CAP_MS,
  VOICEMAIL_TICK_MS,
} from "../src/native/nativeSession.js";
import type { ChatStreamRequest } from "../src/native/llmStream.js";
import type { LlmStreamResult, ChatMessage } from "../src/native/types.js";
import type { FunctionDefinition } from "../src/voice/types.js";
import { settle, testAgent, waitFor } from "./helpers/fakes.js";

// ── Fakes für die drei Beine ─────────────────────────────────────────────────

class FakeStt extends EventEmitter {
  started = false;
  starts = 0;
  closed = false;
  audio: Buffer[] = [];
  async start(): Promise<void> {
    this.started = true;
    this.starts += 1;
  }
  sendAudio(chunk: Buffer): void {
    this.audio.push(chunk);
  }
  close(): void {
    this.closed = true;
  }
  // Skript-API
  speech(): void {
    this.emit("speechStarted");
  }
  turn(transcript: string): void {
    this.emit("turnEnded", transcript);
  }
  eager(transcript: string): void {
    this.emit("eagerTurnEnded", transcript);
  }
  resumed(): void {
    this.emit("turnResumed");
  }
  /** Flux-Zwischenstand: liefert Konfidenz und erkannte Sprache. */
  update(transcript: string, confidence: number, languages?: string[]): void {
    this.emit("update", { transcript, confidence, ...(languages ? { languages } : {}) });
  }
  /** Zur Laufzeit gesetzte Sprach-Hinweise (Sprachnachführung). */
  configured: string[][] = [];
  configure(languageHints: readonly string[]): void {
    this.configured.push([...languageHints]);
  }
}

class FakeTts extends EventEmitter {
  started = false;
  closed = false;
  texts: string[] = [];
  /** Sprache zu jedem Text (0.21.11), gleicher Index wie `texts`. */
  languages: Array<string | undefined> = [];
  flushes = 0;
  clears = 0;
  usageResult = { provider: "fake", model: "fake-model", characters: 0 as number, credits: undefined as number | undefined };
  async start(): Promise<void> {
    this.started = true;
  }
  sendText(text: string, language?: string): void {
    this.texts.push(text);
    this.languages.push(language);
  }
  flush(): void {
    this.flushes += 1;
  }
  clear(): void {
    this.clears += 1;
  }
  usage() {
    return this.usageResult;
  }
  close(): void {
    this.closed = true;
  }
  // Skript-API
  emitAudio(buf: Buffer = Buffer.alloc(320)): void {
    this.emit("audio", buf);
  }
  emitFlushed(): void {
    this.emit("flushed", 0);
  }
  /** Anbieter ordnet sein Audio einem Textstück zu (HTTP-Basisklasse kann das). */
  emitSegment(text: string): void {
    this.emit("segment", text);
  }
}

type LlmHandler = (
  req: ChatStreamRequest,
  onDelta: (t: string) => void,
) => Promise<LlmStreamResult>;

const FUNCTIONS: FunctionDefinition[] = [
  { name: "get_weather", description: "Wetter", parameters: { type: "object", properties: {} } },
];

interface FakeTimerEntry {
  ms: number;
  fn: () => void;
  cancelled: boolean;
}

function makeSession(
  script: LlmHandler[],
  greeting = "Hallo!",
  opts: {
    agent?: Parameters<typeof testAgent>[0];
    localizer?: { resolve(key: string, index?: number): string };
    /** Noch nicht abgespieltes Agent-Audio (ms) — steuert die Sprechuhr. */
    pendingPlayoutMs?: () => number;
    /** Gesprächsführung (nur duplex-Agenten bekommen eine). */
    turnGate?: TurnGate;
    /** Wer zuerst spricht (0.20.0, ausgehende Anrufe). */
    firstSpeaker?: "agent" | "callee";
    /** Ausgehender Anruf (0.20.1): Die Begrüßung muss ankommen. */
    outbound?: boolean;
    /** Zufall der Kollisionsbremse (0.20.3), sonst Math.random. */
    random?: () => number;
    /** Mailbox (0.21.2): Plan des Auftrags und eine von Hand gestellte Uhr. */
    voicemail?: { message: string | null };
    now?: () => number;
    /** Wartezeit auf das erste Wort (0.21.7), sonst die Vorgabe. */
    firstSpeakerWaitMs?: number;
  } = {},
) {
  const stt = new FakeStt();
  const tts = new FakeTts();
  const llmCalls: ChatStreamRequest[] = [];
  const timers: FakeTimerEntry[] = [];
  const session = new NativeSession(
    testAgent({
      voiceProvider: "native",
      greeting,
      listen: { model: "flux-general-multi", language_hints: ["de"], keyterms: [], smart_format: true },
      ...opts.agent,
    }),
    FUNCTIONS,
    "call-native",
    {
      createStt: () => stt,
      createTts: () => tts,
      streamLlm: async (req, onDelta) => {
        llmCalls.push(req);
        const handler = script.shift();
        if (!handler) throw new Error("LLM-Skript erschöpft");
        return handler(req, onDelta);
      },
      setTimer: (fn, ms) => {
        const entry: FakeTimerEntry = { ms, fn, cancelled: false };
        timers.push(entry);
        return () => {
          entry.cancelled = true;
        };
      },
      ...(opts.random ? { random: opts.random } : {}),
      ...(opts.now ? { now: opts.now } : {}),
    },
    opts.localizer,
    opts.pendingPlayoutMs,
    true,
    opts.turnGate,
    opts.firstSpeaker,
    opts.outbound,
    opts.voicemail,
    opts.firstSpeakerWaitMs,
  );

  const events: Array<[string, unknown?]> = [];
  for (const ev of [
    "open",
    "welcome",
    "settingsApplied",
    "conversationText",
    "functionCallRequest",
    "userStartedSpeaking",
    "agentStartedSpeaking",
    "agentAudioDone",
    "voicemail",
    "error",
  ] as const) {
    session.on(ev as never, ((arg: unknown) => events.push([ev, arg])) as never);
  }
  const audio: Buffer[] = [];
  session.on("audio", (b) => audio.push(b));
  return { session, stt, tts, llmCalls, events, audio, timers };
}

/** Feuert einen (auch „abgebrochenen") Fake-Timer; default: den zuletzt geplanten. */
function fireTimer(timers: FakeTimerEntry[], index = timers.length - 1): void {
  timers[index]?.fn();
}

const toolCall = (id: string, name: string, args: string) => ({
  id,
  type: "function" as const,
  function: { name, arguments: args },
});

// 1 ─ Inerte Konstruktion; start() verbindet, meldet open/welcome/settingsApplied und spricht das Greeting.
test("NativeSession: inert + start mit Greeting", async () => {
  const s = makeSession([]);
  assert.equal(s.stt.started, false, "Konstruktion verbindet nicht");
  assert.equal(s.tts.started, false);

  await s.session.start();
  assert.equal(s.stt.started, true);
  assert.equal(s.tts.started, true);
  assert.deepEqual(
    s.events.filter(([e]) => ["open", "settingsApplied"].includes(e)).map(([e]) => e),
    ["open", "settingsApplied"],
  );
  assert.deepEqual(s.tts.texts, ["Hallo!"], "Greeting geht in die TTS");
  assert.equal(s.tts.flushes, 1);
  assert.deepEqual(
    s.events.find(([e]) => e === "conversationText")?.[1],
    { role: "assistant", content: "Hallo!" },
    "Transkript-Parität: Greeting als Assistant-Turn",
  );
  s.session.close();
});

// 2 ─ Voller Turn: EndOfTurn → LLM-Deltas → Satz-Overlap in die TTS → Latenz-Event → agentAudioDone.
test("NativeSession: voller Turn mit Overlap und Latenzmessung", async () => {
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta("Einen Moment bitte. Ich prü");
      onDelta("fe das kurz");
      return { content: "Einen Moment bitte. Ich prüfe das kurz", toolCalls: [] };
    },
  ]);
  await s.session.start();

  s.stt.turn("Wie ist das Wetter?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();

  const msgs = s.llmCalls[0]!.messages;
  assert.equal(msgs[0]?.role, "system");
  assert.equal(msgs[msgs.length - 1]?.content, "Wie ist das Wetter?");
  // Erster Satz ging bereits während des Streams raus, der Rest beim Abschluss.
  assert.deepEqual(s.tts.texts.slice(1), ["Einen Moment bitte.", "Ich prüfe das kurz"]);
  assert.ok(s.tts.flushes >= 2);

  s.tts.emitAudio();
  const started = s.events.find(([e]) => e === "agentStartedSpeaking");
  assert.ok(started, "agentStartedSpeaking beim ersten TTS-Audio des Turns");
  const latency = started![1] as { total: number; ttt?: number };
  assert.ok(latency.total >= 0 && typeof latency.ttt === "number");
  assert.equal(s.audio.length, 1, "Audio wird durchgereicht");

  s.tts.emitFlushed();
  assert.ok(s.events.some(([e]) => e === "agentAudioDone"));
  assert.deepEqual(
    s.events.filter(([e]) => e === "conversationText").map(([, v]) => (v as { role: string }).role),
    ["assistant", "user", "assistant"],
    "Greeting + User-Turn + Antwort im Transkript",
  );
  s.session.close();
});

// 3 ─ Tool-Loop: tool_calls → functionCallRequest → Response → zweite LLM-Runde mit tool-Message.
test("NativeSession: Tool-Loop mit Fortsetzung", async () => {
  let secondRoundMessages: ChatMessage[] = [];
  const s = makeSession([
    async () => ({ content: "", toolCalls: [toolCall("t1", "get_weather", '{"location":"Berlin"}')] }),
    async (req, onDelta) => {
      secondRoundMessages = req.messages;
      onDelta("In Berlin sind es 20 Grad.");
      return { content: "In Berlin sind es 20 Grad.", toolCalls: [] };
    },
  ]);
  await s.session.start();

  s.stt.turn("Wetter in Berlin?");
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
  const fcr = s.events.find(([e]) => e === "functionCallRequest")![1] as {
    functions: Array<{ id: string; name: string; argumentsJson: string; clientSide: boolean }>;
  };
  assert.deepEqual(fcr.functions, [
    { id: "t1", name: "get_weather", argumentsJson: '{"location":"Berlin"}', clientSide: true },
  ]);
  assert.equal(s.llmCalls.length, 1, "zweite Runde erst nach der Tool-Antwort");

  s.session.sendFunctionResponse("t1", "get_weather", { temp: 20 });
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  const toolMsg = secondRoundMessages.find((m) => m.role === "tool");
  assert.equal(toolMsg?.tool_call_id, "t1");
  assert.match(String(toolMsg?.content), /"temp":20/);
  assert.ok(s.tts.texts.includes("In Berlin sind es 20 Grad."));
  s.session.close();
});

// 4 ─ Zwei parallele Tool-Calls: Fortsetzung erst, wenn ALLE beantwortet sind.
test("NativeSession: parallele Tool-Calls sammeln sich", async () => {
  const s = makeSession([
    async () => ({
      content: "",
      toolCalls: [toolCall("t1", "get_weather", "{}"), toolCall("t2", "get_weather", "{}")],
    }),
    async () => ({ content: "Fertig.", toolCalls: [] }),
  ]);
  await s.session.start();
  s.stt.turn("Beides bitte prüfen!");
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));

  s.session.sendFunctionResponse("t1", "get_weather", { a: 1 });
  await settle();
  assert.equal(s.llmCalls.length, 1, "nach der ersten Antwort noch keine Fortsetzung");

  s.session.sendFunctionResponse("t2", "get_weather", { b: 2 });
  await waitFor(() => s.llmCalls.length === 2);
  s.session.close();
});

// 5 ─ Barge-in: LLM abgebrochen, TTS geleert, verspätetes Audio stumm, Folge-Turn funktioniert.
test("NativeSession: Barge-in-Abbruchkette mit Quarantäne", async () => {
  const s = makeSession([
    async (req, onDelta) => {
      onDelta("Das ist ein sehr langer erster Satz. Und der geht noch");
      return new Promise((_, reject) => {
        req.signal.addEventListener("abort", () =>
          reject(new DOMException("abgebrochen", "AbortError")),
        );
      });
    },
    async (_req, onDelta) => {
      onDelta("Neue Antwort nach dem Barge-in.");
      return { content: "Neue Antwort nach dem Barge-in.", toolCalls: [] };
    },
  ]);
  await s.session.start();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.tts.texts.length === 2, 1000); // Greeting + erster Satz
  assert.equal(s.tts.texts[1], "Das ist ein sehr langer erster Satz.");

  s.stt.speech(); // Anrufer redet rein
  await settle();
  assert.ok(s.events.some(([e]) => e === "userStartedSpeaking"));
  assert.equal(s.tts.clears, 1, "TTS serverseitig geleert");

  const audioBefore = s.audio.length;
  s.tts.emitAudio(); // verspäteter Frame des abgebrochenen Turns
  assert.equal(s.audio.length, audioBefore, "stales Audio wird quarantänisiert");

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  assert.ok(s.tts.texts.includes("Neue Antwort nach dem Barge-in."));
  s.tts.emitAudio();
  assert.equal(s.audio.length, audioBefore + 1, "neuer Turn liefert wieder Audio");
  s.session.close();
});

// 6 ─ injectMessage: aktiver Turn wird verworfen; stale Tool-Response setzt NICHT fort.
test("NativeSession: injectMessage verwirft und spricht die Zeile", async () => {
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta("Einen Moment, ich verbinde Sie. ");
      return {
        content: "Einen Moment, ich verbinde Sie. ",
        toolCalls: [toolCall("t1", "transfer_call", '{"target":"101"}')],
      };
    },
  ]);
  await s.session.start();
  s.stt.turn("Bitte verbinden Sie mich");
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));

  s.session.injectMessage("Ich konnte leider niemanden erreichen.");
  await settle();
  assert.ok(s.tts.texts.includes("Ich konnte leider niemanden erreichen."));
  assert.equal(s.tts.clears, 1, "laufende Ausgabe wurde verworfen");

  // Transfer-Ergebnis trifft verspätet ein → nur Historie, keine LLM-Fortsetzung.
  s.session.sendFunctionResponse("t1", "transfer_call", { connected: false });
  await settle(6);
  assert.equal(s.llmCalls.length, 1, "stale Generation setzt nicht fort");
  s.session.close();
});

// 7 ─ end_call-Muster: keine Response → kein Hänger, keine weitere Runde; close() räumt auf.
test("NativeSession: end_call ohne Response blockiert nichts", async () => {
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta("Auf Wiederhören! ");
      return { content: "Auf Wiederhören! ", toolCalls: [toolCall("e1", "end_call", "{}")] };
    },
  ]);
  await s.session.start();
  s.stt.turn("Tschüss!");
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
  await settle(4);

  assert.ok(s.tts.texts.includes("Auf Wiederhören!"), "Abschied ist in der TTS");
  assert.equal(s.llmCalls.length, 1, "keine Fortsetzung ohne Response");
  s.session.close(); // weckt die wartende Runde — Test endet ohne Leak/Hänger
  assert.equal(s.stt.closed, true);
  assert.equal(s.tts.closed, true);
});

// 9 ─ STT-Drop: genau EIN automatischer Reconnect; erst der zweite Drop wird zum Fehler.
test("NativeSession: STT-Reconnect genau einmal", async () => {
  const s = makeSession([]);
  await s.session.start();
  assert.equal(s.stt.starts, 1);

  s.stt.emit("close", 4006);
  await waitFor(() => s.stt.starts === 2, 1000);
  assert.ok(!s.events.some(([e]) => e === "error"), "erster Drop wird still überbrückt");

  s.stt.emit("close", 4006);
  await settle();
  assert.match(String(s.events.find(([e]) => e === "error")?.[1] ?? ""), /STT-Verbindung verloren/);
  assert.equal(s.stt.starts, 2, "kein zweiter Reconnect-Versuch");
  s.session.close();
});

// 8 ─ LLM-Fehler ist nicht fatal: error-Event, Session lebt, nächster Turn klappt.
test("NativeSession: LLM-Fehler → error-Event, Session bleibt nutzbar", async () => {
  const s = makeSession([
    async () => {
      throw new Error("HTTP 500: kaputt");
    },
    async (_req, onDelta) => {
      onDelta("Jetzt klappt es wieder.");
      return { content: "Jetzt klappt es wieder.", toolCalls: [] };
    },
  ]);
  await s.session.start();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.events.some(([e]) => e === "error"));
  assert.match(String(s.events.find(([e]) => e === "error")![1]), /LLM:.*HTTP 500/);

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  assert.ok(s.tts.texts.includes("Jetzt klappt es wieder."));
  s.session.close();
});

// 10 ─ TTS-Verbrauch: getUsage() reicht die Zahlen des TTS-Beins durch (Kostenmetrik).
test("NativeSession: getUsage() liefert den TTS-Verbrauch", async () => {
  const s = makeSession([]);
  await s.session.start();

  assert.equal(s.session.getUsage(), undefined, "0 Zeichen → kein Verbrauch");

  s.tts.usageResult = { provider: "eleven_labs", model: "eleven_flash_v2_5", characters: 4714, credits: 2357 };
  assert.deepEqual(s.session.getUsage(), {
    ttsProvider: "eleven_labs",
    ttsModel: "eleven_flash_v2_5",
    ttsCharacters: 4714,
    ttsCredits: 2357,
  }, "ohne gemeldete Audiozeit fehlt ttsAudioSeconds");
  s.session.close();
});

// 10b ─ Audiozeit (0.19.5): Ein Anbieter, der nach Zeit abrechnet, reicht sie durch, auch als 0.
test("NativeSession: getUsage() reicht die abgerechnete Audiozeit durch", async () => {
  const s = makeSession([]);
  await s.session.start();

  s.tts.usageResult = { provider: "kugelaudio", model: "kugel-3.5", characters: 230, audioSeconds: 15.9 };
  assert.deepEqual(s.session.getUsage(), {
    ttsProvider: "kugelaudio",
    ttsModel: "kugel-3.5",
    ttsCharacters: 230,
    ttsAudioSeconds: 15.9,
  });

  // Kein Turn vollständig gesprochen (Barge-in, Auflegen): 0 bleibt stehen.
  s.tts.usageResult = { provider: "kugelaudio", model: "kugel-3.5", characters: 40, audioSeconds: 0 };
  assert.equal(s.session.getUsage()?.ttsAudioSeconds, 0);
  s.session.close();
});

// ── EagerEndOfTurn-Spekulation (0.6.17) ──────────────────────────────────────
// Flag wird bei Konstruktion eingefroren — Tests schalten config vor makeSession um.

function withEagerEot<T>(fn: () => Promise<T>): Promise<T> {
  (config.native as { eagerEot: boolean }).eagerEot = true;
  return fn().finally(() => {
    (config.native as { eagerEot: boolean }).eagerEot = false;
  });
}

// 11 ─ Bestätigte Spekulation: LLM läuft auf das Eager-Transkript; nichts geht nach
//      außen, bis EndOfTurn (gleicher Wortlaut, andere Interpunktion) bestätigt.
test("NativeSession: EagerEOT bestätigt — ein LLM-Call, Gate öffnet erst am Turn-Ende", () =>
  withEagerEot(async () => {
    const s = makeSession([
      async (_req, onDelta) => {
        onDelta("Es sind 20 Grad. ");
        return { content: "Es sind 20 Grad. ", toolCalls: [] };
      },
    ]);
    await s.session.start();

    s.stt.eager("wie ist das wetter");
    await waitFor(() => s.llmCalls.length === 1);
    await settle();
    assert.deepEqual(s.tts.texts, ["Hallo!"], "vor Bestätigung geht nichts in die TTS");
    assert.ok(
      !s.events.some(([e, v]) => e === "conversationText" && (v as { role: string }).role === "user"),
      "kein User-Transkript vor Bestätigung",
    );
    const msgs = s.llmCalls[0]!.messages;
    assert.equal(msgs[msgs.length - 1]?.content, "wie ist das wetter", "Eager-Text nur im Request");

    s.stt.turn("Wie ist das Wetter?");
    await settle();
    assert.ok(s.tts.texts.includes("Es sind 20 Grad."), "gepufferter Satz wird gesprochen");
    assert.equal(s.llmCalls.length, 1, "kein zweiter LLM-Call nach Bestätigung");
    assert.deepEqual(
      s.events.filter(([e]) => e === "conversationText").map(([, v]) => (v as { role: string }).role),
      ["assistant", "user", "assistant"],
      "Greeting, User (bei Bestätigung), Antwort",
    );
    s.session.close();
  }));

// 12 ─ TurnResumed: Spekulation wird abgebrochen (LLM-Abort), für den Anrufer unhörbar;
//      der echte Turn läuft danach frisch.
test("NativeSession: EagerEOT + TurnResumed — Abbruch ohne Außenwirkung", () =>
  withEagerEot(async () => {
    let aborts = 0;
    const s = makeSession([
      async (req) =>
        new Promise((_, reject) => {
          req.signal.addEventListener("abort", () => {
            aborts += 1;
            reject(new DOMException("abgebrochen", "AbortError"));
          });
        }),
      async (_req, onDelta) => {
        onDelta("Antwort auf die echte Frage.");
        return { content: "Antwort auf die echte Frage.", toolCalls: [] };
      },
    ]);
    await s.session.start();

    s.stt.eager("halb fertige fra");
    await waitFor(() => s.llmCalls.length === 1);
    s.stt.resumed();
    await settle();
    assert.equal(aborts, 1, "spekulativer LLM-Call wird abgebrochen");
    assert.deepEqual(s.tts.texts, ["Hallo!"], "keine TTS-Ausgabe der Spekulation");

    s.stt.turn("Die ganze Frage bitte?");
    await waitFor(() => s.llmCalls.length === 2);
    await settle();
    assert.ok(s.tts.texts.includes("Antwort auf die echte Frage."));
    const msgs = s.llmCalls[1]!.messages;
    assert.equal(msgs[msgs.length - 1]?.content, "Die ganze Frage bitte?");
    assert.equal(
      msgs.filter((m) => m.role === "user").length,
      1,
      "kein spekulativer User-Rest in der Historie",
    );
    s.session.close();
  }));

// 13 ─ Abweichendes Final-Transkript: Spekulation verworfen, frischer Turn mit dem
//      bestätigten Text (der Nutzer hat weitergesprochen, ohne dass TurnResumed kam).
test("NativeSession: EagerEOT mit abweichendem Final — Neustart mit Final-Text", () =>
  withEagerEot(async () => {
    const s = makeSession([
      async (req) =>
        new Promise((_, reject) => {
          req.signal.addEventListener("abort", () =>
            reject(new DOMException("abgebrochen", "AbortError")),
          );
        }),
      async (_req, onDelta) => {
        onDelta("In Berlin sind es 20 Grad.");
        return { content: "In Berlin sind es 20 Grad.", toolCalls: [] };
      },
    ]);
    await s.session.start();

    s.stt.eager("wie ist das wetter");
    await waitFor(() => s.llmCalls.length === 1);
    s.stt.turn("Wie ist das Wetter in Berlin?");
    await waitFor(() => s.llmCalls.length === 2);
    await settle();

    const msgs = s.llmCalls[1]!.messages;
    assert.equal(msgs[msgs.length - 1]?.content, "Wie ist das Wetter in Berlin?");
    assert.ok(s.tts.texts.includes("In Berlin sind es 20 Grad."));
    assert.equal(
      s.events.filter(([e, v]) => e === "conversationText" && (v as { role: string }).role === "user").length,
      1,
      "nur der bestätigte User-Turn im Transkript",
    );
    s.session.close();
  }));

// 14 ─ Tool-Calls einer Spekulation warten hinter dem Gate: kein functionCallRequest
//      (= keine Seiteneffekte) vor dem bestätigten Turn-Ende.
test("NativeSession: EagerEOT — Tool-Calls erst nach Bestätigung", () =>
  withEagerEot(async () => {
    const s = makeSession([
      async () => ({ content: "", toolCalls: [toolCall("t1", "get_weather", "{}")] }),
      async (_req, onDelta) => {
        onDelta("Fertig geprüft.");
        return { content: "Fertig geprüft.", toolCalls: [] };
      },
    ]);
    await s.session.start();

    s.stt.eager("wetter bitte");
    await waitFor(() => s.llmCalls.length === 1);
    await settle(4);
    assert.ok(
      !s.events.some(([e]) => e === "functionCallRequest"),
      "Tool-Call bleibt hinter dem Gate",
    );

    s.stt.turn("Wetter bitte!");
    await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
    s.session.sendFunctionResponse("t1", "get_weather", { ok: true });
    await waitFor(() => s.llmCalls.length === 2);
    await settle();
    assert.ok(s.tts.texts.includes("Fertig geprüft."));
    s.session.close();
  }));

// 15 ─ Flag aus (Default): EagerEndOfTurn wird ignoriert, kein spekulativer LLM-Start.
test("NativeSession: EagerEOT aus — kein spekulativer Start", async () => {
  const s = makeSession([]);
  await s.session.start();
  s.stt.eager("wie ist das wetter");
  await settle(4);
  assert.equal(s.llmCalls.length, 0, "ohne Flag keine Spekulation");
  s.session.close();
});

// 16 ─ Eager-Flag ⇒ Flux bekommt IMMER eine eager_eot_threshold (ohne sie deaktiviert
//      Flux den Eager-Modus komplett — das Flag liefe sonst stumm ins Leere).
test("NativeSession: EagerEOT sendet Default-Threshold an Flux", async () => {
  const captured: Array<Record<string, unknown>> = [];
  const build = () =>
    new NativeSession(
      testAgent({ voiceProvider: "native" }),
      [],
      "call-thresh",
      {
        createStt: (opts) => {
          captured.push(opts as unknown as Record<string, unknown>);
          return new FakeStt();
        },
        createTts: () => new FakeTts(),
        streamLlm: async () => ({ content: "", toolCalls: [] }),
      },
    );

  build(); // Flag aus (Default): keine Schwelle
  assert.equal(captured[0]!.eagerEotThreshold, undefined);

  await withEagerEot(async () => {
    build(); // Flag an, kein expliziter Wert → Default 0.5
    assert.equal(captured[1]!.eagerEotThreshold, 0.5);
  });
});

// ── Timer-Filler (0.6.26) ────────────────────────────────────────────────────

const fillerAgent = (over: Parameters<typeof testAgent>[0] = {}) => ({
  fillers: { enabled: true, delayMs: 2000, phrases: ["Einen Moment bitte."] },
  ...over,
});

const customTool = (name: string, fillerPhrase?: string) => ({
  name,
  description: "",
  parameters: { type: "object", properties: {} },
  endpoint: { url: "https://x.test", method: "POST" as const, headers: {}, timeoutMs: 8000 },
  enabled: true,
  ...(fillerPhrase ? { fillerPhrase } : {}),
});

async function driveToolRound(s: ReturnType<typeof makeSession>, transcript = "Bitte nachsehen."): Promise<void> {
  await s.session.start();
  s.stt.turn(transcript);
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
  await settle();
}

// F1 ─ Filler feuert bei customTool-Runde; landet im Transkript, aber NICHT in der LLM-Historie.
test("Filler: feuert bei customTool-Runde, nur ins Transkript (nicht in die Historie)", async () => {
  let round2: ChatMessage[] = [];
  const s = makeSession(
    [
      async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] }),
      async (req) => {
        round2 = req.messages;
        return { content: "Fertig.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s, "Schau bitte im CRM nach.");

  assert.equal(s.timers.length, 1, "genau ein Filler-Timer für die Runde");
  fireTimer(s.timers);
  assert.ok(s.tts.texts.includes("Einen Moment bitte."), "Filler wird gesprochen");
  assert.ok(
    s.events.some(
      ([e, v]) => e === "conversationText" && (v as { content: string }).content === "Einen Moment bitte.",
    ),
    "Filler erscheint im Transkript",
  );

  s.session.sendFunctionResponse("t1", "crm_lookup", { ok: true });
  await waitFor(() => s.llmCalls.length === 2);
  assert.ok(
    !round2.some((m) => m.role === "assistant" && m.content === "Einen Moment bitte."),
    "Filler steht NICHT in der LLM-Historie (kein OpenAI-400)",
  );
  s.session.close();
});

// F1b ─ Der Filler selbst löst keine Latenzmessung aus, die Tool-Fortsetzung danach schon.
// Ohne das bleiben ausgerechnet die langsamen Runden (die mit Filler) ungemessen.
test("Filler: unterdrückt die Latenzmessung nur für sich, nicht für die Fortsetzung", async () => {
  const s = makeSession(
    [
      async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] }),
      async (_req, onDelta) => {
        onDelta("Der Vorgang ist in Bearbeitung.");
        return { content: "Der Vorgang ist in Bearbeitung.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s, "Schau bitte im CRM nach.");

  fireTimer(s.timers);
  s.tts.emitAudio(); // Audio des Fillers
  assert.ok(
    !s.events.some(([e]) => e === "agentStartedSpeaking"),
    "der Filler selbst zählt nicht als Antwortbeginn (A/B bleibt sauber)",
  );

  s.session.sendFunctionResponse("t1", "crm_lookup", { ok: true });
  await waitFor(() => s.tts.texts.includes("Der Vorgang ist in Bearbeitung."));
  s.tts.emitAudio(); // erstes Audio der eigentlichen Antwort
  assert.ok(
    s.events.some(([e]) => e === "agentStartedSpeaking"),
    "die Fortsetzung nach der Tool-Antwort wird wieder gemessen",
  );
  s.session.close();
});

// F2 ─ Kein Filler bei end_call / transfer_call / reinem get_weather.
test("Filler: kein Timer bei end_call / transfer_call / reinem get_weather", async () => {
  for (const name of ["end_call", "transfer_call", "get_weather"]) {
    const s = makeSession(
      [async () => ({ content: "", toolCalls: [toolCall("t1", name, "{}")] })],
      "Hallo!",
      { agent: fillerAgent() },
    );
    await driveToolRound(s, "Mach das bitte.");
    assert.equal(s.timers.length, 0, `${name}: kein Filler-Timer`);
    s.session.close();
  }
});

// F3 ─ MCP-Runde (<server>_<tool>, kein Builtin) ist fillbar.
test("Filler: MCP-Runde ist fillbar", async () => {
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_server_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s);
  assert.equal(s.timers.length, 1);
  fireTimer(s.timers);
  assert.ok(s.tts.texts.includes("Einen Moment bitte."));
  s.session.close();
});

// F4 ─ Per-Tool-Phrase hat Vorrang vor dem Pool.
test("Filler: Per-Tool-Phrase hat Vorrang vor dem Pool", async () => {
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent({ customTools: [customTool("crm_lookup", "Ich sehe im CRM nach…")] }) },
  );
  await driveToolRound(s, "Schau im CRM.");
  fireTimer(s.timers);
  assert.ok(s.tts.texts.includes("Ich sehe im CRM nach…"), "Per-Tool-Phrase gesprochen");
  assert.ok(!s.tts.texts.includes("Einen Moment bitte."), "Pool-Phrase nicht genutzt");
  s.session.close();
});

// F5 ─ Ansage-Text der Runde verlängert den Delay (Anti-Doppelung).
test("Filler: Ansage-Text der Runde verlängert den Delay", async () => {
  const content = "Ich schaue kurz nach.";
  const s = makeSession(
    [async () => ({ content, toolCalls: [toolCall("t1", "crm_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s, "Bitte prüfen.");
  assert.equal(s.timers.length, 1);
  assert.equal(s.timers[0]!.ms, 2000 + Math.ceil((content.length / 14) * 1000));
  s.session.close();
});

// F6 ─ Barge-in verhindert den Filler (Generation-Rail).
test("Filler: Barge-in verhindert den Filler", async () => {
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s);
  assert.equal(s.timers.length, 1);
  s.stt.speech(); // Barge-in → generation++, clearFiller
  fireTimer(s.timers); // verspäteter Timer
  assert.ok(!s.tts.texts.includes("Einen Moment bitte."), "kein Filler nach Barge-in");
  s.session.close();
});

// F7 ─ Antwort der Folgerunde verdrängt den wartenden Filler.
test("Filler: Antwort der Folgerunde verdrängt den wartenden Filler", async () => {
  const s = makeSession(
    [
      async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] }),
      async (_req, onDelta) => {
        onDelta("Hier ist das Ergebnis.");
        return { content: "Hier ist das Ergebnis.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s);
  s.session.sendFunctionResponse("t1", "crm_lookup", { ok: true });
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  fireTimer(s.timers); // Timer feuert (zu) spät
  assert.ok(!s.tts.texts.includes("Einen Moment bitte."), "kein Filler mehr nach der Antwort");
  assert.ok(s.tts.texts.includes("Hier ist das Ergebnis."));
  s.session.close();
});

// F8 ─ Genau eine Wiederholung; Pool rotiert.
test("Filler: genau eine Wiederholung, Pool rotiert", async () => {
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent({ fillers: { enabled: true, delayMs: 2000, phrases: ["Eins.", "Zwei."] } }) },
  );
  await driveToolRound(s);
  fireTimer(s.timers); // erster Filler
  assert.deepEqual(s.tts.texts.filter((t) => ["Eins.", "Zwei."].includes(t)), ["Eins."]);
  assert.equal(s.timers.length, 2, "Wiederholungs-Timer geplant");
  assert.equal(s.timers[1]!.ms, 6000);
  fireTimer(s.timers, 1); // Wiederholung
  assert.deepEqual(
    s.tts.texts.filter((t) => ["Eins.", "Zwei."].includes(t)),
    ["Eins.", "Zwei."],
    "Pool rotiert bei der Wiederholung",
  );
  assert.equal(s.timers.length, 2, "keine zweite Wiederholung");
  s.session.close();
});

// F9 ─ Parallele Tool-Calls → genau ein Timer pro Runde.
test("Filler: parallele Tool-Calls → ein Timer", async () => {
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_a", "{}"), toolCall("t2", "crm_b", "{}")] })],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s, "Beides bitte.");
  assert.equal(s.timers.length, 1, "ein Timer pro Runde, nicht pro Tool");
  s.session.close();
});

// F10 ─ Deaktiviert (Default) → kein Timer trotz customTool-Runde.
test("Filler: deaktiviert → kein Timer", async () => {
  const s = makeSession([async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] })]);
  await driveToolRound(s);
  assert.equal(s.timers.length, 0);
  s.session.close();
});

// F11 ─ Ansage kommt über den Localizer (lokalisiert).
test("Filler: Ansage kommt über den Localizer", async () => {
  const localizer = { resolve: (key: string) => (key === "filler" ? "One moment, please." : key) };
  const s = makeSession(
    [async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] })],
    "Hallo!",
    { agent: fillerAgent(), localizer },
  );
  await driveToolRound(s, "Please check.");
  fireTimer(s.timers);
  assert.ok(s.tts.texts.includes("One moment, please."), "Localizer-Übersetzung gesprochen");
  s.session.close();
});

// ── Reine Ansage (0.9.0) ─────────────────────────────────────────────────────

// Bei verdict "announce" spricht der Agent einen Satz und legt auf. Der STT-Strom wird
// dann gar nicht erst geöffnet: das spart den einzigen unnötigen Posten und verhindert
// zugleich, dass eine Ansage in ein Gespräch kippt, wenn der Anrufer dazwischenredet.
test("listen:false: kein STT-Strom, Anrufer-Audio wird verworfen", async () => {
  const stt = new FakeStt();
  const tts = new FakeTts();
  const session = new NativeSession(
    testAgent({ voiceProvider: "native", greeting: "Kein Guthaben." }),
    [],
    "call-announce",
    { createStt: () => stt, createTts: () => tts },
    undefined,
    undefined,
    false,
  );
  await session.start();

  assert.equal(stt.started, false, "kein STT-Strom für eine reine Ansage");
  assert.equal(tts.started, true, "gesprochen wird trotzdem");
  assert.deepEqual(tts.texts, ["Kein Guthaben."]);

  session.sendAudio(Buffer.alloc(320));
  assert.equal(stt.audio.length, 0, "Anrufer-Audio läuft ins Leere");
  session.close();
});

// ── LLM-Verbrauch (0.10.0) ───────────────────────────────────────────────────

// Die Zahlen liegen im Stream ohnehin an — bis 0.9.x landeten sie nur im Debug-Log.
// Summiert wird über Turns UND Tool-Runden: ein Tool-Aufruf kostet eine eigene Runde.
test("NativeSession: getUsage() summiert LLM-Token über Turns und Tool-Runden", async () => {
  const s = makeSession([
    async () => ({
      content: "",
      toolCalls: [toolCall("t1", "get_weather", '{"location":"Berlin"}')],
      usage: { promptTokens: 900, completionTokens: 20, cachedTokens: 800, cacheWriteTokens: 0 },
    }),
    async (_req, onDelta) => {
      onDelta("In Berlin sind es 20 Grad.");
      return {
        content: "In Berlin sind es 20 Grad.",
        toolCalls: [],
        usage: { promptTokens: 1000, completionTokens: 30, cachedTokens: 900, cacheWriteTokens: 0 },
      };
    },
  ]);
  await s.session.start();

  s.stt.turn("Wie ist das Wetter in Berlin?");
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
  s.session.sendFunctionResponse("t1", "get_weather", { tempC: 20 });
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  const u = s.session.getUsage();
  assert.equal(u?.llmRequests, 2, "Turn + Tool-Runde");
  assert.equal(u?.llmPromptTokens, 1900);
  assert.equal(u?.llmCompletionTokens, 50);
  assert.equal(u?.llmCachedPromptTokens, 1700);
  s.session.close();
});

// Wer die Modellwahl bewusst der Engine überlässt (think.model leer), braucht trotzdem eine
// Preisgrundlage — deshalb das TATSÄCHLICH benutzte Modell, nicht das leere Feld am Agenten.
test("NativeSession: llmModel trägt das benutzte Modell, nicht das leere Agent-Feld", async () => {
  const s = makeSession(
    [async () => ({ content: "Ja.", toolCalls: [], usage: { promptTokens: 10, completionTokens: 2, cachedTokens: 0, cacheWriteTokens: 0 } })],
    "Hallo!",
    { agent: { think: { source: "requesty" as const, model: "", temperature: 0.5 } } },
  );
  await s.session.start();
  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();

  assert.equal(s.session.getUsage()?.llmModel, config.llm.model, "Config-Default, nicht \"\"");
  s.session.close();
});

// Ohne LLM-Runde und ohne gesprochene Zeichen gibt es nichts zu berichten.
test("NativeSession: getUsage() bleibt undefined, solange nichts verbraucht wurde", async () => {
  const s = makeSession([]);
  await s.session.start();
  assert.equal(s.session.getUsage(), undefined);
  s.session.close();
});

// ── Cache-Schreiben und abgebrochene Streams (0.18.2) ────────────────────────
// Beides fällt beim Anbieter an; ohne die zwei Felder wären die Mengen eine Untergrenze.

/** LLM-Handler, der nie fertig wird und erst auf den Abbruch reagiert (wie fetch). */
const hangUntilAborted =
  (prefix?: string): LlmHandler =>
  (req, onDelta) => {
    if (prefix) onDelta(prefix);
    return new Promise((_, reject) => {
      req.signal.addEventListener("abort", () => reject(new DOMException("abgebrochen", "AbortError")));
    });
  };

const answer =
  (text: string, usage = { promptTokens: 4200, completionTokens: 12, cachedTokens: 0, cacheWriteTokens: 0 }): LlmHandler =>
  async (_req, onDelta) => {
    onDelta(text);
    return { content: text, toolCalls: [], usage };
  };

// Erster Turn legt den Cache an, der zweite trifft ihn. Beide Mengen sind Teil von
// llmPromptTokens — wer sie addiert, zählt doppelt.
test("NativeSession: Cache-Schreiben wird als Teilmenge der Prompt-Token gemeldet", async () => {
  const s = makeSession([
    answer("Gern.", { promptTokens: 5200, completionTokens: 3, cachedTokens: 0, cacheWriteTokens: 5000 }),
    answer("Bitte.", { promptTokens: 5300, completionTokens: 4, cachedTokens: 5000, cacheWriteTokens: 0 }),
  ]);
  await s.session.start();
  s.stt.turn("Erste Frage");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  const u = s.session.getUsage()!;
  assert.equal(u.llmCacheWriteTokens, 5000);
  assert.equal(u.llmCachedPromptTokens, 5000);
  assert.equal(u.llmPromptTokens, 10500);
  assert.ok(u.llmCacheWriteTokens! + u.llmCachedPromptTokens! <= u.llmPromptTokens!, "Teilmengen, nicht additiv");
  s.session.close();
});

// Ein Anruf ohne solche Ereignisse trägt keine Nullen — wie bei llmErrors/llmFallbacks.
test("NativeSession: ohne Cache-Schreiben und ohne Abbruch fehlen beide Felder", async () => {
  const s = makeSession([answer("Ja.")]);
  await s.session.start();
  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();

  const u = s.session.getUsage()!;
  assert.equal(u.llmRequests, 1);
  assert.equal("llmCacheWriteTokens" in u, false);
  assert.equal("llmAbortedRequests" in u, false);
  s.session.close();
});

// TurnResumed verwirft die Spekulation, während ihr Stream noch läuft. Der Anbieter hat die
// Eingabe schon berechnet — der Stream zählt nicht als Aufruf, aber als Abbruch.
test("NativeSession: verworfene Spekulation zählt als abgebrochener Stream", () =>
  withEagerEot(async () => {
    const s = makeSession([hangUntilAborted(), answer("Antwort auf die ganze Frage.")]);
    await s.session.start();

    s.stt.eager("halb fertige fra");
    await waitFor(() => s.llmCalls.length === 1);
    s.stt.resumed();
    await settle();
    s.stt.turn("Die ganze Frage bitte?");
    await waitFor(() => s.llmCalls.length === 2);
    await settle();

    const u = s.session.getUsage()!;
    assert.equal(u.llmRequests, 1, "nur der durchgelaufene Stream ist ein Aufruf");
    assert.equal(u.llmAbortedRequests, 1);
    s.session.close();
  }));

// Gegenstück: War die Spekulation schon fertig, kam ihr Usage-Event an — dann ist sie ein
// gewöhnlicher Aufruf mit Mengen und kein Abbruch, auch wenn ihre Antwort nie erklingt.
test("NativeSession: fertige Spekulation zählt als Aufruf, auch wenn sie verworfen wird", () =>
  withEagerEot(async () => {
    const s = makeSession([answer("Es sind 20 Grad."), answer("In Berlin sind es 20 Grad.")]);
    await s.session.start();

    s.stt.eager("wie ist das wetter");
    await waitFor(() => s.llmCalls.length === 1);
    await settle();
    s.stt.turn("Wie ist das Wetter in Berlin?"); // weicht ab → Spekulation verworfen
    await waitFor(() => s.llmCalls.length === 2);
    await settle();

    const u = s.session.getUsage()!;
    assert.equal(u.llmRequests, 2);
    assert.equal(u.llmPromptTokens, 8400, "beide Streams mit ihren Mengen");
    assert.equal(u.llmAbortedRequests, undefined);
    s.session.close();
  }));

// Barge-in mitten in der Generierung: Eingabe und die bis dahin erzeugte Ausgabe sind
// angefallen, ein Usage-Event kommt nie.
test("NativeSession: Barge-in in eine laufende Generierung zählt als abgebrochener Stream", async () => {
  const s = makeSession([hangUntilAborted("Das ist ein sehr langer erster Satz. Und"), answer("Neue Antwort.")]);
  await s.session.start();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.tts.texts.length === 2); // Greeting + erster Satz
  s.stt.speech(); // Anrufer fällt ins Wort
  await settle();
  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  const u = s.session.getUsage()!;
  assert.equal(u.llmRequests, 1);
  assert.equal(u.llmAbortedRequests, 1);
  s.session.close();
});

// Der Teardown liest getUsage() direkt vor close(). Ein Stream, der dann noch läuft, wird von
// close() abgebrochen — er zählt deshalb schon beim Abgreifen, und zwar genau einmal.
test("NativeSession: ein beim Auflegen laufender Stream zählt als abgebrochen — genau einmal", async () => {
  const s = makeSession([hangUntilAborted()]);
  await s.session.start();
  s.stt.turn("Ich lege gleich auf");
  await waitFor(() => s.llmCalls.length === 1);

  const atTeardown = s.session.getUsage();
  assert.ok(atTeardown, "ohne fertigen Aufruf trotzdem ein Bericht");
  assert.equal(atTeardown.llmRequests, undefined);
  assert.equal(atTeardown.llmAbortedRequests, 1);

  s.session.close();
  await settle();
  assert.equal(s.session.getUsage()?.llmAbortedRequests, 1, "nach dem Abbruch nicht doppelt");
});

// ── Textaufbereitung vor der Synthese (0.11.2) ───────────────────────────────

// Die Abnahme: „**Guten Tag** 👋" wird zu „Guten Tag" — und das Transkript behält, was das
// Modell geschrieben hat. Auswertungen und Zusammenfassungen laufen darauf.
test("NativeSession: Formatierung geht in die Synthese nicht mit, ins Transkript schon", async () => {
  const raw = "**Guten Tag** 👋 Wie kann ich helfen?";
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta(raw);
        return { content: raw, toolCalls: [] };
      },
    ],
    "Hallo!",
  );
  await s.session.start();
  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();

  assert.deepEqual(s.tts.texts.slice(1), ["Guten Tag Wie kann ich helfen?"]);
  const spoken = s.events
    .filter(([e]) => e === "conversationText")
    .map(([, v]) => (v as { content: string }).content);
  assert.ok(spoken.includes(raw), "Transkript trägt den Rohtext des Modells");
  s.session.close();
});

// Eine Aufzählung ohne Satzzeichen hätte für den Zerleger keine Grenze — ohne den Vorlauf
// käme sie erst am Stream-Ende als ein Block, und der Sprechbeginn verschöbe sich.
test("NativeSession: Aufzählung wird zu einzelnen Sätzen ohne Marker", async () => {
  const raw = "- Termin buchen\n- Rückruf anfordern\n";
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta(raw);
      return { content: raw, toolCalls: [] };
    },
  ]);
  await s.session.start();
  s.stt.turn("Was geht?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();

  assert.deepEqual(s.tts.texts.slice(1), ["Termin buchen.", "Rückruf anfordern."]);
  s.session.close();
});

// Der Sonderfall bleibt möglich: Wer Sternchen vorgelesen haben will, schaltet es ab.
test("NativeSession: speak.sanitize=false lässt den Text unangetastet", async () => {
  const raw = "**Guten Tag** 👋";
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta(raw);
        return { content: raw, toolCalls: [] };
      },
    ],
    "Hallo!",
    { agent: { speak: { provider: "deepgram", model: "aura-2-thalia-en", sanitize: false } } },
  );
  await s.session.start();
  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  assert.deepEqual(s.tts.texts.slice(1), [raw]);
  s.session.close();
});

// ── Sprechuhr (0.12.0) ──────────────────────────────────────────────────────
// Ohne sie fehlt der angefangene Satz nach einem Barge-in vollständig: Die Historie
// entsteht erst nach dem vollen LLM-Stream, der catch kehrt vorher zurück.

/** Ein 20-ms-Frame bei 8 kHz linear16 (160 Samples × 2 Byte). */
const FRAME_20MS = Buffer.alloc(320);
const emitMs = (tts: FakeTts, ms: number) => {
  for (let i = 0; i < ms / 20; i += 1) tts.emitAudio(FRAME_20MS);
};

/** Assistententexte, die der NÄCHSTE LLM-Aufruf in der Historie mitträgt. */
function assistantHistory(req: ChatStreamRequest): string[] {
  return req.messages.filter((m) => m.role === "assistant").map((m) => String(m.content ?? ""));
}

test("Sprechuhr: Barge-in schreibt den gehörten Teil mit Auslassung in die Historie", async () => {
  let unplayed = 0;
  const s = makeSession(
    [
      async (req, onDelta) => {
        onDelta("Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.");
        return new Promise((_, reject) => {
          req.signal.addEventListener("abort", () =>
            reject(new DOMException("abgebrochen", "AbortError")),
          );
        });
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => unplayed },
  );
  await s.session.start();
  s.tts.emitFlushed(); // Greeting durch

  s.stt.turn("Erste Frage");
  await waitFor(() => s.tts.texts.length === 3, 1000); // Greeting + zwei Sätze
  assert.equal(s.tts.texts[1], "Erster Satz ist hier.");

  // Der Anbieter ordnet sein Audio zu: 200 ms für Satz 1, 100 ms für Satz 2.
  s.tts.emitSegment("Erster Satz ist hier.");
  emitMs(s.tts, 200);
  s.tts.emitSegment("Zweiter Satz kommt jetzt auch noch.");
  emitMs(s.tts, 100);

  // 100 ms stehen noch in der Playout-Queue → gehört wurde nur Satz 1.
  unplayed = 100;
  s.stt.speech();
  await settle();

  const spoken = s.events.find(
    ([e, arg]) => e === "conversationText" && (arg as { content: string }).content.includes("…"),
  );
  assert.ok(spoken, "gekürzter Turn muss als conversationText erscheinen");
  assert.equal((spoken[1] as { content: string }).content, "Erster Satz ist hier. …");

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(assistantHistory(s.llmCalls[1]), ["Hallo!", "Erster Satz ist hier. …"]);
  s.session.close();
});

test("Sprechuhr: ohne Segmentmeldung wird über die Sprechrate geschätzt — und nicht überschätzt", async () => {
  const s = makeSession(
    [
      async (req, onDelta) => {
        onDelta("Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.");
        return new Promise((_, reject) => {
          req.signal.addEventListener("abort", () =>
            reject(new DOMException("abgebrochen", "AbortError")),
          );
        });
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => 0 },
  );
  await s.session.start();
  s.tts.emitFlushed();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.tts.texts.length === 3, 1000);

  // Aura-Fall: Audio ohne Satzgrenzen. Eine Sekunde ≈ 14 Zeichen.
  emitMs(s.tts, 1000);
  s.stt.speech();
  await settle();

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  const [, cut] = assistantHistory(s.llmCalls[1]);
  assert.ok(cut?.endsWith("…"), `Auslassung erwartet, war: "${cut}"`);
  assert.ok(
    cut.length < 25,
    `eine Sekunde Audio darf nicht den ganzen Turn behaupten, war: "${cut}"`,
  );
  const full = "Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.";
  assert.ok(full.startsWith(cut.slice(0, -1).trim()), "muss ein Präfix des Turns sein");
  s.session.close();
});

test("Sprechuhr: fertiger Turn wird nicht doppelt in die Historie geschrieben", async () => {
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta("Ein vollständiger Satz.");
        return { content: "Ein vollständiger Satz.", toolCalls: [] };
      },
      async (_req, onDelta) => {
        onDelta("Und weiter.");
        return { content: "Und weiter.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => 0 },
  );
  await s.session.start();
  s.tts.emitFlushed();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  s.tts.emitSegment("Ein vollständiger Satz.");
  emitMs(s.tts, 400);

  // Anrufer spricht NACH der fertigen Antwort — die Historie steht bereits.
  s.stt.speech();
  await settle();
  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);

  assert.deepEqual(assistantHistory(s.llmCalls[1]), ["Hallo!", "Ein vollständiger Satz."]);
  s.session.close();
});

// Der Normalfall am echten Telefon — und der Grund, warum 0.12.0 im ersten Anlauf
// wirkungslos war: Der LLM-Stream ist nach ~1 s durch und schreibt seinen Text, die
// Sprachausgabe braucht dafür 8–10 s. Ein Barge-in fällt fast immer in dieses Fenster.
test("Sprechuhr: Barge-in korrigiert den bereits geschriebenen Turn, statt ihn zu doppeln", async () => {
  const full = "Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.";
  let unplayed = 0;
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta(full);
        return { content: full, toolCalls: [] };
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => unplayed },
  );
  await s.session.start();
  s.tts.emitFlushed();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.llmCalls.length === 1);
  await settle(); // LLM fertig → voller Text steht in Historie und Transkript

  s.tts.emitSegment("Erster Satz ist hier.");
  emitMs(s.tts, 200);
  s.tts.emitSegment("Zweiter Satz kommt jetzt auch noch.");
  emitMs(s.tts, 100);

  unplayed = 100; // 100 ms stehen noch in der Queue → gehört wurde nur Satz 1
  s.stt.speech();
  await settle();

  const corrections = s.events.filter(
    ([e, arg]) => e === "conversationText" && (arg as { replacesPrevious?: boolean }).replacesPrevious,
  );
  assert.equal(corrections.length, 1, "genau eine Korrektur");
  assert.equal((corrections[0]![1] as { content: string }).content, "Erster Satz ist hier. …");

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  const hist = assistantHistory(s.llmCalls[1]);
  assert.deepEqual(hist, ["Hallo!", "Erster Satz ist hier. …"], "ersetzt, nicht angehängt");
  assert.ok(!hist.includes(full), "der volle Text darf nicht stehen bleiben");
  s.session.close();
});

// Regression: `userStartedSpeaking` läuft SYNCHRON in den callHandler, der die
// Media-Queue sofort leert. Wird die Abspielposition erst danach gelesen, meldet sie
// null und die Sprechuhr hält jeden Turn für vollständig gehört — genau so war die
// Funktion am 26.08.2026 auf Live-Dev wirkungslos.
test("Sprechuhr: Abspielposition wird vor dem Media-Flush gelesen", async () => {
  const full = "Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.";
  let unplayed = 100;
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta(full);
        return { content: full, toolCalls: [] };
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => unplayed },
  );
  // Der callHandler flusht die Queue in genau diesem Handler.
  s.session.on("userStartedSpeaking", () => {
    unplayed = 0;
  });
  await s.session.start();
  s.tts.emitFlushed();

  s.stt.turn("Erste Frage");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  s.tts.emitSegment("Erster Satz ist hier.");
  emitMs(s.tts, 200);
  s.tts.emitSegment("Zweiter Satz kommt jetzt auch noch.");
  emitMs(s.tts, 100);

  s.stt.speech();
  await settle();

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(
    assistantHistory(s.llmCalls[1]),
    ["Hallo!", "Erster Satz ist hier. …"],
    "nach dem Flush gelesen wäre der Turn fälschlich als vollständig gehört gewertet",
  );
  s.session.close();
});

// 0.19.9 — am 23.12.2026 auf Dev gefunden: Die vollständig gehörte Begrüßung einer
// KugelAudio-Stimme stand als „… Wie kann ich…" im Transkript. Ohne Segmente rechnete die
// Uhr mit dem Startwert 14 Zeichen/s, und die Begrüßung maß die Sprechrate nie.
const FAST_GREETING = "Hey du, ich bin der Weiterleitungs-Fred. Wie kann ich helfen?";
/** Audio für FAST_GREETING bei ~17,7 Zeichen/s (KugelAudio) — schneller als der Startwert. */
const FAST_GREETING_MS = 3440;

const hasCorrection = (events: Array<[string, unknown?]>) =>
  events.some(
    ([e, arg]) => e === "conversationText" && (arg as { replacesPrevious?: boolean }).replacesPrevious,
  );

test("Sprechuhr: ganz erzeugte und gehörte Begrüßung bleibt stehen, auch bei schneller Stimme", async () => {
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    FAST_GREETING,
    { pendingPlayoutMs: () => 0 },
  );
  await s.session.start();
  emitMs(s.tts, FAST_GREETING_MS); // flacher Modus: Audio ohne Segmentmeldung
  s.tts.emitFlushed(); // der Anbieter quittiert: alles erzeugt

  // Der Anrufer spricht erst, als die Begrüßung verklungen ist (Queue leer).
  s.stt.speech();
  await settle();
  s.stt.turn("Hallo, ich teste nur die Verbindung.");
  await waitFor(() => s.llmCalls.length === 1);

  assert.deepEqual(assistantHistory(s.llmCalls[0]), [FAST_GREETING]);
  assert.ok(!hasCorrection(s.events), "die gehörte Begrüßung darf nicht nachträglich gekürzt werden");
  s.session.close();
});

test("Sprechuhr: die Begrüßung misst die Sprechrate", async () => {
  const s = makeSession(
    [
      async (req, onDelta) => {
        onDelta("Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.");
        return new Promise((_, reject) => {
          req.signal.addEventListener("abort", () =>
            reject(new DOMException("abgebrochen", "AbortError")),
          );
        });
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    FAST_GREETING,
    { pendingPlayoutMs: () => 0 },
  );
  await s.session.start();
  emitMs(s.tts, FAST_GREETING_MS);
  s.tts.emitFlushed(); // gemessen: 61 Zeichen in 3,44 s ≈ 17,7 Zeichen/s

  s.stt.turn("Erste Frage");
  await waitFor(() => s.tts.texts.length === 3, 1000); // Greeting + zwei Sätze

  // Barge-in nach 2 s Antwort, noch ohne Quittung → Schätzung über die gemessene Rate:
  // 2 s × 17,7 ≈ 35 Zeichen. Mit dem Startwert (14 Zeichen/s) wären es nur 28.
  emitMs(s.tts, 2000);
  s.stt.speech();
  await settle();

  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(assistantHistory(s.llmCalls[1]), [
    FAST_GREETING,
    "Erster Satz ist hier. Zweiter Satz…",
  ]);
  s.session.close();
});

test("Sprechuhr: ganz gehörte Antwort bleibt stehen, auch wenn sie schneller klang als der Mittelwert", async () => {
  const first = "Ein vollständiger Satz zum Einstieg.";
  const second = "Erster Satz ist hier. Zweiter Satz kommt jetzt auch noch.";
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta(first);
        return { content: first, toolCalls: [] };
      },
      async (_req, onDelta) => {
        onDelta(second);
        return { content: second, toolCalls: [] };
      },
      async (_req, onDelta) => {
        onDelta("Alles klar.");
        return { content: "Alles klar.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { pendingPlayoutMs: () => 0 },
  );
  await s.session.start();
  s.tts.emitFlushed();

  // Erste Antwort langsam: 36 Zeichen in 3 s = 12 Zeichen/s (erste Messung).
  s.stt.turn("Erste Frage");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  emitMs(s.tts, 3000);
  s.tts.emitFlushed();
  s.stt.speech();
  await settle();

  // Zweite Antwort schneller: 57 Zeichen in 3,2 s ≈ 17,8 Zeichen/s. Der Mittelwert liegt
  // danach bei ~14,9 — über ihn geschätzt hätte der Anrufer nur 47 Zeichen gehört.
  s.stt.turn("Zweite Frage");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  emitMs(s.tts, 3200);
  s.tts.emitFlushed();
  s.stt.speech();
  await settle();

  s.stt.turn("Dritte Frage");
  await waitFor(() => s.llmCalls.length === 3);
  assert.deepEqual(assistantHistory(s.llmCalls[2]), ["Hallo!", first, second]);
  assert.ok(!hasCorrection(s.events), "keine der gehörten Antworten darf gekürzt werden");
  s.session.close();
});

// ── Gesprächsführung / holdOff (0.13.0) ─────────────────────────────────────
// Nur `voiceProvider: "duplex"` bekommt eine — der Nachweis, dass die bestehenden
// Pfade unberührt bleiben, steht als eigener Test darunter.

const echoLlm = (text: string): LlmHandler => async (_req, onDelta) => {
  onDelta(text);
  return { content: text, toolCalls: [] };
};

test("holdOff: unfertiger Satz wird zurückgehalten statt beantwortet", async () => {
  const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
  await s.session.start();

  s.stt.update("Genau, sonst", 0.159); // Konfidenz wie im Messanruf
  s.stt.turn("Genau, sonst");
  await settle();

  assert.equal(s.llmCalls.length, 0, "kein LLM-Turn auf einen unfertigen Satz");
  assert.ok(
    !s.events.some(([e, a]) => e === "conversationText" && (a as { role: string }).role === "user"),
    "auch nichts ins Transkript — der Gedanke ist noch nicht fertig",
  );
  s.session.close();
});

test("holdOff: der fortgesetzte Satz wird zu EINEM Nutzerturn zusammengeführt", async () => {
  const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
  await s.session.start();

  s.stt.update("Genau, sonst", 0.159);
  s.stt.turn("Genau, sonst");
  await settle();

  // Der Anrufer spricht weiter — Flux zählt den Turn hoch, der Gedanke ist derselbe.
  s.stt.speech();
  s.stt.update("wollte ich noch fragen.", 0.7);
  s.stt.turn("wollte ich noch fragen.");
  await waitFor(() => s.llmCalls.length === 1);

  const users = s.llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(users, ["Genau, sonst wollte ich noch fragen."], "ein Turn, nicht zwei");
  s.session.close();
});

test("holdOff: läuft die Wartefrist ab, wird trotzdem geantwortet", async () => {
  const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
  await s.session.start();

  s.stt.update("Genau, sonst", 0.159);
  s.stt.turn("Genau, sonst");
  await settle();
  assert.equal(s.llmCalls.length, 0);

  const hold = s.timers[s.timers.length - 1]!;
  assert.equal(hold.ms, 700, "Wartegrenze aus der Gesprächsführung");
  hold.fn(); // Anrufer schweigt weiter
  await waitFor(() => s.llmCalls.length === 1);

  const users = s.llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(users, ["Genau, sonst"], "der Anrufer hängt nicht in der Warteschleife");
  s.session.close();
});

test("holdOff: ein vollständiger Satz wird nie zurückgehalten", async () => {
  const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
  await s.session.start();

  // Genau der Messfall, an dem eine reine Konfidenzregel scheitern würde.
  s.stt.update("Wie kann ich bei Wörtern Update machen?", 0.048);
  s.stt.turn("Wie kann ich bei Wörtern Update machen?");
  await waitFor(() => s.llmCalls.length === 1);
  s.session.close();
});

// Der Nachweis, auf den es fachlich ankommt: Ohne Gesprächsführung ändert sich nichts.
test("ohne Gesprächsführung antwortet die Session sofort — auch auf einen Satzfetzen", async () => {
  const s = makeSession([echoLlm("Antwort.")], "Hallo!"); // kein turnGate → native/deepgram
  await s.session.start();

  s.stt.update("Genau, sonst", 0.159);
  s.stt.turn("Genau, sonst");
  await waitFor(() => s.llmCalls.length === 1, 1000);

  const users = s.llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(users, ["Genau, sonst"]);
  assert.equal(s.timers.filter((t) => t.ms === 700).length, 0, "kein Halte-Timer");
  s.session.close();
});

// Regression (0.13.2): Bei aktivem Eager-Modus lief die Gesprächsführung NIE.
// Der bestätigte Eager-Zweig kehrte vorher zurück — und die Spekulation trifft
// praktisch immer (10/10 Turns im Anruf vom 26.08.2026). Der Duplex-Pfad war damit
// im Betrieb wirkungslos, obwohl Provider und Version stimmten.
test("holdOff greift auch, wenn die Eager-Spekulation den Turn bestätigt", () =>
  withEagerEot(async () => {
    const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
    await s.session.start();
    const spokenBefore = s.tts.texts.length;

    s.stt.update("Genau, sonst", 0.159);
    s.stt.eager("Genau, sonst"); // Spekulation läuft auf den Satzfetzen
    await settle();
    s.stt.turn("Genau, sonst"); // gleicher Wortlaut → wäre ein Eager-Treffer
    await settle();

    assert.ok(
      !s.events.some(([e, a]) => e === "conversationText" && (a as { role: string }).role === "user"),
      "der Fetzen darf trotz bestätigter Spekulation nicht in den Turn gehen",
    );
    assert.equal(s.tts.texts.length, spokenBefore, "und es wird nichts gesprochen");
    s.session.close();
  }));

// Gegenprobe: Ein vollständiger Satz muss den Eager-Vorteil behalten — die Führung
// darf die Spekulation nicht verschlucken, sonst kostet Duplex Antwortzeit.
test("Eager-Treffer bleibt erhalten, wenn die Gesprächsführung durchwinkt", () =>
  withEagerEot(async () => {
    const s = makeSession([echoLlm("Antwort.")], "Hallo!", { turnGate: createTurnGate() });
    await s.session.start();

    s.stt.update("Wie mache ich das Update?", 0.6);
    s.stt.eager("Wie mache ich das Update?");
    await waitFor(() => s.llmCalls.length === 1); // Spekulation läuft
    s.stt.turn("Wie mache ich das Update?");
    await settle();

    assert.equal(s.llmCalls.length, 1, "kein zweiter LLM-Call — die Spekulation wurde bestätigt");
    const users = s.llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
    assert.deepEqual(users, ["Wie mache ich das Update?"]);
    s.session.close();
  }));

// ── Erkennungssprache nachziehen (0.17.0) ──────────────────────────────────
// Die Richtung ist tragend: NICHT der Audiostrom entscheidet, sondern der Localizer.
// Ein gesetzter Hinweis verbiegt die Erkennung selbst — am 26.08.2026 gemessen meldete
// Flux mit `["de"]` auch für einen überwiegend englischen Satz `de`. Ein Regelkreis auf
// dieses Signal bestätigt nur seine eigene Vorgabe.

const multiListen = {
  listen: { model: "flux-general-multi", language_hints: ["de"], keyterms: [], smart_format: true },
};

test("Erkennungssprache: der Localizer-Befund zieht den Flux-Hinweis nach", async () => {
  const s = makeSession([], "Hallo!", { agent: multiListen });
  await s.session.start();

  s.session.setConversationLanguage("en");
  assert.deepEqual(s.stt.configured, [["en"]]);

  s.session.setConversationLanguage("en");
  assert.deepEqual(s.stt.configured, [["en"]], "derselbe Wert schickt nicht erneut");
  s.session.close();
});

test("Erkennungssprache: der bereits gesetzte Hinweis löst nichts aus", async () => {
  const s = makeSession([], "Hallo!", { agent: multiListen });
  await s.session.start();
  s.session.setConversationLanguage("de"); // entspricht dem Start-Hinweis
  assert.deepEqual(s.stt.configured, []);
  s.session.close();
});

test("Erkennungssprache: einsprachiges Modell und unbekannte Sprachen bleiben unberührt", async () => {
  const mono = makeSession([], "Hallo!", {
    agent: { listen: { model: "flux-general-en", language_hints: [], keyterms: [], smart_format: true } },
  });
  await mono.session.start();
  mono.session.setConversationLanguage("en");
  assert.deepEqual(mono.stt.configured, [], "einsprachige Modelle kennen keine Hinweise");
  mono.session.close();

  const multi = makeSession([], "Hallo!", { agent: multiListen });
  await multi.session.start();
  multi.session.setConversationLanguage("pl"); // kennt flux-general-multi nicht
  assert.deepEqual(multi.stt.configured, []);
  multi.session.close();
});

// ── Sprache der Ausgabe (0.21.11) ───────────────────────────────────────────
// KugelAudio liest Zahlen in der Sprache vor, die man ihm nennt. Die Session nennt sie zu jedem
// Text: am Wortlaut erkannt, sonst die des Gesprächs.

test("Sprache der Ausgabe: schon die erste Antwort geht mit ihrer eigenen Sprache hinaus", async () => {
  // Agent fest auf Deutsch, der Localizer ruht: Es zählt allein die Antwort.
  const s = makeSession([echoLlm("Sure thing. We're open on Friday from 8:30 to 14:30.")], "Praxis Beispiel, guten Tag.");
  await s.session.start();
  s.stt.turn("When are you open on Friday?");
  await settle();
  assert.deepEqual(s.tts.texts[0], "Praxis Beispiel, guten Tag.");
  assert.equal(s.tts.languages[0], "de");
  assert.equal(s.tts.languages.at(-1), "en");
  s.session.close();
});

test("Sprache der Ausgabe: das Urteil des Localizers gilt, wo die Antwort nichts verrät", async () => {
  const s = makeSession([echoLlm("14:30."), echoLlm("15:45.")], "Praxis Beispiel, guten Tag.", {
    agent: { ...multiListen, language: "multi" },
  });
  await s.session.start();
  s.stt.turn("Во сколько вы открыты?");
  await settle();
  assert.equal(s.tts.languages.at(-1), "de", "noch weiß es niemand besser");

  s.session.setConversationLanguage("ru");
  assert.deepEqual(s.stt.configured, [["ru"]], "dieselbe Meldung zieht die Erkennung nach");
  s.stt.turn("А в понедельник?");
  await settle();
  assert.equal(s.tts.languages.at(-1), "ru");
  s.session.close();
});

test("Sprache der Ausgabe: eine Ansage in Standardsprache färbt nicht auf die Antwort danach ab", async () => {
  const s = makeSession([echoLlm("We're open from 8:30 to 14:30."), echoLlm("15:45.")], "Hallo!");
  await s.session.start();
  s.stt.turn("When are you open?");
  await settle();
  assert.equal(s.tts.languages.at(-1), "en");

  s.session.injectMessage("Sind Sie noch da? Ich habe Sie nicht verstanden.");
  assert.equal(s.tts.languages.at(-1), "de", "deutsch geschrieben, also deutsch vorgelesen");
  s.stt.turn("And on Monday?");
  await settle();
  assert.equal(s.tts.languages.at(-1), "en");
  s.session.close();
});

test("Sprache der Ausgabe: abgeschaltet geht kein Text mit Sprache hinaus", async () => {
  const before = config.native.ttsLanguageFollow;
  config.native.ttsLanguageFollow = false;
  try {
    const s = makeSession([echoLlm("We're open from 8:30 to 14:30.")], "Hallo!");
    await s.session.start();
    s.stt.turn("When are you open?");
    await settle();
    assert.deepEqual([...new Set(s.tts.languages)], [undefined]);
    s.session.close();
  } finally {
    config.native.ttsLanguageFollow = before;
  }
});

// Der Grund für die Einengung aus 0.17.0: Stimmt die erkannte Sprache mit dem eigenen
// Hinweis überein, ist sie dessen Echo — und darf im Localizer nichts überstimmen.
test("Zweitmeinung: nur ein Widerspruch zum eigenen Hinweis wird weitergereicht", async () => {
  const s = makeSession([echoLlm("Ja.")], "Hallo!", { agent: multiListen });
  await s.session.start();

  s.stt.update("Ein hinreichend langer deutscher Satz.", 0.6, ["de"]); // = Hinweis
  s.stt.turn("Ein hinreichend langer deutscher Satz.");
  await settle();
  const echo = s.events.find(([e, a]) => e === "conversationText" && (a as { role: string }).role === "user");
  assert.equal((echo?.[1] as { sttLanguage?: string }).sttLanguage, undefined, "Echo wird verschwiegen");
  s.session.close();
});

test("Zweitmeinung: weicht die Erkennung vom Hinweis ab, geht sie mit", async () => {
  const s = makeSession([echoLlm("Sure.")], "Hallo!", { agent: multiListen });
  await s.session.start();

  s.stt.update("I would like to practise English today.", 0.6, ["en"]); // ≠ Hinweis
  s.stt.turn("I would like to practise English today.");
  await settle();
  const ev = s.events.find(([e, a]) => e === "conversationText" && (a as { role: string }).role === "user");
  assert.equal((ev?.[1] as { sttLanguage?: string }).sttLanguage, "en");
  s.session.close();
});

// ── Modellkette (0.18.0) ────────────────────────────────────────────────────

test("Modellkette: fällt das Primärmodell aus, antwortet die Ausweichstufe", async () => {
  const s = makeSession(
    [
      async () => {
        throw new Error("Anbieter weg (502)");
      },
      async (_req, onDelta) => {
        onDelta("Ich bin die zweite Stufe.");
        return { content: "Ich bin die zweite Stufe.", toolCalls: [] };
      },
    ],
    "Hallo!",
    { agent: { think: { source: "requesty", model: "prim/aer,ersatz/modell", temperature: 0.5 } } },
  );
  await s.session.start();

  s.stt.turn("Wie ist das Wetter?");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  assert.deepEqual(
    s.llmCalls.map((c) => c.model),
    ["prim/aer", "ersatz/modell"],
    "Reihenfolge der .env ist die Prioritätsreihenfolge",
  );
  assert.ok(s.tts.texts.includes("Ich bin die zweite Stufe."), "Anrufer hört die Ausweichantwort");
  const usage = s.session.getUsage()!;
  assert.equal(usage.llmModel, "ersatz/modell", "Metrik nennt das TATSÄCHLICH tragende Modell");
  assert.equal(usage.llmFallbacks, 1, "Ausweichen ist im Anrufprotokoll sichtbar");
  assert.equal(usage.llmErrors, 1);
  s.session.close();
});

test("Modellkette: nach gesprochenem Text wird NICHT mehr gewechselt", async () => {
  // Der Anrufer hat den Halbsatz schon gehört — eine zweite Stufe würde ihn überschreiben.
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta("Der Anfang ist schon draußen.");
        throw new Error("Abbruch mitten im Stream");
      },
    ],
    "Hallo!",
    { agent: { think: { source: "requesty", model: "prim/aer,ersatz/modell", temperature: 0.5 } } },
  );
  await s.session.start();

  s.stt.turn("Wie ist das Wetter?");
  await settle();

  assert.equal(s.llmCalls.length, 1, "keine zweite Stufe nach bereits gesprochenem Text");
  assert.ok(s.events.some(([e]) => e === "error"), "der Turn scheitert sichtbar");
  assert.equal(s.session.getUsage()!.llmFallbacks, undefined);
  s.session.close();
});

test("Modellkette: scheitern alle Stufen, scheitert der Turn — sichtbar in der Metrik", async () => {
  const s = makeSession(
    [
      async () => {
        throw new Error("Stufe 1 weg");
      },
      async () => {
        throw new Error("Stufe 2 weg");
      },
    ],
    "Hallo!",
    { agent: { think: { source: "requesty", model: "a/eins,b/zwei", temperature: 0.5 } } },
  );
  await s.session.start();

  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();

  assert.ok(s.events.some(([e]) => e === "error"));
  // Kein erfolgreicher Aufruf → llmRequests bleibt leer, der Ausfall steht trotzdem im Protokoll.
  const usage = s.session.getUsage()!;
  assert.equal(usage.llmRequests, undefined);
  assert.equal(usage.llmErrors, 2, "beide Stufen zählen als Ausfall");
  s.session.close();
});

test("Modellkette: eine Angabe ohne Komma verhält sich wie vor 0.18.0", async () => {
  const s = makeSession([echoLlm("Alles wie gehabt.")], "Hallo!", {
    agent: { think: { source: "requesty", model: "nur/eins", temperature: 0.5 } },
  });
  await s.session.start();
  s.stt.turn("Hallo?");
  await settle();
  assert.deepEqual(s.llmCalls.map((c) => c.model), ["nur/eins"]);
  assert.equal(s.session.getUsage()!.llmFallbacks, undefined, "kein Ausweichen, keine Metrik");
  s.session.close();
});

// ── Nachdenken je Stufe (0.21.8) ────────────────────────────────────────────

const REASONING_CHAIN = "azure/gpt-6.1-terra@germanywestcentral?reasoning=none,bedrock/claude-haiku-4-5@eu-central-1";

test("Nachdenken: Die Angabe an Stufe 1 gilt nur dort, die Kennzahl nennt den reinen Namen", async () => {
  const s = makeSession([echoLlm("Gern.")], "Hallo!", {
    agent: { think: { source: "requesty", model: REASONING_CHAIN, temperature: 0.5 } },
  });
  await s.session.start();
  s.stt.turn("Hallo?");
  await settle();
  assert.equal(s.llmCalls[0]!.model, "azure/gpt-6.1-terra@germanywestcentral", "kein Anhang auf der Leitung");
  assert.equal(s.llmCalls[0]!.reasoningEffort, "none");
  assert.equal(s.session.getUsage()!.llmModel, "azure/gpt-6.1-terra@germanywestcentral");
  s.session.close();
});

test("Nachdenken: Weicht die Kette aus, schickt die Ausweichstufe das Feld nicht", async () => {
  const s = makeSession(
    [
      async () => {
        throw new Error("Anbieter weg (502)");
      },
      echoLlm("Ich bin die zweite Stufe."),
    ],
    "Hallo!",
    { agent: { think: { source: "requesty", model: REASONING_CHAIN, temperature: 0.5 } } },
  );
  await s.session.start();
  s.stt.turn("Hallo?");
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  assert.equal(s.llmCalls[0]!.reasoningEffort, "none");
  assert.equal("reasoningEffort" in s.llmCalls[1]!, false, "bei Claude schaltete der Wert das Nachdenken erst ein");
  assert.equal(s.llmCalls[1]!.model, "bedrock/claude-haiku-4-5@eu-central-1");
  assert.equal(s.llmCalls[1]!.promptCache, config.llm.promptCache);
  const usage = s.session.getUsage()!;
  assert.equal(usage.llmModel, "bedrock/claude-haiku-4-5@eu-central-1");
  assert.equal(usage.llmFallbacks, 1);
  s.session.close();
});

test("Nachdenken: Ohne Angabe fehlt das Feld; ein unbekannter Wert kostet kein Gespräch", async () => {
  for (const model of ["nur/eins", "nur/eins?reasoning=turbo", "nur/eins?resoning=none"]) {
    const s = makeSession([echoLlm("Alles wie gehabt.")], "Hallo!", {
      agent: { think: { source: "requesty", model, temperature: 0.5 } },
    });
    await s.session.start();
    s.stt.turn("Hallo?");
    await settle();
    assert.equal(s.llmCalls[0]!.model, "nur/eins", model);
    assert.equal("reasoningEffort" in s.llmCalls[0]!, false, model);
    assert.ok(s.tts.texts.includes("Alles wie gehabt."), model);
    s.session.close();
  }
});

test("Nachdenken: Ein Agent ohne eigenes Modell erbt die Angabe aus LLM_MODEL", async () => {
  const prev = config.llm.model;
  config.llm.model = "erbe/eins?reasoning=medium,erbe/zwei";
  try {
    const s = makeSession([echoLlm("Gern.")], "Hallo!", { agent: { think: { source: "requesty", model: "", temperature: 0.5 } } });
    await s.session.start();
    s.stt.turn("Hallo?");
    await settle();
    assert.equal(s.llmCalls[0]!.model, "erbe/eins");
    assert.equal(s.llmCalls[0]!.reasoningEffort, "medium");
    s.session.close();
  } finally {
    config.llm.model = prev;
  }
});

test("Nachdenken: Denk-Token werden über alle Runden summiert, ohne sie fehlt das Feld", async () => {
  const thinking = (reasoningTokens?: number): LlmHandler => async (_req, onDelta) => {
    onDelta("Gern.");
    return {
      content: "Gern.",
      toolCalls: [],
      usage: { promptTokens: 100, completionTokens: 250, cachedTokens: 0, cacheWriteTokens: 0, ...(reasoningTokens ? { reasoningTokens } : {}) },
    };
  };
  const s = makeSession([thinking(214), thinking(), thinking(36)]);
  await s.session.start();
  for (const [i, text] of ["Eins?", "Zwei?", "Drei?"].entries()) {
    s.stt.turn(text);
    await waitFor(() => s.llmCalls.length === i + 1);
    await settle();
  }
  const usage = s.session.getUsage()!;
  assert.equal(usage.llmReasoningTokens, 250);
  assert.equal(usage.llmCompletionTokens, 750, "Denk-Token sind darin schon enthalten");
  s.session.close();

  const quiet = makeSession([thinking()]);
  await quiet.session.start();
  quiet.stt.turn("Hallo?");
  await waitFor(() => quiet.llmCalls.length === 1);
  await settle();
  assert.equal("llmReasoningTokens" in quiet.session.getUsage()!, false);
  quiet.session.close();
});

// ── Ausgehend: die Gegenseite spricht zuerst (0.20.0) ────────────────────────

test("firstSpeaker callee: start() schweigt und wartet auf die Gegenseite", async () => {
  const s = makeSession([], "Guten Tag, hier ist die Praxis Muster.", { firstSpeaker: "callee" });
  await s.session.start();
  assert.deepEqual(s.tts.texts, [], "noch keine Begrüßung");
  const wait = s.timers.filter((t) => !t.cancelled);
  assert.equal(wait.length, 1);
  assert.equal(wait[0]?.ms, CALLEE_FIRST_WAIT_MS);
  s.session.close();
});

test("firstSpeaker callee: erstes Turn-Ende → Begrüßung statt LLM-Turn, Gesagtes in der Historie", async () => {
  const s = makeSession(
    [
      async (_req, onDelta) => {
        onDelta("Es geht um Ihren Termin.");
        return { content: "Es geht um Ihren Termin.", toolCalls: [] };
      },
    ],
    "Guten Tag, hier ist die Praxis Muster.",
    { firstSpeaker: "callee" },
  );
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Müller?");
  await settle();
  assert.equal(s.llmCalls.length, 0, "kein LLM-Turn für die Meldung");
  assert.deepEqual(s.tts.texts, ["Guten Tag, hier ist die Praxis Muster."]);
  const texts = s.events.filter(([e]) => e === "conversationText").map(([, a]) => a as { role: string; content: string });
  assert.deepEqual(
    texts.map((t) => `${t.role}:${t.content}`),
    ["user:Müller?", "assistant:Guten Tag, hier ist die Praxis Muster."],
  );
  assert.ok(s.timers.every((t) => t.cancelled), "Frist aufgehoben");

  // Der nächste Turn ist ein normaler — mit Meldung und Begrüßung im Verlauf.
  s.stt.turn("Ja, worum geht es?");
  await waitFor(() => s.llmCalls.length === 1);
  const contents = s.llmCalls[0]!.messages.map((m) => m.content);
  assert.ok(contents.includes("Müller?"));
  assert.ok(contents.includes("Guten Tag, hier ist die Praxis Muster."));
  s.session.close();
});

test("firstSpeaker callee: Schweigen → Begrüßung nach der Frist", async () => {
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee" });
  await s.session.start();
  fireTimer(s.timers);
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  fireTimer(s.timers); // ein zweites Auslösen spricht nicht noch einmal
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  s.session.close();
});

test("firstSpeaker callee: Gegenseite spricht ohne Turn-Ende → Begrüßung nach der Obergrenze", async () => {
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee" });
  await s.session.start();
  s.stt.speech();
  const active = s.timers.filter((t) => !t.cancelled);
  assert.equal(active.length, 1);
  assert.equal(active[0]?.ms, CALLEE_FIRST_SPEECH_CAP_MS);
  active[0]!.fn();
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  s.session.close();
});

test("firstSpeakerWaitMs: Schweigt die Gegenseite, begrüßt der Agent nach der Frist des Auftrags (0.21.7)", async () => {
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", firstSpeakerWaitMs: 2000 });
  await s.session.start();
  assert.deepEqual(s.timers.filter((t) => !t.cancelled).map((t) => t.ms), [2000]);
  assert.deepEqual(s.tts.texts, [], "bis dahin still");
  fireTimer(s.timers);
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  s.session.close();
});

test("firstSpeakerWaitMs: Meldet sich die Gegenseite vorher, ändert sich nichts (0.21.7)", async () => {
  const run = async (firstSpeakerWaitMs?: number) => {
    const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", ...(firstSpeakerWaitMs ? { firstSpeakerWaitMs } : {}) });
    await s.session.start();
    s.stt.speech();
    const cap = s.timers.filter((t) => !t.cancelled).map((t) => t.ms);
    s.stt.turn("Müller?");
    await settle();
    const out = { cap, texts: [...s.tts.texts], open: s.timers.filter((t) => !t.cancelled).length };
    s.session.close();
    return out;
  };
  const short = await run(2000);
  assert.deepEqual(short, { cap: [CALLEE_FIRST_SPEECH_CAP_MS], texts: ["Guten Tag."], open: 0 });
  assert.deepEqual(short, await run(), "wie mit der Vorgabe");
});

/** 20 ms mit Sprachpegel, weit über der Schwelle für „auf der Leitung ist etwas zu hören“. */
const LOUD_FRAME = Buffer.alloc(320);
for (let i = 0; i < 160; i++) LOUD_FRAME.writeInt16LE(i % 2 ? 6000 : -6000, i * 2);
/** 20 ms Leitungsrauschen. */
const QUIET_FRAME = Buffer.alloc(320);
for (let i = 0; i < 160; i++) QUIET_FRAME.writeInt16LE(i % 2 ? 60 : -60, i * 2);

// Die Spracherkennung meldet ein „Müller?“ erst gut eine Sekunde nach seinem Beginn. Ohne den
// Blick auf den Pegel spräche der Agent bei verkürzter Frist in die Meldung hinein.
test("firstSpeakerWaitMs: Ist kurz vor dem Ablauf etwas zu hören, wartet der Agent auf die Erkennung (0.21.7)", async () => {
  let clock = 0;
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", firstSpeakerWaitMs: 2000, now: () => clock });
  const active = () => s.timers.filter((t) => !t.cancelled).map((t) => t.ms);
  await s.session.start();
  clock = 1500;
  s.session.sendAudio(LOUD_FRAME); // „Müller?“ — die Erkennung weiß noch nichts davon
  clock = 2000;
  fireTimer(s.timers);
  assert.deepEqual(s.tts.texts, [], "keine Begrüßung in die Meldung hinein");
  assert.deepEqual(active(), [CALLEE_FIRST_WAIT_MS - 2000], "der Rest bis zur Vorgabe");
  s.stt.speech();
  s.stt.turn("Müller?");
  await settle();
  assert.deepEqual(s.tts.texts, ["Guten Tag."], "genau einmal, nach der Meldung");
  s.session.close();
});

test("firstSpeakerWaitMs: War es nur ein Geräusch, begrüßt der Agent spätestens zur Vorgabe (0.21.7)", async () => {
  let clock = 0;
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", firstSpeakerWaitMs: 2000, now: () => clock });
  await s.session.start();
  clock = 1500;
  s.session.sendAudio(LOUD_FRAME);
  clock = 2000;
  fireTimer(s.timers);
  clock = 2900;
  s.session.sendAudio(LOUD_FRAME); // weiteres Geräusch verlängert nicht noch einmal
  clock = 3000;
  fireTimer(s.timers);
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  assert.equal(s.timers.length, 2);
  s.session.close();
});

test("firstSpeakerWaitMs: Stille, leises Rauschen oder ein Klick beim Abheben verlängern nichts (0.21.7)", async () => {
  let clock = 0;
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", firstSpeakerWaitMs: 2000, now: () => clock });
  await s.session.start();
  clock = 300;
  s.session.sendAudio(LOUD_FRAME); // Klick beim Abheben
  clock = 1900;
  s.session.sendAudio(QUIET_FRAME);
  clock = 2000;
  fireTimer(s.timers);
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  s.session.close();
});

test("firstSpeaker callee ohne eigene Frist oder mit längerer: Der Pegel ändert nichts, wie bisher (0.21.7)", async () => {
  for (const wait of [undefined, CALLEE_FIRST_WAIT_MS, 5000]) {
    let clock = 0;
    const s = makeSession([], "Guten Tag.", { firstSpeaker: "callee", ...(wait ? { firstSpeakerWaitMs: wait } : {}), now: () => clock });
    await s.session.start();
    assert.deepEqual(s.timers.map((t) => t.ms), [wait ?? CALLEE_FIRST_WAIT_MS]);
    clock = (wait ?? CALLEE_FIRST_WAIT_MS) - 100;
    s.session.sendAudio(LOUD_FRAME);
    clock += 100;
    fireTimer(s.timers);
    assert.deepEqual(s.tts.texts, ["Guten Tag."], String(wait));
    s.session.close();
  }
});

test("firstSpeaker agent (Vorgabe): Begrüßung sofort, wie bisher", async () => {
  const s = makeSession([], "Guten Tag.", { firstSpeaker: "agent" });
  await s.session.start();
  assert.deepEqual(s.tts.texts, ["Guten Tag."]);
  assert.equal(s.timers.length, 0);
  s.session.close();
});

// ── Ausgehend: die Begrüßung muss ankommen (0.20.1) ──────────────────────────
// Am 23.12.2026 auf Dev gefunden: Die Frist bei `firstSpeaker: "callee"` lief Zehntelsekunden
// vor dem ersten Wort der Gegenseite ab, und ein Assistent am anderen Ende fiel der Begrüßung
// nach „Hey…" ins Wort. Beide Male antwortete danach ein freier LLM-Turn, als hätte die
// Gegenseite angerufen.

const reply = (text: string): LlmHandler => async (_req, onDelta) => {
  onDelta(text);
  return { content: text, toolCalls: [] };
};

const transcriptLines = (events: Array<[string, unknown?]>) =>
  events
    .filter(([e]) => e === "conversationText")
    .map(([, a]) => a as { role: string; content: string; replacesPrevious?: boolean })
    .map((t) => `${t.role}${t.replacesPrevious ? "*" : ""}:${t.content}`);

test("Ausgehend: früh unterbrochene Begrüßung wird nach dem Turn-Ende wiederholt — kein LLM-Turn", async () => {
  let unplayed = 0;
  const s = makeSession([reply("Worum geht es Ihnen?")], FAST_GREETING, {
    outbound: true,
    pendingPlayoutMs: () => unplayed,
  });
  await s.session.start();
  emitMs(s.tts, 1000); // erzeugt, aber erst 400 ms erklungen
  unplayed = 600;
  s.stt.speech();
  unplayed = 0;
  s.stt.turn("Guten Tag, hier ist der Anrufassistent von Herrn Kaminski.");
  await settle();

  assert.equal(s.llmCalls.length, 0, "kein freier LLM-Turn auf die Meldung der Gegenseite");
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING], "die Begrüßung fällt noch einmal ganz");
  const lines = transcriptLines(s.events);
  assert.equal(lines[0], `assistant:${FAST_GREETING}`);
  assert.match(lines[1]!, /^assistant\*:.*…$/u, "der gehörte Anfang bleibt mit Auslassung stehen");
  assert.deepEqual(lines.slice(2), [
    "user:Guten Tag, hier ist der Anrufassistent von Herrn Kaminski.",
    `assistant:${FAST_GREETING}`,
  ]);

  // Danach läuft das Gespräch normal — mit beidem im Verlauf.
  s.stt.turn("Ja, worum geht es?");
  await waitFor(() => s.llmCalls.length === 1);
  assert.equal(assistantHistory(s.llmCalls[0]!).at(-1), FAST_GREETING);
  s.session.close();
});

test("Ausgehend: Frist-Rennen bei callee — Begrüßung ohne einen hörbaren Ton unterbrochen → Wiederholung", async () => {
  const s = makeSession([], FAST_GREETING, { outbound: true, firstSpeaker: "callee", pendingPlayoutMs: () => 0 });
  await s.session.start();
  fireTimer(s.timers); // Frist abgelaufen: Begrüßung geht in die Synthese …
  assert.deepEqual(s.tts.texts, [FAST_GREETING]);
  s.stt.speech(); // … und die Gegenseite meldet sich, bevor ein Ton lief
  s.stt.turn("Kaminski?");
  await settle();
  assert.equal(s.llmCalls.length, 0);
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING]);
  assert.deepEqual(transcriptLines(s.events), [
    `assistant:${FAST_GREETING}`,
    "assistant*:…",
    "user:Kaminski?",
    `assistant:${FAST_GREETING}`,
  ]);
  s.session.close();
});

test("Ausgehend: höchstens eine Wiederholung — wird auch sie unterbrochen, antwortet das Modell", async () => {
  const s = makeSession([reply("Hier ist Fred, ich rufe wegen Ihrer Anfrage an.")], FAST_GREETING, {
    outbound: true,
    pendingPlayoutMs: () => 0,
  });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo?");
  await settle();
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING]);

  s.stt.speech(); // auch die Wiederholung kommt nicht an
  s.stt.turn("Wer ist denn da?");
  await waitFor(() => s.llmCalls.length === 1);
  await settle();
  assert.equal(s.tts.texts.filter((t) => t === FAST_GREETING).length, 2, "keine dritte Begrüßung");
  s.session.close();
});

test("Ausgehend: fast ganz gehörte Begrüßung wird nicht wiederholt", async () => {
  let unplayed = 0;
  const s = makeSession([reply("Schön, dass ich Sie erreiche.")], FAST_GREETING, {
    outbound: true,
    pendingPlayoutMs: () => unplayed,
  });
  await s.session.start();
  emitMs(s.tts, FAST_GREETING_MS);
  s.tts.emitFlushed(); // ganz erzeugt — die Sprechrate dieser Stimme ist gemessen
  unplayed = 400; // die letzten 0,4 s („…helfen?") liefen noch, als die Antwort kam
  s.stt.speech();
  unplayed = 0;
  s.stt.turn("Ja, hallo?");
  await waitFor(() => s.llmCalls.length === 1);
  assert.equal(s.tts.texts.filter((t) => t === FAST_GREETING).length, 1);
  s.session.close();
});

test("Eingehend: unterbrochene Begrüßung bleibt unterbrochen — wie bisher", async () => {
  const s = makeSession([reply("Gern, worum geht es?")], FAST_GREETING, { pendingPlayoutMs: () => 0 });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, ich habe eine Frage.");
  await waitFor(() => s.llmCalls.length === 1);
  assert.equal(s.tts.texts.filter((t) => t === FAST_GREETING).length, 1);
  s.session.close();
});

test("Ausgehend: vor der Wiederholung wird nicht spekuliert", () =>
  withEagerEot(async () => {
    const s = makeSession([], FAST_GREETING, { outbound: true, pendingPlayoutMs: () => 0 });
    await s.session.start();
    s.stt.speech();
    s.stt.eager("Guten Tag, hier ist");
    await settle();
    assert.equal(s.llmCalls.length, 0, "keine Spekulation auf das Turn-Ende vor der Wiederholung");
    s.stt.turn("Guten Tag, hier ist Mona.");
    await settle();
    assert.equal(s.llmCalls.length, 0);
    assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING]);
    s.session.close();
  }));

test("Ausgehend: eine eingespielte Ansage hebt die ausstehende Wiederholung auf", async () => {
  const s = makeSession([reply("Ich rufe wegen Ihres Termins an.")], FAST_GREETING, {
    outbound: true,
    pendingPlayoutMs: () => 0,
  });
  await s.session.start();
  s.stt.speech();
  s.session.injectMessage("Sind Sie noch da?");
  s.stt.turn("Ja, wer ist da?");
  await waitFor(() => s.llmCalls.length === 1);
  assert.equal(s.tts.texts.filter((t) => t === FAST_GREETING).length, 1);
  s.session.close();
});

// ── Kollisionsbremse (0.20.3) ────────────────────────────────────────────────
// Am 23.12.2026 auf Dev: Ein KI-Assistent nahm einen ausgehenden Anruf an. Beide brachen ab,
// sobald der andere sprach, und setzten gleich wieder an. Der Assistent 0,6 bis 0,9 s nach seinem
// Satzende, der Agent nach 0,13 bis 0,5 s. Sieben Kollisionen in vierzehn Sekunden, bis die
// Begrüßung durchkam.

const MONA = "Guten Tag, hier spricht Mona. Was kann ich für Sie tun?";
const pauseMs = (random: number) =>
  Math.round(COLLISION_PAUSE_MIN_MS + random * (COLLISION_PAUSE_MAX_MS - COLLISION_PAUSE_MIN_MS));

test("Kollisionsbremse: der Dev-Anruf nachgestellt — nach zwei Kollisionen hat die Gegenseite Vortritt", async () => {
  let unplayed = 0;
  const s = makeSession([reply(FAST_GREETING)], FAST_GREETING, {
    outbound: true,
    pendingPlayoutMs: () => unplayed,
    random: () => 0.5,
  });
  await s.session.start();
  // Kollision 1: Die Gegenseite meldet sich mit dem Abheben, von der Begrüßung erklang nichts.
  emitMs(s.tts, 300);
  unplayed = 300;
  s.stt.speech();
  unplayed = 0;
  s.stt.turn("Guten Tag, hier spricht Mona.");
  await settle();
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING], "die Wiederholung aus 0.20.1 läuft ungebremst");

  // Kollision 2: Auch die Wiederholung wird nach „Hey du…“ überfahren.
  emitMs(s.tts, 600);
  unplayed = 240;
  s.stt.speech();
  unplayed = 0;
  s.stt.turn("Guten Tag.");
  await settle();
  assert.equal(s.llmCalls.length, 0, "keine sofortige Antwort");
  const pause = s.timers.at(-1)!;
  assert.equal(pause.ms, pauseMs(0.5));
  assert.ok(pause.ms >= COLLISION_PAUSE_MIN_MS && pause.ms <= COLLISION_PAUSE_MAX_MS);
  assert.equal(transcriptLines(s.events).at(-1), "user:Guten Tag.", "das Gesagte steht sofort im Transkript");

  // Die Gegenseite setzt in der Pause neu an: Sie hat den Vortritt und redet aus.
  s.stt.speech();
  assert.equal(pause.cancelled, true);
  s.stt.turn(MONA);
  await settle();
  assert.equal(s.llmCalls.length, 0);
  fireTimer(s.timers);
  await waitFor(() => s.llmCalls.length === 1);
  const users = s.llmCalls[0]!.messages.filter((m) => m.role === "user").map((m) => m.content);
  assert.deepEqual(users.slice(-2), ["Guten Tag.", MONA], "beides steht im Verlauf, beantwortet wird einmal");
  await waitFor(() => s.tts.texts.slice(2).join(" ") === FAST_GREETING); // in Sätzen gesprochen
  s.session.close();
});

/** Session nach zwei Kollisionen: Begrüßung und erste Antwort, je nach 200–300 ms überfahren. */
async function brakedSession(script: LlmHandler[], random = 0) {
  let unplayed = 0;
  const s = makeSession([reply("Hey du, ich bin Fred."), ...script], "Hallo, hier ist Fred.", {
    pendingPlayoutMs: () => unplayed,
    random: () => random,
  });
  await s.session.start();
  emitMs(s.tts, 400);
  unplayed = 200;
  s.stt.speech(); // Kollision 1 (eingehend: keine Wiederholung der Begrüßung)
  unplayed = 0;
  s.stt.turn("Guten Tag.");
  await waitFor(() => s.tts.texts.length === 2); // eine Kollision bremst nicht: sofort geantwortet
  await settle();
  assert.equal(s.timers.length, 0);
  emitMs(s.tts, 400);
  unplayed = 100;
  s.stt.speech(); // Kollision 2
  unplayed = 0;
  return { s, setUnplayed: (ms: number) => (unplayed = ms) };
}

test("Kollisionsbremse: gilt in beiden Richtungen, die Pause liegt vor dem Modellaufruf", async () => {
  const { s } = await brakedSession([reply("Ich bin Fred, der Weiterleitungs-Assistent.")]);
  s.stt.turn("Hallo?");
  await settle();
  assert.equal(s.llmCalls.length, 1, "nur die erste Antwort");
  assert.equal(s.timers.at(-1)!.ms, COLLISION_PAUSE_MIN_MS);
  fireTimer(s.timers);
  await waitFor(() => s.llmCalls.length === 2);
  s.session.close();
});

test("Kollisionsbremse: ein ganz gehörter Beitrag löst sie — danach antwortet der Agent wieder sofort", async () => {
  const { s } = await brakedSession([reply("Ich bin Fred."), reply("Gern.")]);
  s.stt.turn("Hallo?");
  fireTimer(s.timers);
  await waitFor(() => s.tts.texts.length === 3);
  await settle();
  emitMs(s.tts, 1000);
  s.tts.emitFlushed(); // ganz erzeugt und ganz erklungen
  s.stt.speech();
  const timersBefore = s.timers.length;
  s.stt.turn("Ah, verstehe.");
  await waitFor(() => s.llmCalls.length === 3);
  assert.equal(s.timers.length, timersBefore, "keine Pause mehr");
  s.session.close();
});

test("Kollisionsbremse: wer nach einer Sekunde unterbricht, hat etwas gehört — das löst sie auch", async () => {
  const { s, setUnplayed } = await brakedSession([
    reply("Ich bin Fred und rufe wegen Ihrer Anfrage an, die heute eingegangen ist."),
    reply("Gern."),
  ]);
  s.stt.turn("Hallo?");
  fireTimer(s.timers);
  await waitFor(() => s.tts.texts.length === 3);
  await settle();
  emitMs(s.tts, 1400);
  setUnplayed(200); // 1,2 s erklungen, der Satz ist noch nicht durch
  s.stt.speech();
  setUnplayed(0);
  const timersBefore = s.timers.length;
  s.stt.turn("Moment, welche Anfrage?");
  await waitFor(() => s.llmCalls.length === 3);
  assert.equal(s.timers.length, timersBefore);
  s.session.close();
});

test("Kollisionsbremse: solange sie greift, wird nicht spekuliert", () =>
  withEagerEot(async () => {
    const { s } = await brakedSession([reply("Ich bin Fred.")]);
    s.stt.eager("Hallo, wer");
    await settle();
    assert.equal(s.llmCalls.length, 1, "keine Spekulation auf das vorläufige Turn-Ende");
    s.stt.turn("Hallo, wer ist da?");
    await settle();
    assert.equal(s.llmCalls.length, 1, "auch das bestätigte Turn-Ende wartet die Pause ab");
    fireTimer(s.timers);
    await waitFor(() => s.llmCalls.length === 2);
    s.session.close();
  }));

test("Kollisionsbremse: endet der Turn nach einer unterbrochenen Pause ohne Text, wird die Antwort nachgeholt", async () => {
  const { s } = await brakedSession([reply("Ich bin Fred.")]);
  s.stt.turn("Hallo?");
  await settle();
  const first = s.timers.at(-1)!;
  s.stt.speech(); // Rauschen in der Pause
  s.stt.turn("");
  await settle();
  assert.equal(first.cancelled, true);
  assert.notEqual(s.timers.at(-1), first, "neue Pause");
  fireTimer(s.timers, s.timers.indexOf(first)); // die alte Pause ist verfallen
  await settle();
  assert.equal(s.llmCalls.length, 1, "der aufgehobene Timer antwortet nicht");
  fireTimer(s.timers);
  await waitFor(() => s.llmCalls.length === 2);
  s.session.close();
});

test("Kollisionsbremse: eine eingespielte Ansage ersetzt die zurückgehaltene Antwort", async () => {
  const { s } = await brakedSession([]);
  s.stt.turn("Hallo?");
  await settle();
  const pause = s.timers.at(-1)!;
  s.session.injectMessage("Sind Sie noch da?");
  assert.equal(pause.cancelled, true);
  fireTimer(s.timers, s.timers.indexOf(pause));
  await settle();
  assert.equal(s.llmCalls.length, 1);
  assert.equal(s.tts.texts.at(-1), "Sind Sie noch da?");
  s.session.close();
});

test("Kollisionsbremse: ein Abbruch, bevor ein Ton lief, zählt nicht", async () => {
  const s = makeSession([reply("Gern."), reply("Natürlich.")], "Hallo!", { pendingPlayoutMs: () => 0 });
  await s.session.start();
  s.stt.speech(); // Begrüßung ohne Audio abgebrochen
  s.stt.turn("Ich hätte eine Frage.");
  await waitFor(() => s.llmCalls.length === 1);
  s.stt.speech(); // Antwort ohne Audio abgebrochen
  s.stt.turn("Zu meiner Rechnung.");
  await waitFor(() => s.llmCalls.length === 2);
  assert.equal(s.timers.length, 0, "keine Pause");
  s.session.close();
});

// Im Betrieb startet fast jede Antwort auf das vorläufige Turn-Ende (Eager-EOT) und setzt die
// Sprechuhr schon dort zurück. Nachgestellt nach dem gezielten Dev-Test vom 23.12.2026.
test("Kollisionsbremse: zählt auch spekulativ vorbereitete Antworten", () =>
  withEagerEot(async () => {
    let unplayed = 0;
    const s = makeSession(
      [reply("Ja, hallo."), reply("Hallo! Ja, ich bin Fred."), reply("Ich bin Fred.")],
      "Hallo!",
      { pendingPlayoutMs: () => unplayed, random: () => 0 },
    );
    await s.session.start();
    s.stt.speech();
    s.stt.eager("Hallo, also das ist noch neu");
    await waitFor(() => s.llmCalls.length === 1);
    s.stt.turn("Hallo, also das ist noch neu.");
    await waitFor(() => s.tts.texts.length === 2);
    emitMs(s.tts, 300);
    unplayed = 100;
    s.stt.speech(); // Kollision 1: 200 ms erklungen
    unplayed = 0;
    s.stt.eager("Hallo");
    await waitFor(() => s.llmCalls.length === 2);
    s.stt.turn("Hallo?");
    await waitFor(() => s.tts.texts.length === 3);
    emitMs(s.tts, 900);
    s.stt.speech(); // Kollision 2: 900 ms erklungen
    s.stt.eager("Wer ist denn da");
    await settle();
    assert.equal(s.llmCalls.length, 2, "keine Spekulation mehr");
    s.stt.turn("Wer ist denn da?");
    await settle();
    assert.equal(s.llmCalls.length, 2, "die Antwort wartet die Pause ab");
    assert.equal(s.timers.at(-1)!.ms, COLLISION_PAUSE_MIN_MS);
    s.session.close();
  }));

// ── Mailbox (0.21.2) ─────────────────────────────────────────────────────────────────

const VM_MESSAGE = "Hier ist die Praxis Muster wegen Ihres Termins, bitte rufen Sie zurück.";

/** Sitzung mit Mailbox-Plan und Handuhr; `fire()` löst den jüngsten offenen Zeitgeber aus. */
function vmSession(
  message: string | null = VM_MESSAGE,
  extra: { greeting?: string; script?: LlmHandler[]; pendingPlayoutMs?: () => number; firstSpeakerWaitMs?: number } = {},
) {
  let clock = 0;
  const s = makeSession(extra.script ?? [], extra.greeting ?? "Guten Tag, hier ist die Praxis Muster.", {
    outbound: true,
    firstSpeaker: "callee",
    voicemail: { message },
    now: () => clock,
    ...(extra.pendingPlayoutMs ? { pendingPlayoutMs: extra.pendingPlayoutMs } : {}),
    ...(extra.firstSpeakerWaitMs ? { firstSpeakerWaitMs: extra.firstSpeakerWaitMs } : {}),
  });
  const active = () => s.timers.filter((t) => !t.cancelled);
  return {
    ...s,
    advance: (ms: number) => {
      clock += ms;
    },
    /** Jüngster offener Zeitgeber (nach Ablauf ist er erledigt). */
    fire: () => {
      const t = active().at(-1);
      assert.ok(t, "kein offener Zeitgeber");
      t.cancelled = true;
      t.fn();
    },
    activeMs: () => active().map((t) => t.ms),
    vmEvents: () => s.events.filter(([e]) => e === "voicemail").map(([, a]) => a),
    said: () =>
      s.events
        .filter(([e]) => e === "conversationText")
        .map(([, a]) => a as { role: string; content: string })
        .map((t) => `${t.role}:${t.content}`),
  };
}

/** Wartet im Prüftakt, bis die Stille reicht: je Takt die Uhr vorstellen und auslösen. */
function tickUntilDelivered(s: ReturnType<typeof vmSession>, maxTicks = 200): number {
  let ticks = 0;
  while (!s.vmEvents().some((e) => e === "message" || e === "hangup") && ticks < maxTicks) {
    s.advance(VOICEMAIL_TICK_MS);
    s.fire();
    ticks++;
  }
  return ticks * VOICEMAIL_TICK_MS;
}

test("Mailbox, Ansage am Stück: nur die Nachricht, keine Begrüßung, danach auflegen", async () => {
  const s = vmSession();
  await s.session.start();
  assert.deepEqual(s.activeMs(), [CALLEE_FIRST_WAIT_MS], "erst zuhören");
  s.stt.speech();
  assert.deepEqual(s.activeMs(), [VOICEMAIL_SPEECH_CAP_MS], "Ansagen dürfen länger sein als eine Meldung");
  s.stt.update("Hallo, Sie sind verbunden mit der Mailbox von", 0.2);
  s.advance(4_000);
  s.stt.turn("Hallo, Sie sind verbunden mit der Mailbox von 0171 1234567. Bitte hinterlassen Sie eine Nachricht nach dem Signalton.");
  assert.deepEqual(s.vmEvents(), ["detected"]);
  assert.deepEqual(s.tts.texts, [], "nichts in die Ansage hinein");
  const waited = tickUntilDelivered(s);
  assert.ok(waited >= VOICEMAIL_QUIET_AFTER_CUE_MS && waited < VOICEMAIL_QUIET_MS, `nach der Aufforderung kurz warten (${waited} ms)`);
  assert.deepEqual(s.vmEvents(), ["detected", "message"]);
  assert.deepEqual(s.tts.texts, [VM_MESSAGE], "nur die Nachricht ist auf dem Band");
  assert.equal(s.llmCalls.length, 0);
  assert.deepEqual(s.said(), [
    "user:Hallo, Sie sind verbunden mit der Mailbox von 0171 1234567. Bitte hinterlassen Sie eine Nachricht nach dem Signalton.",
    `assistant:${VM_MESSAGE}`,
  ]);
  s.session.close();
});

test("Mailbox, Ansage mit Pause: Der erste Satz ohne Hinweis wartet auf die Fortsetzung", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, hier ist Jonas.");
  assert.deepEqual(s.activeMs(), [VOICEMAIL_CONTINUE_MS], "kurz abwarten, ob es weitergeht");
  assert.deepEqual(s.vmEvents(), []);
  s.stt.speech(); // die Ansage geht weiter, bevor die Frist abläuft
  assert.deepEqual(s.activeMs(), [VOICEMAIL_SPEECH_CAP_MS]);
  s.stt.turn("Ich bin gerade nicht erreichbar.");
  s.stt.speech();
  s.stt.turn("Bitte hinterlassen Sie eine Nachricht nach dem Piep.");
  assert.deepEqual(s.vmEvents(), ["detected"]);
  tickUntilDelivered(s);
  assert.deepEqual(s.tts.texts, [VM_MESSAGE], "keine Begrüßung zwischen den Sätzen der Ansage");
  s.session.close();
});

test("Mailbox: Pause nach erkannter Ansage ohne Aufforderung — erst nach längerer Stille", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Sie sind verbunden mit der Mobilbox von Jonas.");
  assert.deepEqual(s.vmEvents(), ["detected"]);
  // 1,6 s Pause, dann spricht die Ansage weiter: noch keine Nachricht.
  for (let i = 0; i < 8; i++) {
    s.advance(VOICEMAIL_TICK_MS);
    s.fire();
  }
  assert.deepEqual(s.tts.texts, []);
  s.stt.speech();
  s.stt.turn("Bitte sprechen Sie nach dem Signalton.");
  const waited = tickUntilDelivered(s);
  assert.ok(waited >= VOICEMAIL_QUIET_AFTER_CUE_MS, String(waited));
  assert.deepEqual(s.tts.texts, [VM_MESSAGE]);
  s.session.close();
});

test("Mailbox: Der Ton nach der Ansage verlängert das Warten — die Nachricht beginnt danach", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Bitte hinterlassen Sie eine Nachricht nach dem Signalton.");
  const loud = Buffer.alloc(320);
  for (let i = 0; i < 160; i++) loud.writeInt16LE(i % 2 ? 6000 : -6000, i * 2);
  // 1 s lang kommt der Ton, Takt für Takt.
  for (let i = 0; i < 5; i++) {
    s.advance(VOICEMAIL_TICK_MS);
    s.session.sendAudio(loud);
    s.fire();
  }
  assert.deepEqual(s.tts.texts, [], "während des Tons noch nichts");
  const after = tickUntilDelivered(s);
  assert.ok(after >= VOICEMAIL_QUIET_AFTER_CUE_MS, `Stille zählt ab dem Ende des Tons (${after} ms)`);
  assert.deepEqual(s.tts.texts, [VM_MESSAGE]);
  s.session.close();
});

test("Mailbox: Während der Nachricht kein Barge-in", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Bitte sprechen Sie nach dem Signalton.");
  tickUntilDelivered(s);
  const clears = s.tts.clears;
  s.stt.speech();
  s.stt.turn("Piep.");
  assert.equal(s.tts.clears, clears, "die Nachricht läuft weiter");
  assert.equal(s.events.filter(([e]) => e === "userStartedSpeaking").length, 1, "nur der Turn der Ansage");
  assert.equal(s.llmCalls.length, 0);
  s.session.close();
});

test("Mailbox mit message null: auflegen ohne ein Wort", async () => {
  const s = vmSession(null);
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Der Teilnehmer ist zurzeit nicht erreichbar. Sprechen Sie nach dem Ton.");
  tickUntilDelivered(s);
  assert.deepEqual(s.vmEvents(), ["detected", "hangup"]);
  assert.deepEqual(s.tts.texts, []);
  s.session.close();
});

test("Mensch meldet sich: kurz abwarten, dann die Begrüßung wie bisher", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Müller?");
  assert.deepEqual(s.tts.texts, []);
  s.fire(); // die Fortsetzungsfrist läuft ab
  assert.deepEqual(s.tts.texts, ["Guten Tag, hier ist die Praxis Muster."]);
  assert.deepEqual(s.vmEvents(), []);
  assert.deepEqual(s.said(), ["user:Müller?", "assistant:Guten Tag, hier ist die Praxis Muster."]);
  s.session.close();
});

test("Mensch: Ein Assistent, der „nicht erreichbar“ sagt und fragt, bekommt die Begrüßung", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, hier ist die Assistentin von Jonas. Er ist gerade nicht erreichbar. Wie kann ich helfen?");
  s.fire();
  assert.deepEqual(s.tts.texts, ["Guten Tag, hier ist die Praxis Muster."]);
  assert.deepEqual(s.vmEvents(), []);
  s.session.close();
});

test("Schweigen nach dem Abheben: Begrüßung nach der Frist, keine Mailbox", async () => {
  const s = vmSession();
  await s.session.start();
  s.fire();
  assert.deepEqual(s.tts.texts, ["Guten Tag, hier ist die Praxis Muster."]);
  assert.deepEqual(s.vmEvents(), []);
  s.session.close();
});

test("Mailbox mit firstSpeakerWaitMs: Die Frist gilt auch hier, alles danach bleibt gleich (0.21.7)", async () => {
  const quiet = vmSession(VM_MESSAGE, { firstSpeakerWaitMs: 2000 });
  await quiet.session.start();
  assert.deepEqual(quiet.activeMs(), [2000]);
  quiet.fire();
  assert.deepEqual(quiet.tts.texts, ["Guten Tag, hier ist die Praxis Muster."], "Schweigen: Begrüßung nach der kürzeren Frist");
  quiet.session.close();

  // Die Ansage hat gerade begonnen, die Erkennung meldet sie erst nach dem Ablauf.
  const late = vmSession(VM_MESSAGE, { firstSpeakerWaitMs: 2000 });
  await late.session.start();
  late.advance(1900);
  late.session.sendAudio(LOUD_FRAME);
  late.advance(100);
  late.fire();
  assert.deepEqual(late.tts.texts, [], "nichts in die Ansage hinein");
  late.stt.speech();
  late.stt.turn("Sie sind verbunden mit der Mailbox von Jonas. Bitte sprechen Sie nach dem Signalton.");
  tickUntilDelivered(late);
  assert.deepEqual(late.tts.texts, [VM_MESSAGE]);
  late.session.close();

  const s = vmSession(VM_MESSAGE, { firstSpeakerWaitMs: 2000 });
  await s.session.start();
  s.stt.speech(); // die Ansage beginnt vor der Frist
  assert.deepEqual(s.activeMs(), [VOICEMAIL_SPEECH_CAP_MS]);
  s.stt.turn("Sie sind verbunden mit der Mailbox von Jonas. Bitte sprechen Sie nach dem Signalton.");
  assert.deepEqual(s.vmEvents(), ["detected"]);
  tickUntilDelivered(s);
  assert.deepEqual(s.tts.texts, [VM_MESSAGE]);
  s.session.close();
});

test("Mailbox ohne Turn-Ende: An der Grenze entscheidet der Zwischenstand", async () => {
  const s = vmSession();
  await s.session.start();
  s.stt.speech();
  s.stt.update("Willkommen bei der Mailbox von", 0.1);
  s.fire(); // VOICEMAIL_SPEECH_CAP_MS
  assert.deepEqual(s.vmEvents(), ["detected"]);
  assert.deepEqual(s.tts.texts, []);
  s.session.close();
});

// Späte Erkennung: Die Ansage macht nach dem ersten Satz eine lange Pause, der Agent hält sie
// für einen Menschen und begrüßt — dann läuft die Ansage über die Begrüßung weiter. So stand es
// im Bericht aus der Anbindung: Der Agent wiederholte die Begrüßung, und auf dem Band endete die
// Nachricht mit einer Frage.

test("Mailbox, Ansage mit langer Pause: Sie spricht in die Begrüßung — keine Wiederholung, nur die Nachricht", async () => {
  let unplayed = 0;
  const s = vmSession(VM_MESSAGE, { greeting: FAST_GREETING, pendingPlayoutMs: () => unplayed });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, hier ist Jonas.");
  s.fire(); // Fortsetzungsfrist abgelaufen: sieht nach einem Menschen aus
  assert.deepEqual(s.tts.texts, [FAST_GREETING]);
  emitMs(s.tts, 1000); // erzeugt, aber erst 400 ms erklungen
  unplayed = 600;
  s.stt.speech(); // die Ansage läuft weiter, über die Begrüßung
  unplayed = 0;
  s.stt.turn("Ich bin gerade nicht erreichbar. Bitte hinterlassen Sie eine Nachricht nach dem Piep.");
  await settle();
  assert.deepEqual(s.vmEvents(), ["detected"]);
  assert.deepEqual(s.tts.texts, [FAST_GREETING], "keine Wiederholung in die Ansage hinein");
  tickUntilDelivered(s);
  assert.deepEqual(s.tts.texts, [FAST_GREETING, VM_MESSAGE], "nach dem Ton nur die Nachricht");
  assert.equal(s.llmCalls.length, 0);
  s.session.close();
});

test("Mailbox: Ansage spricht in den Schluss der Begrüßung — auch dann die Nachricht und kein LLM", async () => {
  let unplayed = 0;
  const s = vmSession(VM_MESSAGE, { greeting: FAST_GREETING, pendingPlayoutMs: () => unplayed });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, hier ist Jonas.");
  s.fire();
  emitMs(s.tts, FAST_GREETING_MS);
  s.tts.emitFlushed();
  unplayed = 400; // knapp 90 % erklungen: keine Wiederholung vorgemerkt
  s.stt.speech();
  unplayed = 0;
  s.stt.eager("Bitte hinterlassen Sie eine Nachricht");
  s.stt.turn("Bitte hinterlassen Sie eine Nachricht.");
  await settle();
  assert.deepEqual(s.vmEvents(), ["detected"]);
  assert.equal(s.llmCalls.length, 0, "keine Antwort und keine Spekulation auf die Ansage");
  tickUntilDelivered(s);
  assert.deepEqual(s.tts.texts, [FAST_GREETING, VM_MESSAGE]);
  s.session.close();
});

// Mit der echten Spracherkennung gemessen (28.12.2026): Pausen von etwa einer Sekunde zwischen den
// Sätzen machen aus einer privaten Ansage drei Turns. Der zweite verrät noch nichts, und danach
// war der Verdacht bis 0.21.6 weg — das Modell antwortete auf „Bitte hinterlassen Sie …“.
test("Mailbox, Ansage mit zwei Pausen: Auch ein zweiter Satz ohne Hinweis beendet den Verdacht nicht (0.21.7)", async () => {
  let unplayed = 0;
  const s = vmSession(VM_MESSAGE, { greeting: FAST_GREETING, pendingPlayoutMs: () => unplayed });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Hallo, hier ist Jonas.");
  s.fire(); // sieht nach einem Menschen aus: Begrüßung
  emitMs(s.tts, 1000);
  unplayed = 600;
  s.stt.speech();
  unplayed = 0;
  s.stt.turn("Ich bin gerade nicht erreichbar.");
  await settle();
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING], "die Begrüßung kommt noch einmal");
  assert.deepEqual(s.vmEvents(), []);
  emitMs(s.tts, 1000);
  unplayed = 600;
  s.stt.speech(); // auch über die Wiederholung spricht die Ansage weiter
  unplayed = 0;
  s.stt.turn("Bitte hinterlassen Sie eine Nachricht nach dem Piep.");
  await settle();
  assert.deepEqual(s.vmEvents(), ["detected"]);
  tickUntilDelivered(s);
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING, VM_MESSAGE], "nach dem Ton nur die Nachricht");
  assert.equal(s.llmCalls.length, 0);
  s.session.close();
});

test("Mensch hört die wiederholte Begrüßung zu Ende: Danach ist kein Verdacht mehr übrig (0.21.7)", async () => {
  const s = vmSession(VM_MESSAGE, { greeting: FAST_GREETING, pendingPlayoutMs: () => 0, script: [reply("Nein, es geht um Ihren Termin.")] });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Müller?");
  s.fire();
  s.stt.speech(); // „Hallo?“ in die Begrüßung, ehe ein Ton lief
  s.stt.turn("Hallo? Wer ist da?");
  await settle();
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING]);
  emitMs(s.tts, FAST_GREETING_MS);
  s.tts.emitFlushed();
  s.stt.speech();
  s.stt.turn("Ach, Sie wollten mir eine Nachricht auf der Mailbox hinterlassen?");
  await waitFor(() => s.llmCalls.length === 1);
  assert.deepEqual(s.vmEvents(), [], "eine Antwort auf die Begrüßung prüft niemand mehr");
  s.session.close();
});

test("Mensch antwortet nach der Begrüßung: kein später Verdacht, auch nicht bei „Nachricht hinterlassen“", async () => {
  const s = vmSession(VM_MESSAGE, {
    greeting: FAST_GREETING,
    pendingPlayoutMs: () => 0,
    script: [reply("Nein, ich wollte Sie kurz sprechen.")],
  });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Müller?");
  s.fire();
  emitMs(s.tts, FAST_GREETING_MS);
  s.tts.emitFlushed();
  s.stt.speech(); // erst, als die Begrüßung verklungen ist
  s.stt.turn("Ach, Sie wollten mir eine Nachricht hinterlassen?");
  await waitFor(() => s.llmCalls.length === 1);
  assert.deepEqual(s.vmEvents(), []);
  s.session.close();
});

test("Mensch fällt der Begrüßung ins Wort: Wiederholung wie bisher, keine Mailbox", async () => {
  const s = vmSession(VM_MESSAGE, { greeting: FAST_GREETING, pendingPlayoutMs: () => 0 });
  await s.session.start();
  s.stt.speech();
  s.stt.turn("Müller?");
  s.fire();
  s.stt.speech(); // „Hallo?“ in die Begrüßung, ehe ein Ton lief
  s.stt.turn("Hallo? Wer ist da?");
  await settle();
  assert.deepEqual(s.vmEvents(), []);
  assert.deepEqual(s.tts.texts, [FAST_GREETING, FAST_GREETING], "die Begrüßung fällt noch einmal ganz");
  assert.equal(s.llmCalls.length, 0);
  s.session.close();
});

// ── Werkzeug-Wartezeit (0.21.3) ──────────────────────────────────────────────
// Spricht der Anrufer, während ein Werkzeug läuft, geht keine Anfrage hinaus, bis jedes
// Ergebnis direkt hinter seinem Aufruf steht. Claude-Modelle lehnen sonst jede Anfrage ab,
// in der zwischen Aufruf und Ergebnis etwas anderes steht, und damit das restliche Gespräch.

/** Rollen der letzten n Nachrichten einer Anfrage; ein Aufruf erscheint als "assistant+calls". */
function tailRoles(req: ChatStreamRequest | undefined, n: number): string[] {
  return (req?.messages ?? [])
    .slice(-n)
    .map((m) => (m.role === "assistant" && m.tool_calls?.length ? "assistant+calls" : m.role));
}

/** Erste Runde: Ankündigung und Aufruf(e). Danach eine Antwort. */
function toolScript(calls: Array<ReturnType<typeof toolCall>>, announce = "Einen Moment, ich schaue nach. "): LlmHandler[] {
  return [
    async (_req, onDelta) => {
      if (announce) onDelta(announce);
      return { content: announce, toolCalls: calls };
    },
    async (_req, onDelta) => {
      onDelta("Der Termin ist eingetragen.");
      return { content: "Der Termin ist eingetragen.", toolCalls: [] };
    },
  ];
}

async function startToolRound(s: ReturnType<typeof makeSession>, transcript = "Bitte tragen Sie mich für Dienstag ein."): Promise<void> {
  await s.session.start();
  s.stt.turn(transcript);
  await waitFor(() => s.events.some(([e]) => e === "functionCallRequest"));
  await settle();
}

test("Werkzeug-Wartezeit: Einwurf lässt die Ansage verstummen, bis zum Ergebnis geht keine Anfrage hinaus, auch keine spekulative", () =>
  withEagerEot(async () => {
    const s = makeSession(toolScript([toolCall("t1", "termin_eintragen", '{"tag":"Dienstag"}')]));
    await startToolRound(s);
    const clears = s.tts.clears;

    s.stt.speech();
    await settle();
    assert.equal(s.tts.clears, clears + 1, "die Ansage verstummt wie bei jedem Einwurf");
    s.stt.eager("Ja, gern.");
    s.stt.turn("Ja, gern.");
    await settle(6);
    assert.equal(s.llmCalls.length, 1, "keine Anfrage, solange das Ergebnis fehlt, auch keine spekulative");
    assert.ok(
      s.events.some(([e, v]) => e === "conversationText" && (v as { content: string }).content === "Ja, gern."),
      "die Worte des Anrufers stehen sofort im Transkript",
    );

    s.session.sendFunctionResponse("t1", "termin_eintragen", { status: "eingetragen" });
    await waitFor(() => s.llmCalls.length === 2);
    await settle();
    assert.deepEqual(tailRoles(s.llmCalls[1], 3), ["assistant+calls", "tool", "user"]);
    const [, result, said] = s.llmCalls[1]!.messages.slice(-3);
    assert.equal(result?.tool_call_id, "t1", "das Ergebnis steht direkt hinter seinem Aufruf");
    assert.equal(said?.content, "Ja, gern.", "danach die Worte des Anrufers");
    assert.ok(s.tts.texts.includes("Der Termin ist eingetragen."), "der Agent antwortet auf beides in einem Turn");
    await settle(4);
    assert.equal(s.llmCalls.length, 2, "genau eine Anfrage nach dem Ergebnis");
    s.session.close();
  }));

test("Werkzeug-Wartezeit: zwei Aufrufe, einer beantwortet — die Anfrage wartet auf das zweite Ergebnis", async () => {
  const s = makeSession(toolScript([toolCall("t1", "kunde_suchen", "{}"), toolCall("t2", "termin_suchen", "{}")]));
  await startToolRound(s, "Wann ist mein nächster Termin?");
  s.session.sendFunctionResponse("t1", "kunde_suchen", { kunde: 4711 });
  await settle();

  s.stt.speech();
  s.stt.turn("Hallo?");
  await settle(6);
  assert.equal(s.llmCalls.length, 1, "ein Ergebnis fehlt noch");

  s.session.sendFunctionResponse("t2", "termin_suchen", { termin: "Dienstag" });
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(tailRoles(s.llmCalls[1], 4), ["assistant+calls", "tool", "tool", "user"]);
  assert.deepEqual(
    s.llmCalls[1]!.messages.slice(-3, -1).map((m) => m.tool_call_id),
    ["t1", "t2"],
    "je Aufruf ein Ergebnis, in der Reihenfolge der Aufrufe",
  );
  s.session.close();
});

test("Werkzeug-Wartezeit: überschreitet das Werkzeug seine Zeit, steht der Fehler an der Stelle des Ergebnisses", async () => {
  const s = makeSession(toolScript([toolCall("t1", "termin_eintragen", "{}")]));
  await startToolRound(s);
  s.stt.speech();
  s.stt.turn("Dauert das noch lange?");
  await settle(4);

  // So meldet der Dispatcher eine abgelaufene Frist: als Ergebnis, nie als Ausnahme.
  s.session.sendFunctionResponse("t1", "termin_eintragen", {
    error: 'Tool "termin_eintragen" fehlgeschlagen: The operation was aborted due to timeout',
  });
  await waitFor(() => s.llmCalls.length === 2);
  await settle();
  assert.deepEqual(tailRoles(s.llmCalls[1], 3), ["assistant+calls", "tool", "user"]);
  assert.match(String(s.llmCalls[1]!.messages.at(-2)?.content), /timeout/);
  assert.ok(s.tts.texts.includes("Der Termin ist eingetragen."), "der Agent antwortet");
  s.session.close();
});

test("Werkzeug-Wartezeit: spricht der Anrufer noch, wenn das Ergebnis kommt, beginnt die Antwort erst nach seinem Turn-Ende", async () => {
  const s = makeSession(toolScript([toolCall("t1", "termin_eintragen", "{}")]));
  await startToolRound(s);
  s.stt.speech();
  s.session.sendFunctionResponse("t1", "termin_eintragen", { status: "eingetragen" });
  await settle(6);
  assert.equal(s.llmCalls.length, 1, "nicht in seine Worte hinein");

  s.stt.turn("Und schicken Sie mir eine Bestätigung?");
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(tailRoles(s.llmCalls[1], 3), ["assistant+calls", "tool", "user"]);
  assert.equal(s.llmCalls[1]!.messages.at(-1)?.content, "Und schicken Sie mir eine Bestätigung?");
  s.session.close();
});

test("Werkzeug-Wartezeit: ein Einwurf ohne Text lässt die Antwort auf das Ergebnis nicht ausfallen", async () => {
  // Erst das Turn-Ende (Rauschen), dann das Ergebnis …
  const a = makeSession(toolScript([toolCall("t1", "termin_eintragen", "{}")]));
  await startToolRound(a);
  a.stt.speech();
  a.stt.turn("");
  await settle(4);
  assert.equal(a.llmCalls.length, 1);
  a.session.sendFunctionResponse("t1", "termin_eintragen", { status: "eingetragen" });
  await waitFor(() => a.llmCalls.length === 2);
  assert.deepEqual(tailRoles(a.llmCalls[1], 2), ["assistant+calls", "tool"]);
  a.session.close();

  // … oder erst das Ergebnis, während er noch spricht.
  const b = makeSession(toolScript([toolCall("t1", "termin_eintragen", "{}")]));
  await startToolRound(b);
  b.stt.speech();
  b.session.sendFunctionResponse("t1", "termin_eintragen", { status: "eingetragen" });
  await settle(4);
  b.stt.turn("");
  await waitFor(() => b.llmCalls.length === 2);
  assert.deepEqual(tailRoles(b.llmCalls[1], 2), ["assistant+calls", "tool"]);
  b.session.close();
});

test("Werkzeug-Wartezeit: nach den Worten des Anrufers kommt die Warteansage wie sonst, aber nie in seine Worte hinein", async () => {
  const s = makeSession(
    [
      async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] }),
      async () => ({ content: "Gefunden.", toolCalls: [] }),
    ],
    "Hallo!",
    { agent: fillerAgent() },
  );
  await driveToolRound(s);
  assert.equal(s.timers.length, 1, "die Warteansage der Runde ist gestellt");
  s.stt.speech();
  assert.equal(s.timers[0]!.cancelled, true, "der Einwurf hebt sie auf");

  s.stt.turn("Ja, gern.");
  await settle();
  assert.equal(s.timers.length, 2, "nach seinem Turn-Ende wird sie neu gestellt");
  assert.equal(s.timers[1]!.ms, 2000, "mit der Wartezeit wie sonst");

  // Spricht er wieder, bevor sie fällig ist, kommt sie nicht.
  s.stt.speech();
  fireTimer(s.timers, 1);
  assert.ok(!s.tts.texts.includes("Einen Moment bitte."), "nicht in seine Worte hinein");

  s.stt.turn("Hallo?");
  await settle();
  fireTimer(s.timers);
  assert.ok(s.tts.texts.includes("Einen Moment bitte."), "die Warteansage kommt, solange das Werkzeug läuft");
  assert.equal(s.llmCalls.length, 1);

  s.session.sendFunctionResponse("t1", "crm_lookup", { ok: true });
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(tailRoles(s.llmCalls[1], 4), ["assistant+calls", "tool", "user", "user"]);
  s.session.close();
});

test("Werkzeug-Wartezeit: eine unterbrochene Warteansage landet nicht zwischen Aufruf und Ergebnis", async () => {
  let unplayed = 0;
  const s = makeSession(
    [
      async () => ({ content: "", toolCalls: [toolCall("t1", "crm_lookup", "{}")] }),
      async () => ({ content: "Gefunden.", toolCalls: [] }),
    ],
    "Hallo!",
    { agent: fillerAgent(), pendingPlayoutMs: () => unplayed },
  );
  await driveToolRound(s);
  fireTimer(s.timers); // Warteansage der Runde, ohne eigene Ankündigung des Modells
  assert.ok(s.tts.texts.includes("Einen Moment bitte."));
  s.tts.emitSegment("Einen Moment bitte.");
  emitMs(s.tts, 400);
  unplayed = 200; // die Hälfte ist erklungen
  s.stt.speech();
  s.stt.turn("Ja?");
  await settle();

  s.session.sendFunctionResponse("t1", "crm_lookup", { ok: true });
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(tailRoles(s.llmCalls[1], 3), ["assistant+calls", "tool", "user"]);
  assert.deepEqual(assistantHistory(s.llmCalls[1]!), ["Hallo!", ""], "keine Warteansage im Verlauf");
  s.session.close();
});

test("Werkzeug-Wartezeit: in den Abschied nach end_call hinein geht keine Anfrage hinaus", async () => {
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta("Auf Wiederhören! ");
      return { content: "Auf Wiederhören! ", toolCalls: [toolCall("e1", "end_call", "{}")] };
    },
  ]);
  await startToolRound(s, "Danke, das war alles.");
  s.stt.speech();
  s.stt.turn("Ach, noch eine Frage!");
  await settle(6);
  assert.equal(s.llmCalls.length, 1, "end_call bleibt unbeantwortet, aufgelegt wird wie bisher");
  assert.ok(!s.events.some(([e]) => e === "error"), "kein gescheiterter Turn");
  s.session.close();
});

test("Werkzeug-Wartezeit: erfolglose Weiterleitung — Ergebnis vor der Ansage, sonst unverändert", async () => {
  const s = makeSession([
    async (_req, onDelta) => {
      onDelta("Einen Moment, ich verbinde Sie. ");
      return {
        content: "Einen Moment, ich verbinde Sie. ",
        toolCalls: [toolCall("t1", "transfer_call", '{"target":"101"}')],
      };
    },
    async () => ({ content: "Gern, worum geht es?", toolCalls: [] }),
  ]);
  await startToolRound(s, "Bitte verbinden Sie mich.");
  // Reihenfolge wie im callHandler: erst die Ansage, dann das Ergebnis.
  s.session.injectMessage("Ich konnte leider niemanden erreichen.");
  s.session.sendFunctionResponse("t1", "transfer_call", { connected: false });
  await settle(6);
  assert.equal(s.llmCalls.length, 1, "keine Fortsetzung nach der Ansage");

  s.stt.turn("Dann helfen Sie mir bitte.");
  await waitFor(() => s.llmCalls.length === 2);
  assert.deepEqual(tailRoles(s.llmCalls[1], 4), ["assistant+calls", "tool", "assistant", "user"]);
  assert.equal(s.llmCalls[1]!.messages.at(-2)?.content, "Ich konnte leider niemanden erreichen.");
  s.session.close();
});
