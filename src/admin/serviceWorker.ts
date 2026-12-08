/**
 * Service Worker als geschlossener Stand je Version (0.19.1, Muster aus EhrenPfoten).
 *
 * `webui/sw.js` ist eine Vorlage: Welche Dateien zu einem Stand gehören und wie er heißt, setzt
 * dieser Server ein — gebildet aus den Dateien selbst (Prüfsumme über Pfad und Inhalt), nicht
 * von Hand hochgezählt. Jede Änderung an einer ausgelieferten Datei ergibt so ein neues `sw.js`;
 * der Browser lädt den neuen Stand komplett im Hintergrund, und die Oberfläche bietet „Neu laden"
 * an (`webui/js/sw-update.js`). Ein Mischstand — neues `app.js` gegen alte Views — entsteht nicht.
 *
 * Im Container ändert sich nichts, der Stand wird einmal gebildet. Lokal wird er je Abruf neu
 * gebildet, damit jede bearbeitete Datei zur neuen Version wird.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { FastifyInstance } from "fastify";

export interface ShellRoots {
  readonly webui: string;
  readonly nodeModules: string;
}

export interface ShellManifest {
  /** 12 Hex-Zeichen aus der Prüfsumme, Teil des Cache-Namens. */
  readonly version: string;
  /** Die Adressen, die der Service Worker vorab lädt, sortiert. */
  readonly files: readonly string[];
}

/** Was von der Oberfläche in den Stand gehört: Seite, Code, Stile, Manifest, Bilder. */
const WEBUI_FILE = /\.(?:html|js|css|webmanifest|png|svg|ico|webp)$/;
/**
 * Was nie hineingehört: der Worker selbst, das Einbettungs-Skript des Web-Widgets (lädt eine
 * fremde Seite, nicht die Oberfläche) und die großen App-Symbole, die nur das Betriebssystem bei
 * der Installation abholt. Weitere HTML-Seiten (Widget-Demo, alter Entwurf) fallen ohnehin heraus:
 * Zum Stand gehört nur `index.html`.
 */
const WEBUI_SKIP = [/^sw\.js$/, /^widget\.js$/, /^icon-512\.png$/, /^icon-maskable/];

/** Aus node_modules (wie in server.ts gemountet) nur, was die Oberfläche wirklich lädt. */
const VENDOR: ReadonlyArray<{ readonly prefix: string; readonly dir: string; readonly pick: (file: string) => boolean }> = [
  { prefix: "/vendor/hybrids/", dir: "hybrids/src", pick: (file) => file.endsWith(".js") },
  { prefix: "/vendor/glasskit/", dir: "@jungherz-de/glasskit", pick: (file) => file === "glasskit.min.css" },
];

/** Alle Dateien unter `dir`, als Pfade relativ dazu mit `/`. */
function walk(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(dir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export function buildShellManifest(roots: ShellRoots): ShellManifest {
  const entries: Array<{ url: string; file: string }> = [];
  for (const rel of walk(roots.webui)) {
    if (!WEBUI_FILE.test(rel) || WEBUI_SKIP.some((skip) => skip.test(rel))) continue;
    if (rel.endsWith(".html") && rel !== "index.html") continue;
    entries.push({ url: `/${rel}`, file: path.join(roots.webui, rel) });
  }
  for (const vendor of VENDOR) {
    const dir = path.join(roots.nodeModules, vendor.dir);
    for (const rel of walk(dir)) {
      if (vendor.pick(rel)) entries.push({ url: `${vendor.prefix}${rel}`, file: path.join(dir, rel) });
    }
  }
  entries.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

  const hash = createHash("sha256");
  for (const entry of entries) {
    hash.update(`${entry.url}\n`);
    hash.update(readFileSync(entry.file));
    hash.update("\n");
  }
  return { version: hash.digest("hex").slice(0, 12), files: entries.map((entry) => entry.url) };
}

const VERSION_MARK = /\/\* vh:version \*\/ "[^"]*"/;
const PRECACHE_MARK = /\/\* vh:precache \*\/ \[\]/;

/** Setzt Version und Dateiliste in die Vorlage `webui/sw.js` ein. */
export function renderServiceWorker(template: string, manifest: ShellManifest): string {
  if (!VERSION_MARK.test(template) || !PRECACHE_MARK.test(template)) {
    throw new Error("webui/sw.js: Marken für Version oder Dateiliste fehlen");
  }
  return template
    .replace(VERSION_MARK, `/* vh:version */ "${manifest.version}"`)
    .replace(PRECACHE_MARK, () => `/* vh:precache */ ${JSON.stringify(manifest.files, null, 2)}`);
}

/**
 * `GET /sw.js`: die Vorlage mit eingesetztem Stand. Die feste Route schlägt den Platzhalter des
 * statischen Mounts unter `/`. `no-cache`, damit der Browser bei jeder Update-Prüfung nachfragt.
 */
export async function serviceWorkerRoute(app: FastifyInstance, roots: ShellRoots): Promise<void> {
  const render = (): string =>
    renderServiceWorker(readFileSync(path.join(roots.webui, "sw.js"), "utf8"), buildShellManifest(roots));
  let built: string | null = null;
  app.get("/sw.js", { schema: { hide: true } }, async (_req, reply) => {
    const body = process.env.NODE_ENV === "production" ? (built ??= render()) : render();
    return reply.header("cache-control", "no-cache").type("text/javascript; charset=utf-8").send(body);
  });
}
