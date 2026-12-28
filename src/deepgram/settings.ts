/**
 * Baut die Deepgram-`Settings`-Nachricht aus einem aufgelösten Agent + Basis-Config.
 *
 * think.source steuert die LLM-Anbindung:
 *   - "requesty"  → provider.type "open_ai" + endpoint auf den Requesty-Router (BYO).
 *   - "deepgram"  → von Deepgram integriert gehostetes Modell (ohne endpoint).
 *
 * audio.* und flags kommen systemweit aus der Config (Telefonie: linear16/8000).
 */
import { config } from "../config.js";
import { readModelChain } from "../llm/chain.js";
import { modelSupportsTemperature } from "../llm/models.js";
import { findTtsProvider } from "../tts/catalog.js";
import type { ResolvedAgent } from "../types.js";
import { logger } from "../util/logger.js";
import type { FunctionDefinition, SettingsMessage } from "./events.js";

const log = logger.child({ mod: "settings" });

export function buildSettings(agent: ResolvedAgent, functions: FunctionDefinition[]): SettingsMessage {
  const isFlux = agent.listen.model.startsWith("flux");
  const listenProvider: Record<string, unknown> = {
    type: "deepgram",
    model: agent.listen.model,
  };
  if (isFlux) {
    // Flux läuft über die v2-Spec: `version` ist Pflicht; `language`/`smart_format` lehnt die
    // API mit "Error parsing client message" ab (empirisch verifiziert 2026-07-20).
    listenProvider.version = "v2";
    // language_hints sind nur beim multilingualen Flux-Modell gültig.
    if (agent.listen.model.includes("multi") && agent.listen.language_hints.length)
      listenProvider.language_hints = agent.listen.language_hints;
    // Modellintegrierte End-of-Turn-Erkennung (von der API akzeptiert).
    if (agent.listen.eot_threshold !== undefined) listenProvider.eot_threshold = agent.listen.eot_threshold;
    if (agent.listen.eot_timeout_ms !== undefined) listenProvider.eot_timeout_ms = agent.listen.eot_timeout_ms;
  } else {
    // nova-3: Sprache gehört in den Provider ("multi" für multilingual, sonst BCP-47 wie "de").
    listenProvider.language = agent.language;
    if (agent.listen.smart_format) listenProvider.smart_format = true;
  }
  if (agent.listen.keyterms.length) listenProvider.keyterms = agent.listen.keyterms;

  const think = buildThink(agent, functions);
  const speak = buildSpeak(agent);

  return {
    type: "Settings",
    audio: {
      input: { encoding: config.audio.encoding, sample_rate: config.audio.sampleRate },
      output: { encoding: config.audio.encoding, sample_rate: config.audio.sampleRate, container: "none" },
    },
    agent: {
      listen: { provider: listenProvider },
      think,
      speak,
      ...(agent.greeting ? { greeting: agent.greeting } : {}),
    },
    ...(agent.tags.length ? { tags: agent.tags } : {}),
    mip_opt_out: agent.mip_opt_out,
    flags: { history: true },
  };
}

function buildThink(agent: ResolvedAgent, functions: FunctionDefinition[]): SettingsMessage["agent"]["think"] {
  const base: SettingsMessage["agent"]["think"] = {
    provider: {},
    prompt: agent.prompt,
    ...(functions.length ? { functions } : {}),
    ...(agent.think.context_length !== undefined ? { context_length: agent.think.context_length } : {}),
  };

  // Der Deepgram-Pfad kann KEINE Modellkette: Deepgram ruft den Endpunkt selbst und
  // nimmt genau ein Modell entgegen. Eine kommagetrennte Angabe wird deshalb auf ihre
  // erste Stufe reduziert — und das laut, damit niemand eine Absicherung annimmt, die
  // hier nicht existiert. Wer auch diesen Pfad absichern will, hinterlegt eine
  // Requesty-Routing-Policy (`policy/<name>`); die wirkt router-seitig.
  const chain = readModelChain(agent.think.model || config.llm.model, log, { agent: agent.name });
  const model = chain[0]?.model ?? "";
  if (chain.length > 1) {
    log.warn("Deepgram-Pfad kennt keine Modellkette — nur die erste Stufe gilt", {
      agent: agent.name,
      model,
      ignoriert: chain.slice(1).map((stage) => stage.model),
    });
  }
  // Dasselbe gilt für das Nachdenken (0.21.8): Den Request baut Deepgram, `reasoning_effort`
  // kommt dort nicht hinein. Der reine Modellname läuft weiter.
  if (chain[0]?.reasoning) {
    log.warn("Deepgram-Pfad kann das Nachdenken nicht je Stufe einstellen — die Angabe bleibt ohne Wirkung", {
      agent: agent.name,
      model,
      reasoning: chain[0].reasoning,
    });
  }

  if (agent.think.source === "requesty") {
    base.provider = {
      type: "open_ai",
      model,
      ...(modelSupportsTemperature(model) ? { temperature: agent.think.temperature } : {}),
    };
    base.endpoint = {
      url: `${config.llm.requestyBaseUrl.replace(/\/$/, "")}/chat/completions`,
      headers: { authorization: `Bearer ${config.llm.requestyApiKey}` },
    };
  } else {
    // Deepgram-managed Modell (z.B. anthropic / open_ai), ohne eigenen endpoint.
    const provider: Record<string, unknown> = {
      type: inferManagedProviderType(model),
      model,
      ...(modelSupportsTemperature(model) ? { temperature: agent.think.temperature } : {}),
    };
    if (agent.think.reasoning_mode) provider.reasoning_mode = agent.think.reasoning_mode;
    base.provider = provider;
  }

  return base;
}

