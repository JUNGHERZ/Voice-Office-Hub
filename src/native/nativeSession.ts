/**
 * NativeSession: eigene STT→LLM→TTS-Kaskade als dritter VoiceAgentSession-Adapter
 * (voiceProvider "native"). callHandler/MediaSession/Toolset bleiben unangetastet —
 * diese Klasse synthetisiert exakt die neutralen Events, die heute der
 * Deepgram-Agent liefert.
 *
 * Orchestrierung:
 *   Flux-EndOfTurn → LLM-Stream (Requesty) → Sätze sofort in die Aura-TTS (Overlap).
 *   Tool-Calls laufen als functionCallRequest zum callHandler und per
 *   sendFunctionResponse zurück in dieselbe LLM-Runde (Loop bis ohne Tools).
 *   Spricht der Anrufer, während ein Werkzeug läuft (0.21.3), geht keine Anfrage an das
 *   Modell, bis jedes Ergebnis da ist: Es steht direkt hinter seinem Aufruf, die Worte des
 *   Anrufers danach, und der Agent antwortet auf beides in einem Turn.
 *
 * Barge-in (Flux-StartOfTurn während der Agent antwortet):
 *   Schicht 1: tts.clear() — der Server verwirft, Frames sind bis "Cleared" gesperrt.
 *   Schicht 2: Turn-GENERATIONSZÄHLER — jeder Abbruch inkrementiert; jeder async
 *   Callback (LLM-Delta, TTS-Audio, Tool-Fortsetzung) prüft seine Geburts-Generation
 *   vor jedem emit/sendText. Verspätete Chunks abgebrochener Turns sind damit stumm.
 *
 * EagerEndOfTurn-Spekulation (NATIVE_EAGER_EOT, 0.6.17):
 *   Flux meldet ein vorläufiges Turn-Ende einige hundert ms vor dem bestätigten —
 *   der LLM-Turn startet sofort, aber hinter einem Gate: Sätze werden gepuffert,
 *   Historie/Transkript/Tool-Calls warten. Bestätigt EndOfTurn (gleicher Wortlaut)
 *   → Gate auf, Puffer sprechen; TurnResumed/abweichendes Transkript → Abbruch,
 *   für den Anrufer unhörbar. Kosten einer Fehlspekulation: nur LLM-Input-Tokens.
 */
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";

import { config } from "../config.js";
import { DEFAULT_FIRST_SPEAKER_WAIT_MS } from "../outbound/firstSpeaker.js";
import { hasEndCue, looksLikeVoicemail, pcmRms, type VoicemailPlan } from "../outbound/voicemail.js";
import type { TurnGate } from "../duplex/controller.js";
import { readModelChain } from "../llm/chain.js";
import { modelSupportsTemperature, type ModelStage } from "../llm/models.js";
import { BUILTIN_TOOL_NAMES } from "../tools/names.js";
import type { ResolvedAgent } from "../types.js";
import { logger } from "../util/logger.js";
import type {
  FunctionDefinition,
  VoiceAgentSession,
  VoiceAgentSessionEvents,
  VoiceSessionUsage,
} from "../voice/types.js";
import { ConversationHistory } from "./history.js";
import {
  promptCacheBelowMinimum,
  streamChatCompletion,
  toOpenAiTools,
  type OpenAiTool,
} from "./llmStream.js";
import { isFluxLanguage } from "./fluxLanguages.js";
import { createSentenceChunker } from "./sentences.js";
import { SpeechClock } from "./speechClock.js";
import { homeLanguage, SpokenLanguage } from "./spokenLanguage.js";
import { createBreakNormalizer, sanitizeForSpeech } from "./speechText.js";
import { FluxSttStream, type SttStreamOptions, type TurnUpdate } from "./sttStream.js";
import { buildNativeTts } from "./ttsFactory.js";
import type { LlmStreamResult, SttStreamLike, TtsStreamLike } from "./types.js";

// Die Provider-Matrix liegt in ttsFactory.ts; hier re-exportiert, damit bestehende
// Importe und die Testnaht (NativeSessionDeps.createTts) unverändert bleiben.
export { buildNativeTts };

/** Injizierbare Baustein-Fabriken (Tests reichen Fakes ein — Muster CallHandlerDeps). */
export interface NativeSessionDeps {
  createStt: (opts: SttStreamOptions, callId: string) => SttStreamLike;
  /** TTS-Provider-Matrix: Auswahl anhand agent.speak.provider (siehe ttsFactory.ts). */
  createTts: (agent: ResolvedAgent, callId: string) => TtsStreamLike;
  streamLlm: typeof streamChatCompletion;
  /** One-shot Timer für den Filler (injizierbar: Fake-Clock statt Wall-Clock); gibt Canceler zurück. */
  setTimer: (fn: () => void, ms: number) => () => void;
  /** Zufall für die Pause der Kollisionsbremse (0.20.3), Werte in [0, 1). Tests setzen ihn fest. */
  random: () => number;
  /** Uhr der Mailbox-Erkennung (0.21.2), in ms. Tests stellen sie von Hand. */
  now: () => number;
}

/** Minimaler Localizer-Vertrag für den Filler (CallLocalizer erfüllt ihn strukturell; Tests: Fake). */
export interface FillerLocalizer {
  resolve(key: string, index?: number): string;
}

const defaultDeps: NativeSessionDeps = {
  createStt: (opts, callId) => new FluxSttStream(opts, callId),
  createTts: buildNativeTts,
  streamLlm: streamChatCompletion,
  setTimer: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref?.(); // ein vergessener Filler-Timer darf die Test-Suite/Event-Loop nie aufhalten
    return () => clearTimeout(h);
  },
  random: Math.random,
  now: () => Date.now(),
};

interface ToolRound {
  gen: number;
  pending: Set<string>;
  resolve: () => void;
}

/**
 * Laufende EagerEndOfTurn-Spekulation (0.6.17): Der LLM-Turn startet bereits auf
 * das vorläufige Flux-Transkript; nach außen (TTS, Historie, Tool-Calls,
 * Transkript-Events) passiert NICHTS, bis das bestätigte EndOfTurn das Gate öffnet.
 * TurnResumed oder ein abweichendes Final-Transkript verwerfen die Spekulation —
 * der Anrufer merkt davon nichts (es wurde nie Audio erzeugt).
 */
interface Speculation {
  gen: number;
  transcript: string;
  /** TTS-Gate: false = Sätze werden gepuffert; true (bestätigt) = direkt sprechen. */
  open: boolean;
  buffer: string[];
  confirmed: Promise<void>;
  resolveConfirmed: () => void;
  abort?: AbortController;
}

/**
 * Ausgehend mit `firstSpeaker: "callee"` (0.20.0): So lange wartet der Agent auf ein erstes
 * Wort, bevor er seine Begrüßung spricht. Viele melden sich mit ihrem Namen, manche sagen
 * gar nichts — dann soll die Leitung nicht stumm bleiben. Seit 0.21.7 die Vorgabe: Ein Auftrag
 * kann mit `firstSpeakerWaitMs` eine andere Frist nennen.
 */
export const CALLEE_FIRST_WAIT_MS = DEFAULT_FIRST_SPEAKER_WAIT_MS;
/**
 * So kurz vor dem Ablauf einer verkürzten Frist (0.21.7) muss auf der Leitung etwas zu hören
 * gewesen sein, damit der Agent doch bis zur Vorgabe wartet. Die Spracherkennung meldet den
 * Beginn erst 0,3 bis 0,7 s, nachdem jemand zu sprechen begonnen hat, bei einem einzelnen Wort
 * wie „Müller?“ erst nach 1,0 bis 1,2 s, also nach seinem Ende (gemessen am 28.12.2026).
 */
export const CALLEE_SOUND_RECENT_MS = 1000;
/**
 * Obergrenze, wenn die Gegenseite zu sprechen begonnen hat, das Turn-Ende aber ausbleibt
 * (Rauschen, eine lange Ansage). Danach begrüßt der Agent trotzdem — er darf nicht stumm
 * hängen bleiben.
 */
export const CALLEE_FIRST_SPEECH_CAP_MS = 8000;

/**
 * Mailbox (0.21.2): Nach einem Satz der Gegenseite ohne Hinweis auf eine Mailbox so lange auf
 * eine Fortsetzung warten. Eine Ansage macht Pausen zwischen ihren Sätzen, ein Mensch wartet
 * nach seiner Meldung auf Antwort.
 */
export const VOICEMAIL_CONTINUE_MS = 800;
/** Obergrenze für einen Turn ohne Turn-Ende, solange auf eine Mailbox geachtet wird: Ansagen sind länger als eine Meldung. */
export const VOICEMAIL_SPEECH_CAP_MS = 15_000;
/** Stille nach der Ansage, bevor die Nachricht beginnt, wenn die Ansage mit der Aufforderung endete: Danach kommt nur noch der Ton. */
export const VOICEMAIL_QUIET_AFTER_CUE_MS = 1_200;
/** Dieselbe Stille ohne Aufforderung am Ende: Die Ansage kann nach einer Pause weitergehen. */
export const VOICEMAIL_QUIET_MS = 3_000;
/** Längstes Warten auf das Ende der Ansage. Danach wird die Nachricht trotzdem gesprochen. */
export const VOICEMAIL_MAX_WAIT_MS = 20_000;
/** Prüftakt, solange auf das Ende der Ansage gewartet wird. */
export const VOICEMAIL_TICK_MS = 200;
/**
 * Ab diesem Pegel (Effektivwert, 16 bit) zählt Eingangs-Audio als Ton der Gegenseite, also
 * Sprache oder der Ton der Mailbox, den die Spracherkennung nicht meldet. Etwa −36 dBFS;
 * Leitungsrauschen liegt deutlich darunter.
 */
export const VOICEMAIL_SOUND_RMS = 500;
/**
 * Ausgehend (0.20.1): So viel der Begrüßung muss erklungen sein, damit sie als angekommen
 * gilt. Darunter wiederholt der Agent sie einmal ganz, sobald die Gegenseite ausgeredet hat.
 * Nicht 100 %: Wer beim letzten „Wie kann ich helfen?“ schon antwortet, hat gehört, wer
 * anruft — ihm die Begrüßung noch einmal vorzusprechen, klänge nach Automat.
 */
export const GREETING_HEARD_SHARE = 0.6;

/**
 * Kollisionsbremse (0.20.3): Beginnt die Gegenseite zu sprechen, bevor von einem Beitrag des
 * Agenten so viel erklungen ist, zählt das als Kollision. Beide haben fast gleichzeitig
 * angesetzt, keiner hat den anderen gehört. Eine Sekunde ist kaum ein Wort und keine Aussage.
 * Wer nach einer Sekunde unterbricht, hat etwas gehört, und das ist ein gewöhnlicher Barge-in.
 */
export const COLLISION_HEARD_MS = 1000;
/**
 * Ab so vielen Kollisionen in Folge bremst der Agent. Eine einzelne ist Alltag: Die Gegenseite
 * sagt gleichzeitig „Hallo?“, danach läuft das Gespräch. Zwei in Folge sind ein Muster.
 */
export const COLLISION_STREAK = 2;
/**
 * Zufallspause der Bremse nach dem Turn-Ende der Gegenseite, bevor der Agent seine Antwort
 * überhaupt beginnt. Dazu kommt die Antwortzeit des Modells, denn gebremst wird auch nicht
 * spekuliert. Im Dev-Test vom 23.12.2026 setzte ein KI-Assistent jeweils 0,6 bis 0,9 s nach
 * seinem eigenen Satzende neu an, der Agent nach 0,13 bis 0,5 s, und beide brachen sich
 * siebenmal ab. Mit der Pause fällt der Neuansatz der Gegenseite in die Wartezeit, und der
 * Agent lässt ihr den Vortritt. Zufällig, damit zwei gleich gebaute Agenten nicht im Takt
 * weiter kollidieren.
 */
export const COLLISION_PAUSE_MIN_MS = 300;
export const COLLISION_PAUSE_MAX_MS = 800;

/** Vergleich Eager- vs. Final-Transkript: Interpunktion/Großschreibung egal, Wortlaut zählt. */
function sameUtterance(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[\s.,!?;:…\-–—]+/gu, " ").trim();
  return norm(a) === norm(b);
}

