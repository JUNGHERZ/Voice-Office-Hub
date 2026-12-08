/*
 * Service Worker der Oberfläche: ein geschlossener Stand je Version (seit 0.19.1, Muster aus EhrenPfoten).
 *
 * Cache-first: Die Oberfläche startet aus dem Stand, ohne jede Datei einzeln beim Server
 * nachzufragen. Ein Mischstand (neues app.js gegen alte Views) entsteht trotzdem nicht: Der
 * Worker lädt beim Installieren ALLE Dateien eines Stands (alles oder nichts) und liefert nur aus
 * diesem Stand. Version und Dateiliste setzt der Server ein (src/admin/serviceWorker.ts), aus einer
 * Prüfsumme über die Dateien; nichts wird von Hand hochgezählt. Eine neue Version wartet, bis die
 * Oberfläche „Neu laden" anbietet und jemand klickt (js/sw-update.js), oder bis alle Fenster zu sind.
 *
 * Offline benutzbar ist die Oberfläche damit nicht: Jede Zahl kommt aus /api/**, und die läuft
 * nie über den Cache (Cookie-Session, Live-Daten). Ebenso wenig: der Worker selbst, die API-Doku
 * unter /docs, das Web-Widget mit seiner Demo-Seite und alles, was nicht zum Stand gehört.
 *
 * Ohne eingesetzte Liste (Vorlage direkt ausgeliefert) greift der Worker nicht ein: lieber alles
 * vom Netz als ein Stand, der sich nie mehr erneuert.
 */

const VERSION = /* vh:version */ "dev";
const PRECACHE = /* vh:precache */ [];
const CACHE = `vh-shell-${VERSION}`;
const SHELL = "/index.html";
const IN_SHELL = new Set(PRECACHE);
/** Caches des Workers bis 0.19.0, von Hand hochgezählt (vh-shell-v28). */
const LEGACY = /^vh-shell-v\d+$/;

self.addEventListener("install", (event) => {
  if (PRECACHE.length === 0) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // "reload" am HTTP-Cache des Browsers vorbei: sonst landet im Stand, was dort noch lag.
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })));
      // Übergang vom Worker bis 0.19.0: Dessen Seiten kennen kein „Neu laden" und könnten den
      // neuen Stand nie anbieten. Einmalig sofort übernehmen; ab dann wartet jede neue Version.
      if ((await caches.keys()).some((name) => LEGACY.test(name))) await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name.startsWith("vh-shell-") && name !== CACHE).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

// „Neu laden" in der Oberfläche: der wartende Stand übernimmt sofort.
self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  if (PRECACHE.length === 0) return;
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // Live-Daten und Sitzung

  // Seitenaufruf der Oberfläche (Hash-Router: immer "/"): die Shell dieses Stands.
  if (request.mode === "navigate") {
    if (url.pathname !== "/" && url.pathname !== SHELL) return; // /docs, Widget-Demo …
    event.respondWith(
      (async () => {
        const shell = await (await caches.open(CACHE)).match(SHELL, { ignoreVary: true });
        if (shell) return shell;
        try {
          return await fetch(request);
        } catch {
          return new Response(
            '<!doctype html><meta charset="utf-8"><title>Offline</title>' +
              '<p style="font:16px/1.5 system-ui;padding:2rem">Keine Verbindung zum Server. ' +
              "Sobald er wieder erreichbar ist, lädt die Seite normal.</p>",
            { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
      })(),
    );
    return;
  }

  // Dateien des Stands aus dem Cache; alles andere geht unverändert ans Netz.
  if (url.search || !IN_SHELL.has(url.pathname)) return;
  event.respondWith(
    (async () => {
      const cached = await (await caches.open(CACHE)).match(url.pathname, { ignoreVary: true });
      return cached || fetch(request);
    })(),
  );
});
