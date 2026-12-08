/*
 * Schlanker fetch-Wrapper für die Management-API (gleicher Origin, Cookie-Session).
 * Liefert geparste JSON-Daten und wirft bei Fehlern. 401 wird gesondert behandelt,
 * damit die App ins Login-Gate zurückfallen kann.
 */

/** Wird ausgelöst, wenn die API 401 liefert (Session abgelaufen/fehlt). */
export class UnauthorizedError extends Error {
  constructor() {
    super("unauthorized");
    this.name = "UnauthorizedError";
  }
}

/** Wird bei sonstigen HTTP-Fehlern (>=400) geworfen. */
export class ApiError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request(method, path, body) {
  const opts = {
    method,
    headers: {},
    credentials: "same-origin",
  };
  if (body !== undefined) {
    opts.headers["content-type"] = "application/json";
    opts.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new ApiError(0, `Netzwerkfehler: ${e.message}`);
  }

  if (res.status === 401) throw new UnauthorizedError();

  // 204 / leerer Body
  const text = await res.text();
  const data = text ? safeJson(text) : null;

  if (!res.ok) {
    const msg = data && (data.message || data.error) ? data.message || data.error : null;
    throw new ApiError(res.status, msg);
  }
  return data;
}

/** Wie request(), liefert aber den Antwortkörper als Blob (Audio). */
async function requestBlob(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiError(0, `Netzwerkfehler: ${e.message}`);
  }
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    const data = safeJson(await res.text());
    throw new ApiError(res.status, data && (data.message || data.error) ? data.message || data.error : null);
  }
  return res.blob();
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const api = {
  // Auth
  me: () => request("GET", "/api/me"),
  login: (password) => request("POST", "/api/login", { password }),
  logout: () => request("POST", "/api/logout"),

  // Agents
  listAgents: () => request("GET", "/api/agents"),
  getAgent: (id) => request("GET", `/api/agents/${id}`),
  createAgent: (data) => request("POST", "/api/agents", data),
  updateAgent: (id, data) => request("PATCH", `/api/agents/${id}`, data),
  deleteAgent: (id) => request("DELETE", `/api/agents/${id}`),

  // Tools (eingebaute, read-only)
  listTools: () => request("GET", "/api/tools"),

  // Ambience-Presets (read-only)
  listAmbiencePresets: () => request("GET", "/api/ambience"),

  // TTS-Provider-Katalog (read-only): Modelle, Stimmen, DSGVO-Einstufung
  listTtsProviders: () => request("GET", "/api/tts/providers"),

  // Hörprobe (0.19.0): ein Satz mit der Stimme aus dem Formular, als WAV-Blob.
  ttsPreview: (body) => requestBlob("POST", "/api/tts/preview", body),

  // Voxtral-Stimmen: auflisten, aus Referenzaudio klonen, löschen
  listTtsVoices: (type) => request("GET", `/api/tts/voices${type ? `?type=${type}` : ""}`),
  createTtsVoice: (data) => request("POST", "/api/tts/voices", data),
  deleteTtsVoice: (id) => request("DELETE", `/api/tts/voices/${id}`),

  // Web-Widget: Embed-Key rotieren (macht einen geleakten Key wertlos)
  rotateWidgetKey: (id) => request("POST", `/api/agents/${id}/widget/key`),

  // Vorübersetzte Ansagen: lesen, (neu) erzeugen — auch für eine noch fehlende Sprache —
  // und einzelne Einträge von Hand korrigieren (0.18.3; leerer Text löscht den Eintrag).
  getTranslations: (id) => request("GET", `/api/agents/${id}/translations`),
  regenerateTranslation: (id, lang) =>
    request("POST", `/api/agents/${id}/translations/${lang}/regenerate`),
  saveTranslation: (id, lang, entries) =>
    request("PUT", `/api/agents/${id}/translations/${lang}`, { entries }),

  // Requests (Anrufe)
  listRequests: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    return request("GET", `/api/requests${q ? `?${q}` : ""}`);
  },
  getRequest: (id) => request("GET", `/api/requests/${id}`),
  recordingUrl: (id) => `/api/requests/${id}/recording`,
  // Laufenden Anruf beenden (legt den Kanal des Anrufers über die Telefonanlage auf).
  hangupRequest: (id) => request("POST", `/api/requests/${id}/hangup`),
  // Tage mit Anrufen im Zeitraum [from, to) — Markierungen im Kalender.
  requestDays: (params) => request("GET", `/api/requests/days?${query(params)}`),

  // Kennzahlen (0.19.0): Zeitraum als lokale Tagesgrenzen + Zeitzone des Browsers.
  statsOverview: (params) => request("GET", `/api/stats/overview?${query(params)}`),
  statsAgents: (params) => request("GET", `/api/stats/agents?${query(params)}`),
};

function query(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  return qs.toString();
}
