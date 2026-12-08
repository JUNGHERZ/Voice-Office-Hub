/*
 * Service Worker und neue Versionen (0.19.1, Muster aus EhrenPfoten). Der Worker (sw.js) liefert
 * die Oberfläche als geschlossenen Stand aus dem Cache; liegt auf dem Server ein neuerer, lädt er
 * ihn im Hintergrund und wartet. Dann bietet ein Toast „Neue Version von Voice-Office-Hub ·
 * Neu laden" an: Ein Klick lässt den neuen Stand übernehmen und lädt die Seite neu. Das ×
 * („Später") verwirft das Angebot; den neuen Stand gibt es dann, sobald alle Fenster zu sind.
 *
 * Nachgesehen wird beim Laden, wenn die Oberfläche wieder in den Vordergrund kommt, und stündlich,
 * solange sie sichtbar ist: Die Live-Ansicht bleibt mitunter tagelang auf einem Bildschirm offen.
 */
import { ICON, offerToast } from "./ui.js";

const CHECK_EVERY_MS = 60 * 60 * 1000;
const REFRESH = `<svg class="glass-toast__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON.rotate}"></path></svg>`;

/** Nur nach einem Klick auf „Neu laden" neu laden, nicht wenn der allererste Worker übernimmt. */
let reloadRequested = false;
/** Der wartende Worker, für den das Angebot schon stand; ein verworfenes kommt erst beim nächsten Laden wieder. */
let offeredFor = null;

function offer(registration) {
  const waiting = registration.waiting;
  // Ohne bisherigen Worker ist die Seite schon der neue Stand, nichts anzubieten.
  if (!waiting || !navigator.serviceWorker.controller || waiting === offeredFor) return;
  offeredFor = waiting;
  offerToast("Neue Version von Voice-Office-Hub", {
    label: "Neu laden",
    closeLabel: "Später",
    icon: REFRESH,
    onAction: () => {
      reloadRequested = true;
      // Der gerade wartende Worker, nicht der vom Zeigen des Angebots: Kam seitdem ein neuerer
      // Stand, hat er den älteren ersetzt, eine Nachricht an den ginge ins Leere.
      const current = registration.waiting;
      if (current) current.postMessage("skip-waiting");
      else location.reload();
    },
  });
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadRequested) location.reload();
  });
  window.addEventListener("load", async () => {
    let registration;
    try {
      registration = await navigator.serviceWorker.register("/sw.js");
    } catch {
      return; // Progressive Enhancement: ohne Worker kommt alles vom Netz
    }
    // Ist der Worker gesperrt (Richtlinie, Testbrowser), liefert register() mitunter nichts.
    if (!registration) return;
    offer(registration);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker?.addEventListener("statechange", () => {
        if (worker.state === "installed") offer(registration);
      });
    });
    const check = () => void registration.update().catch(() => undefined);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") check();
    });
    setInterval(() => {
      if (document.visibilityState === "visible") check();
    }, CHECK_EVERY_MS);
  });
}
