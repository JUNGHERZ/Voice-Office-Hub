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
 *  - Abgerechnet wird erzeugte Audiozeit (session_closed.usage: 1,39 ct für 15,9 s, also
 *    0,0525 €/min), nicht Zeichen. `usage()` meldet wie alle Adapter die gesendeten Zeichen und
 *    dazu die gemeldete Audiozeit (`metrics.ttsAudioSeconds`, 0.19.5); dieselbe Zahl steht beim
 *    Schließen im Log. Abgebrochene Turns melden keine usage.
 */
import { EventEmitter } from "node:events";

import WebSocket from "ws";

import { logger } from "../util/logger.js";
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
  /** ISO-639-1. Ohne Angabe erkennt der Server die Sprache je Satz (mehrsprachige Agenten). */
  language?: string;
  /** 0.8–1.2; Werte außerhalb werden geklemmt (warn-Log). */
  speed?: number;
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
  /** Texte und ein ausstehendes Flush, die während eines (Re-)Connects ankamen. */
  private pending: string[] = [];
  private pendingFlush = false;
  /**
   * Turns, die auf dem Server laufen (Text gesendet, `final` noch nicht da). Mehr als einer,
   * wenn z. B. ein Filler noch erklingt, während schon die Fortsetzung gesendet wird — ein
   * einfaches Flag hielte den Server nach dem `final` des Fillers für still, und ein
   * Barge-in danach bliebe ohne Cancel.
   */
  private openTurns = 0;
  /** Der jüngste Turn hat Text, aber noch kein Flush. */
  private textSinceFlush = false;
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
  ) {
    super();
    this.log = logger.child({ mod: "native-tts-kugel", callId });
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

  /** Config-Nachricht; gilt für alle Turns dieser Verbindung. */
  configMessage(): Record<string, unknown> {
    return {
      voice_id: kugelVoiceId(this.opts.voiceId),
      model_id: this.opts.modelId,
      sample_rate: this.opts.sampleRate,
      ...(this.opts.language ? { language: this.opts.language } : {}),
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
        this.openTurns = 0;
        this.textSinceFlush = false;
        this.endQuarantine();
        ws.send(JSON.stringify(this.configMessage()));
        for (const text of this.pending.splice(0)) this.sendTextRaw(text);
        if (this.pendingFlush) {
          this.pendingFlush = false;
          this.sendFlushRaw();
        }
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
    ws.on("message", (data: Buffer) => {
      if (this.ws !== ws) return; // Nachzügler einer ersetzten Verbindung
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
        // Die Zähler hat clear() schon zurückgesetzt; Text danach zählt bereits zum neuen Turn.
        this.endQuarantine();
        return;
      }
      if (msg.final === true) {
        // In der Quarantäne gehört ein `final` zum abgebrochenen Turn (er war schon fertig,
        // als das Cancel ankam) — weder zählen noch als Turn-Ende melden.
        if (this.cancelling) return;
        // Letztes Audio-Frame des Turns ist da — das verlässliche Turn-Ende.
        this.openTurns = Math.max(0, this.openTurns - 1);
        this.emit("flushed", undefined);
        return;
      }
      if (msg.session_closed === true) {
        this.recordUsage(msg.usage);
        return;
      }
      if (msg.warning) {
        // Heute nur das Auto-Flush nach 5 s ohne Text (z. B. lange Tool-Pause mitten im Turn):
        // Der Server hat den Turn selbst beendet, weiterer Text eröffnet einen neuen.
        this.textSinceFlush = false;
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
        this.openTurns = 0;
        this.textSinceFlush = false;
        this.endQuarantine();
      }
      if (this.everOpened && !this.closed) this.emit("close", code);
    });
  }

  private recordUsage(u: KugelMessage["usage"]): void {
    if (!u || !(Number(u.audio_seconds) > 0)) return; // leere Session (close ohne Text)
    this.billed.turns += 1;
    this.billed.audioSeconds += Number(u.audio_seconds);
    if (typeof u.cost_cents === "number") this.billed.costCents += u.cost_cents;
    else this.billed.costUnavailable += 1;
  }

  private sendTextRaw(text: string): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    // Trailing Space: der Server setzt die Stücke aneinander; ohne Leerzeichen klebten
    // Satzende und nächster Satz zusammen ("…frei.Passt").
    const wire = text.endsWith(" ") ? text : `${text} `;
    this.charactersSent += text.length;
    if (!this.textSinceFlush) {
      this.openTurns += 1;
      this.textSinceFlush = true;
    }
    this.ws.send(JSON.stringify({ text: wire }));
  }

  private sendFlushRaw(): void {
    if (this.ws?.readyState !== WebSocket.OPEN || !this.textSinceFlush) return;
    this.textSinceFlush = false;
    this.ws.send(JSON.stringify({ flush: true }));
  }

  sendText(text: string): void {
    if (this.closed || !text) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendTextRaw(text);
      return;
    }
    this.pending.push(text);
    this.connect().catch((err) => this.emit("error", String(err)));
  }

  /** Turn-Ende. Ohne gesendeten Text gibt es nichts zu beenden (der Server bliebe stumm). */
  flush(): void {
    if (this.closed) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendFlushRaw();
      return;
    }
    if (this.pending.length) this.pendingFlush = true;
  }

  /**
   * Barge-in: serverseitig abbrechen, die Verbindung bleibt offen. Frames, die schon
   * unterwegs sind, verwirft die Quarantäne bis zur Bestätigung.
   */
  clear(): void {
    this.pending = [];
    this.pendingFlush = false;
    if (this.ws?.readyState !== WebSocket.OPEN || (!this.openTurns && !this.textSinceFlush)) return;
    this.ws.send(JSON.stringify({ cancel: true }));
    this.openTurns = 0;
    this.textSinceFlush = false;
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
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ close_socket: true }));
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}
