import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../src/config.js";
import { buildNativeTts, kugelDefaultVoice } from "../src/native/ttsFactory.js";
import { AzureTtsStream } from "../src/native/ttsAzure.js";
import { FishTtsStream } from "../src/native/ttsFish.js";
import { KugelTtsStream } from "../src/native/ttsKugel.js";
import { SpeechifyTtsStream } from "../src/native/ttsSpeechify.js";
import { ElevenLabsTtsStream } from "../src/native/ttsElevenLabs.js";
import { MistralTtsStream } from "../src/native/ttsMistral.js";
import { AuraTtsStream } from "../src/native/ttsStream.js";
import { testAgent } from "./helpers/fakes.js";

/** Keys um einen Testlauf herum setzen und sicher zurückgeben. */
function withKeys(keys: { eleven?: string; mistral?: string; azure?: string; speechify?: string; fish?: string }, fn: () => void): void {
  const prev = {
    eleven: config.elevenlabs.apiKey,
    mistral: config.mistral.apiKey,
    azure: config.azure.apiKey,
    speechify: config.speechify.apiKey,
    fish: config.fishAudio.apiKey,
  };
  config.speechify.apiKey = keys.speechify ?? "";
  config.fishAudio.apiKey = keys.fish ?? "";
  config.elevenlabs.apiKey = keys.eleven ?? "";
  config.mistral.apiKey = keys.mistral ?? "";
  config.azure.apiKey = keys.azure ?? "";
  try {
    fn();
  } finally {
    config.elevenlabs.apiKey = prev.eleven;
    config.mistral.apiKey = prev.mistral;
    config.azure.apiKey = prev.azure;
    config.speechify.apiKey = prev.speechify;
    config.fishAudio.apiKey = prev.fish;
  }
}

// 1 ─ Default-Pfad: Aura.
test("ttsFactory: deepgram → AuraTtsStream", () => {
  const tts = buildNativeTts(testAgent(), "call-1");
  assert.ok(tts instanceof AuraTtsStream);
  tts.close();
});

// 2 ─ ElevenLabs braucht Key UND Voice-ID.
test("ttsFactory: eleven_labs mit Key und Voice-ID", () => {
  withKeys({ eleven: "xi-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "eleven_labs", model: "eleven_flash_v2_5", voice: "v1" } }),
      "call-2",
    );
    assert.ok(tts instanceof ElevenLabsTtsStream);
    tts.close();
  });
});

// 3 ─ Unvollständige Konfiguration fällt zurück statt zu werfen — ein Anruf
//     scheitert nie an der TTS-Auswahl.
test("ttsFactory: eleven_labs ohne Key/Voice → Aura-Fallback ohne Throw", () => {
  withKeys({}, () => {
    const noKey = buildNativeTts(
      testAgent({ speak: { provider: "eleven_labs", model: "eleven_flash_v2_5", voice: "v1" } }),
      "call-3",
    );
    assert.ok(noKey instanceof AuraTtsStream, "ohne Key → Aura");
    noKey.close();
  });
  withKeys({ eleven: "xi-test" }, () => {
    const noVoice = buildNativeTts(
      testAgent({ speak: { provider: "eleven_labs", model: "eleven_flash_v2_5" } }),
      "call-4",
    );
    assert.ok(noVoice instanceof AuraTtsStream, "ohne Voice-ID → Aura");
    noVoice.close();
  });
});

// 4 ─ Mistral braucht nur den Key; die Stimme ist optional (Modell-Default).
test("ttsFactory: mistral mit Key", () => {
  withKeys({ mistral: "mi-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "mistral", model: "voxtral-mini-tts-latest", voice: "de_female" } }),
      "call-5",
    );
    assert.ok(tts instanceof MistralTtsStream);
    tts.close();
  });
});

test("ttsFactory: mistral ohne Key → Aura-Fallback", () => {
  withKeys({}, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "mistral", model: "voxtral-mini-tts-latest" } }),
      "call-6",
    );
    assert.ok(tts instanceof AuraTtsStream);
    tts.close();
  });
});

// 5 ─ Unbekannter Provider (z. B. Altbestand nach einem Downgrade) → Aura.
test("ttsFactory: unbekannter Provider → Aura-Fallback", () => {
  const tts = buildNativeTts(testAgent({ speak: { provider: "gibt_es_nicht", model: "x" } }), "call-7");
  assert.ok(tts instanceof AuraTtsStream);
  tts.close();
});

