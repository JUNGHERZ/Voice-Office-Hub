/**
 * KugelAudio-Streaming-TTS (elbic, vormals KugelAudio) über den nativen Endpoint
 * `/ws/tts/stream`. Gleiche Schnittstelle wie die übrigen WS-Adapter (sendText/flush/clear,
 * Events audio/flushed/error/close).
 *
 * Warum nativ und nicht die ElevenLabs-kompatible Schicht (`/11labs/v1/…/stream-input`),
 * die ElevenLabsTtsStream unverändert bedienen könnte? Die Compat-Schicht schließt den
 * Socket nach jedem Stream, kennt kein serverseitiges Abbrechen und kein Turn-Ende.
 * Nativ gibt es alle drei:
 *
 *   Config  einmal je Verbindung (voice_id, model_id, sample_rate, language, speed); sie gilt
 *           für alle folgenden Turns
 *   Sprache {"update_settings":{"language":"en"}}  gilt ab dem nächsten Turn (0.21.11)
 *   Text    {"text":"… "}   der Server puffert und synthetisiert jeden Satz, sobald er endet
 *   Flush   {"flush":true}  beendet den Turn: Audio … {"final":true} → {"session_closed":true,usage}
 *   Cancel  {"cancel":true} → {"interrupted":true}; der Socket bleibt offen (Barge-in ohne Reconnect)
 *
 * Live geprüft am 2026-12-08 (api.eu.elbic.com, kugel-3.5, 8 kHz):
 *  - `interrupted` kommt rund 40 ms nach dem Cancel, auch ohne laufenden Turn. Dazwischen kann
 *    noch ein Audio-Frame des alten Turns eintreffen → Quarantäne bis zur Bestätigung (Schicht 1,
 *    wie Auras "Cleared"). Text, der direkt nach dem Cancel kommt, verarbeitet der Server erst
 *    danach; sein Audio folgt also sicher auf `interrupted`.
 *  - Eine Verbindung übersteht 70 s Leerlauf ohne erneute Config. Schließt der Server trotzdem,
 *    verbindet sendText() lazy neu und sendet die Config erneut.
 *  - `generation_started` meldet den Text eines Stücks erst NACH der Normalisierung ("14:30 Uhr"
 *    → "vierzehn Uhr dreißig", Telefonnummern mit `<|break_500|>`-Pausen) und überholt das Audio
 *    des vorigen Stücks. Für die Sprechuhr taugt das nicht: In die Historie gehört der Wortlaut
 *    des Modells (dieselbe Regel wie bei ElevenLabs' `alignment`). Der Adapter meldet deshalb
 *    keine `segment`-Events; die Uhr zählt wie bei Aura über die Sprechrate und kalibriert sich
 *    am `final` des ersten ungestörten Turns.
 *  - Uhrzeiten, Daten und Preise liest der Server in der Sprache vor, die man ihm nennt. Ohne
 *    Angabe rät er je Satz und bleibt gern beim Deutschen („sieben января в vierzehn Uhr
 *    dreißig“). Die Session nennt deshalb zu jedem Text seine Sprache (spokenLanguage.ts). Weil
 *    sie für einen ganzen Turn gilt, beendet der Adapter ihn bei einem Wechsel und beginnt einen
 *    neuen; hörbar ist das nicht, der Server ist dem Abspielen voraus (gemessen am 28.12.2026).
 *  - Ein Cancel trifft nur den laufenden Turn. Ein zweiter, der schon beim Server liegt, wird
 *    danach trotzdem gesprochen (gemessen am 28.12.2026). Es liegt deshalb nie mehr als ein Turn
 *    dort, der nächste wartet hier auf das `final` des vorigen.
 *  - Abgerechnet wird erzeugte Audiozeit (session_closed.usage: 1,39 ct für 15,9 s, also
 *    0,0525 €/min), nicht Zeichen. `usage()` meldet wie alle Adapter die gesendeten Zeichen und
 *    dazu die gemeldete Audiozeit (`metrics.ttsAudioSeconds`, 0.19.5); dieselbe Zahl steht beim
 *    Schließen im Log. Abgebrochene Turns melden keine usage.
 */
import { EventEmitter } from "node:events";

import WebSocket from "ws";

import { logger } from "../util/logger.js";
import { baseLanguage } from "./spokenLanguage.js";
import type { TtsStreamEvents } from "./ttsStream.js";
import type { TtsUsage } from "./types.js";

export const KUGEL_DEFAULT_MODEL = "kugel-3.5";

