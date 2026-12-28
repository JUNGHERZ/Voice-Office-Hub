/**
 * Provider-neutrale Voice-Session-Schnittstelle.
 *
 * Der callHandler spricht ausschließlich gegen `VoiceAgentSession` — welcher Anbieter
 * dahinter steht (Deepgram heute; ElevenLabs, OpenAI Realtime, Grok, NativeSession später),
 * entscheidet die Factory (voice/factory.ts) anhand von `agent.voiceProvider`.
 *
 * Dieses Modul importiert bewusst nichts (zyklenfrei): db-Schicht, Tools und Adapter
 * hängen alle hierauf.
 */

/** Alle geplanten Provider (Roadmap); implementiert ist davon nur ein Teil. */
export const VOICE_PROVIDERS = [
  "deepgram",
  "elevenlabs",
  "openai-realtime",
  "grok",
  "native",
  "duplex",
] as const;
export type VoiceProvider = (typeof VOICE_PROVIDERS)[number];

/** Nur diese Werte sind im Agent-Schema zugelassen (DB weist Nichtlauffähiges beim Speichern ab). */
export const IMPLEMENTED_VOICE_PROVIDERS: readonly VoiceProvider[] = ["deepgram", "native", "duplex"];

/**
 * Tool-/Function-Definition für den Think-Schritt (JSON-Schema-Parameter).
 * Provider-neutral; `endpoint` ist für server-side-Ausführung durch den Provider reserviert
 * (aktuell ungenutzt — wir dispatchen client_side in der Engine).
 */
export interface FunctionDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  endpoint?: { url: string; method?: string; headers?: Record<string, string> };
}

/** Ein Transkript-Turn (User oder Agent), wie ihn der Provider liefert. */
export interface VoiceConversationText {
  role: "user" | "assistant";
  content: string;
  /**
   * Von der Spracherkennung ERMITTELTE Sprache dieses Turns (0.16.0, nur Anrufer,
   * nur Flux). Zweitmeinung neben der Stopwort-Heuristik über dem Text — bei einem
   * Widerspruch bewegt eine Textabweichung die Gesprächssprache nicht mehr.
   */
  sttLanguage?: string;
  /**
   * true = ersetzt den letzten Agenten-Eintrag, statt einen neuen anzuhängen
   * (Sprechuhr: der Turn stand schon vollständig im Protokoll, gehört wurde weniger).
   */
  replacesPrevious?: boolean;
}

/** Ein einzelner Function-Call-Wunsch des Providers (Argumente als roher JSON-String). */
export interface VoiceFunctionCall {
  id: string;
  name: string;
  argumentsJson: string;
  /** true = die Engine führt aus (Standardmodell); false = der Provider ruft selbst auf. */
  clientSide: boolean;
}

export interface VoiceFunctionCallRequest {
  functions: VoiceFunctionCall[];
}

/**
 * Verbrauchsdaten der Session (sofern der Adapter sie kennt) — Grundlage der
 * Pro-Anruf-Kostenrechnung. Heute liefert nur die NativeSession Werte (dort
 * senden WIR den TTS-Text und kennen die Abrechnungsbasis zeichengenau);
 * gebündelte Provider (Deepgram-Agent) sprechen intern → undefined.
 */
export interface VoiceSessionUsage {
  ttsProvider?: string;
  ttsModel?: string;
  ttsCharacters?: number;
  ttsCredits?: number;
  /**
   * Vom TTS-Anbieter abgerechnete Audiozeit in Sekunden (0.19.5) — nur bei Anbietern, die
   * nach Zeit abrechnen und sie melden (heute KugelAudio), sonst undefined.
   */
  ttsAudioSeconds?: number;
  /**
   * LLM-Mengen der Session (0.10.0) — nur auf dem `native`-Pfad. Beim gebündelten
   * Voice-Agent denkt der Anbieter selbst und meldet keine Token; die Felder bleiben dort
   * leer, und die Abrechnungsbasis ist dort ohnehin die Gesprächsdauer.
   *
   * `llmModel` ist das TATSÄCHLICH benutzte Modell (nach Anwendung der Defaults), nicht das
   * womöglich leere Feld am Agenten — sonst wäre es genau dort leer, wo die Modellwahl
   * bewusst der Engine überlassen wurde.
   */
  llmModel?: string;
  llmPromptTokens?: number;
  /** Anteil der Prompt-Token, der aus dem Cache kam (billiger, siehe LLM_PROMPT_CACHE). */
  llmCachedPromptTokens?: number;
  /**
   * Anteil der Prompt-Token, der beim Anbieter neu in den Cache geschrieben wurde (0.18.2).
   * Wie `llmCachedPromptTokens` eine TEILMENGE von `llmPromptTokens`, nicht zusätzlich. Das
   * Anlegen kostet bei Claude rund 125 % des Eingabepreises (ein Treffer rund 10 %) — ohne
   * dieses Feld rechnet man die geschriebenen Token zum Normalpreis. Nur gesetzt, wenn > 0.
   */
  llmCacheWriteTokens?: number;
  llmCompletionTokens?: number;
  /**
   * Anteil der Ausgabe-Token, den das Modell zum Nachdenken brauchte (0.21.8). Eine TEILMENGE
   * von `llmCompletionTokens`, nicht zusätzlich. Ohne diese Zahl ist ein nachdenkendes Modell in
   * den Messwerten nur ein langsames. Nur gesetzt, wenn > 0.
   */
  llmReasoningTokens?: number;
  /** Anzahl LLM-Aufrufe: Turns UND Tool-Runden. */
  llmRequests?: number;
  /**
   * LLM-Streams, die vor ihrem Ergebnis endeten (0.18.2): verworfene Spekulation, Barge-in,
   * eine eingeschobene Ansage — und ein Stream, der beim Auflegen noch lief. Die Eingabe
   * berechnet der Anbieter trotzdem, Mengen meldet er dafür aber keine; sie stecken deshalb
   * in keinem der Token-Felder. Schätzung: `llmAbortedRequests × llmPromptTokens / llmRequests`.
   * Nur gesetzt, wenn > 0.
   */
  llmAbortedRequests?: number;
  /**
   * Gescheiterte LLM-Versuche (0.18.0) — auch die, die eine Ausweichstufe aufgefangen
   * hat. Ohne dieses Feld ist ein Anbieterausfall im Anrufprotokoll unsichtbar: Der
   * Anruf endet regulär, und nur eine Logzeile hätte davon gewusst.
   */
  llmErrors?: number;
  /**
   * Runden, die eine AUSWEICHSTUFE der Modellkette beantwortet hat (0.18.0). Steht hier
   * eine Zahl, hat das Primärmodell in diesem Anruf versagt — `llmModel` nennt dann das
   * Modell der zuletzt erfolgreichen Stufe.
   */
  llmFallbacks?: number;
}