// 6 ─ Jeder Builder prüft seinen EIGENEN Modellstring: ein fremdes Modell darf
//     nicht als Aura-Modell durchgereicht werden.
test("ttsFactory: fremdes Modell fällt auf das Default-Aura-Modell zurück", () => {
  const tts = buildNativeTts(
    testAgent({ speak: { provider: "deepgram", model: "voxtral-mini-tts-latest" } }),
    "call-8",
  ) as AuraTtsStream;
  assert.ok(tts.buildUrl().includes(encodeURIComponent(config.defaultAgent.speakModel)));
  tts.close();
});

// 7 ─ Mistral-URL/Body werden aus der Agentenkonfiguration gebaut.
test("ttsFactory: mistral übernimmt Modell und Stimme des Agents", () => {
  withKeys({ mistral: "mi-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "mistral", model: "voxtral-mini-tts-latest", voice: "de_male" } }),
      "call-9",
    ) as MistralTtsStream;
    assert.ok(tts.buildUrl().endsWith("/audio/speech"));
    assert.deepEqual(tts.buildBody("Hallo"), {
      model: "voxtral-mini-tts-latest",
      input: "Hallo",
      voice_id: "de_male",
      response_format: "pcm",
      stream: true,
    });
    tts.close();
  });
});

// Derselbe Schalter muss die native Kaskade steuern (0.8.1).
test("ttsFactory: eleven_labs übernimmt die konfigurierte Basis-URL", () => {
  const prevUrl = config.elevenlabs.baseUrl;
  config.elevenlabs.baseUrl = "wss://api.eu.residency.elevenlabs.io/v1";
  try {
    withKeys({ eleven: "xi-test" }, () => {
      const tts = buildNativeTts(
        testAgent({ speak: { provider: "eleven_labs", model: "eleven_flash_v2_5", voice: "v1" } }),
        "call-eu",
      ) as ElevenLabsTtsStream;
      assert.ok(tts.buildUrl().startsWith("wss://api.eu.residency.elevenlabs.io/v1/text-to-speech/v1/stream-input"));
      tts.close();
    });
  } finally {
    config.elevenlabs.baseUrl = prevUrl;
  }
});

// Azure: die Stimme steckt im Modellfeld (wie bei Aura ist der Name die Stimme).
test("ttsFactory: azure mit Key und Stimme", () => {
  withKeys({ azure: "az-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "azure", model: "de-DE-KatjaNeural" } }),
      "call-az",
    ) as AzureTtsStream;
    assert.ok(tts instanceof AzureTtsStream);
    assert.ok(tts.buildSsml("Hallo").includes("name='de-DE-KatjaNeural'"));
    tts.close();
  });
});

test("ttsFactory: azure ohne Key → Aura-Fallback", () => {
  withKeys({}, () => {
    const tts = buildNativeTts(testAgent({ speak: { provider: "azure", model: "de-DE-KatjaNeural" } }), "call-az2");
    assert.ok(tts instanceof AuraTtsStream);
    tts.close();
  });
});

test("ttsFactory: speechify mit Key und Stimme", () => {
  withKeys({ speechify: "sp-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "speechify", model: "simba-3.0", voice: "harper_32" } }),
      "call-sp",
    );
    assert.ok(tts instanceof SpeechifyTtsStream);
    tts.close();
  });
});

// Ein fremdes Modell darf nicht durchgereicht werden — jeder Builder prüft seinen eigenen.
test("ttsFactory: speechify fällt auf simba-3.0 zurück", () => {
  withKeys({ speechify: "sp-test" }, () => {
    const tts = buildNativeTts(
      testAgent({ speak: { provider: "speechify", model: "aura-2-thalia-en", voice: "v1" } }),
      "call-sp2",
    ) as SpeechifyTtsStream;
    assert.equal(tts.buildBody("x").model, "simba-3.0");
    tts.close();
  });
});

// Fish ist Drittland: ohne ausdrückliche Freigabe wird gar nicht erst gebaut,
// auch wenn Key und Stimme vorhanden sind.
test("ttsFactory: fish_audio ohne Freigabe → Aura-Fallback", () => {
  const prev = config.fishAudio.enabled;
  config.fishAudio.enabled = false;
  try {
    withKeys({ fish: "fish-test" }, () => {
      const tts = buildNativeTts(
        testAgent({ speak: { provider: "fish_audio", model: "s2.1-pro", voice: "voice-123" } }),
        "call-fish",
      );
      assert.ok(tts instanceof AuraTtsStream);
      tts.close();
    });
  } finally {
    config.fishAudio.enabled = prev;
  }
});

