/**
 * Komprimiert die festen Dateien (0.19.3): die Oberfläche samt Service Worker, die Bibliotheken unter
 * /vendor, die Seite des Web-Widgets und die Oberfläche der API-Doku. Der Stand der Oberfläche schrumpft
 * damit von 603 auf 147 KB, das Web-Widget beim ersten Öffnen auf einer fremden Website von 901 auf
 * 207 KB (die Seite und 191 Module von sip.js, dort hilft kein Service Worker). Von einem Proxy davor
 * hängt das nicht ab: Ob er komprimiert, entscheidet bei einer Appliance der Betreiber.
 *
 * Nur feste Dateien, nie die API: In einer Antwort, die ein Geheimnis und zugleich Eingaben von außen
 * enthält, verriete die komprimierte Größe das Geheimnis Stück für Stück (BREACH). Der Transkript-Strom
 * darf ohnehin nicht gepuffert werden, und Aufnahmen kommen in Teilabrufen.
 *
 * Gerechnet wird je Inhalt und Verfahren einmal, danach kommt das Ergebnis aus dem Speicher. Schlüssel
 * ist die Prüfsumme des Inhalts, nicht die Adresse: Die Widget-Seite ist für jeden Schlüssel dieselbe
 * Datei — über die Adresse ließe sich der Speicher von außen füllen —, und eine bearbeitete Datei ist
 * lokal sofort eine neue. Muster und Verhalten wie in den Schwesterprojekten, ohne neue Abhängigkeit.
 */
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

import type { FastifyInstance, FastifyRequest } from "fastify";

export type Encoding = "br" | "gzip";

/** Was gepackt wird, nicht was ausgenommen ist: Eine neue Route bleibt unkomprimiert, bis jemand sie hier einträgt. */
const PREFIXES = ["/vendor/", "/docs/static/"];
/**
 * Die Oberfläche liegt direkt unter `/` und hat keinen eigenen Anfang; ihre Dateien erkennt man an der Route
 * ihres Mounts. Dazu der Service Worker, den der Server zusammensetzt, und die Seite des Web-Widgets: Sie ist
 * für jeden Schlüssel dieselbe Datei, der Schlüssel steht nur in der Adresse.
 */
const ROUTES = new Set(["/*", "/sw.js", "/widget/:key"]);
const TEXT = /^(?:text\/|application\/(?:javascript|json|manifest\+json)|image\/svg\+xml)/;
/** Darunter passt die Antwort ohnehin in ein Paket. */
const MIN_BYTES = 1024;
/** Weit über der Zahl unserer Dateien; begrenzt nur, was beim Entwickeln an alten Ständen liegen bleibt. */
const MAX_ENTRIES = 1000;

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Stufe 9 für beide: alle 101 Dateien ab 1 KB (3,6 MB) zusammen in gut 100 ms, und jede nur einmal je Start. */
function compress(encoding: Encoding, raw: Buffer): Promise<Buffer> {
  if (encoding === "gzip") return gzipAsync(raw, { level: 9 });
  return brotliAsync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 9,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
}

const cache = new Map<string, Promise<Buffer>>();

function compressed(encoding: Encoding, raw: Buffer): Promise<Buffer> {
  const key = `${encoding}:${createHash("sha256").update(raw).digest("base64")}`;
  const known = cache.get(key);
  if (known) return known;
  const work = compress(encoding, raw);
  cache.set(key, work);
  work.catch(() => cache.delete(key));
  const oldest = cache.keys().next().value;
  if (cache.size > MAX_ENTRIES && oldest !== undefined) cache.delete(oldest);
  return work;
}

/** Brotli vor gzip, sofern der Browser nicht anders gewichtet; `q=0` schließt ein Verfahren aus. */
export function pickEncoding(header: string | undefined): Encoding | null {
  const weights = new Map<string, number>();
  for (const part of (header ?? "").toLowerCase().split(",")) {
    const [name = "", ...params] = part.split(";").map((piece) => piece.trim());
    const weight = params.find((param) => param.startsWith("q="))?.slice(2);
    weights.set(name, weight === undefined ? 1 : Number(weight));
  }
  const weightOf = (name: Encoding): number => weights.get(name) ?? weights.get("*") ?? 0;
  if (weightOf("br") > 0 && weightOf("br") >= weightOf("gzip")) return "br";
  return weightOf("gzip") > 0 ? "gzip" : null;
}

function isFixedFile(request: FastifyRequest): boolean {
  const path = request.url.split("?")[0] ?? "";
  return PREFIXES.some((prefix) => path.startsWith(prefix)) || ROUTES.has(request.routeOptions.url ?? "");
}

/** Vor Swagger und den statischen Mounts registrieren — ein Haken gilt nur für Plugins, die nach ihm kommen. */
export function registerCompression(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    if (!isFixedFile(request)) return payload;
    // Fehler, Umleitungen und Teilabrufe (206) bleiben, wie sie sind.
    if (reply.statusCode !== 200 && reply.statusCode !== 304) return payload;
    const type = reply.getHeader("content-type");
    if (type !== undefined && !TEXT.test(String(type))) return payload;

    // Gilt auch für die unkomprimierte Fassung und für 304: Welche kommt, hängt vom Browser ab.
    const vary = reply.getHeader("vary");
    reply.header("vary", vary ? `${String(vary)}, accept-encoding` : "accept-encoding");
    if (reply.statusCode === 304) return payload;

    const inMemory = typeof payload === "string" || Buffer.isBuffer(payload);
    const size = inMemory ? Buffer.byteLength(payload) : Number(reply.getHeader("content-length"));
    const encoding = pickEncoding(request.headers["accept-encoding"]?.toString());
    if (!encoding || !(size >= MIN_BYTES)) return payload;

    // HEAD kennt nur die Länge der Datei; die komprimierte ergibt sich erst beim Packen, also ohne Angabe.
    if (request.method === "HEAD") {
      reply.header("content-encoding", encoding).removeHeader("content-length").removeHeader("accept-ranges");
      return payload;
    }
    const packed = await compressed(encoding, inMemory ? Buffer.from(payload) : await buffer(payload as Readable));
    reply.header("content-encoding", encoding).header("content-length", packed.length).removeHeader("accept-ranges");
    return packed;
  });
}
