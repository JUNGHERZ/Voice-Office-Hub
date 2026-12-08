import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { collectPreview, PreviewError, synthesizePreview, wavFromPcm } from "../src/admin/ttsPreview.js";
import type { TtsStreamLike } from "../src/native/types.js";

/** TTS-Strom ohne Netz: spielt beim flush() die vorgegebenen Ereignisse ab. */
class FakeTts extends EventEmitter {
  sent: string[] = [];
  closed = false;
  constructor(
    private readonly provider: string,
    private readonly script: (tts: FakeTts) => void,
  ) {
    super();
  }
  start(): Promise<void> {
    return Promise.resolve();
  }
  sendText(text: string): void {
    this.sent.push(text);
  }
  flush(): void {
    queueMicrotask(() => this.script(this));
  }
  clear(): void {}
  close(): void {
    this.closed = true;
  }
  usage() {
    return { provider: this.provider, model: "m", characters: 0 };
  }
}

const asStream = (t: FakeTts) => t as unknown as TtsStreamLike;

test("wavFromPcm: Kopf beschreibt PCM 16 bit mono in der Abtastrate", () => {
  const pcm = Buffer.alloc(16000, 1);
  const wav = wavFromPcm(pcm, 8000);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 36 + pcm.length);
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt16LE(20), 1); // PCM
  assert.equal(wav.readUInt16LE(22), 1); // mono
  assert.equal(wav.readUInt32LE(24), 8000);
  assert.equal(wav.readUInt32LE(28), 16000); // Bytes je Sekunde
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.toString("ascii", 36, 40), "data");
  assert.equal(wav.readUInt32LE(40), pcm.length);
});

test("collectPreview: sammelt die Chunks bis flushed", async () => {
  const tts = new FakeTts("kugelaudio", (t) => {
    t.emit("audio", Buffer.from([1, 2]));
    t.emit("audio", Buffer.from([3, 4]));
    t.emit("flushed");
  });
  const pcm = await collectPreview(asStream(tts), "Hallo", { quietMs: 5000 });
  assert.deepEqual([...pcm], [1, 2, 3, 4]);
  assert.deepEqual(tts.sent, ["Hallo"]);
});

test("collectPreview: ohne flushed endet die Probe nach dem Ruhefenster", async () => {
  const tts = new FakeTts("eleven_labs", (t) => t.emit("audio", Buffer.from([9, 9])));
  const pcm = await collectPreview(asStream(tts), "Hallo", { quietMs: 20 });
  assert.equal(pcm.length, 2);
});

test("collectPreview: hört bei maxBytes auf und kürzt den letzten Chunk", async () => {
  const tts = new FakeTts("azure", (t) => {
    t.emit("audio", Buffer.alloc(6, 1));
    t.emit("audio", Buffer.alloc(6, 2));
  });
  const pcm = await collectPreview(asStream(tts), "Hallo", { quietMs: 5000, maxBytes: 8 });
  assert.deepEqual([...pcm], [1, 1, 1, 1, 1, 1, 2, 2]);
});

test("collectPreview: Fehler des Sprachdienstes wird zum PreviewError 502", async () => {
  const tts = new FakeTts("speechify", (t) => t.emit("error", "401 Unauthorized"));
  await assert.rejects(collectPreview(asStream(tts), "Hallo"), (err: unknown) => {
    assert.ok(err instanceof PreviewError);
    assert.equal(err.status, 502);
    assert.match(err.message, /401/);
    return true;
  });
});

test("collectPreview: ohne Audio bis zum Timeout ist es ein 504", async () => {
  const tts = new FakeTts("mistral", () => undefined);
  await assert.rejects(collectPreview(asStream(tts), "Hallo", { hardTimeoutMs: 20 }), (err: unknown) => {
    assert.ok(err instanceof PreviewError);
    assert.equal(err.status, 504);
    return true;
  });
});

test("synthesizePreview: liefert ein WAV und schließt den Strom", async () => {
  const tts = new FakeTts("kugelaudio", (t) => {
    t.emit("audio", Buffer.alloc(320, 7));
    t.emit("flushed");
  });
  let seenSpeak: unknown;
  const wav = await synthesizePreview({ provider: "kugelaudio", model: "kugel-3.5", voice: "2835" }, "  Guten Tag!  ", {
    build: (agent) => {
      seenSpeak = agent.speak;
      return asStream(tts);
    },
    sampleRate: 16000,
  });
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.length, 44 + 320);
  assert.deepEqual(tts.sent, ["Guten Tag!"]);
  assert.equal(tts.closed, true);
  assert.deepEqual(seenSpeak, { provider: "kugelaudio", model: "kugel-3.5", voice: "2835", sanitize: false });
});

test("synthesizePreview: Rückfall auf die Ersatzstimme ist ein Fehler statt einer falschen Probe", async () => {
  // buildNativeTts fällt ohne Schlüssel oder Stimm-ID auf Aura zurück — der Strom meldet dann „deepgram".
  const tts = new FakeTts("deepgram", (t) => t.emit("audio", Buffer.alloc(4)));
  await assert.rejects(
    synthesizePreview({ provider: "eleven_labs", model: "eleven_flash_v2_5" }, "Hallo", {
      build: () => asStream(tts),
      sampleRate: 8000,
    }),
    (err: unknown) => {
      assert.ok(err instanceof PreviewError);
      assert.equal(err.status, 422);
      return true;
    },
  );
  assert.equal(tts.closed, true);
});

test("synthesizePreview: leerer Text wird abgelehnt", async () => {
  await assert.rejects(
    synthesizePreview({ provider: "deepgram", model: "aura-2-viktoria-de" }, "   ", {
      build: () => asStream(new FakeTts("deepgram", () => undefined)),
      sampleRate: 8000,
    }),
    (err: unknown) => err instanceof PreviewError && err.status === 400,
  );
});