export declare interface NativeSession {
  on<E extends keyof VoiceAgentSessionEvents>(event: E, listener: VoiceAgentSessionEvents[E]): this;
  emit<E extends keyof VoiceAgentSessionEvents>(
    event: E,
    ...args: Parameters<VoiceAgentSessionEvents[E]>
  ): boolean;
}

export class NativeSession extends EventEmitter implements VoiceAgentSession {
  private readonly stt: SttStreamLike;
  private readonly tts: TtsStreamLike;
  private readonly deps: NativeSessionDeps;
  private readonly history: ConversationHistory;
  private readonly tools: OpenAiTool[];
  /** Modellkette dieses Gesprächs (0.18.0): erste Stufe primär, danach die Ausweichstufen. */
  private readonly chain: ModelStage[];
  private readonly log;

  private started = false;
  private closed = false;
  /** Abbruch-Mechanik: Barge-in/injectMessage/close inkrementieren; Callbacks prüfen. */
  private generation = 0;
  private activeAbort?: AbortController;
  private toolRound?: ToolRound;
  private responding = false;
  /** Bei Konstruktion eingefroren (Tests können config vor dem new umschalten). */
  private readonly eagerEnabled = config.native.eagerEot;
  private speculation?: Speculation;
  /** Ausgang der Spekulation des laufenden Turns (nur fürs Turn-Latenz-Log). */
  private eagerOutcome?: "hit" | "miss";

  // Latenz-Messpunkte des laufenden Assistant-Turns (für agentStartedSpeaking + A/B-Logs).
  private eotAt = 0;
  private firstTokenAt = 0;
  private firstSentenceAt = 0;
  private startedSpeakingEmitted = false;
  private llmDone = false;

  // Sprechuhr (0.12.0): Wie weit war die Sprachausgabe, als der Anrufer ins Wort fiel?
  private readonly clock: SpeechClock;
  /** In welcher Sprache der Agent gerade spricht (0.21.11). Fehlt, wenn sie fest bleiben soll. */
  private readonly spokenLanguage?: SpokenLanguage;
  /**
   * Existiert für diese Sprecheinheit bereits ein Assistenten-Eintrag? Dann KORRIGIERT
   * die Sprechuhr ihn beim Barge-in, statt einen zweiten anzuhängen.
   *
   * Das ist der Normalfall und nicht die Ausnahme: Der LLM-Stream ist nach etwa einer
   * Sekunde durch und schreibt seinen Text, die Sprachausgabe braucht dafür acht bis
   * zehn. Ein Barge-in fällt fast immer in genau dieses Fenster.
   */
  private assistantTurnRecorded = false;
  /**
   * Text seit dem letzten Flush eingereiht? Nur dann bekommt der nächste Flush eine Marke —
   * einen leeren Flush quittieren manche Anbieter gar nicht (KugelAudio), die Zuordnung
   * käme sonst aus dem Tritt (0.19.9).
   */
  private textSinceFlush = false;
  /**
   * Eingereihte Zeichen je offenem Flush, in Reihenfolge. Jede Quittung (`flushed`) nimmt
   * die älteste und bestätigt der Sprechuhr diesen Stand (0.19.9). Fasst ein Anbieter
   * mehrere Flushes zu einer Quittung zusammen, bestätigt sie zu wenig — nie zu viel.
   */
  private flushMarks: number[] = [];
  /** Steht der Text der laufenden Einheit vorab fest (Greeting, injectMessage)? (0.19.9) */
  private scriptedUnit = false;
  /**
   * Ausgehend, Gegenseite spricht zuerst (0.20.0): Die Begrüßung wartet auf das erste
   * Turn-Ende oder die Frist. Solange das gilt, startet kein LLM-Turn.
   */
  private awaitingCallee = false;
  private cancelCalleeTimer?: () => void;
  /** Letzter lauter Ton der Gegenseite, geführt bei verkürzter Frist auf das erste Wort (0.21.7). */
  private calleeSoundAt?: number;
  /**
   * Mailbox-Erkennung (0.21.2), nur bei Aufträgen mit `voicemail`. `listening`: Es ist noch
   * offen, wer abgehoben hat. `waiting`: Mailbox erkannt, ihre Ansage läuft noch. `delivering`:
   * Die Nachricht läuft (oder es wird ohne Nachricht aufgelegt).
   */
  private vm?: {
    phase: "listening" | "waiting" | "delivering";
    /** Fertige Turns der Gegenseite vor der Begrüßung. */
    text: string;
    /** Laufender Turn (Flux-Zwischenstand). */
    live: string;
    /** Letzte Sprache oder letzter lauter Ton der Gegenseite. */
    lastActivityAt: number;
    waitStartedAt: number;
  };
  /**
   * Späte Mailbox-Erkennung (0.21.2): Nach der Entscheidung „Mensch“ bleibt bis zum nächsten
   * Turn-Ende der Gegenseite gemerkt, was sie vorher sagte. Spricht sie in die laufende
   * Begrüßung hinein (`overGreeting`), kann es eine Ansage sein, die nach einer langen Pause
   * weiterlief — dann zählt das Gesagte zusammen. Wer erst nach der Begrüßung spricht,
   * antwortet auf sie: Das prüft niemand mehr.
   */
  private vmLate?: { text: string; overGreeting: boolean };
  /** Ist die laufende Sprecheinheit die Begrüßung? (0.20.1, nur ausgehend ausgewertet) */
  private greetingUnit = false;
  /**
   * Ausgehend (0.20.1): Die Begrüßung wurde unterbrochen, ehe sie ankam. Beim nächsten
   * Turn-Ende der Gegenseite wird sie ganz gesprochen — kein LLM-Turn, keine Spekulation.
   */
  private greetingRepeatPending = false;
  /** Höchstens eine Wiederholung je Anruf — sonst kippt ein Dauerredner sie in eine Schleife. */
  private greetingRepeated = false;

  // Kollisionsbremse (0.20.3), für beide Richtungen.
  /** Beiträge in Folge, denen die Gegenseite ins Wort fiel, ehe COLLISION_HEARD_MS erklangen. */
  private collisionStreak = 0;
  /**
   * Ist die laufende Sprecheinheit schon bewertet? Ein Beitrag zählt höchstens einmal — spricht
   * die Gegenseite danach mehrmals, ohne dass der Agent etwas sagt, bleibt es eine Kollision.
   */
  private unitJudged = false;
  /** Wartende Antwort der Bremse; ein Turn-Anfang der Gegenseite hebt sie auf. */
  private cancelBrakeTimer?: () => void;
  /**
   * Die Gegenseite hat ausgeredet, die Antwort darauf steht noch aus: Die Bremse hat sie
   * zurückgestellt, und die Gegenseite sprach in die Pause. Endet ihr nächster Turn ohne Text
   * (Rauschen), wird die Antwort trotzdem nachgeholt — sonst bliebe die Leitung stumm.
   */
  private answerOwed = false;

  // Werkzeug-Wartezeit (0.21.3).
  /**
   * Der Anrufer hat in eine laufende Werkzeugrunde gesprochen. Die Runde ist damit verworfen,
   * die Antwort auf ihr Ergebnis aber geschuldet: Sie beginnt, sobald jedes Ergebnis hinter
   * seinem Aufruf steht und der Anrufer ausgeredet hat, auch wenn er nichts Verständliches sagte.
   */
  private toolAnswerOwed = false;
  /** Zwischen Turn-Anfang und Turn-Ende des Anrufers: In seine Worte hinein beginnt keine Antwort. */
  private callerTurnOpen = false;

  // Gesprächsführung (0.13.0) — nur wirksam, wenn ein turnGate injiziert wurde.
  /** Konfidenz des letzten Flux-Update MIT Text; beim EndOfTurn liefert Flux keine. */
  private lastConfidence = 0;
  /** Zurückgehaltener Turn-Anfang, der beim nächsten Turn-Ende zusammengeführt wird. */
  private heldText?: string;
  private cancelHoldTimer?: () => void;

  /** Von Flux erkannte Sprachen des laufenden Turns (aus den Update-Ereignissen). */
  private lastLanguages?: string[];
  /** Aktuell an die Erkennung gesendeter Sprach-Hinweis (0.17.0). */
  private activeHint: string;

  // Timer-Filler bei Tool-Wartezeiten (0.6.26).
  private fillerIndex = 0;
  private toolWaitSpoken = false;
  private cancelFillerTimer?: () => void;
  /**
   * Lief in diesem Turn ein Filler? Der Filler selbst darf die Latenzmessung nicht auslösen
   * (er ist nicht die Antwort), die Tool-Fortsetzung danach aber schon — sonst bleiben
   * ausgerechnet die langsamen Runden ungemessen. Markiert die Messung als `afterFiller`,
   * weil sie die Tool-Wartezeit enthält und nicht mit normalen Turns vergleichbar ist.
   */
  private fillerSpokenThisTurn = false;
  /** Sprechraten-Diagnose einmal je Anruf — pro Turn wäre sie reines Log-Rauschen. */
  private rateLogged = false;
  /** Cache-Diagnose einmal je Anruf — pro Turn waere sie reines Log-Rauschen. */
  private cacheDiagLogged = false;

  constructor(
    private readonly agent: ResolvedAgent,
    functions: FunctionDefinition[],
    private readonly callId: string,
    depsOverride?: Partial<NativeSessionDeps>,
    private readonly localizer?: FillerLocalizer,
    /** Noch nicht abgespieltes Agent-Audio (ms) — siehe VoiceSessionOptions. */
    private readonly pendingPlayoutMs?: () => number,
    /**
     * false = reine Ansage: Es wird nur gesprochen, nicht zugehört (siehe VoiceSessionOptions).
     * Der STT-Strom wird dann gar nicht erst geöffnet — das spart nicht nur den Posten,
     * es verhindert auch, dass eine Ansage in ein Gespräch kippt.
     */
    private readonly listen: boolean = true,
    /**
     * Gesprächsführung (0.13.0, nur `voiceProvider: "duplex"`). Darf ein gemeldetes
     * Turn-Ende zurückhalten, wenn der Satz unfertig klingt. Fehlt sie — bei `native`
     * und `deepgram` —, läuft der Turn exakt wie bisher: Es gibt keinen zweiten Pfad
     * durch diese Klasse, nur einen zusätzlichen Halt davor.
     */
    private readonly turnGate?: TurnGate,
    /**
     * Wer zuerst spricht (0.20.0, nur ausgehende Anrufe): `callee` = der Agent hört erst zu
     * und begrüßt nach dem ersten Turn-Ende der Gegenseite oder nach `firstSpeakerWaitMs`.
     */
    private readonly firstSpeaker: "agent" | "callee" = "agent",
    /**
     * Ausgehender Anruf (0.20.1): Die Begrüßung muss ankommen. Wird sie unterbrochen, ehe
     * GREETING_HEARD_SHARE erklungen ist, spricht der Agent sie nach dem nächsten Turn-Ende
     * der Gegenseite einmal ganz, statt frei weiterzureden. Eingehend bleibt alles wie bisher.
     */
    private readonly outbound: boolean = false,
    /**
     * Mailbox (0.21.2, nur ausgehend): Der Agent hört zuerst zu. Klingt das Gesagte eindeutig
     * nach einer Mailbox, wartet er das Ende der Ansage ab, spricht statt der Begrüßung die
     * Nachricht (oder keine) und meldet `voicemail`. Im Zweifel ist es ein Mensch.
     */
    private readonly voicemail?: VoicemailPlan,
    /**
     * Wartezeit auf das erste Wort der Gegenseite in ms (0.21.7), für `firstSpeaker: "callee"`
     * und `voicemail`. Läuft sie ab, begrüßt der Agent; eine Mailbox gilt dann als Mensch, bis
     * ihre Ansage in die Begrüßung fällt (`vmLate`).
     */
    private readonly firstSpeakerWaitMs: number = CALLEE_FIRST_WAIT_MS,
  ) {
    super();
    this.deps = { ...defaultDeps, ...depsOverride };
    this.log = logger.child({ mod: "native", callId });
    this.tools = toOpenAiTools(functions);
    // Einmal je Gespräch gelesen: Ein unverstandener Anhang steht damit einmal im Log, nicht je Turn.
    this.chain = readModelChain(agent.think.model || config.llm.model, this.log, { agent: agent.name });
    this.history = new ConversationHistory(
      agent.prompt,
      agent.think.context_length ?? config.native.contextChars,
    );
    // speak.speed skaliert die geschätzte Sprechrate; gemessen wird sie ohnehin
    // nach dem ersten ungestörten Turn (meist schon am Greeting).
    this.clock = new SpeechClock(agent.speak.speed ?? 1);
    if (config.native.ttsLanguageFollow) this.spokenLanguage = new SpokenLanguage(homeLanguage(agent));
    this.activeHint = agent.listen.language_hints[0] ?? "";

    // Konstruktion bleibt inert: die Clients verbinden erst in start().
    this.stt = this.deps.createStt(this.buildSttOptions(), callId);
    this.tts = this.deps.createTts(agent, callId);
    this.wireStt();
    this.wireTts();
  }

