/**
 * Hörprobe im Agent-Formular (0.19.0): ein kurzer Satz mit genau der eingestellten Stimme.
 *
 * Gebaut wird der TTS-Strom wie im Anruf (buildNativeTts) — die Probe klingt deshalb so, wie
 * der Anrufer den Agenten hört, in der Abtastrate der Telefonie. Zurück geht ein WAV.
 *
 * Fällt der Bau mangels Schlüssel oder Stimme auf Aura zurück, liefert die Probe einen Fehler
 * statt der Ersatzstimme: Eine Probe, die anders klingt als eingestellt, wäre irreführend.
 */
import { config } from "../config.js";
import { textLanguage } from "../native/spokenLanguage.js";
import { buildNativeTts } from "../native/ttsFactory.js";
import type { TtsStreamLike } from "../native/types.js";
import type { ResolvedAgent, ResolvedSpeak } from "../types.js";

/** Längster Text einer Probe (die Begrüßung, gekürzt). */
export const PREVIEW_MAX_CHARS = 300;

/**
 * Ende einer Probe: `flushed`, sonst Ruhe nach dem letzten Chunk. ElevenLabs meldet das Ende
 * erst beim Verbindungsende (siehe ttsBench.ts) — dort greift das Ruhefenster.
 */
const QUIET_MS = 1500;
const HARD_TIMEOUT_MS = 20_000;
/** Mehr als eine halbe Minute Audio wird für eine Probe nicht gesammelt. */
const MAX_SECONDS = 30;

export class PreviewError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PreviewError";
  }
}

/** WAV-Container (PCM, 16 bit, mono) um rohe linear16-Samples. */
export function wavFromPcm(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // Größe des fmt-Blocks
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // Bytes je Sekunde
  header.writeUInt16LE(2, 32); // Bytes je Sample-Block
  header.writeUInt16LE(16, 34); // Bits je Sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export interface CollectOptions {
  quietMs?: number;
  hardTimeoutMs?: number;
  maxBytes?: number;
}

/**
 * Einen Satz synthetisieren und das Audio einsammeln. Endet bei `flushed`, nach dem
 * Ruhefenster oder bei `maxBytes`; ohne jedes Audio bis zum harten Timeout ist es ein Fehler.
 */
export function collectPreview(tts: TtsStreamLike, text: string, opts: CollectOptions = {}): Promise<Buffer> {
  const quietMs = opts.quietMs ?? QUIET_MS;
  const maxBytes = opts.maxBytes ?? Number.POSITIVE_INFINITY;
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let done = false;
    let quiet: NodeJS.Timeout | undefined;
    const finish = (err?: Error): void => {
      if (done) return;
      done = true;
      clearTimeout(hard);
      if (quiet) clearTimeout(quiet);
      if (err) reject(err);
      else resolve(Buffer.concat(chunks, bytes));
    };
    const hard = setTimeout(
      () => (bytes ? finish() : finish(new PreviewError(504, "Der Sprachdienst hat nicht rechtzeitig geantwortet."))),
      opts.hardTimeoutMs ?? HARD_TIMEOUT_MS,
    );

    tts.on("audio", ((chunk: Buffer) => {
      if (done) return;
      const take = Math.min(chunk.length, maxBytes - bytes);
      if (take > 0) {
        chunks.push(take === chunk.length ? chunk : chunk.subarray(0, take));
        bytes += take;
      }
      if (bytes >= maxBytes) return finish();
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(() => finish(), quietMs);
    }) as never);
    tts.on("flushed", (() => (bytes ? finish() : undefined)) as never);
    tts.on("error", ((e: string) => finish(new PreviewError(502, `Sprachdienst: ${e}`))) as never);

    // Wie im Anruf: Zahlen in der Sprache des Satzes vorlesen, nicht in der der Stimme.
    tts.sendText(text, textLanguage(text));
    tts.flush();
  });
}

/** Stimm-Einstellungen aus dem Formular (nur die Felder, die der TTS-Bau liest). */
export type PreviewSpeak = Omit<ResolvedSpeak, "sanitize">;

export interface PreviewDeps {
  build?: (agent: ResolvedAgent, callId: string) => TtsStreamLike;
  sampleRate?: number;
  collect?: CollectOptions;
}

/** Probe erzeugen und als WAV liefern; wirft PreviewError mit passendem HTTP-Status. */
export async function synthesizePreview(speak: PreviewSpeak, text: string, deps: PreviewDeps = {}): Promise<Buffer> {
  const sampleRate = deps.sampleRate ?? config.audio.sampleRate;
  if (!deps.sampleRate && config.audio.encoding !== "linear16") {
    throw new PreviewError(501, "Die Hörprobe gibt es nur für linear16-Audio.");
  }
  const sentence = text.trim().slice(0, PREVIEW_MAX_CHARS);
  if (!sentence) throw new PreviewError(400, "Kein Text für die Hörprobe.");
  // Nur die Felder, die der TTS-Bau liest — wie im TTS-Bench.
  const agent = { speak: { ...speak, sanitize: false } } as ResolvedAgent;
  const tts = (deps.build ?? buildNativeTts)(agent, "preview");
  try {
    const actual = tts.usage?.()?.provider;
    if (actual && actual !== speak.provider) {
      throw new PreviewError(
        422,
        "Stimme nicht vollständig eingerichtet (Schlüssel oder Stimm-ID fehlt) – im Anruf spräche die Ersatzstimme.",
      );
    }
    await tts.start();
    const pcm = await collectPreview(tts, sentence, {
      maxBytes: sampleRate * 2 * MAX_SECONDS,
      ...deps.collect,
    });
    if (!pcm.length) throw new PreviewError(502, "Der Sprachdienst lieferte kein Audio.");
    return wavFromPcm(pcm, sampleRate);
  } catch (err) {
    if (err instanceof PreviewError) throw err;
    throw new PreviewError(502, `Sprachdienst: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    tts.close();
  }
}