/** Ausgaberaten, die der Server liefert (24 kHz nativ, alle übrigen per Resampling). */
const KUGEL_SAMPLE_RATES = [8000, 16000, 22050, 24000, 44100];

/** Erlaubter Bereich für speed laut API; Werte außerhalb weist der Server ab. */
const SPEED_MIN = 0.8;
const SPEED_MAX = 1.2;

/**
 * Sicherheitsnetz, falls `interrupted` ausbleibt (gemessen: ~40 ms). Danach wird die
 * Quarantäne aufgehoben, damit ein Protokollfehler nicht den Rest des Anrufs stummschaltet.
 */
const CANCEL_ACK_TIMEOUT_MS = 2_000;

/**
 * Sicherheitsnetz, falls das `final` eines Turns ausbleibt, auf das der nächste wartet: So lange
 * ohne jede Nachricht, dann neu verbinden. Sonst bliebe der Agent für den Rest des Anrufs stumm.
 */
const DEFAULT_TURN_STALL_MS = 3_000;

/** Sprachen, die der Server annimmt. Jeden anderen Code weist er mit einem Fehler ab, auch „en-US“. */
const KUGEL_LANGUAGES = new Set(
  (
    "ar bg bn cs da de el en es fa fi fr he hi hr hu id it ja ko ms nl no pl pt ro ru sk sl sr sv ta th tr uk ur vi " +
    "yue zh"
  ).split(" "),
);

/** Gleichbedeutende oder nächstverwandte Codes: Norwegisch, Hebräisch (alt), Bosnisch. */
const LANGUAGE_ALIASES: Record<string, string> = { nb: "no", nn: "no", iw: "he", bs: "hr" };

/** Sprachcode, wie KugelAudio ihn versteht, oder undefined, wenn es die Sprache dort nicht gibt. */
export function kugelLanguage(code: string | undefined): string | undefined {
  const base = baseLanguage(code);
  if (!base) return undefined;
  const lang = LANGUAGE_ALIASES[base] ?? base;
  return KUGEL_LANGUAGES.has(lang) ? lang : undefined;
}

export function kugelCanServe(sampleRate: number): boolean {
  return KUGEL_SAMPLE_RATES.includes(sampleRate);
}

/** Numerische Stimm-IDs gehen als Zahl auf die Leitung (so dokumentiert), alles andere unverändert. */
export function kugelVoiceId(id: string): number | string {
  return /^\d+$/.test(id) ? Number(id) : id;
}