  private buildSttOptions(): SttStreamOptions {
    let model = this.agent.listen.model;
    if (!model.startsWith("flux")) {
      // Native braucht Flux (modellintegriertes Turn-Taking); nova-3 wäre ohne
      // eigenes Endpointing stumm → deterministischer Fallback mit Warnung.
      this.log.warn("NativeSession braucht ein flux-Modell — Fallback auf flux-general-multi", {
        configured: model,
      });
      model = "flux-general-multi";
    }
    return {
      url: config.native.sttUrl,
      apiKey: config.deepgram.apiKey,
      model,
      sampleRate: config.audio.sampleRate,
      encoding: config.audio.encoding,
      languageHints: this.agent.listen.language_hints,
      keyterms: this.agent.listen.keyterms,
      ...(this.agent.listen.eot_threshold !== undefined
        ? { eotThreshold: this.agent.listen.eot_threshold }
        : {}),
      ...(this.agent.listen.eot_timeout_ms !== undefined
        ? { eotTimeoutMs: this.agent.listen.eot_timeout_ms }
        : {}),
      // Flux deaktiviert den Eager-Modus OHNE Threshold komplett (verifiziert 2026-07-22)
      // — das Flag muss also immer eine Schwelle mitsenden. 0,5 = Mitte des gültigen
      // Bereichs (0,3–0,9); Fehlspekulationen sind dank Gate unhörbar und billig.
      ...(this.eagerEnabled
        ? { eagerEotThreshold: config.native.eagerEotThreshold ?? 0.5 }
        : {}),
    };
  }

  // ── Lebenszyklus ────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    if (this.started || this.closed) return;
    this.started = true;
    // Beide Beine parallel; ein Fehler → reject → callHandler räumt auf (cleanup("failed")).
    await Promise.all([...(this.listen ? [this.stt.start()] : []), this.tts.start()]);

    this.emit("open");
    this.emit("welcome", randomUUID());
    this.emit("settingsApplied");

