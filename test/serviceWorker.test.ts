import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Script } from "node:vm";

import { buildAdminServer } from "../src/admin/server.js";
import { buildShellManifest, renderServiceWorker } from "../src/admin/serviceWorker.js";

/**
 * Der Service Worker liefert die Oberfläche als geschlossenen Stand aus dem Cache (0.19.1, Muster
 * aus EhrenPfoten). Was im Stand fehlt, lädt die Oberfläche beim Start vom Netz, und was nicht zur
 * Version beiträgt, würde nach einer Änderung nie neu geladen. Deshalb: Der Stand ist vollständig,
 * jede Änderung ergibt eine neue Version, und die Vorlage bleibt mit eingesetzter Liste gültiges
 * JavaScript.
 */

const ROOT = process.cwd();
const roots = { webui: path.join(ROOT, "webui"), nodeModules: path.join(ROOT, "node_modules") };

test("Service Worker: der Stand enthält, was die Oberfläche beim Start lädt, ohne Worker, Widget und Entwurf", () => {
  const { version, files } = buildShellManifest(roots);
  assert.match(version, /^[0-9a-f]{12}$/);
  for (const url of [
    "/index.html",
    "/app.css",
    "/manifest.webmanifest",
    "/favicon.svg",
    "/icon-192.png",
    "/js/app.js",
    "/js/sw-update.js",
    "/js/ui.js",
    "/js/views/agent-form-view.js",
    "/vendor/hybrids/index.js",
    "/vendor/glasskit/glasskit.min.css",
  ]) {
    assert.ok(files.includes(url), `fehlt: ${url}`);
  }
  assert.ok(
    files.filter((url) => url.startsWith("/vendor/hybrids/")).length > 10,
    "hybrids besteht aus vielen Modulen, alle gehören dazu",
  );
  for (const url of [
    "/sw.js",
    "/widget.js",
    "/widget-demo.html",
    "/mockup.html",
    "/icon-512.png",
    "/icon-maskable-192.png",
    "/icon-maskable.svg",
    "/vendor/glasskit/glasskit.css",
  ]) {
    assert.ok(!files.includes(url), `gehört nicht zum Stand: ${url}`);
  }
  assert.ok(!files.some((url) => url.startsWith("/vendor/sipjs/")), "sip.js lädt nur das Widget");
  assert.deepEqual([...files].sort(), files, "sortiert, damit die Version nicht von der Reihenfolge abhängt");
});

test("Service Worker: jede Datei, die index.html lädt, gehört zum Stand", () => {
  const html = readFileSync(path.join(roots.webui, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((match) => match[1]!);
  const imports = [...html.matchAll(/"(\/vendor\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]!);
  const { files } = buildShellManifest(roots);
  assert.ok(refs.length >= 5);
  assert.ok(imports.includes("/vendor/hybrids/index.js"), "die Import-Map zeigt auf hybrids");
  for (const ref of [...refs, ...imports]) assert.ok(files.includes(ref), `index.html lädt ${ref}, der Stand kennt es nicht`);
});

test("Service Worker: dieselben Dateien, dieselbe Version; eine Änderung, eine neue", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vh-sw-"));
  const put = (file: string, body: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  };
  put("webui/index.html", "<!doctype html>");
  put("webui/app.css", ":root {}");
  put("webui/js/app.js", "export const a = 1;");
  put("webui/sw.js", "// der Worker selbst");
  put("webui/widget.js", "// Einbettung für fremde Seiten");
  put("webui/widget-demo.html", "Demo");
  put("webui/mockup.html", "Entwurf");
  put("webui/icon-512.png", "png");
  put("webui/.DS_Store", "Finder");
  put("nm/hybrids/src/index.js", "export {}");
  put("nm/hybrids/src/define.js", "export {}");
  put("nm/hybrids/package.json", "{}");
  put("nm/@jungherz-de/glasskit/glasskit.min.css", "");
  put("nm/@jungherz-de/glasskit/glasskit.css", "");
  const local = { webui: path.join(dir, "webui"), nodeModules: path.join(dir, "nm") };
  try {
    const first = buildShellManifest(local);
    assert.deepEqual(first.files, [
      "/app.css",
      "/index.html",
      "/js/app.js",
      "/vendor/glasskit/glasskit.min.css",
      "/vendor/hybrids/define.js",
      "/vendor/hybrids/index.js",
    ]);
    assert.equal(buildShellManifest(local).version, first.version);
    put("webui/js/app.js", "export const a = 2;");
    const second = buildShellManifest(local);
    assert.notEqual(second.version, first.version);
    // Was nicht zum Stand gehört, ändert die Version nicht: Sonst böte jede Widget-Änderung „Neu laden" an.
    put("webui/widget.js", "// geändert");
    put("webui/mockup.html", "geändert");
    assert.equal(buildShellManifest(local).version, second.version);
    // Ein Update von GlassKit ist ein neuer Stand.
    put("nm/@jungherz-de/glasskit/glasskit.min.css", ".glass-card{}");
    assert.notEqual(buildShellManifest(local).version, second.version);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Service Worker: die Vorlage bekommt Version und Liste und bleibt gültiges JavaScript", () => {
  const template = readFileSync(path.join(roots.webui, "sw.js"), "utf8");
  const out = renderServiceWorker(template, { version: "abc123def456", files: ["/index.html", "/js/app.js"] });
  assert.match(out, /const VERSION = \/\* vh:version \*\/ "abc123def456";/);
  assert.match(out, /const PRECACHE = \/\* vh:precache \*\/ \[\n {2}"\/index\.html",\n {2}"\/js\/app\.js"\n\];/);
  assert.match(out, /addEventListener\("message"/);
  assert.doesNotThrow(() => new Script(out));
  assert.throws(() => renderServiceWorker("// ohne Marken", { version: "x", files: [] }), /Marken/);
});

test("Service Worker: GET /sw.js liefert die Vorlage mit eingesetztem Stand, nicht die Datei", async () => {
  const app = await buildAdminServer();
  try {
    const res = await app.inject({ method: "GET", url: "/sw.js" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["cache-control"], "no-cache");
    assert.match(String(res.headers["content-type"]), /^text\/javascript/);
    const { version } = buildShellManifest(roots);
    assert.ok(res.body.includes(`/* vh:version */ "${version}"`), "Version des aktuellen Stands");
    assert.ok(res.body.includes('"/js/app.js"'), "Dateiliste eingesetzt");
    assert.ok(!res.body.includes("/* vh:precache */ []"), "nicht die leere Vorlage");
  } finally {
    await app.close();
  }
});
