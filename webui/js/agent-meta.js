/*
 * Beschriftungen eines Agenten, die Agentenliste, Formular, Agentenleiste und Überblick
 * teilen (0.19.0): Stimme („KugelAudio · Sandra Kessler"), Rufnummern, Sprachpfad und die
 * Kennzahlen der letzten sieben Tage.
 */
import { api } from "./api.js";
import { addDays, rangeLong, startOfDay, timeZone } from "./ui.js";

/** Kurzname je TTS-Provider wie im Mockup. */
export const TTS_SHORT = {
  deepgram: "Deepgram Aura",
  deepgram_flux: "Deepgram Flux",
  eleven_labs: "ElevenLabs",
  mistral: "Voxtral",
  azure: "Azure",
  kugelaudio: "KugelAudio",
  speechify: "Speechify",
  fish_audio: "Fish Audio",
};

/** Klammerzusatz weg: „Sandra Kessler (deutsch, weiblich)" → „Sandra Kessler". */
export function stripParen(x) {
  return String(x || "").replace(/\s*\(.*\)\s*$/, "");
}

let catalog = null;

/** TTS-Katalog des Servers, einmal je Sitzung geladen; ein Fehler darf es erneut versuchen. */
export function loadTtsCatalog() {
  if (!catalog) {
    catalog = api
      .listTtsProviders()
      .then((r) => (r && r.providers) || [])
      .catch((e) => {
        catalog = null;
        throw e;
      });
  }
  return catalog;
}

/**
 * Stimme in Kurzform: Provider und Stimme aus dem Katalog, sonst das Modell. Freitext-Stimmen
 * (etwa eine ElevenLabs-Voice-ID) zeigen das Modell — eine ID sagt niemandem etwas.
 */
export function voiceLine(a, providers) {
  if (!a) return "";
  if (a.mode === "passthrough") return "Passthrough";
  const speak = a.speak || {};
  const id = speak.provider || "deepgram";
  const entry = (providers || []).find((p) => p.id === id);
  const short = TTS_SHORT[id] || (entry && entry.label) || id;
  const voice = entry && speak.voice ? (entry.voices || []).find((v) => v.id === speak.voice) : undefined;
  const model = entry ? (entry.models || []).find((m) => m.id === (speak.model || entry.defaultModel)) : undefined;
  const detail = stripParen(voice ? voice.label : model ? model.label : speak.model || speak.voice || "");
  return detail ? `${short} · ${detail}` : short;
}

/** Web-Durchwahl, solange das Widget an ist (sonst ""). */
export function webExtenOf(a) {
  const w = (a && a.widget) || {};
  return w.enabled && w.exten ? String(w.exten) : "";
}

/** Rufnummern ohne die Web-Durchwahl — die steht gesondert als „Web 120". */
export function ddisOf(a) {
  const web = webExtenOf(a);
  return ((a && a.targetNumbers) || []).filter((n) => n !== web);
}

/** Rufnummern-Zeile der Karte: „DDI 0711 … · Web 120" oder „Noch keine Rufnummer". */
export function ddiLine(a) {
  const ddis = ddisOf(a);
  const web = webExtenOf(a);
  if (ddis.length) return `DDI ${ddis.join(" · ")}${web ? ` · Web ${web}` : ""}`;
  return web ? `Web ${web}` : "Noch keine Rufnummer";
}

/** Untertitel in der Agentenleiste. */
export function railSubtitle(a, providers) {
  const base =
    a.mode === "passthrough"
      ? `Passthrough → ${a.passthroughTarget || "–"}`
      : `DDI ${ddisOf(a)[0] || webExtenOf(a) || "–"} · ${voiceLine(a, providers)}`;
  return a.enabled === false ? `${base} · inaktiv` : base;
}

/** Sprachpfad für den Kopf des Formulars. */
export function pathLabel(mode, voiceProvider) {
  if (mode === "passthrough") return "Durchstellen";
  return { native: "Native", deepgram: "Deepgram Voice Agent", duplex: "Duplex" }[voiceProvider] || "Native";
}

/**
 * Kennzahlen je Agent für die letzten sieben Tage (heute eingeschlossen). Die Tagesgrenzen
 * rechnet der Browser in seiner Zeitzone — wie im Dashboard.
 */
export async function loadAgentStats() {
  const last = startOfDay(new Date());
  const from = addDays(last, -6);
  const res = await api.statsAgents({
    from: from.toISOString(),
    to: addDays(last, 1).toISOString(),
    tz: timeZone(),
  });
  return { agents: (res && res.agents) || {}, from, last, range: rangeLong(from, last) };
}

/** Tageswerte eines Agenten (sieben Nullen, wenn er im Zeitraum keinen Anruf hatte). */
export function dailyOf(stats, id) {
  const row = stats && stats.agents && stats.agents[id];
  return row && Array.isArray(row.daily) ? row.daily : [0, 0, 0, 0, 0, 0, 0];
}
