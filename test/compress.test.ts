import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

// Widget-Seite und Transkript gibt es nur mit eingeschaltetem Widget (vor dem dynamischen config-Import).
process.env.WEBRTC_ENABLED = "true";

import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import Fastify, { type FastifyInstance } from "fastify";

const { buildAdminServer } = await import("../src/admin/server.js");
const { buildShellManifest } = await import("../src/admin/serviceWorker.js");
const { pickEncoding, registerCompression } = await import("../src/admin/compress.js");
const { widgetRoutes } = await import("../src/admin/routes/widget.js");

/**
 * Feste Dateien gehen mit Brotli oder gzip hinaus (0.19.3), die API nie. Geprüft wird, dass sich jede
 * Datei zu genau ihrem Inhalt entpackt, dass 304, Teilabruf und HEAD stimmen und dass weder die API noch
 * der Transkript-Strom gepackt werden: Dort stünden Geheimnis und fremde Eingaben in derselben Antwort,
 * und die komprimierte Größe verriete das Geheimnis (BREACH).
 */

const ROOT = process.cwd();
const roots = { webui: path.join(ROOT, "webui"), nodeModules: path.join(ROOT, "node_modules") };
/** Was Chrome anbietet. */
const BROWSER = "gzip, deflate, br, zstd";

let app: FastifyInstance;
before(async () => {
  app = await buildAdminServer();
});
after(async () => {
  await app.close();
});

function get(url: string, encoding?: string, headers: Record<string, string> = {}, target?: FastifyInstance) {
  return (target ?? app).inject({
    method: "GET",
    url,
    headers: { ...(encoding ? { "accept-encoding": encoding } : {}), ...headers },
  });
}

test("Komprimierung: jede feste Datei entpackt sich zu genau ihrem Inhalt", async () => {
  const { files } = buildShellManifest(roots);
  // Der ganze Stand der Oberfläche, dazu was nicht zu ihm gehört: Startseite, Worker, Einbettung und Demo
  // des Widgets, sip.js und die Oberfläche der API-Doku.
  const urls = [
    ...files,
    "/",
    "/sw.js",
    "/widget.js",
    "/widget-demo.html",
    "/vendor/sipjs/index.js",
    "/vendor/sipjs/api/user-agent.js",
    "/docs/static/swagger-ui.css",
    "/docs/static/swagger-ui-bundle.js",
  ];
  let raw = 0;
  let sent = 0;
  for (const url of urls) {
    const plain = await get(url);
    assert.equal(plain.statusCode, 200, url);
    assert.equal(plain.headers["content-encoding"], undefined, `${url} ohne Accept-Encoding`);
    for (const round of ["gepackt", "aus dem Speicher"]) {
      const packed = await get(url, BROWSER);
      const text = /^(?:text\/|image\/svg|application\/(?:javascript|json|manifest))/.test(
        String(packed.headers["content-type"]),
      );
      const expected = text && plain.rawPayload.length >= 1024 ? "br" : undefined;
      assert.equal(packed.headers["content-encoding"], expected, `${url} (${round})`);
      assert.equal(Number(packed.headers["content-length"]), packed.rawPayload.length, `${url} (${round})`);
      const body = expected ? brotliDecompressSync(packed.rawPayload) : packed.rawPayload;
      assert.ok(body.equals(plain.rawPayload), `${url} (${round}) hat denselben Inhalt`);
      assert.equal(packed.headers.vary, text ? "accept-encoding" : undefined, url);
      if (round === "gepackt" && files.includes(url)) {
        raw += plain.rawPayload.length;
        sent += packed.rawPayload.length;
      }
    }
  }
  assert.ok(sent * 3 < raw, `der Stand schrumpft auf weniger als ein Drittel (${sent} von ${raw} Bytes)`);
});

test("Komprimierung: gzip, 304, Teilabruf, HEAD und der Worker", async () => {
  const css = "/vendor/glasskit/glasskit.min.css";
  const plain = await get(css);
  const gz = await get(css, "gzip");
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.ok(gunzipSync(gz.rawPayload).equals(plain.rawPayload));
  assert.equal(gz.headers["accept-ranges"], undefined, "Teilabrufe gibt es nur unkomprimiert");

  const fresh = await get(css, BROWSER, { "if-none-match": String(gz.headers.etag) });
  assert.equal(fresh.statusCode, 304);
  assert.equal(fresh.headers.vary, "accept-encoding");
  assert.equal(fresh.rawPayload.length, 0);

  const part = await get(css, BROWSER, { range: "bytes=0-9" });
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers["content-encoding"], undefined);
  assert.ok(part.rawPayload.equals(plain.rawPayload.subarray(0, 10)));

  const head = await app.inject({ method: "HEAD", url: css, headers: { "accept-encoding": BROWSER } });
  assert.equal(head.statusCode, 200);
  assert.equal(head.headers["content-encoding"], "br");
  assert.equal(head.headers["content-length"], undefined, "nie die Länge der unkomprimierten Datei");

  // Der Worker bleibt bei jeder Update-Prüfung frisch, auch gepackt.
  const sw = await get("/sw.js", BROWSER);
  assert.equal(sw.headers["content-encoding"], "br");
  assert.equal(sw.headers["cache-control"], "no-cache");
});