/** Latenz-Angaben des Providers zum Sprechbeginn (sofern geliefert), in Sekunden. */
export interface VoiceAgentLatency {
  total?: number;
  tts?: number;
  ttt?: number;
}

export interface VoiceAgentSessionEvents {
  /** Transportverbindung steht (providerintern; vor `welcome`). */
  open: () => void;
  /** Provider hat die Session bestätigt (Payload: provider-eigene Session-/Request-ID). */
  welcome: (providerSessionId: string) => void;
  /** Provider hat die Konfiguration übernommen. */
  settingsApplied: () => void;
  /** TTS-Audio des Agenten (rohes PCM im systemweiten Format, siehe config.audio). */
  audio: (chunk: Buffer) => void;
  conversationText: (ev: VoiceConversationText) => void;
  functionCallRequest: (ev: VoiceFunctionCallRequest) => void;
  /** Anrufer spricht (auch während der Agent spricht → Barge-in-Trigger). */
  userStartedSpeaking: () => void;
  agentStartedSpeaking: (latency: VoiceAgentLatency) => void;
  agentAudioDone: () => void;
  /**
   * Mailbox (0.21.2, nur native Kaskade, nur Aufträge mit `voicemail`): `detected` = die
   * Gegenseite ist eine Mailbox, die Ansage läuft noch. `message` = die Nachricht wird jetzt
   * gesprochen, danach auflegen. `hangup` = auflegen ohne Nachricht.
   */
  voicemail: (step: "detected" | "message" | "hangup") => void;
  error: (description: string) => void;
  close: (code: number) => void;
}

/**
 * Eine Voice-Session pro Anruf. Lebenszyklus: Konstruktion ist inert (keine I/O),
 * `start()` verbindet und übermittelt die Konfiguration, `close()` beendet.
 * Encoding/KeepAlive/Wire-Format sind Sache des jeweiligen Adapters.
 */
export interface VoiceAgentSession {
  /** Verbindet zum Provider; resolved, sobald die Session sendebereit ist. */
  start(): Promise<void>;
  /** Anrufer-Audio (rohes PCM) an den Provider streamen. */
  sendAudio(chunk: Buffer): void;
  /** Ergebnis eines client_side-Function-Calls zurückmelden (id = Korrelation). */
  sendFunctionResponse(id: string, name: string, result: unknown): void;
  /** Den Agenten eine vorgegebene Nachricht sprechen lassen (z. B. Transfer-Fehlschlag). */
  injectMessage(message: string): void;
  /**
   * Der Session sagen, welche Sprache im Gespräch gesprochen wird (0.17.0). Danach richten sich
   * die Erkennung und seit 0.21.11 die Sprachausgabe (Zahlen, Daten, Preise).
   *
   * Aufgerufen wird das vom callHandler, sobald der Localizer die Sprache
   * AUTORITATIV bestimmt hat (LLM über das Gesprächsfenster). Bewusst diese
   * Richtung: Der Sprach-Hinweis der Erkennung verbiegt ihre eigene Sprachausgabe —
   * ein Regelkreis, der auf dieses Signal hört, bestätigt nur sich selbst.
   *
   * Optional: Der gebündelte Voice-Agent-Pfad kennt keinen solchen Schalter.
   */
  setConversationLanguage?(lang: string): void;
  /** Verbrauch der Session (TTS-Zeichen/Credits), sofern der Adapter ihn kennt. */
  getUsage?(): VoiceSessionUsage | undefined;
  close(): void;
  on<E extends keyof VoiceAgentSessionEvents>(event: E, listener: VoiceAgentSessionEvents[E]): this;
}