test("ttsFactory: fish_audio mit Freigabe, Key und reference_id", () => {
  const prev = config.fishAudio.enabled;
  config.fishAudio.enabled = true;
  try {
    withKeys({ fish: "fish-test" }, () => {
      const tts = buildNativeTts(
        testAgent({ speak: { provider: "fish_audio", model: "s2.1-pro", voice: "voice-123" } }),
        "call-fish2",
      ) as FishTtsStream;
      assert.ok(tts instanceof FishTtsStream);
      // Telefonie-Default: niedrigste Latenzstufe.
      assert.equal((tts.buildStartEvent().request as Record<string, unknown>).latency, "low");
      tts.close();
    });
  } finally {
    config.fishAudio.enabled = prev;
  }
});

/** KugelAudio-Key um einen Testlauf herum setzen (lokal kann .env einen echten tragen). */
function withKugelKey(key: string, fn: () => void): void {
  const prev = config.kugelaudio.apiKey;
  config.kugelaudio.apiKey = key;
  try {
    fn();
  } finally {
    config.kugelaudio.apiKey = prev;
  }
}

// KugelAudio braucht Key UND Stimm-ID; fremde Modellnamen fallen auf kugel-3.5 zurück.
test("ttsFactory: kugelaudio mit Key und Stimme", () => {
  withKugelKey("kugel-test", () => {
    const tts = buildNativeTts(
      testAgent({ language: "de", speak: { provider: "kugelaudio", model: "aura-2-thalia-en", voice: "2835" } as never }),
      "call-kugel",
    );
    assert.ok(tts instanceof KugelTtsStream);
    const cfg = (tts as KugelTtsStream).configMessage();
    assert.equal(cfg.voice_id, 2835);
    assert.equal(cfg.model_id, "kugel-3.5");
    assert.equal(cfg.sample_rate, config.audio.sampleRate);
    assert.equal(cfg.language, "de", "STT-Sprache wird zur TTS-Sprache");
    tts.close();
  });
});

// Sprache zu Beginn: speak.language schlägt die STT-Sprache; "multi" beginnt in der Sprache von
// Begrüßung und Prompt. Danach nennt die Session sie zu jedem Text (0.21.11).
test("ttsFactory: kugelaudio leitet die Sprache ab", () => {
  withKugelKey("kugel-test", () => {
    const explicit = buildNativeTts(
      testAgent({ language: "de-DE", speak: { provider: "kugelaudio", model: "kugel-3", voice: "2836", language: "en" } as never }),
      "call-kugel-2",
    ) as KugelTtsStream;
    assert.equal(explicit.configMessage().language, "en");
    assert.equal(explicit.configMessage().model_id, "kugel-3");
    const regional = buildNativeTts(
      testAgent({ language: "de-DE", speak: { provider: "kugelaudio", model: "kugel-3.5", voice: "2836" } as never }),
      "call-kugel-3",
    ) as KugelTtsStream;
    assert.equal(regional.configMessage().language, "de");
    const multi = buildNativeTts(
      testAgent({ language: "multi", speak: { provider: "kugelaudio", model: "kugel-3.5", voice: "2836" } as never }),
      "call-kugel-4",
    ) as KugelTtsStream;
    assert.equal(multi.configMessage().language, "de");
    for (const t of [explicit, regional, multi]) t.close();
  });
});

test("ttsFactory: kugelaudio ohne Key → Aura-Fallback", () => {
  withKugelKey("", () => {
    const tts = buildNativeTts(testAgent({ speak: { provider: "kugelaudio", model: "kugel-3.5", voice: "2835" } as never }), "call-kugel-5");
    assert.ok(tts instanceof AuraTtsStream);
    tts.close();
  });
});

// Ohne Stimm-ID spricht die erste kuratierte KugelAudio-Stimme — nicht Aura. Ein leeres
// Stimmfeld (alter Formular-Default) ließ den Anruf sonst in einer anderen Stimme klingen.
test("ttsFactory: kugelaudio ohne Stimm-ID → Standardstimme statt Aura", () => {
  withKugelKey("kugel-test", () => {
    for (const voice of [undefined, "", "  "]) {
      const tts = buildNativeTts(
        testAgent({ language: "de", speak: { provider: "kugelaudio", model: "kugel-3.5", voice } as never }),
        "call-kugel-6",
      );
      assert.ok(tts instanceof KugelTtsStream, `voice=${JSON.stringify(voice)}`);
      assert.equal((tts as KugelTtsStream).configMessage().voice_id, Number(kugelDefaultVoice()));
      tts.close();
    }
  });
});