/** Antworten mit Geheimnissen oder Eingaben von außen verrieten über ihre komprimierte Größe, was in ihnen steht. */
test("Komprimierung: nie die API und ihre Beschreibung, nie eine Fehlerseite", async () => {
  const spec = await get("/openapi.json", BROWSER);
  assert.equal(spec.statusCode, 200);
  assert.ok(spec.rawPayload.length >= 1024, "groß genug, dass sie sonst gepackt würde");
  for (const url of [
    "/openapi.json",
    "/docs/json",
    "/api/me",
    "/api/gibt-es-nicht",
    "/gibt-es-nicht.js",
    "/vendor/glasskit/gibt-es-nicht.css",
    "/docs/static/gibt-es-nicht.js",
  ]) {
    const res = await get(url, BROWSER);
    assert.equal(res.headers["content-encoding"], undefined, url);
  }
});

const KEY = "k".repeat(32);
const TOKEN = "a".repeat(32);
/** Lang genug, dass die Antwort über der Mindestgröße liegt; was gesprochen wurde, ist Eingabe von außen. */
const TURNS = Array.from({ length: 20 }, (_, i) => ({
  t: i,
  speaker: i % 2 ? "caller" : "agent",
  text: `Satz ${i}: Ich hätte gern einen Termin am Dienstag um zehn.`,
}));

async function widgetApp(): Promise<FastifyInstance> {
  // forceCloseConnections: Ein offener Strom ist für Fastify keine „idle"-Verbindung, close() wartete ewig.
  const widget = Fastify({ logger: false, forceCloseConnections: true });
  registerCompression(widget);
  const call = { status: "in_progress", agentId: "a1", transcript: TURNS };
  await widget.register(widgetRoutes, {
    deps: {
      findByWidgetKey: async (key) =>
        key === KEY
          ? { _id: "a1", name: "Demo", widget: { enabled: true, key: KEY, exten: "120", allowedOrigins: ["https://kunde.de"], showTranscript: true } }
          : null,
      findCallByToken: async (token) => (token === TOKEN ? call : null),
      findCallsByTokens: async () => [{ ...call, widgetToken: TOKEN }],
      widgetSettingsForAgent: async () => ({ showTranscript: true, allowedOrigins: [] }),
    },
  });
  return widget;
}

test("Komprimierung: die Widget-Seite gepackt, Transkript und Strom nie", async () => {
  const widget = await widgetApp();
  try {
    // Die Seite ist für jeden Schlüssel dieselbe Datei; wer einbetten darf, steht im Kopf und bleibt.
    const plain = await get(`/widget/${KEY}`, undefined, {}, widget);
    const packed = await get(`/widget/${KEY}`, BROWSER, {}, widget);
    assert.equal(packed.statusCode, 200);
    assert.equal(packed.headers["content-encoding"], "br");
    assert.ok(brotliDecompressSync(packed.rawPayload).equals(plain.rawPayload));
    assert.equal(packed.headers["content-security-policy"], "frame-ancestors 'self' https://kunde.de");

    const poll = await get(`/api/widget/call/${TOKEN}`, BROWSER, {}, widget);
    assert.equal(poll.statusCode, 200);
    assert.ok(poll.rawPayload.length >= 1024, "groß genug, dass es sonst gepackt würde");
    assert.equal(poll.headers["content-encoding"], undefined);

    // Der Strom über einen echten Port: inject() kann keine offene Antwort lesen.
    await widget.listen({ host: "127.0.0.1", port: 0 });
    const { port } = widget.server.address() as { port: number };
    const stream = await new Promise<{ headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
      const path = `/api/widget/call/${TOKEN}/stream`;
      const req = http.request({ host: "127.0.0.1", port, path, headers: { "accept-encoding": BROWSER }, agent: false }, (res) => {
        res.setEncoding("utf8");
        let text = "";
        res.on("data", (chunk: string) => {
          text += chunk;
          if (!text.includes("event: turn")) return;
          resolve({ headers: res.headers, text });
          req.destroy();
        });
        res.on("error", () => {});
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(stream.headers["content-encoding"], undefined);
    assert.match(stream.text, /Termin am Dienstag/, "lesbar, nicht gepackt");
  } finally {
    await widget.close();
  }
});

test("Komprimierung: Brotli vor gzip, Gewichte und Ausschlüsse des Browsers gelten", () => {
  for (const [header, expected] of [
    [BROWSER, "br"],
    ["gzip, deflate", "gzip"],
    ["br;q=0, gzip", "gzip"],
    ["br;q=0.5, gzip;q=1.0", "gzip"],
    ["BR ; q=1", "br"],
    ["*", "br"],
    ["gzip;q=0, *;q=0", null],
    ["identity", null],
    ["deflate, zstd", null],
    ["gzip;q=quatsch", null],
    ["", null],
    [undefined, null],
  ] as const) {
    assert.equal(pickEncoding(header), expected, String(header));
  }
});