/** Grobe Ableitung des Provider-Typs aus der Modell-ID für Deepgram-managed Modelle. */
function inferManagedProviderType(model: string): string {
  if (model.startsWith("claude")) return "anthropic";
  if (model.startsWith("gemini")) return "google";
  return "open_ai";
}

/**
 * speak-Block der Settings. ElevenLabs läuft über die Dritt-TTS-Durchreiche der
 * Voice-Agent-API: provider {type:"eleven_labs", model_id} + endpoint mit der
 * Voice-ID in der URL und dem API-Key als xi-api-key-Header (Key nur aus dem
 * Server-Env — nie in der DB). Unvollständige Konfiguration fällt auf die
 * Deepgram-Stimme zurück; ein Anruf scheitert nie an der TTS-Auswahl.
 */
function buildSpeak(agent: ResolvedAgent): SettingsMessage["agent"]["speak"] {
  if (agent.speak.provider === "eleven_labs") {
    const apiKey = config.elevenlabs.apiKey;
    const voiceId = agent.speak.voice?.trim();
    if (!apiKey || !voiceId) {
      log.warn("ElevenLabs-TTS unvollständig (ELEVENLABS_API_KEY oder Voice-ID fehlt) — Fallback auf Deepgram-Stimme", {
        agent: agent.name,
        hasKey: Boolean(apiKey),
        hasVoice: Boolean(voiceId),
      });
      return { provider: buildDeepgramSpeakProvider(agent, config.defaultAgent.speakModel) };
    }
    // speak.model trägt hier die ElevenLabs-Modell-ID; ein (Default-)Aura-Wert wäre falsch.
    const modelId =
      agent.speak.model && !agent.speak.model.startsWith("aura") ? agent.speak.model : "eleven_turbo_v2_5";
    const provider: Record<string, unknown> = { type: "eleven_labs", model_id: modelId };
    if (agent.speak.language) provider.language_code = agent.speak.language;
    return {
      provider,
      endpoint: {
        // Basis aus dem Env (ELEVENLABS_BASE_URL) — damit gilt eine EU-Residency-URL
        // für beide Pfade und nicht nur für die native Kaskade.
        url: `${config.elevenlabs.baseUrl.replace(/\/$/, "")}/text-to-speech/${encodeURIComponent(voiceId)}/multi-stream-input`,
        headers: { "xi-api-key": apiKey },
      },
    };
  }
  // Die Voice-Agent-API reicht nur ihre eigenen Stimmen und ElevenLabs durch.
  // Ohne diese Prüfung landete ein nativ-only-Provider (z. B. speak.provider
  // "mistral" mit dem Modell "voxtral-mini-tts-latest") als Deepgram-Modellname
  // in der Settings-Message — die Voice-Agent-API lehnt das ab und der ANRUF
  // SCHEITERT. Vor der Provider-Erweiterung konnte der Fall nicht auftreten.
  const entry = findTtsProvider(agent.speak.provider);
  if (!entry?.paths.includes("deepgram")) {
    log.warn("speak.provider läuft nicht im Deepgram-Voice-Agent-Pfad — Fallback auf die Deepgram-Stimme", {
      agent: agent.name,
      provider: agent.speak.provider,
    });
    return { provider: buildDeepgramSpeakProvider(agent, config.defaultAgent.speakModel) };
  }
  return { provider: buildDeepgramSpeakProvider(agent, agent.speak.model) };
}

function buildDeepgramSpeakProvider(agent: ResolvedAgent, model: string): Record<string, unknown> {
  const p: Record<string, unknown> = { type: "deepgram" };
  if (model) p.model = model;
  // Flux-TTS läuft in der Voice-Agent-API über dieselbe Provider-Struktur, nur
  // mit version:"v2" — ohne das Feld würde der v2-Modellname gegen Aura (v1)
  // aufgelöst und abgelehnt.
  if (model.startsWith("flux-")) p.version = "v2";
  if (agent.speak.voice) p.voice = agent.speak.voice;
  if (agent.speak.language) p.language = agent.speak.language;
  if (agent.speak.speed !== undefined) p.speed = agent.speak.speed;
  if (agent.speak.volume !== undefined) p.volume = agent.speak.volume;
  return p;
}
