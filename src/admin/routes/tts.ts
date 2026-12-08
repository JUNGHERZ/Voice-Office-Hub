/**
 * Management-API: TTS-Provider-Katalog (read-only) — Datenquelle für die
 * Provider-, Modell- und Stimmauswahl im Agent-Formular sowie für die
 * DSGVO-Badges.
 *
 * `configured` meldet nur, OB der zugehörige Server-Env-Key gesetzt ist. Der
 * WERT verlässt den Server nie (gleiche Regel wie überall: Keys gehören nicht
 * in die DB und nicht ins Frontend).
 */
import type { FastifyInstance } from "fastify";

import { config } from "../../config.js";
import { azureVoicesUrlFor } from "../../native/ttsAzure.js";
import { kugelRestBase } from "../../native/ttsKugel.js";
import { TTS_PROVIDERS, type TtsProviderEntry } from "../../tts/catalog.js";
import { requireAuth } from "../auth.js";
import { PREVIEW_MAX_CHARS, PreviewError, synthesizePreview } from "../ttsPreview.js";

/** Env-Keys je Provider — bewusst explizit statt dynamisch über process.env. */
function isConfigured(entry: TtsProviderEntry): boolean {
  switch (entry.envKey) {
    case "DEEPGRAM_API_KEY":
      return Boolean(config.deepgram.apiKey);
    case "ELEVENLABS_API_KEY":
      return Boolean(config.elevenlabs.apiKey);
    case "MISTRAL_API_KEY":
      return Boolean(config.mistral.apiKey);
    case "AZURE_SPEECH_KEY":
      return Boolean(config.azure.apiKey);
    case "SPEECHIFY_API_KEY":
      return Boolean(config.speechify.apiKey);
    case "FISH_AUDIO_API_KEY":
      return Boolean(config.fishAudio.apiKey);
    case "KUGELAUDIO_API_KEY":
      return Boolean(config.kugelaudio.apiKey);
    default:
      return false; // Provider ohne Adapter (Phase 2/3)
  }
}

/** Provider mit Drittland-Sperre erscheinen erst nach ausdrücklicher Freigabe. */
function isReleased(entry: TtsProviderEntry): boolean {
  if (entry.optInEnv === "FISH_AUDIO_ENABLED") return config.fishAudio.enabled;
  return true;
}

const voiceSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    languages: { type: "array", items: { type: "string" } },
    models: { type: "array", items: { type: "string" } },
  },
} as const;

const modelSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    languages: { type: "array", items: { type: "string" } },
  },
} as const;

/**
 * Dünner Proxy auf Mistrals Voice-API. Zweck ist die Migration bestehender
 * Stimmen: Voxtral klont zero-shot aus ~3 s Referenzaudio.
 *
 * WICHTIG für die Herkunft des Referenzmaterials: Eine bei ElevenLabs erzeugte
 * Aufnahme darf dafür NICHT verwendet werden — deren Nutzungsbedingungen
 * verbieten, Output als Eingabe für Modelltraining oder konkurrierende Dienste
 * zu nutzen. Sauber ist, aus derselben ORIGINALAUFNAHME neu zu klonen, aus der
 * die ElevenLabs-Stimme entstanden ist. Und: die geklonte Stimme einer
 * identifizierbaren Person ist ein personenbezogenes Datum — Einwilligung und
 * Löschfrist gehören dokumentiert (retention_notice, Default 30 Tage).
 */
async function mistralVoices(
  path: string,
  init: { method: string; body?: unknown },
): Promise<{ status: number; body: unknown }> {
  const key = config.mistral.apiKey;
  if (!key) return { status: 503, body: { error: "MISTRAL_API_KEY ist auf dem Server nicht gesetzt" } };
  const url = `${config.native.mistralUrl.replace(/\/$/, "")}/audio/voices${path}`;
  const res = await fetch(url, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    /* Fehlertexte kommen gelegentlich als plain text */
  }
  return { status: res.status, body: parsed };
}

interface SpeechifyVoiceList {
  voices?: Array<{
    id: string;
    display_name?: string;
    gender?: string;
    models?: Array<{ name?: string; languages?: Array<{ locale: string }> }>;
  }>;
  has_more?: boolean;
  next_cursor?: string;
}

/** Antwort von KugelAudios `GET /v1/voices` (nur die Felder, die wir lesen). */
interface KugelVoiceList {
  voices?: Array<{ id: string | number; name: string; sex?: string; category?: string; quality?: string }>;
  total?: number;
}

interface CreateVoiceBody {
  name: string;
  /** Base64-kodierte Referenzaufnahme (~3 s genügen). */
  sampleAudio: string;
  sampleFilename?: string;
  description?: string;
  /** Aufbewahrungshinweis in Tagen (DSGVO-Löschfrist); Mistral-Default 30. */
  retentionNotice?: number;
}