/** wss://host → https://host (REST-Basis für die Stimmliste). */
export function kugelRestBase(baseUrl: string): string {
  return baseUrl.replace(/^ws(s?):\/\//, "http$1://").replace(/\/$/, "");
}

export interface KugelTtsOptions {
  /** Basis bis zum Host, z. B. wss://api.eu.elbic.com (Tests zeigen auf den Loopback-Server). */
  baseUrl: string;
  apiKey: string;
  voiceId: string;
  modelId: string;
  /** Muss zur System-Sample-Rate passen; das Format ist immer PCM16 little-endian. */
  sampleRate: number;
  /** Sprache zu Beginn (ISO-639-1). `sendText` kann sie ändern; ohne Angabe rät der Server je Satz. */
  language?: string;
  /** 0.8–1.2; Werte außerhalb werden geklemmt (warn-Log). */
  speed?: number;
}

/** Auftrag an den Server, in Reihenfolge: ein Textstück mit seiner Sprache oder ein Turn-Ende. */
type KugelOp = { text: string; language?: string } | { flush: true };

/** Der Turn, der beim Server liegt: Text gesendet, `final` noch nicht da. */
interface KugelTurn {
  /** Flush gesendet (oder vom Server selbst beendet). Weiterer Text gehört in den nächsten Turn. */
  ended: boolean;
  /** Das `final` nach außen melden? Nicht, wenn der Adapter nur wegen der Sprache geteilt hat. */
  report: boolean;
}

interface KugelMessage {
  audio?: string;
  enc?: string;
  final?: boolean;
  session_closed?: boolean;
  usage?: { audio_seconds?: number; cost_cents?: number | null; cost_unavailable?: boolean };
  interrupted?: boolean;
  warning?: string;
  error?: string;
  error_code?: string;
}

export declare interface KugelTtsStream {
  on<E extends keyof TtsStreamEvents>(event: E, listener: TtsStreamEvents[E]): this;
  emit<E extends keyof TtsStreamEvents>(event: E, ...args: Parameters<TtsStreamEvents[E]>): boolean;
}

export class KugelTtsStream extends EventEmitter {
  private ws?: WebSocket;
  private connecting?: Promise<void>;
  private closed = false;
  /** Erst nach dem ersten erfolgreichen open emittet wire() error/close. */
  private everOpened = false;
  /** Was noch nicht gesendet ist: Die Verbindung steht noch nicht, oder der vorige Turn läuft. */
  private queue: KugelOp[] = [];
  /** Höchstens einer: Nur so trifft ein Cancel alles, was noch zu hören wäre. */
  private turn?: KugelTurn;
  /** Sprache, die der Server für den nächsten Turn eingestellt hat. */
  private language?: string;
  /** Seit wann der Server schweigt: letzte Nachricht oder, wenn es später war, unser Turn-Ende. */
  private quietSince = 0;
  private stallTimer?: NodeJS.Timeout;
  /** Cancel gesendet, `interrupted` noch nicht da → Audio-Frames verwerfen. */
  private cancelling = false;
  private cancelTimer?: NodeJS.Timeout;
  private encWarned = false;
  /** Tatsächlich gesendete Zeichen (gedroppte pending-Texte zählen nicht). */
  private charactersSent = 0;
  /** Zahlen des Anbieters aus session_closed.usage — nur sauber beendete Turns. */
  private readonly billed = { turns: 0, audioSeconds: 0, costCents: 0, costUnavailable: 0 };
  private droppedFrames = 0;
  private readonly speed?: number;
  private readonly log;

  constructor(
    private readonly opts: KugelTtsOptions,
    callId: string,
    /** Nur Tests setzen eine kürzere Frist. */
    private readonly stallMs: number = DEFAULT_TURN_STALL_MS,
  ) {
    super();
    this.log = logger.child({ mod: "native-tts-kugel", callId });
    this.language = kugelLanguage(opts.language);
    if (opts.speed !== undefined) {
      const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, opts.speed));
      if (clamped !== opts.speed) {
        this.log.warn("speak.speed außerhalb 0.8–1.2 — geklemmt", { speed: opts.speed, clamped });
      }
      this.speed = clamped;
    }
  }

  buildUrl(): string {
    return `${this.opts.baseUrl.replace(/\/$/, "")}/ws/tts/stream`;
  }

  /** Config-Nachricht; gilt für alle Turns dieser Verbindung, die Sprache bis zum nächsten Wechsel. */
  configMessage(): Record<string, unknown> {
    return {
      voice_id: kugelVoiceId(this.opts.voiceId),
      model_id: this.opts.modelId,
      sample_rate: this.opts.sampleRate,
      ...(this.language ? { language: this.language } : {}),
      ...(this.speed !== undefined ? { speed: this.speed } : {}),
    };
  }

  async start(): Promise<void> {
    if (this.closed) return;
    await this.connect();
  }

  private connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve();
    this.connecting ??= new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.buildUrl(), {
        headers: { Authorization: `Bearer ${this.opts.apiKey}` },
      });
      this.ws = ws;
      this.wire(ws);
      const onOpen = () => {
        cleanup();
        this.connecting = undefined;
        this.everOpened = true;
        // Neue Verbindung = frischer Zustand: kein Turn, keine offene Bestätigung.
        this.dropTurn();
        this.endQuarantine();
        // Wartet schon Text, gilt gleich seine Sprache; das spart die Umstellung danach.
        for (const op of this.queue) {
          if (!("text" in op)) continue;
          this.language = op.language ?? this.language;
          break;
        }
        this.send(this.configMessage());
        this.pump();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        this.connecting = undefined;
        reject(new Error(`KugelAudio-TTS-Verbindung fehlgeschlagen: ${err.message}`));
      };
      const onClose = (code: number) => {
        cleanup();
        this.connecting = undefined;
        reject(new Error(`KugelAudio-TTS-Verbindung vor open geschlossen (Code ${code})`));
      };
      const cleanup = () => {
        ws.off("open", onOpen);
        ws.off("error", onError);
        ws.off("close", onClose);
      };
      ws.on("open", onOpen);
      ws.on("error", onError);
      ws.on("close", onClose);
    });
    return this.connecting;
  }

  private wire(ws: WebSocket): void {
    let opened = false;
    ws.on("open", () => (opened = true));
    ws.on("message", (data: Buffer) => {
      if (this.ws !== ws) return; // Nachzügler einer ersetzten Verbindung
      this.quietSince = Date.now();
      let msg: KugelMessage;
      try {
        msg = JSON.parse(data.toString()) as KugelMessage;
      } catch {
        return;
      }
      if (typeof msg.audio === "string") {
        if (this.cancelling) {
          this.droppedFrames += 1;
          return;
        }
        if (msg.enc && msg.enc !== "pcm_s16le" && !this.encWarned) {
          this.encWarned = true;
          this.log.error("KugelAudio liefert unerwartete Kodierung", { enc: msg.enc });
        }
        if (msg.audio.length) this.emit("audio", Buffer.from(msg.audio, "base64"));
        return;
      }
      if (msg.interrupted === true) {
        // Den Turn hat clear() schon vergessen; Text danach gehört bereits zum neuen.
        this.endQuarantine();
        return;
      }
      if (msg.final === true) {
        // In der Quarantäne gehört ein `final` zum abgebrochenen Turn (er war schon fertig,
        // als das Cancel ankam) — weder zählen noch als Turn-Ende melden.
        if (this.cancelling) return;
        // Letztes Audio-Frame des Turns ist da — das verlässliche Turn-Ende.
        const report = this.turn?.report ?? true;
        this.dropTurn();
        if (report) this.emit("flushed", undefined);
        this.pump();
        return;
      }
      if (msg.session_closed === true) {
        this.recordUsage(msg.usage);
        return;
      }
      if (msg.warning) {
        // Heute nur das Auto-Flush nach 5 s ohne Text (z. B. lange Tool-Pause mitten im Turn):
        // Der Server hat den Turn selbst beendet, weiterer Text eröffnet einen neuen.
        if (this.turn) this.turn.ended = true;
        this.log.warn("KugelAudio-Hinweis", { warning: msg.warning });
        return;
      }
      if (msg.error) {
        this.log.warn("KugelAudio-Meldung", { error: msg.error, code: msg.error_code });
      }
    });
    ws.on("error", (err) => {
      if (this.everOpened && !this.closed) this.emit("error", String(err));
    });
    ws.on("close", (code) => {
      if (this.ws === ws) {
        this.ws = undefined;
        this.dropTurn();
        this.endQuarantine();
      }
      if (this.everOpened && !this.closed) this.emit("close", code);
      // Was auf das Ende des verlorenen Turns wartete, geht über eine neue Verbindung hinaus. Nur,
      // wenn diese stand: Ist der Anbieter nicht zu erreichen, würde daraus eine Dauerschleife.
      if (opened) this.pump();
    });
  }

  private recordUsage(u: KugelMessage["usage"]): void {
    if (!u || !(Number(u.audio_seconds) > 0)) return; // leere Session (close ohne Text)
    this.billed.turns += 1;
    this.billed.audioSeconds += Number(u.audio_seconds);
    if (typeof u.cost_cents === "number") this.billed.costCents += u.cost_cents;
    else this.billed.costUnavailable += 1;
  }

  private send(msg: Record<string, unknown>): void {
    this.ws?.send(JSON.stringify(msg));
  }

  /**
   * Aufträge der Reihe nach senden, soweit es geht. Hält an, solange der vorige Turn beim Server
   * noch läuft (weiter geht es mit seinem `final`) oder die Verbindung fehlt (weiter mit `open`).
   */
  private pump(): void {
    if (this.closed || !this.queue.length) return;
    if (this.ws?.readyState !== WebSocket.OPEN) {
      // Läuft schon ein Aufbau, meldet ihn der, der ihn begonnen hat.
      if (!this.connecting) this.connect().catch((err) => this.emit("error", String(err)));
      return;
    }
    while (this.queue.length) {
      if (this.turn?.ended) {
        this.watchTurn();
        return;
      }
      const op = this.queue[0]!;
      if ("flush" in op) {
        this.queue.shift();
        if (this.turn) this.endTurn(true);
        continue;
      }
      if (op.language && op.language !== this.language) {
        if (this.turn) {
          // Die Sprache gilt je Turn: den laufenden erst beenden, der Rest wartet auf sein Ende.
          this.endTurn(false);
          continue;
        }
        this.log.info("KugelAudio: Sprache umgestellt", { von: this.language ?? "(keine)", nach: op.language });
        this.language = op.language;
        this.send({ update_settings: { language: op.language } });
      }
      this.queue.shift();
      this.turn ??= { ended: false, report: true };
      this.charactersSent += op.text.length;
      // Trailing Space: der Server setzt die Stücke aneinander; ohne Leerzeichen klebten
      // Satzende und nächster Satz zusammen ("…frei.Passt").
      this.send({ text: op.text.endsWith(" ") ? op.text : `${op.text} ` });
    }
  }

  private endTurn(report: boolean): void {
    if (!this.turn) return;
    this.turn.ended = true;
    this.turn.report = report;
    this.quietSince = Date.now();
    this.send({ flush: true });
  }

  private dropTurn(): void {
    this.turn = undefined;
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  /** Text wartet auf das Ende des laufenden Turns. Bleibt es aus, neu verbinden statt verstummen. */
  private watchTurn(): void {
    if (this.stallTimer) return;
    const restMs = this.quietSince + this.stallMs - Date.now();
    this.stallTimer = setTimeout(() => {
      this.stallTimer = undefined;
      if (this.closed || !this.turn?.ended || !this.queue.length) return;
      if (Date.now() - this.quietSince < this.stallMs) {
        this.watchTurn();
        return;
      }
      this.log.warn("KugelAudio meldet das Turn-Ende nicht — neue Verbindung", { afterMs: this.stallMs });
      const stale = this.ws;
      this.ws = undefined;
      this.dropTurn();
      this.endQuarantine();
      stale?.close();
      this.pump();
    }, Math.max(0, restMs));
    this.stallTimer.unref?.();
  }

  /** `language`: Sprache dieses Textes. Kennt der Server sie nicht, bleibt die bisherige. */
  sendText(text: string, language?: string): void {
    if (this.closed || !text) return;
    this.queue.push({ text, language: kugelLanguage(language) });
    this.pump();
  }

  /** Turn-Ende. Ohne gesendeten Text gibt es nichts zu beenden (der Server bliebe stumm). */
  flush(): void {
    if (this.closed) return;
    if (!this.queue.length && (!this.turn || this.turn.ended)) return;
    this.queue.push({ flush: true });
    this.pump();
  }

  /**
   * Barge-in: serverseitig abbrechen, die Verbindung bleibt offen. Frames, die schon
   * unterwegs sind, verwirft die Quarantäne bis zur Bestätigung. Was hier noch wartet, hat
   * niemand gehört und entfällt.
   */
  clear(): void {
    this.queue = [];
    if (this.ws?.readyState !== WebSocket.OPEN || !this.turn) return;
    this.send({ cancel: true });
    this.dropTurn();
    this.cancelling = true;
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      this.cancelTimer = undefined;
      if (!this.cancelling) return;
      this.log.warn("KugelAudio bestätigt den Abbruch nicht — Quarantäne aufgehoben", {
        afterMs: CANCEL_ACK_TIMEOUT_MS,
      });
      this.cancelling = false;
    }, CANCEL_ACK_TIMEOUT_MS);
    this.cancelTimer.unref?.();
  }

  private endQuarantine(): void {
    this.cancelling = false;
    if (this.cancelTimer) {
      clearTimeout(this.cancelTimer);
      this.cancelTimer = undefined;
    }
  }

  usage(): TtsUsage {
    // Die Audiozeit ist die Abrechnungsbasis (0.19.5). Sie geht in die Metriken des Anrufs,
    // auch als 0, wenn kein Turn vollständig gesprochen wurde: KugelAudio rechnet nach Zeit ab,
    // ein solches Gespräch soll das Feld also tragen, statt wie ein anderer Anbieter auszusehen.
    return {
      provider: "kugelaudio",
      model: this.opts.modelId,
      characters: this.charactersSent,
      audioSeconds: this.billedAudioSeconds(),
    };
  }

  /**
   * Abgerechnete Audiozeit auf zwei Nachkommastellen — die eine Quelle für usage() und die
   * Protokollzeile in close(). Der Teardown liest usage() im selben Tick, in dem er close()
   * aufruft; Metrik und Log zeigen damit dieselbe Zahl.
   */
  private billedAudioSeconds(): number {
    return Math.round(this.billed.audioSeconds * 100) / 100;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.dropTurn();
    this.endQuarantine();
    if (this.billed.turns || this.charactersSent) {
      this.log.info("KugelAudio-Verbrauch laut Anbieter", {
        characters: this.charactersSent,
        turns: this.billed.turns,
        audioSeconds: this.billedAudioSeconds(),
        costCents: Math.round(this.billed.costCents * 100) / 100,
        ...(this.billed.costUnavailable ? { costUnavailable: this.billed.costUnavailable } : {}),
        ...(this.droppedFrames ? { droppedFrames: this.droppedFrames } : {}),
      });
    }
    try {
      if (this.ws?.readyState === WebSocket.OPEN) this.send({ close_socket: true });
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}