    if (this.voicemail && this.listen) {
      // Mailbox (0.21.2): erst zuhören, auch ohne Begrüßung — erkannt wird an der Ansage.
      this.vm = { phase: "listening", text: "", live: "", lastActivityAt: this.deps.now(), waitStartedAt: 0 };
      this.awaitingCallee = true;
      this.armFirstWait(() => this.voicemailHuman("silence"));
      return;
    }
    if (!this.agent.greeting) return;
    if (this.firstSpeaker === "callee" && this.listen) {
      // Erst zuhören: Die Begrüßung fällt nach dem ersten Turn-Ende der Gegenseite oder
      // nach der Frist — je nachdem, was zuerst kommt.
      this.awaitingCallee = true;
      this.armFirstWait(() => this.finishCalleeWait("timeout"));
      return;
    }
    this.speakGreeting();
  }

  /** Begrüßung als Assistant-Turn — Transkript-Parität zum Deepgram-Agent. */
  private speakGreeting(): void {
    const greeting = this.agent.greeting;
    if (!greeting || this.closed) return;
    this.startSpeechUnit();
    this.scriptedUnit = true;
    this.greetingUnit = true;
    this.history.addAssistant(greeting);
    this.assistantTurnRecorded = true;
    this.emit("conversationText", { role: "assistant", content: greeting });
    this.speak(greeting, this.generation);
    this.flushTts();
  }

  private armCalleeTimer(ms: number, onExpire: () => void = () => this.finishCalleeWait("timeout")): void {
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = this.deps.setTimer(onExpire, ms);
  }

  /**
   * Frist auf das erste Wort (0.21.7). Eine kürzere als die Vorgabe gilt bei Stille. War gerade
   * etwas zu hören, spricht vermutlich schon jemand, nur weiß es die Spracherkennung noch nicht:
   * Dann wartet der Agent weiter, höchstens bis zur Vorgabe. Ohne das fiele die Begrüßung bei
   * zwei Sekunden Frist in jedes „Müller?“, das später als eine Sekunde nach dem Abheben kommt.
   */
  private armFirstWait(onExpire: () => void): void {
    const rest = CALLEE_FIRST_WAIT_MS - this.firstSpeakerWaitMs;
    this.armCalleeTimer(this.firstSpeakerWaitMs, () => {
      const heard = this.calleeSoundAt !== undefined && this.deps.now() - this.calleeSoundAt <= CALLEE_SOUND_RECENT_MS;
      if (rest <= 0 || !heard) {
        onExpire();
        return;
      }
      this.log.info("Frist abgelaufen, aber die Leitung ist nicht still — warte auf die Spracherkennung", { restMs: rest });
      this.armCalleeTimer(rest, onExpire);
    });
  }

  /** Warten auf die Gegenseite beenden und begrüßen (0.20.0). */
  private finishCalleeWait(why: "turn" | "timeout"): void {
    if (!this.awaitingCallee || this.closed) return;
    this.awaitingCallee = false;
    this.vm = undefined;
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = undefined;
    this.log.info(why === "turn" ? "Gegenseite hat sich gemeldet — Begrüßung" : "Gegenseite schweigt — Begrüßung");
    this.speakGreeting();
  }

  // ── Mailbox (0.21.2) ────────────────────────────────────────────────────────

  /** Ein Turn der Gegenseite, solange auf eine Mailbox geachtet wird. */
  private voicemailTurn(transcript: string): void {
    const vm = this.vm;
    if (!vm) return;
    // Was die Gegenseite sagt, steht im Transkript — auch die Ansage, sie belegt die Entscheidung.
    this.takeCalleeWords(transcript);
    if (vm.phase === "delivering") return;
    vm.text = `${vm.text} ${transcript.trim()}`.trim();
    vm.live = "";
    vm.lastActivityAt = this.deps.now();
    if (vm.phase === "waiting") return; // Die Ansage geht weiter, der Prüftakt läuft.
    if (looksLikeVoicemail(vm.text)) {
      this.voicemailDetected();
      return;
    }
    // Noch kein Hinweis: kurz abwarten, ob die Gegenseite weiterspricht. Spricht sie, ersetzt
    // die Turn-Grenze diese Frist (speechStarted).
    this.armCalleeTimer(VOICEMAIL_CONTINUE_MS, () => this.voicemailHuman("pause"));
  }

  /** Die Gegenseite spricht ohne Turn-Ende über die Grenze: entscheiden mit dem, was da ist. */
  private voicemailAtCap(): void {
    const vm = this.vm;
    if (!vm || vm.phase !== "listening") return;
    if (looksLikeVoicemail(`${vm.text} ${vm.live}`)) this.voicemailDetected();
    else this.voicemailHuman("cap");
  }

  /** Es ist ein Mensch: weiter wie ohne `voicemail`. */
  private voicemailHuman(why: "silence" | "pause" | "cap"): void {
    const vm = this.vm;
    if (!vm || vm.phase !== "listening" || this.closed) return;
    this.log.info("Mailbox-Erkennung: Mensch", { why });
    if (this.agent.greeting) {
      this.vmLate = { text: vm.text, overGreeting: false };
      this.finishCalleeWait(why === "silence" ? "timeout" : "turn");
      return;
    }
    // Ohne Begrüßung antwortet das Modell auf die Meldung, wie bei einem Anruf ohne Erkennung.
    this.vm = undefined;
    this.awaitingCallee = false;
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = undefined;
    if (vm.text) {
      this.answerOwed = false;
      void this.runAssistantTurn(this.generation);
    }
  }

  /**
   * Die Ansage lief nach einer Pause über die Begrüßung weiter und klingt jetzt nach einer
   * Mailbox. Was der Agent in die Ansage sprach, landet nicht auf dem Band — aufgenommen wird
   * erst nach dem Ton. Also keine Wiederholung der Begrüßung, sondern warten wie sonst auch.
   */
  private voicemailLate(heard: string, transcript: string): void {
    this.greetingRepeatPending = false;
    this.takeCalleeWords(transcript);
    this.log.info("Mailbox erst nach der Begrüßung erkannt — die Ansage lief nach einer Pause weiter");
    this.vm = { phase: "listening", text: heard, live: "", lastActivityAt: this.deps.now(), waitStartedAt: 0 };
    this.voicemailDetected();
  }

  private voicemailDetected(): void {
    const vm = this.vm;
    if (!vm) return;
    vm.phase = "waiting";
    vm.waitStartedAt = this.deps.now();
    this.log.info("Mailbox erkannt — warte auf das Ende der Ansage", {
      endCue: hasEndCue(`${vm.text} ${vm.live}`),
    });
    this.emit("voicemail", "detected");
    this.armVoicemailTick();
  }

  private armVoicemailTick(): void {
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = this.deps.setTimer(() => this.voicemailTick(), VOICEMAIL_TICK_MS);
  }

  /**
   * Ist die Ansage zu Ende? Dann, wenn seit der letzten Sprache und dem letzten lauten Ton
   * (dem Ton der Mailbox) genug Stille war. Endete die Ansage mit der Aufforderung, genügt
   * weniger; sonst kann sie nach einer Pause weitergehen.
   */
  private voicemailTick(): void {
    const vm = this.vm;
    if (!vm || vm.phase !== "waiting" || this.closed) return;
    const now = this.deps.now();
    const quietMs = hasEndCue(`${vm.text} ${vm.live}`) ? VOICEMAIL_QUIET_AFTER_CUE_MS : VOICEMAIL_QUIET_MS;
    const waited = now - vm.waitStartedAt;
    if (now - vm.lastActivityAt >= quietMs || waited >= VOICEMAIL_MAX_WAIT_MS) {
      this.deliverVoicemail(waited);
      return;
    }
    this.armVoicemailTick();
  }

  /** Statt der Begrüßung: die Nachricht, dann auflegen (der callHandler wartet das Ausspielen ab). */
  private deliverVoicemail(waitedMs: number): void {
    const vm = this.vm;
    if (!vm) return;
    vm.phase = "delivering";
    this.awaitingCallee = false;
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = undefined;
    const message = this.voicemail?.message ?? null;
    if (!message) {
      this.log.info("Mailbox: Ansage zu Ende — auflegen ohne Nachricht", { waitedMs });
      this.emit("voicemail", "hangup");
      return;
    }
    this.log.info("Mailbox: Ansage zu Ende — Nachricht", { waitedMs });
    this.startSpeechUnit();
    this.scriptedUnit = true;
    this.history.addAssistant(message);
    this.assistantTurnRecorded = true;
    this.emit("conversationText", { role: "assistant", content: message });
    this.speak(message, this.generation);
    this.flushTts();
    this.emit("voicemail", "message");
  }

  sendAudio(chunk: Buffer): void {
    if (this.closed || !this.listen) return;
    // Der Pegel, wo die Spracherkennung nichts meldet: beim Ton nach der Ansage einer Mailbox
    // (0.21.2), oder zu spät: bei verkürzter Frist auf das erste Wort (0.21.7).
    const tone = this.vm?.phase === "waiting";
    const early = this.awaitingCallee && this.firstSpeakerWaitMs < CALLEE_FIRST_WAIT_MS;
    if ((tone || early) && config.audio.encoding === "linear16" && pcmRms(chunk) >= VOICEMAIL_SOUND_RMS) {
      this.calleeSoundAt = this.deps.now();
      if (this.vm && tone) this.vm.lastActivityAt = this.calleeSoundAt;
    }
    this.stt.sendAudio(chunk);
  }

  sendFunctionResponse(id: string, name: string, result: unknown): void {
    // Historie IMMER pflegen (auch nach Barge-in während der Tool-Ausführung), und zwar direkt
    // hinter dem Aufruf (0.21.3). Fortgesetzt wird die LLM-Runde nur, wenn ihre Generation noch
    // aktuell ist. Sonst beginnt die geschuldete Antwort, sobald sie fällig ist.
    if (!this.history.addToolResult(id, name, result)) {
      this.log.warn("Werkzeugergebnis ohne offenen Aufruf verworfen", { name });
    }
    const round = this.toolRound;
    if (round && round.gen === this.generation) {
      round.pending.delete(id);
      if (round.pending.size === 0) {
        this.toolRound = undefined;
        round.resolve();
      }
      return;
    }
    this.answerToolResultsIfDue();
  }

  injectMessage(message: string): void {
    if (this.closed) return;
    // Eine Ansage vor der Begrüßung ersetzt das Warten auf die Gegenseite (0.20.0) — sonst
    // fiele die Begrüßung später mitten in die Ansage.
    if (this.awaitingCallee) {
      this.awaitingCallee = false;
      this.cancelCalleeTimer?.();
      this.cancelCalleeTimer = undefined;
    }
    // Mailbox-Erkennung (0.21.2): Nach einer Ansage des Agenten ist sie hinfällig.
    if (this.vm && this.vm.phase !== "delivering") this.vm = undefined;
    this.vmLate = undefined;
    // Ebenso eine ausstehende Wiederholung der Begrüßung (0.20.1): Nach der Ansage geht
    // das Gespräch normal weiter, eine nachgeschobene Begrüßung passte nicht mehr.
    this.greetingRepeatPending = false;
    // Und eine Antwort, die die Kollisionsbremse zurückhält (0.20.3): Die Ansage ersetzt sie.
    this.dropBrakeAnswer();
    // Ebenso die Antwort auf ein Werkzeugergebnis (0.21.3): Nach einer erfolglosen Weiterleitung
    // ersetzt die Ansage sie, ein Modell-Turn danach spräche doppelt.
    this.toolAnswerOwed = false;
    // Kanned-Ansage (z. B. Transfer-Fehlschlag): laufenden Turn verwerfen, Zeile sprechen.
    // Die danach eintreffende (stale) Tool-Response landet nur in der Historie — keine
    // automatische LLM-Fortsetzung, kein Doppel-Sprechen.
    this.cancelActiveTurn();
    this.startSpeechUnit();
    this.scriptedUnit = true;
    this.history.addAssistant(message);
    this.assistantTurnRecorded = true;
    this.emit("conversationText", { role: "assistant", content: message });
    this.speak(message, this.generation);
    this.flushTts();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelHoldTimer?.();
    this.cancelHoldTimer = undefined;
    this.cancelCalleeTimer?.();
    this.cancelCalleeTimer = undefined;
    this.heldText = undefined;
    this.dropBrakeAnswer();
    this.cancelActiveTurn();
    this.stt.close();
    this.tts.close();
    this.emit("close", 1000);
  }

  /**
   * Verbrauch der Session: TTS zeichengenau (wie an den Anbieter gesendet) und die
   * LLM-Mengen. Beide Teile sind unabhängig — ein Anruf, in dem nichts gesprochen wurde,
   * kann trotzdem LLM-Runden gehabt haben und umgekehrt.
   */
  getUsage(): VoiceSessionUsage | undefined {
    const u = this.tts.usage?.();
    const llm = this.llmUsage;
    // Ein noch laufender Stream zählt als abgebrochen: Abgegriffen wird beim Teardown, und
    // das close() direkt danach bricht ihn ab, bevor er ein Usage-Event liefern kann.
    const aborted = llm.aborted + this.llmInFlight;
    // `llm.errors` und `aborted` gehören ins Tor: Scheitern ALLE Stufen der Kette oder legt
    // der Anrufer schon während der ersten Antwort auf, gibt es keinen erfolgreichen
    // Aufruf — und ohne diese Bedingung fiele der Verbrauch unter den Tisch, also genau
    // dort, wo er gebraucht wird.
    if (!u?.characters && !llm.requests && !llm.errors && !aborted) return undefined;
    return {
      ...(u?.characters
        ? {
            ttsProvider: u.provider,
            ttsModel: u.model,
            ttsCharacters: u.characters,
            ...(u.credits !== undefined ? { ttsCredits: u.credits } : {}),
            ...(u.audioSeconds !== undefined ? { ttsAudioSeconds: u.audioSeconds } : {}),
          }
        : {}),
      ...(llm.requests
        ? {
            llmModel: llm.model,
            llmPromptTokens: llm.promptTokens,
            llmCachedPromptTokens: llm.cachedPromptTokens,
            ...(llm.cacheWriteTokens ? { llmCacheWriteTokens: llm.cacheWriteTokens } : {}),
            llmCompletionTokens: llm.completionTokens,
            ...(llm.reasoningTokens ? { llmReasoningTokens: llm.reasoningTokens } : {}),
            llmRequests: llm.requests,
          }
        : {}),
      // Nur setzen, wenn etwas schiefging — ein stiller Anruf soll keine Nullen tragen.
      ...(llm.errors ? { llmErrors: llm.errors } : {}),
      ...(llm.fallbacks ? { llmFallbacks: llm.fallbacks } : {}),
      ...(aborted ? { llmAbortedRequests: aborted } : {}),
    };
  }

  // ── STT-Verdrahtung ─────────────────────────────────────────────────────────

  private wireStt(): void {
    /**
     * Messschalter (0.12.2): Was sagt der Anrufer, während er spricht — und wie
     * entwickelt sich Flux' Turn-Ende-Konfidenz dabei? Der native Pfad WERTET das
     * nicht aus; die Zeilen sind die Auslegungsgrundlage für eine spätere
     * Gesprächssteuerung. `tail` statt des ganzen Transkripts, weil `transcript`
     * kumulativ ist und sonst jede Zeile den kompletten Turn wiederholte.
     */
    this.stt.on("update", (ev: TurnUpdate) => {
      if (this.closed) return;
      if (this.vm && this.vm.phase !== "delivering" && ev.transcript) {
        this.vm.live = ev.transcript;
        this.vm.lastActivityAt = this.deps.now();
      }
      // Die Konfidenz des LETZTEN Update mit Text ist der Wert, auf dem die
      // Gesprächsführung entscheidet — beim EndOfTurn selbst liefert Flux keinen.
      if (ev.transcript) this.lastConfidence = ev.confidence;
      if (ev.languages?.length) this.lastLanguages = ev.languages;
      if (config.native.logTurnUpdates) {
        this.log.info("Flux-Update", {
          turn: ev.turnIndex,
          conf: Math.round(ev.confidence * 1000) / 1000,
          chars: ev.transcript.length,
          speaking: this.responding,
          // Von Flux ERKANNTE Sprache dieses Turns. Trägt die Sprachnachführung
          // (0.15.0) — und ist bislang unbelegt: Im Protokollversuch gegen die echte
          // API stand hier [], weil nur Stille gesendet wurde.
          langs: ev.languages?.join(",") ?? "",
          tail: ev.transcript.slice(-48),
        });
      }
    });
    this.stt.on("speechStarted", () => {
      if (this.closed) return;
      this.callerTurnOpen = true;
      // Mailbox (0.21.2): Läuft die Nachricht, gibt es kein Barge-in. Eine Mailbox fällt nicht
      // ins Wort, und ein Abbruch ließe nur einen halben Satz auf dem Band.
      if (this.vm?.phase === "delivering") return;
      if (this.vm) this.vm.lastActivityAt = this.deps.now();
      // Der Anrufer spricht weiter → ein laufender Halt hat sich erledigt. Der Text
      // BLEIBT stehen: Er gehört zum selben Gedanken und wird gleich zusammengeführt.
      this.cancelHoldTimer?.();
      this.cancelHoldTimer = undefined;
      // Abspielposition ZUERST festhalten: `userStartedSpeaking` läuft synchron in den
      // callHandler, der die Media-Queue sofort leert — danach meldet pendingMs() null,
      // und die Sprechuhr hielte jeden Turn für vollständig gehört.
      const unplayed = this.pendingPlayoutMs?.() ?? 0;
      // Ausgehend (0.20.1): Kam die Begrüßung an? Ebenfalls VOR dem Abbruch lesen — er
      // verwirft, was die Sprechuhr über die laufende Einheit weiß.
      const greetingCut = this.greetingCutShort(unplayed);
      // Mailbox (0.21.2): Fällt die Gegenseite der laufenden Begrüßung ins Wort, kann es die
      // Ansage sein, die nach einer Pause weiterläuft. Spricht sie erst danach, ist es eine
      // Antwort auf die Begrüßung — die späte Erkennung ist dann vorbei.
      if (this.vmLate && !this.vmLate.overGreeting) {
        const heardAll = this.clock.spokenAt(this.clock.emittedMs() - unplayed).complete;
        if (this.greetingUnit && !heardAll) this.vmLate.overGreeting = true;
        else this.vmLate = undefined;
      }
      // Kollision oder angekommen (0.20.3)? Aus demselben Grund vor dem Abbruch.
      this.judgeUnit(unplayed);
      // Hält die Bremse gerade eine Antwort zurück, hat die Gegenseite jetzt den Vortritt.
      if (this.cancelBrakeTimer) {
        this.cancelBrakeTimer();
        this.cancelBrakeTimer = undefined;
        this.log.info("Kollisionsbremse: Gegenseite spricht in die Pause — Antwort wartet");
      }
      // Lief die gebremste Antwort schon, aber noch ohne einen Ton, bleibt sie geschuldet.
      if (this.braking && this.responding && this.clock.emittedMs() <= 0) this.answerOwed = true;
      // Barge-in-Kette: callHandler flusht die Media-Queue; wir verwerfen LLM/TTS.
      this.emit("userStartedSpeaking");
      this.cancelActiveTurn(unplayed);
      // Lief ein Werkzeug (0.21.3), ist die Runde verworfen, die Antwort auf ihr Ergebnis aber
      // geschuldet. Gefragt wird das Modell erst, wenn das Ergebnis da ist.
      if (this.toolsPending()) this.toolAnswerOwed = true;
      if (greetingCut) this.greetingRepeatPending = true;
      // Die Gegenseite meldet sich (0.20.0): auf ihr Turn-Ende warten, aber nicht endlos. Wird
      // auf eine Mailbox geachtet (0.21.2), ist die Grenze länger; läuft schon das Warten auf
      // das Ende ihrer Ansage, verlängert Sprache nur die Stille-Frist im Prüftakt.
      if (this.awaitingCallee) {
        if (this.vm?.phase === "listening") {
          this.armCalleeTimer(VOICEMAIL_SPEECH_CAP_MS, () => this.voicemailAtCap());
        } else if (!this.vm) {
          this.armCalleeTimer(CALLEE_FIRST_SPEECH_CAP_MS);
        }
      }
    });
    this.stt.on("turnEnded", (transcript: string) => {
      if (this.closed) return;
      this.callerTurnOpen = false;
      if (this.vm) {
        this.voicemailTurn(transcript);
        return;
      }
      if (this.vmLate) {
        const late = this.vmLate;
        this.vmLate = undefined;
        const heard = `${late.text} ${transcript.trim()}`.trim();
        if (late.overGreeting && looksLikeVoicemail(heard)) {
          this.voicemailLate(heard, transcript);
          return;
        }
        // Der Satz fiel in die Begrüßung und verrät noch nichts, etwa „Ich bin gerade nicht
        // erreichbar.“ (0.21.7). Die Begrüßung kommt gleich noch einmal; läuft die Ansage auch
        // über sie weiter, zählt alles zusammen.
        if (late.overGreeting && this.greetingRepeatPending) this.vmLate = { text: heard, overGreeting: false };
      }
      if (this.awaitingCallee) {
        // Erstes Turn-Ende der Gegenseite (0.20.0): Was sie gesagt hat, gehört in die
        // Historie — gesprochen wird aber die Begrüßung, kein LLM-Turn. Spekulation und
        // Gesprächsführung bleiben außen vor: Ein „Müller?“ ist kein unfertiger Satz.
        this.takeCalleeWords(transcript);
        this.finishCalleeWait("turn");
        return;
      }
      if (this.greetingRepeatPending) {
        // Die Begrüßung kam nicht an (0.20.1): Sie wird jetzt einmal ganz gesprochen. Ein
        // freier LLM-Turn an dieser Stelle antwortete auf jemanden, der nicht weiß, wer
        // anruft — und das Modell redete, als hätte die Gegenseite angerufen.
        this.greetingRepeatPending = false;
        this.greetingRepeated = true;
        this.takeCalleeWords(transcript);
        this.log.info("Begrüßung wird wiederholt");
        this.speakGreeting();
        return;
      }
      const text = transcript.trim();
      const spec = this.speculation;
      this.speculation = undefined;
      // Fürs A/B-Log: Trug eine Spekulation diesen Turn (hit) oder wurde sie verworfen (miss)?
      this.eagerOutcome = spec ? "miss" : undefined;
      /**
       * Die Gesprächsführung entscheidet VOR der Spekulationsprüfung (0.13.2).
       *
       * Der Eager-Modus startet den LLM-Turn bereits auf das VORLÄUFIGE Turn-Ende —
       * also genau auf das Ereignis, das holdOff zurückhalten soll. Stand die
       * Führung hinter dem bestätigten Eager-Pfad, lief sie nie: Der Zweig kehrt
       * vorher zurück, und bei aktivem Eager trifft die Spekulation praktisch immer
       * (10 von 10 Turns im Anruf vom 26.08., 29 von 29 in der Messreihe vom 22.07.).
       */
      let ready = text;
      if (this.turnGate && text) {
        const gated = this.gateUserTurn(text);
        if (!gated) {
          // Zurückgehalten. Eine laufende Spekulation hängt an einem Satzfetzen und ist
          // damit hinfällig — sie wurde nie gehört, der Abbruch kostet nur Input-Tokens.
          if (spec) this.abortSpeculation(spec);
          return;
        }
        ready = gated;
      }
      if (this.toolsPending()) {
        // Ein Werkzeug läuft (0.21.3): Eine Anfrage jetzt enthielte einen Aufruf ohne Ergebnis.
        // Das lehnen Claude-Modelle ab, samt jeder weiteren Anfrage dieses Gesprächs.
        if (spec) this.abortSpeculation(spec);
        this.holdForTools(ready);
        return;
      }
      if (this.braking) {
        // Kollisionsbremse (0.20.3): Was die Gegenseite sagte, steht sofort im Verlauf, die
        // Antwort beginnt erst nach einer Zufallspause. Spricht die Gegenseite hinein, hat
        // sie den Vortritt. Eine Spekulation gibt es dabei nicht (eagerTurnEnded).
        if (spec) this.abortSpeculation(spec);
        if (ready) this.recordUserTurn(ready);
        if (ready || this.answerOwed || this.toolAnswerOwed) this.holdBrakeAnswer();
        return;
      }
      if (spec && spec.gen === this.generation && ready && sameUtterance(spec.transcript, ready)) {
        this.eagerOutcome = "hit";
        // Spekulation bestätigt: Historie/Transkript nachziehen, TTS-Gate öffnen —
        // der LLM-Turn läuft bereits (oder ist sogar schon fertig).
        this.history.addUser(ready);
        this.emit("conversationText", {
          role: "user",
          content: ready,
          ...this.independentLanguage(),
        });
        this.confirmSpeculation(spec);
        return;
      }
      if (spec) this.abortSpeculation(spec); // Final-Transkript weicht ab → sauber neu
      if (!ready) {
        // "ähm"/Leerlauf: kein LLM-Turn, außer ein Werkzeugergebnis wartet auf seine Antwort
        // (0.21.3). Es kam, während der Anrufer sprach, und sonst bliebe die Leitung stumm.
        if (this.toolAnswerOwed) this.answerToolResults();
        return;
      }
      this.beginUserTurn(ready);
    });
    this.stt.on("eagerTurnEnded", (transcript: string) => {
      // Vor der Begrüßung gibt es nichts zu spekulieren (0.20.0) — auch nicht vor ihrer
      // Wiederholung (0.20.1): Auf das Turn-Ende folgt die Begrüßung, keine Antwort. Ebenso
      // wenig, solange die Kollisionsbremse greift (0.20.3): Die Antwort wartet ohnehin. Und
      // nicht, solange ein Werkzeug läuft (0.21.3): Bis sein Ergebnis da ist, geht keine Anfrage
      // hinaus, auch keine spekulative.
      if (
        this.closed ||
        !this.eagerEnabled ||
        this.awaitingCallee ||
        this.vm !== undefined ||
        this.vmLate?.overGreeting === true ||
        this.greetingRepeatPending ||
        this.braking ||
        this.toolsPending()
      ) {
        return;
      }
      const text = transcript.trim();
      if (!text) return;
      const prev = this.speculation;
      if (prev) {
        if (sameUtterance(prev.transcript, text)) return; // läuft bereits
        this.speculation = undefined;
        this.abortSpeculation(prev);
      }
      if (this.responding) return; // echter Antwort-Turn läuft — kein Spekulationsfall
      const spec: Speculation = {
        gen: this.generation,
        transcript: text,
        open: false,
        buffer: [],
        confirmed: Promise.resolve(),
        resolveConfirmed: () => {},
      };
      spec.confirmed = new Promise<void>((resolve) => {
        spec.resolveConfirmed = resolve;
      });
      this.speculation = spec;
      this.log.debug("EagerEndOfTurn — spekulativer LLM-Start", { transcript: text });
      void this.runAssistantTurn(spec.gen, spec);
    });
    this.stt.on("turnResumed", () => {
      const spec = this.speculation;
      if (!spec) return;
      this.speculation = undefined;
      // info statt debug: die Verwerfungsquote ist die zentrale Tuning-Größe fürs Threshold.
      this.log.info("TurnResumed — Spekulation verworfen", { transcript: spec.transcript });
      this.abortSpeculation(spec);
    });
    this.stt.on("error", (description: string) => {
      if (!this.closed) this.emit("error", `STT: ${description}`);
    });
    this.stt.on("close", (code: number) => {
      if (this.closed) return;
      // Genau EIN Reconnect-Versuch (Netz-Hickser überbrücken, Schleifen vermeiden).
      // Der Anrufer verliert währenddessen nur die eigene Sprache; die Session lebt.
      if (!this.sttReconnected) {
        this.sttReconnected = true;
        // Ein angefangener Turn endet mit der Verbindung. Wartet eine Werkzeugantwort nur auf
        // sein Ende (0.21.3), beginnt sie jetzt.
        this.callerTurnOpen = false;
        this.answerToolResultsIfDue();
        this.log.warn("STT-Verbindung verloren — versuche einmaligen Reconnect", { code });
        void this.stt.start().catch((err) => {
          if (!this.closed) this.emit("error", `STT-Reconnect fehlgeschlagen: ${String(err)}`);
        });
        return;
      }
      this.emit("error", `STT-Verbindung verloren (Code ${code})`);
    });
  }

  private sttReconnected = false;
  /**
   * LLM-Verbrauch dieses Anrufs (0.10.0). Summiert über alle Turns UND Tool-Runden — die
   * Zahlen liegen im Stream ohnehin an (llmStream.ts liest sie), bis hierher landeten sie
   * nur im Debug-Log. `llmModel` hält das TATSÄCHLICH benutzte Modell fest, damit ein Agent
   * ohne eigene Modellwahl nicht ohne Preisgrundlage dasteht.
   */
  private llmUsage = {
    model: "" as string,
    promptTokens: 0,
    cachedPromptTokens: 0,
    /** Neu in den Prompt-Cache geschrieben (0.18.2) — wie die Treffer Teil von promptTokens. */
    cacheWriteTokens: 0,
    completionTokens: 0,
    /** Davon zum Nachdenken (0.21.8) — Teil von completionTokens. */
    reasoningTokens: 0,
    requests: 0,
    /** Gescheiterte LLM-Versuche (0.18.0) — inklusive der, die eine Ausweichstufe aufgefangen hat. */
    errors: 0,
    /** Runden, die eine Ausweichstufe der Modellkette beantwortet hat (0.18.0). */
    fallbacks: 0,
    /**
     * Streams, die vor ihrem Ergebnis abgebrochen wurden (0.18.2). Ihr Usage-Event kommt
     * nie an, die Eingabe hat der Anbieter aber schon berechnet — ohne diese Zahl ließe sich
     * der Fehlbetrag nicht einmal schätzen.
     */
    aborted: 0,
  };
  /**
   * Gerade laufende LLM-Streams (0.18.2). Der Teardown liest getUsage() unmittelbar vor
   * close(), und close() bricht einen solchen Stream erst danach ab — ohne diesen Zähler
   * fiele ein Auflegen mitten in der Antwort durch beide Raster.
   */
  private llmInFlight = 0;

  /** Der Localizer hat die Gesprächssprache bestimmt: Erkennung und Sprachausgabe folgen ihr. */
  setConversationLanguage(lang: string): void {
    if (this.closed) return;
    this.followRecognition(lang);
    this.spokenLanguage?.expect(lang);
  }

  /**
   * Den Sprach-Hinweis der Erkennung nachziehen (0.17.0). Verifiziert gegen die echte API: Der
   * Server quittiert mit `ConfigureSuccess`, das nächste `TurnInfo` trägt bereits den neuen
   * Hinweis — kein Neuaufbau, kein taubes Fenster.
   *
   * Warum von hier und nicht aus dem Audiostrom: Ein gesetzter Hinweis verbiegt die
   * Spracherkennung selbst. Am 26.08.2026 gemessen — mit `["de"]` meldete Flux auch
   * für einen überwiegend englischen Satz `de`. Ein Regelkreis auf dieses Signal
   * bestätigt nur seine eigene Vorgabe. Der Localizer urteilt dagegen per LLM über
   * das ganze Gesprächsfenster und ist vom Hinweis unbeeinflusst.
   */
  private followRecognition(lang: string): void {
    if (!config.native.sttLanguageLock) return;
    const next = (lang ?? "").trim().toLowerCase().split(/[-_]/)[0];
    // Hinweise gelten nur beim mehrsprachigen Modell; einsprachige kennen keine.
    if (!next || next === this.activeHint || !this.agent.listen.model.includes("multi")) return;
    if (!isFluxLanguage(next)) return;
    this.log.info("Sprach-Hinweis nachgezogen", { von: this.activeHint || "(keiner)", nach: next });
    this.activeHint = next;
    this.stt.configure?.([next]);
  }

  // ── Gesprächsführung (0.13.0, nur `voiceProvider: "duplex"`) ────────────────

  /**
   * Die erkannte Sprache — aber NUR, wenn sie dem eigenen Hinweis widerspricht (0.17.0).
   *
   * Stimmt sie mit dem Hinweis überein, ist sie kein Zeugnis, sondern dessen Echo: Ein
   * auf `["de"]` gestelltes Modell meldet `de` auch für einen englischen Satz (gemessen
   * am 26.08.2026). Nur ein Widerspruch zur eigenen Vorgabe ist ein unabhängiger Beleg —
   * und nur der darf im Localizer eine Textabweichung überstimmen.
   */
  private independentLanguage(): { sttLanguage?: string } {
    const seen = this.lastLanguages?.[0];
    if (!seen || seen === this.activeHint) return {};
    return { sttLanguage: seen };
  }

  /** Nutzerturn übernehmen und den Assistententurn starten. */
  private beginUserTurn(text: string): void {
    // Auch die Wartefrist der Gesprächsführung endet hier. Läuft ein Werkzeug, wartet der Turn.
    if (this.toolsPending()) {
      this.holdForTools(text);
      return;
    }
    this.recordUserTurn(text);
    this.answerOwed = false;
    void this.runAssistantTurn(this.generation);
  }

  // ── Werkzeug-Wartezeit (0.21.3) ─────────────────────────────────────────────

  /** Steht im Verlauf ein Aufruf ohne Ergebnis? Dann geht keine Anfrage an das Modell. */
  private toolsPending(): boolean {
    return this.history.pendingToolCalls().length > 0;
  }

  /**
   * Der Anrufer hat ausgeredet, ein Werkzeug läuft noch. Was er sagte, steht sofort in Verlauf
   * und Transkript. Gefragt wird das Modell erst, wenn jedes Ergebnis da ist: Es steht dann
   * direkt hinter seinem Aufruf, die Worte des Anrufers danach. Dauert es, kommt die
   * Warteansage wie sonst.
   */
  private holdForTools(text: string): void {
    if (text) this.recordUserTurn(text);
    this.toolAnswerOwed = true;
    this.armWaitFiller();
  }

  /** Antwort auf die Werkzeugergebnisse beginnen, wenn sie fällig ist. */
  private answerToolResultsIfDue(): void {
    if (!this.toolAnswerOwed || this.closed) return;
    // Der Anrufer spricht noch (oder die Gesprächsführung hält seinen Turn): Sein Turn-Ende
    // startet die Antwort, mit seinen Worten.
    if (this.callerTurnOpen || this.heldText !== undefined) return;
    if (this.toolsPending()) return;
    this.answerToolResults();
  }

  private answerToolResults(): void {
    this.toolAnswerOwed = false;
    this.clearFiller();
    this.dropBrakeAnswer();
    void this.runAssistantTurn(this.generation);
  }

  /** Nutzerturn in Verlauf und Transkript. */
  private recordUserTurn(text: string): void {
    this.history.addUser(text);
    this.emit("conversationText", {
      role: "user",
      content: text,
      ...this.independentLanguage(),
    });
  }

  // ── Kollisionsbremse (0.20.3) ───────────────────────────────────────────────

  /** Greift die Bremse? Erst ab COLLISION_STREAK Kollisionen in Folge. */
  private get braking(): boolean {
    return this.collisionStreak >= COLLISION_STREAK;
  }

  /**
   * Beim Turn-Anfang der Gegenseite: Kam der laufende Beitrag an, oder war es eine Kollision?
   * Bewertet wird nur ein Beitrag, von dem schon Audio ausging. Fällt die Gegenseite ins Wort,
   * bevor ein Ton lief, hat sie nichts überfahren, und die Antwort wird ohnehin verworfen.
   * Angekommen ist ein Beitrag, der ganz erklang, oder einer, von dem COLLISION_HEARD_MS
   * erklangen. Beides löst die Bremse.
   */
  private judgeUnit(unplayedMs: number): void {
    const emitted = this.clock.emittedMs();
    if (this.unitJudged || emitted <= 0 || this.closed) return;
    this.unitJudged = true;
    const playedMs = Math.max(0, emitted - unplayedMs);
    const heard = !this.responding && this.clock.spokenAt(playedMs).complete;
    if (!heard && playedMs < COLLISION_HEARD_MS) {
      this.collisionStreak += 1;
      if (this.collisionStreak === COLLISION_STREAK) {
        this.log.info("Kollisionsbremse greift", {
          streak: this.collisionStreak,
          playedMs: Math.round(playedMs),
        });
      }
      return;
    }
    if (this.braking) this.log.info("Kollisionsbremse gelöst", { playedMs: Math.round(playedMs) });
    this.collisionStreak = 0;
  }

  /**
   * Antwort nach einer Zufallspause beginnen. Die Pause läuft ab dem Turn-Ende der Gegenseite,
   * das Modell startet erst danach. Ein Turn-Anfang der Gegenseite hebt sie auf (speechStarted),
   * die Antwort bleibt dann geschuldet, bis die Gegenseite ausgeredet hat.
   */
  private holdBrakeAnswer(): void {
    this.cancelBrakeTimer?.();
    this.answerOwed = true;
    const gen = this.generation;
    const ms = Math.round(
      COLLISION_PAUSE_MIN_MS + this.deps.random() * (COLLISION_PAUSE_MAX_MS - COLLISION_PAUSE_MIN_MS),
    );
    this.log.info("Kollisionsbremse: Pause vor der Antwort", { ms, streak: this.collisionStreak });
    this.cancelBrakeTimer = this.deps.setTimer(() => {
      this.cancelBrakeTimer = undefined;
      if (gen !== this.generation || this.closed) return;
      this.answerOwed = false;
      void this.runAssistantTurn(gen);
    }, ms);
  }

  /** Eine zurückgehaltene Antwort verwerfen (Ansage, Auflegen). */
  private dropBrakeAnswer(): void {
    this.cancelBrakeTimer?.();
    this.cancelBrakeTimer = undefined;
    this.answerOwed = false;
  }

  /**
   * Zurückhalten oder weiterreichen. Gibt den Text zurück, mit dem der Turn starten
   * soll — oder undefined, wenn gewartet wird.
   *
   * Ein bereits zurückgehaltener Anfang wird mit dem neuen Turn ZUSAMMENGEFÜHRT.
   * Flux beendet den Turn und zählt hoch, der Anrufer hat aber EINEN Gedanken
   * geäußert: „Genau, sonst" und die Fortsetzung danach gehören als ein Nutzerturn
   * in die Historie, nicht als zwei.
   */
  private gateUserTurn(text: string): string | undefined {
    const held = this.heldText;
    this.cancelHoldTimer?.();
    this.cancelHoldTimer = undefined;
    this.heldText = undefined;
    const merged = held ? `${held} ${text}` : text;
    const verdict = this.turnGate!({
      transcript: merged,
      confidence: this.lastConfidence,
      heldBefore: held !== undefined,
    });
    // Bewusst `info`: Die Zeile fällt nur bei Duplex-Agenten an, einmal je Turn — und
    // sie ist die EINZIGE Stelle, an der ablesbar ist, ob die Führung eingegriffen hat.
    // Auf `debug` wäre sie auf einer Instanz mit LOG_LEVEL=info unsichtbar, und die
    // Frage „hat es gehalten?" müsste aus Zeitstempeln rekonstruiert werden.
    this.log.info("Gesprächsführung", {
      action: verdict.action,
      reason: verdict.reason,
      conf: Math.round(this.lastConfidence * 1000) / 1000,
      chars: merged.length,
      merged: held !== undefined,
    });
    if (verdict.action === "answer") return merged;
    this.heldText = merged;
    this.cancelHoldTimer = this.deps.setTimer(() => this.releaseHold(), verdict.maxWaitMs);
    return undefined;
  }

  /** Wartefrist abgelaufen — der Anrufer hat nicht weitergesprochen, also doch antworten. */
  private releaseHold(): void {
    const text = this.heldText;
    this.heldText = undefined;
    this.cancelHoldTimer = undefined;
    if (!text || this.closed) return;
    this.log.info("Gesprächsführung: Wartefrist abgelaufen", { chars: text.length });
    this.beginUserTurn(text);
  }

  // ── TTS-Verdrahtung ─────────────────────────────────────────────────────────

  private wireTts(): void {
    this.tts.on("audio", (chunk: Buffer) => {
      if (this.closed) return;
      // Schicht 2 der Barge-in-Quarantäne: Audio nur, solange die Generation lebt,
      // in der zuletzt Text geschrieben wurde.
      if (this.ttsGen !== this.generation) return;
      this.clock.audio((chunk.length / 2 / config.audio.sampleRate) * 1000);
      if (!this.startedSpeakingEmitted && this.eotAt > 0) {
        this.startedSpeakingEmitted = true;
        const now = Date.now();
        const latency = {
          total: (now - this.eotAt) / 1000,
          ...(this.firstTokenAt ? { ttt: (this.firstTokenAt - this.eotAt) / 1000 } : {}),
          ...(this.firstSentenceAt ? { tts: (now - this.firstSentenceAt) / 1000 } : {}),
        };
        this.emit("agentStartedSpeaking", latency);
        this.log.info("Turn-Latenz", {
          ...latency,
          ...(this.eagerOutcome ? { eager: this.eagerOutcome } : {}),
          // Enthält die Tool-Wartezeit → beim A/B-Vergleich getrennt auswerten.
          ...(this.fillerSpokenThisTurn ? { afterFiller: true } : {}),
        });
      }
      this.emit("audio", chunk);
    });
    /**
     * Der Anbieter ordnet sein Audio einem Textstück zu (HTTP-Anbieter: ein Auftrag
     * = ein Satz). Gleiche Torbedingung wie beim Audio, damit Grenzen und Frames
     * eines abgebrochenen Turns gemeinsam wegfallen.
     */
    this.tts.on("segment", (text: string, glue?: string) => {
      if (this.ttsGen === this.generation) this.clock.segment(text, glue);
    });
    this.tts.on("flushed", () => {
      if (this.closed || this.ttsGen !== this.generation) return;
      // Quittung zur ältesten offenen Marke: Bis dorthin ist alles erzeugt (0.19.9).
      const confirmed = this.flushMarks.shift();
      if (confirmed !== undefined) this.clock.markSynthesized(confirmed);
      // Einheit ohne Barge-in zu Ende gebracht → die Sprechrate dieser Stimme messen.
      // Greeting und eingespielte Ansagen zählen mit (0.19.9): Ihr Text steht vorab fest,
      // ein LLM-Ende gibt es für sie nicht — bisher kalibrierte deshalb erst die erste Antwort.
      if (this.llmDone || this.scriptedUnit) {
        // Einmal je Anruf melden: Ohne Segmentgrenzen (Aura) IST diese Zahl die
        // Genauigkeit der Sprechuhr — sie gehört sichtbar ins Log, nicht ins Raten.
        if (this.clock.calibrate() && !this.rateLogged) {
          this.rateLogged = true;
          // Der Anbieter, der TATSÄCHLICH spricht: Nach einem Rückfall (fehlender Key,
          // unvollständige Konfiguration) ist das Aura, nicht der eingestellte Provider —
          // sonst stünde die Sprechrate von Aura unter dem Namen der gewählten Stimme.
          this.log.info("Sprechrate gemessen", {
            charsPerSecond: Math.round(this.clock.rate() * 10) / 10,
            provider: this.tts.usage?.()?.provider ?? this.agent.speak.provider,
          });
        }
      }
      if (this.llmDone) this.emit("agentAudioDone");
    });
    /**
     * Barge-in vom Anbieter bestätigt (nur Flux TTS): `text_spoken` ist das, was
     * der Anrufer WIRKLICH gehört hat. Ohne dieses Event fehlt der halbe Satz
     * komplett in der Historie — runAssistantTurn schreibt den Assistententurn
     * erst nach vollständigem LLM-Stream, und bei Barge-in kehrt der catch vorher
     * zurück. Das Modell weiß dann nicht, was es gesagt hat, als es unterbrochen
     * wurde, und wiederholt es gern.
     *
     * Bewusst NICHT generationsgegated: Gesprochen ist gesprochen, unabhängig
     * davon, ob der Turn abgebrochen wurde (gleiche Begründung wie bei
     * sendFunctionResponse).
     */
    this.tts.on("interrupted", (ev: { spokenText: string; audioPlayedMs: number }) => {
      const text = ev.spokenText.trim();
      if (!text || this.closed) return;
      this.log.debug("Barge-in: tatsächlich gesprochener Text", {
        chars: text.length,
        audioPlayedMs: ev.audioPlayedMs,
      });
      this.history.addAssistant(text);
      this.assistantTurnRecorded = true;
      this.emit("conversationText", { role: "assistant", content: text });
    });

    this.tts.on("error", (description: string) => {
      if (!this.closed) this.emit("error", `TTS: ${description}`);
    });
    this.tts.on("close", () => {
      // Lazy-Reconnect übernimmt der Client beim nächsten sendText — kein Session-Ende.
    });
  }

  /** Generation, in der zuletzt TTS-Text geschrieben wurde (Audio-Gate). */
  private ttsGen = 0;

  /**
   * Die EINE Stelle, an der Text in die Synthese geht — und deshalb die Stelle, an der er
   * geputzt wird (0.11.2). Was ins Transkript geht, ist davon unberührt: Das emittiert der
   * Aufrufer aus dem Rohtext des Modells.
   *
   * Bleibt nach dem Putzen nichts Sprechbares übrig (eine Zeile aus reiner Formatierung,
   * ein einzelnes Emoji), wird gar nicht erst gesendet — sonst quittierte der Anbieter eine
   * leere Anfrage, und das Audio-Gate stünde für nichts offen.
   */
  private speak(text: string, gen: number): void {
    if (gen !== this.generation || this.closed) return;
    const spoken = this.agent.speak.sanitize ? sanitizeForSpeech(text) : text;
    if (!spoken.trim()) return;
    this.toolWaitSpoken = true; // die (Folge-)Runde spricht → ein wartender Filler ist unnötig
    if (!this.firstSentenceAt) this.firstSentenceAt = Date.now();
    this.ttsGen = gen;
    this.clock.queued(spoken);
    this.textSinceFlush = true;
    // Eine eingespielte Ansage sagt nichts über die Sprache der nächsten Antwort: Sie kann noch
    // in der Standardsprache stehen. Die Begrüßung schon, auf sie antwortet der Anrufer.
    const announcement = this.scriptedUnit && !this.greetingUnit;
    this.tts.sendText(
      spoken,
      announcement ? this.spokenLanguage?.ofPhrase(spoken) : this.spokenLanguage?.ofAnswer(spoken),
    );
  }

  /**
   * Turn-Ende an die Sprachausgabe — die eine Stelle dafür (0.19.9): Hier bekommt jeder
   * Flush seine Marke, damit die Quittung weiss, welchen Stand sie bestätigt.
   */
  private flushTts(): void {
    if (this.textSinceFlush) this.flushMarks.push(this.clock.announcedChars());
    this.textSinceFlush = false;
    this.tts.flush();
  }

  // ── Timer-Filler (Tool-Wartezeiten) ─────────────────────────────────────────

  /** Fillbar = mindestens ein customTool/MCP-Tool und KEIN end_call/transfer_call in der Runde. */
  private isFillableRound(calls: Array<{ function: { name: string } }>): boolean {
    const names = calls.map((c) => c.function.name);
    if (names.some((n) => n === "end_call" || n === "transfer_call")) return false;
    return names.some((n) => !(BUILTIN_TOOL_NAMES as readonly string[]).includes(n));
  }

  private armFiller(
    gen: number,
    round: ToolRound,
    calls: Array<{ function: { name: string } }>,
    announceText: string,
  ): void {
    // Ein Ansage-Text der Runde (falls das Modell etwas sagte) verschiebt den Filler um dessen
    // geschätzte Sprechdauer (~14 Zeichen/s) → eine echte Ansage verdrängt den Filler natürlich.
    const extraMs = Math.ceil(((announceText?.length ?? 0) / 14) * 1000);
    const names = calls.map((c) => c.function.name);
    this.cancelFillerTimer = this.deps.setTimer(
      () => this.fireFiller(gen, () => this.toolRound === round, names, 1),
      this.agent.fillers.delayMs + extraMs,
    );
  }

  /**
   * Warteansage nach den Worten des Anrufers (0.21.3): Sein Einwurf hat die laufende Runde
   * samt Warteansage verworfen, das Werkzeug läuft aber weiter. Gewartet wird ab seinem
   * Turn-Ende, wie sonst ab der Ankündigung, und nie in seine Worte hinein.
   */
  private armWaitFiller(): void {
    this.clearFiller();
    if (!this.agent.fillers.enabled || this.closed) return;
    const pending = this.history.pendingToolCalls();
    if (!pending.length || !this.isFillableRound(pending.map((c) => ({ function: { name: c.name } })))) return;
    const gen = this.generation;
    const names = pending.map((c) => c.name);
    this.toolWaitSpoken = false;
    this.cancelFillerTimer = this.deps.setTimer(
      () => this.fireFiller(gen, () => this.toolsPending() && !this.callerTurnOpen, names, 1),
      this.agent.fillers.delayMs,
    );
  }

  private fireFiller(gen: number, waiting: () => boolean, names: string[], repeatsLeft: number): void {
    this.cancelFillerTimer = undefined;
    if (this.closed || gen !== this.generation) return; // Barge-in/close
    if (!waiting()) return; // Ergebnis da (Antwort ist unterwegs) oder der Anrufer spricht
    if (this.toolWaitSpoken) return; // Folgerunde sprach bereits
    const phrase = this.resolveFillerPhrase(names);
    if (!phrase.trim()) return;
    // Symmetrisch zur "Stille-Ansage" im callHandler: ohne diese Zeile ist der Filler nur im
    // Transkript sichtbar, nicht im Log — und damit im Betrieb kaum zu diagnostizieren.
    this.log.info("Filler-Ansage", { text: phrase, tools: names, repeat: repeatsLeft === 0 });
    this.speakFiller(phrase, gen);
    if (repeatsLeft > 0) {
      this.cancelFillerTimer = this.deps.setTimer(
        () => this.fireFiller(gen, waiting, names, repeatsLeft - 1),
        6000,
      );
    }
  }

  /** Per-Tool-Ansage (falls definiert) vor rotierendem Pool — beides über den Localizer (lokalisiert). */
  private resolveFillerPhrase(names: string[]): string {
    for (const name of names) {
      const tool = this.agent.customTools.find(
        (t) => t.name === name && t.enabled && t.fillerPhrase?.trim(),
      );
      if (tool) return this.localizer?.resolve(`tool.${name}`) ?? tool.fillerPhrase!.trim();
    }
    if (this.localizer) return this.localizer.resolve("filler", this.fillerIndex++);
    // Fallback ohne injizierten Localizer (z. B. Tests): direkter Pool-Zugriff.
    const phrases = this.agent.fillers.phrases;
    return phrases.length ? (phrases[this.fillerIndex++ % phrases.length] ?? "") : "";
  }

  /**
   * Filler sprechen — bewusst NICHT über speak(): setzt kein toolWaitSpoken (sonst würde der
   * Filler seine eigene Wiederholung abwürgen) und geht NICHT in die LLM-Historie (eine
   * assistant-Message zwischen tool_calls und tool-Antworten wäre ein OpenAI-400). Nur ins Transkript.
   */
  private speakFiller(text: string, gen: number): void {
    if (gen !== this.generation || this.closed) return;
    this.ttsGen = gen; // Audio-Gate passieren lassen
    // Filler ist nicht die substanzielle Antwort → aus dem Latenz-Emit heraushalten (A/B sauber).
    // Die Fortsetzung nach der Tool-Antwort wird dafür neu scharf geschaltet (s. runAssistantTurn).
    this.startedSpeakingEmitted = true;
    this.fillerSpokenThisTurn = true;
    const spoken = this.agent.speak.sanitize ? sanitizeForSpeech(text) : text;
    this.clock.queued(spoken);
    this.textSinceFlush = true;
    this.tts.sendText(spoken, this.spokenLanguage?.ofPhrase(spoken));
    this.flushTts();
    this.emit("conversationText", { role: "assistant", content: text });
  }

  private clearFiller(): void {
    this.cancelFillerTimer?.();
    this.cancelFillerTimer = undefined;
  }

  // ── Assistant-Turn (LLM-Loop inkl. Tools) ───────────────────────────────────

  private cancelActiveTurn(unplayedMs?: number): void {
    const spec = this.speculation;
    this.speculation = undefined;
    spec?.resolveConfirmed(); // wartenden Spekulations-Runner wecken (erkennt stale Gen)
    this.generation += 1;
    this.responding = false;
    this.activeAbort?.abort();
    this.activeAbort = undefined;
    const round = this.toolRound;
    this.toolRound = undefined;
    round?.resolve(); // wartende Runde aufwecken — sie erkennt ihre stale Generation selbst
    this.clearFiller(); // laufenden Filler-Timer abbrechen (Barge-in/injectMessage/close)
    const unplayed = unplayedMs ?? this.pendingPlayoutMs?.() ?? 0;
    this.recordSpokenSoFar(unplayed); // erst lesen — clear() verwirft den Zustand
    this.tts.clear(unplayed);
    // Mit dem Verwerfen sind auch offene Flushes erledigt — ihre Quittungen kommen nicht mehr.
    this.flushMarks = [];
    this.textSinceFlush = false;
  }

  /**
   * Beginn einer zusammenhängenden Sprecheinheit — Greeting, injectMessage oder ein
   * Assistententurn. Die Sprechuhr fängt von vorn an.
   *
   * Bewusst NICHT an die Generation gekoppelt: Zwischen Greeting und erstem Turn
   * wechselt sie nicht, das Greeting stünde sonst noch im Text des ersten Turns.
   * Ein Filler während einer Tool-Runde setzt hier NICHT zurück — er gehört zur
   * laufenden Einheit, und sein Audio zählt für die Position mit.
   */
  private startSpeechUnit(): void {
    this.spokenLanguage?.startAnswer();
    this.clock.reset();
    this.flushMarks = [];
    this.textSinceFlush = false;
    this.scriptedUnit = false;
    this.greetingUnit = false;
    this.unitJudged = false;
  }

  /**
   * Ausgehend (0.20.1): Wurde die Begrüßung unterbrochen, ehe sie ankam? Maßstab ist die
   * Sprechuhr — wie beim Kürzen der Historie zählt, was erklungen ist, nicht was gesendet
   * wurde. Fiel der Anrufer ins Wort, bevor überhaupt Audio lief (die Frist bei
   * `firstSpeaker: "callee"` lief Zehntelsekunden vor seinem ersten Wort ab), hat er gar
   * nichts gehört. Gezählt wird am Text, wie er in die Synthese ging (nach dem Putzen).
   */
  private greetingCutShort(unplayedMs: number): boolean {
    if (!this.outbound || !this.greetingUnit || this.greetingRepeated || this.closed) return false;
    if (this.greetingRepeatPending) return false; // schon vorgemerkt (weiterer Turn-Anfang)
    const slice = this.clock.spokenAt(this.clock.emittedMs() - unplayedMs);
    if (slice.complete) return false;
    const announced = this.clock.announcedChars();
    if (announced <= 0 || slice.text.length >= announced * GREETING_HEARD_SHARE) return false;
    this.log.info("Begrüßung unterbrochen, ehe sie ankam — Wiederholung nach dem Turn-Ende", {
      heardChars: slice.text.length,
      chars: announced,
    });
    return true;
  }

  /**
   * Was die Gegenseite vor der Begrüßung sagte, gehört in die Historie — eine laufende
   * Spekulation ist hinfällig, denn auf dieses Turn-Ende folgt die Begrüßung, keine Antwort.
   */
  private takeCalleeWords(transcript: string): void {
    const spec = this.speculation;
    this.speculation = undefined;
    if (spec) this.abortSpeculation(spec);
    const said = transcript.trim();
    if (!said) return;
    this.history.addUser(said);
    this.emit("conversationText", { role: "user", content: said, ...this.independentLanguage() });
  }

  /**
   * Barge-in: festhalten, was der Anrufer WIRKLICH gehört hat (0.12.0).
   *
   * Ohne das fehlt der angefangene Satz vollständig — runAssistantTurn schreibt den
   * Assistententurn erst nach vollständigem LLM-Stream, und hier kehrt der catch
   * vorher zurück. Das Modell weiß dann nicht, dass es gesprochen hat, und fängt im
   * nächsten Turn gern von vorne an.
   *
   * Bewusst NICHT generationsgegated: Gesprochen ist gesprochen (gleiche Begründung
   * wie bei sendFunctionResponse).
   */
  private recordSpokenSoFar(unplayedMs: number): void {
    if (this.closed) return;
    // Ein Werkzeug läuft (0.21.3): Die Ankündigung steht schon im Aufruf, und eine Warteansage
    // gehört nicht in den Verlauf. Zwischen Aufruf und Ergebnis darf nichts stehen.
    if (this.toolsPending()) return;
    // Anbieter mit serverseitigem Truncate melden es selbst (Flux via SpeechInterrupted).
    if (this.tts.reportsSpokenText) return;
    const playedMs = this.clock.emittedMs() - unplayedMs;
    const slice = this.clock.spokenAt(playedMs);
    // Alles Angesagte ist erklungen → es gibt nichts zu kürzen.
    if (slice.complete) return;
    // „Satz.…" liest sich falsch — nach einem Satzzeichen bekommt die Auslassung Luft.
    const text = slice.text ? (/[.!?…]$/u.test(slice.text) ? `${slice.text} …` : `${slice.text}…`) : "…";

    if (this.assistantTurnRecorded) {
      // Der Eintrag steht schon vollständig da (LLM war schneller als die Sprachausgabe)
      // → korrigieren. Steht am Ende eine Tool-Runde, gehört die Kürzung nicht dorthin.
      if (!this.history.replaceLastAssistant(text)) return;
      this.emit("conversationText", { role: "assistant", content: text, replacesPrevious: true });
    } else {
      // Kein Eintrag: Der LLM-Stream wurde mitten drin abgebrochen. Hörte der Anrufer
      // gar nichts, gibt es auch nichts festzuhalten.
      if (!slice.text) return;
      this.history.addAssistant(text);
      this.assistantTurnRecorded = true;
      this.emit("conversationText", { role: "assistant", content: text });
    }
    this.log.debug("Barge-in: tatsächlich gesprochener Text", {
      chars: text.length,
      playedMs: Math.round(playedMs),
      corrected: this.assistantTurnRecorded,
    });
  }

  /** Bestätigtes EndOfTurn: Gate öffnen, gepufferte Sätze sprechen, Latenz ab JETZT messen. */
  private confirmSpeculation(spec: Speculation): void {
    spec.open = true;
    this.toolAnswerOwed = false; // dieser Turn beantwortet auch ein Werkzeugergebnis (0.21.3)
    this.eotAt = Date.now();
    // Token kamen ggf. schon vor dem bestätigten Turn-Ende → ttt nicht negativ ausweisen.
    if (this.firstTokenAt && this.firstTokenAt < this.eotAt) this.firstTokenAt = this.eotAt;
    for (const s of spec.buffer.splice(0)) this.speak(s, spec.gen);
    spec.resolveConfirmed();
  }

  /** Spekulation verwerfen (TurnResumed/abweichendes Transkript) — es wurde nie Audio erzeugt. */
  private abortSpeculation(spec: Speculation): void {
    if (spec.gen === this.generation) this.generation += 1;
    this.responding = false;
    spec.abort?.abort();
    spec.resolveConfirmed();
  }

  private async runAssistantTurn(gen: number, spec?: Speculation): Promise<void> {
    if (gen !== this.generation || this.closed) return;
    // Nie eine Anfrage mit einem Aufruf ohne Ergebnis (0.21.3), gleich auf welchem Weg der Turn
    // hierher kam. Die Antwort bleibt geschuldet und beginnt mit dem Ergebnis.
    if (this.toolsPending()) {
      if (!spec) this.toolAnswerOwed = true;
      this.log.warn("Antwort zurückgestellt — ein Werkzeugergebnis fehlt noch");
      return;
    }
    if (!spec) this.toolAnswerOwed = false;
    this.responding = true;
    // Spekulativ: Latenz erst ab dem BESTÄTIGTEN Turn-Ende messen (confirmSpeculation).
    this.eotAt = spec ? 0 : Date.now();
    this.firstTokenAt = 0;
    this.firstSentenceAt = 0;
    this.startedSpeakingEmitted = false;
    this.assistantTurnRecorded = false;
    this.startSpeechUnit();
    this.fillerSpokenThisTurn = false;
    this.llmDone = false;

    const abort = new AbortController();
    this.activeAbort = abort;
    if (spec) spec.abort = abort;
    let firstRound = true;

    try {
      // Tool-Loop: LLM-Runden, bis eine Antwort ohne tool_calls kommt.
      for (;;) {
        // VOR dem Zerleger: Zeilenumbrüche zu Satzgrenzen. Eine Aufzählung hat sonst keine,
        // der Zerleger hielte sie bis zum Stream-Ende zurück, und der Sprechbeginn verschöbe
        // sich um die gesamte Antwortdauer. Die eigentliche Säuberung folgt in speak().
        const normalizeBreaks = this.agent.speak.sanitize
          ? createBreakNormalizer()
          : (delta: string) => delta;
        // Zerleger und Modell gehören zum GEGLÜCKTEN Versuch: eine gescheiterte Stufe
        // darf der nächsten keinen halben Satz vererben.
        let chunker = createSentenceChunker(config.native.minSentenceChars);
        const runStage = async (
          stage: ModelStage,
          emitted: { value: boolean },
        ): Promise<LlmStreamResult> => {
          chunker = createSentenceChunker(config.native.minSentenceChars);
          return this.deps.streamLlm(
            {
              baseUrl: config.llm.requestyBaseUrl,
              apiKey: config.llm.requestyApiKey,
              model: stage.model,
              // Spekulative Runde 1: User-Turn nur im Request, NICHT in der Historie —
              // die wird erst beim bestätigten EndOfTurn nachgezogen.
              messages:
                spec && firstRound
                  ? [...this.history.messages(), { role: "user" as const, content: spec.transcript }]
                  : this.history.messages(),
              ...(this.tools.length ? { tools: this.tools } : {}),
              // Modell-Eigenheiten gelten je Stufe, nicht für die Kette als Ganzes.
              ...(modelSupportsTemperature(stage.model)
                ? { temperature: this.agent.think.temperature }
                : {}),
              // Ebenso das Nachdenken (0.21.8): Was ein Modell schnell macht, bremst das nächste.
              ...(stage.reasoning ? { reasoningEffort: stage.reasoning } : {}),
              promptCache: config.llm.promptCache,
              firstTokenTimeoutMs: config.llm.firstTokenTimeoutMs,
              signal: abort.signal,
            },
            (delta) => {
              if (gen !== this.generation) return;
              // Ab hier ist die Stufe verbindlich: was gepuffert oder gesprochen wurde,
              // lässt sich durch ein Ausweichmodell nicht mehr sauber ersetzen.
              emitted.value = true;
              if (!this.firstTokenAt) this.firstTokenAt = Date.now();
              for (const sentence of chunker.push(normalizeBreaks(delta))) {
                // TTS-Gate der Spekulation: puffern, bis das Turn-Ende bestätigt ist.
                if (spec && !spec.open) spec.buffer.push(sentence);
                else this.speak(sentence, gen);
              }
            },
          );
        };
        // Verbucht wird in streamOverChain — dort, wo der Stream endet.
        const result = await this.streamOverChain(this.chain, runStage, abort);
        if (gen !== this.generation || this.closed) return;
        if (spec && firstRound && !spec.open) {
          // Nichts darf nach außen (TTS/Historie/Tools), bevor das EndOfTurn bestätigt.
          await spec.confirmed;
          if (gen !== this.generation || this.closed) return;
        }
        firstRound = false;

        const rest = chunker.flush();
        if (rest) this.speak(rest, gen);
        // Auch vor einer Tool-Wartezeit flushen: „Einen Moment, ich schaue nach" soll raus.
        this.flushTts();

        if (result.toolCalls.length) {
          this.history.addAssistantToolCalls(result.content, result.toolCalls);
          if (result.content) {
            this.assistantTurnRecorded = true;
            this.emit("conversationText", { role: "assistant", content: result.content });
          }
          const done = new Promise<void>((resolve) => {
            this.toolRound = { gen, pending: new Set(result.toolCalls.map((t) => t.id)), resolve };
          });
          this.emit("functionCallRequest", {
            functions: result.toolCalls.map((t) => ({
              id: t.id,
              name: t.function.name,
              argumentsJson: t.function.arguments,
              clientSide: true,
            })),
          });
          // Timer-Filler: droht während einer langsamen customTool/MCP-Runde Stille, spricht
          // der Agent nach delayMs eine kurze (lokalisierte) Ansage. NICHT bei end_call
          // (Runde nie beantwortet) / transfer_call (Modell kündigt selbst an).
          this.toolWaitSpoken = false;
          if (this.agent.fillers.enabled && this.isFillableRound(result.toolCalls)) {
            this.armFiller(gen, this.toolRound!, result.toolCalls, result.content);
          }
          // end_call-Muster: der callHandler beantwortet end_call bewusst NICHT —
          // die Runde bleibt offen, der Abschied ist bereits in der TTS, der Hangup
          // kommt drain-basiert. cancelActiveTurn()/close() weckt uns auf.
          await done;
          this.clearFiller();
          if (gen !== this.generation || this.closed) return;
          if (this.fillerSpokenThisTurn) {
            // Messung für die Fortsetzung neu scharf schalten. `eotAt` bleibt stehen — `total`
            // ist bewusst die volle Wartezeit des Anrufers inklusive Tool; ttt/tts der ersten
            // Runde wären hier veraltet und werden ab dieser Runde neu genommen.
            this.startedSpeakingEmitted = false;
            this.firstTokenAt = 0;
            this.firstSentenceAt = 0;
          }
          continue;
        }

        this.history.addAssistant(result.content);
        if (result.content) {
          this.assistantTurnRecorded = true;
          this.emit("conversationText", { role: "assistant", content: result.content });
        }
        this.llmDone = true;
        this.responding = false;
        return;
      }
    } catch (err) {
      // Tote Spekulation freigeben — das bestätigte EndOfTurn startet dann normal neu.
      if (spec && this.speculation === spec) this.speculation = undefined;
      // Barge-in/verworfene Spekulation: bewusst verworfen (gezählt in streamOverChain).
      if ((err as Error).name === "AbortError") return;
      this.responding = false;
      if (gen !== this.generation || this.closed) return;
      this.llmUsage.errors += 1;
      this.log.warn("LLM-Turn fehlgeschlagen — zurück zu Listening", { err: String(err) });
      this.emit("error", `LLM: ${String(err)}`);
    } finally {
      this.clearFiller(); // Absicherung: kein Filler-Timer überlebt das Turn-Ende
      if (this.activeAbort === abort) this.activeAbort = undefined;
    }
  }

  /**
   * Eine LLM-Runde über die Modellkette (0.18.0). Stufe n+1 wird nur versucht,
   * solange **noch kein Text an die Sprachausgabe gegangen ist** — danach hat der
   * Anrufer bereits einen Halbsatz gehört, und ein Modellwechsel würde ihn mitten
   * im Satz überschreiben. Ein Barge-in-Abbruch beendet die Kette sofort.
   */
  private async streamOverChain(
    chain: ModelStage[],
    runStage: (stage: ModelStage, emitted: { value: boolean }) => Promise<LlmStreamResult>,
    abort: AbortController,
  ): Promise<LlmStreamResult> {
    if (!chain.length) throw new Error("LLM: keine Modellangabe");
    let last: unknown;
    for (let stage = 0; stage < chain.length; stage++) {
      const current = chain[stage] as ModelStage;
      const model = current.model;
      const emitted = { value: false };
      // Jeder Ausgang wird hier verbucht — geglückt, abgebrochen, gescheitert — und zwar im
      // selben Schritt, in dem der Stream llmInFlight verlässt (finally). Ein getUsage()
      // zwischen beidem sähe ihn sonst in keiner Zahl.
      this.llmInFlight += 1;
      try {
        const result = await runStage(current, emitted);
        this.recordUsage(model, result);
        if (stage > 0) {
          this.llmUsage.fallbacks += 1;
          this.log.warn("Ausweichmodell hat geantwortet", {
            model,
            stage: stage + 1,
            primaer: chain[0]?.model,
          });
        }
        return result;
      } catch (err) {
        last = err;
        if (abort.signal.aborted || (err as Error)?.name === "AbortError") {
          this.llmUsage.aborted += 1;
          throw err;
        }
        // Schon gesprochen oder letzte Stufe: kein Ausweichen mehr möglich.
        if (emitted.value || stage === chain.length - 1) throw err;
        this.llmUsage.errors += 1;
        this.log.warn("Modellstufe fehlgeschlagen — nächste Stufe der Kette", {
          model,
          stage: stage + 1,
          next: chain[stage + 1]?.model,
          err: String(err),
        });
      } finally {
        this.llmInFlight -= 1;
      }
    }
    throw last;
  }

  /**
   * Mengen eines geglückten Streams verbuchen — Turn wie Tool-Runde. Auch dann, wenn die
   * Generation inzwischen veraltet ist: Der Stream ist durchgelaufen und wird berechnet,
   * ob seine Antwort noch gesprochen wird oder nicht.
   */
  private recordUsage(model: string, result: LlmStreamResult): void {
    this.llmUsage.model = model;
    this.llmUsage.requests += 1;
    const u = result.usage;
    if (!u) return;
    this.llmUsage.promptTokens += u.promptTokens ?? 0;
    this.llmUsage.cachedPromptTokens += u.cachedTokens ?? 0;
    this.llmUsage.cacheWriteTokens += u.cacheWriteTokens ?? 0;
    this.llmUsage.completionTokens += u.completionTokens ?? 0;
    this.llmUsage.reasoningTokens += u.reasoningTokens ?? 0;
    this.log.debug("LLM-Nutzung", {
      model,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      reasoningTokens: u.reasoningTokens,
      cachedTokens: u.cachedTokens,
      cacheWriteTokens: u.cacheWriteTokens,
    });
    // Caching an, Praefix aber zu kurz: die API ignoriert den Breakpoint
    // kostenneutral — ohne Hinweis sucht man den ausbleibenden Effekt im Code.
    if (
      !this.cacheDiagLogged &&
      config.llm.promptCache &&
      !u.cachedTokens &&
      !u.cacheWriteTokens &&
      promptCacheBelowMinimum(this.history.messages(), model, true, this.tools)
    ) {
      this.cacheDiagLogged = true;
      this.log.info("Prompt-Caching wirkungslos: System-Prompt unter Mindestlaenge", {
        model,
        promptTokens: u.promptTokens,
      });
    }
  }
}