export async function ttsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);

  app.get(
    "/providers",
    {
      schema: {
        tags: ["tts"],
        summary: "TTS-Provider mit Modellen, Stimmen und DSGVO-Einstufung auflisten",
        response: {
          200: {
            type: "object",
            properties: {
              providers: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    label: { type: "string" },
                    paths: { type: "array", items: { type: "string" } },
                    models: { type: "array", items: modelSchema },
                    defaultModel: { type: "string" },
                    modelFreeText: { type: "boolean" },
                    voices: { type: "array", items: voiceSchema },
                    voiceFreeText: { type: "boolean" },
                    knobs: { type: "array", items: { type: "string" } },
                    residency: { type: "string" },
                    residencyNote: { type: "string" },
                    costPer1kChars: { type: "number" },
                    costNote: { type: "string" },
                    envKey: { type: "string" },
                    configured: { type: "boolean" },
                  },
                },
              },
            },
          },
        },
      },
    },
    async () => ({
      // Nur implementierte UND freigegebene Provider — das Panel soll nichts
      // anbieten, was im Anruf auf Aura zurückfiele. Fish Audio ist Drittland und
      // hängt deshalb zusätzlich an FISH_AUDIO_ENABLED.
      providers: TTS_PROVIDERS.filter((p) => p.implemented && isReleased(p)).map((p) => ({
        id: p.id,
        label: p.label,
        paths: p.paths,
        models: p.models,
        defaultModel: p.defaultModel,
        modelFreeText: p.modelFreeText,
        voices: p.voices,
        voiceFreeText: p.voiceFreeText,
        knobs: p.knobs,
        residency: p.residency,
        residencyNote: p.residencyNote,
        costPer1kChars: p.costPer1kChars,
        ...(p.costNote ? { costNote: p.costNote } : {}),
        envKey: p.envKey,
        configured: isConfigured(p),
      })),
    }),
  );

  app.get(
    "/voices",
    {
      schema: {
        tags: ["tts"],
        summary: "Stimmen auflisten (provider=mistral | azure | speechify | kugelaudio)",
        querystring: {
          type: "object",
          properties: {
            provider: { type: "string" },
            type: { type: "string" },
            model: { type: "string" },
            language: { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const { provider, type } = req.query as { provider?: string; type?: string };

      // Azure führt über 600 Stimmen und ändert sie regelmäßig — deshalb live aus
      // der konfigurierten Region statt aus einem Manifest, das sofort veraltet.
      if (provider === "azure") {
        if (!config.azure.apiKey) {
          return reply.code(503).send({ error: "AZURE_SPEECH_KEY ist auf dem Server nicht gesetzt" });
        }
        const res = await fetch(azureVoicesUrlFor(config.azure.region), {
          headers: { "Ocp-Apim-Subscription-Key": config.azure.apiKey },
        });
        const text = await res.text();
        if (!res.ok) return reply.code(res.status).send({ error: text.slice(0, 300) });
        // Auf das Nötige eindampfen: die Rohantwort ist gut 1 MB.
        const all = JSON.parse(text) as Array<Record<string, string>>;
        return reply.send({
          region: config.azure.region,
          voices: all.map((v) => ({
            id: v.ShortName,
            label: `${v.DisplayName} (${v.LocaleName}, ${v.Gender})`,
            locale: v.Locale,
            gender: v.Gender,
          })),
        });
      }

      // Speechify liefert knapp 1000 Stimmen über einen Cursor — hier einmal
      // durchblättern und auf das Nötige eindampfen.
      if (provider === "speechify") {
        if (!config.speechify.apiKey) {
          return reply.code(503).send({ error: "SPEECHIFY_API_KEY ist auf dem Server nicht gesetzt" });
        }
        const model = (req.query as { model?: string }).model ?? "simba-3.0";
        const out: Array<{ id: string; label: string; locale: string }> = [];
        let cursor: string | undefined;
        for (let page = 0; page < 40; page++) {
          const u = new URL(`${config.native.speechifyUrl.replace(/\/$/, "")}/voices`);
          if (cursor) u.searchParams.set("cursor", cursor);
          const res = await fetch(u, { headers: { Authorization: `Bearer ${config.speechify.apiKey}` } });
          if (!res.ok) return reply.code(res.status).send({ error: (await res.text()).slice(0, 300) });
          const d = (await res.json()) as SpeechifyVoiceList;
          for (const v of d.voices ?? []) {
            for (const m of v.models ?? []) {
              if (m.name !== model) continue;
              for (const l of m.languages ?? []) {
                out.push({
                  id: v.id,
                  label: `${v.display_name} (${l.locale}, ${v.gender ?? "?"})`,
                  locale: l.locale,
                });
              }
            }
          }
          if (!d.has_more || !d.next_cursor) break;
          cursor = d.next_cursor;
        }
        return reply.send({ model, voices: out });
      }

      // KugelAudio: knapp 80 deutsche Stimmen, numerische IDs. `language` filtert serverseitig
      // (Standard de); die Liste kommt seitenweise zu je 100.
      if (provider === "kugelaudio") {
        if (!config.kugelaudio.apiKey) {
          return reply.code(503).send({ error: "KUGELAUDIO_API_KEY ist auf dem Server nicht gesetzt" });
        }
        const language = (req.query as { language?: string }).language ?? "de";
        const out: Array<{ id: string; label: string; gender?: string; category?: string; quality?: string }> = [];
        for (let offset = 0; offset < 2000; offset += 100) {
          const u = new URL(`${kugelRestBase(config.kugelaudio.baseUrl)}/v1/voices`);
          if (language) u.searchParams.set("language", language);
          u.searchParams.set("limit", "100");
          u.searchParams.set("offset", String(offset));
          const res = await fetch(u, { headers: { Authorization: `Bearer ${config.kugelaudio.apiKey}` } });
          if (!res.ok) return reply.code(res.status).send({ error: (await res.text()).slice(0, 300) });
          const d = (await res.json()) as KugelVoiceList;
          const page = d.voices ?? [];
          for (const v of page) {
            out.push({
              id: String(v.id),
              label: `${v.name} (${[v.sex, v.category].filter(Boolean).join(", ")})`,
              ...(v.sex ? { gender: v.sex } : {}),
              ...(v.category ? { category: v.category } : {}),
              ...(v.quality ? { quality: v.quality } : {}),
            });
          }
          if (page.length < 100 || (d.total !== undefined && out.length >= d.total)) break;
        }
        return reply.send({ language, voices: out });
      }

      const r = await mistralVoices(type ? `?type=${encodeURIComponent(type)}` : "", { method: "GET" });
      return reply.code(r.status).send(r.body);
    },
  );

  app.post(
    "/voices",
    {
      // Referenzaufnahmen sind base64 — der Fastify-Default (1 MB) wäre zu knapp.
      bodyLimit: 12 * 1024 * 1024,
      schema: {
        tags: ["tts"],
        summary: "Stimme aus einer Referenzaufnahme klonen (Voxtral, zero-shot)",
        body: {
          type: "object",
          required: ["name", "sampleAudio"],
          properties: {
            name: { type: "string" },
            sampleAudio: { type: "string" },
            sampleFilename: { type: "string" },
            description: { type: "string" },
            retentionNotice: { type: "number" },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body as CreateVoiceBody;
      const r = await mistralVoices("", {
        method: "POST",
        body: {
          name: b.name,
          sample_audio: b.sampleAudio,
          ...(b.sampleFilename ? { sample_filename: b.sampleFilename } : {}),
          ...(b.description ? { description: b.description } : {}),
          // Löschfrist immer mitgeben: eine geklonte Stimme ist personenbezogen.
          retention_notice: b.retentionNotice ?? 30,
        },
      });
      return reply.code(r.status).send(r.body);
    },
  );

  app.delete(
    "/voices/:id",
    { schema: { tags: ["tts"], summary: "Geklonte Stimme löschen" } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const r = await mistralVoices(`/${encodeURIComponent(id)}`, { method: "DELETE" });
      return reply.code(r.status).send(r.body);
    },
  );

  // Hörprobe (0.19.0): ein kurzer Satz mit der Stimme aus dem Formular — auch ungespeichert.
  app.post(
    "/preview",
    {
      schema: {
        tags: ["tts"],
        summary: "Hörprobe einer Stimme (WAV in der Abtastrate der Telefonie)",
        body: {
          type: "object",
          required: ["provider", "text"],
          properties: {
            provider: { type: "string", maxLength: 40 },
            model: { type: "string", maxLength: 200 },
            voice: { type: "string", maxLength: 200 },
            language: { type: "string", maxLength: 20 },
            speed: { type: "number", minimum: 0.5, maximum: 2 },
            stability: { type: "number", minimum: 0, maximum: 1 },
            similarityBoost: { type: "number", minimum: 0, maximum: 1 },
            text: { type: "string", minLength: 1, maxLength: PREVIEW_MAX_CHARS },
          },
        },
      },
    },
    async (req, reply) => {
      const b = req.body as {
        provider: string;
        model?: string;
        voice?: string;
        language?: string;
        speed?: number;
        stability?: number;
        similarityBoost?: number;
        text: string;
      };
      const entry = TTS_PROVIDERS.find((p) => p.id === b.provider && p.implemented && isReleased(p));
      if (!entry) return reply.code(400).send({ error: "Unbekannter TTS-Provider" });
      if (!isConfigured(entry)) {
        return reply.code(422).send({ error: `${entry.envKey} ist auf dem Server nicht gesetzt` });
      }
      try {
        const wav = await synthesizePreview(
          {
            provider: entry.id,
            // Leeres Modell wie im Anruf auflösen (agentResolver): der Server-Default, den jeder
            // Builder dann selbst einordnet — sonst klänge die Probe anders als das Telefonat.
            model: b.model?.trim() || config.defaultAgent.speakModel,
            ...(b.voice?.trim() ? { voice: b.voice.trim() } : {}),
            ...(b.language ? { language: b.language } : {}),
            ...(b.speed !== undefined ? { speed: b.speed } : {}),
            ...(b.stability !== undefined ? { stability: b.stability } : {}),
            ...(b.similarityBoost !== undefined ? { similarityBoost: b.similarityBoost } : {}),
          },
          b.text,
        );
        return reply.header("cache-control", "no-store").type("audio/wav").send(wav);
      } catch (err) {
        if (err instanceof PreviewError) return reply.code(err.status).send({ error: err.message });
        throw err;
      }
    },
  );
}
