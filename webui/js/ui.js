/*
 * Gemeinsame Bausteine der Ansichten (0.19.0): Icons, Navigation, Meldungen, Kopieren,
 * Beschriftungen und Zeiträume. Die Ansichten rendern im Light DOM mit den GlassKit-
 * Klassen; Styles stehen zentral in app.css.
 */
import { html } from "hybrids";

// ---- Icons ------------------------------------------------------------------

/** Pfade (24er-Raster, Stroke) — dieselben wie im Mockup. */
export const ICON = {
  agent:
    "M3 18v-6a9 9 0 0 1 18 0v6M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z",
  pass: "M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  msg: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3",
  speaker: "M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14",
  tool: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z",
  code: "M16 18l6-6-6-6M8 6l-6 6 6 6",
  db: "M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3zM21 12c0 1.66-4 3-9 3s-9-1.34-9-3M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5",
  plus: "M12 5v14M5 12h14",
  close: "M18 6 6 18M6 6l12 12",
  chevronDown: "M6 9l6 6 6-6",
  chevronLeft: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  back: "M15 18l-6-6 6-6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  copy: "M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  play: "M5 3l14 9-14 9V3z",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  sidebar: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  globe:
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
  trash: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3",
  rotate: "M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10",
  link: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  server: "M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2zM6 6h.01M6 18h.01",
  calendar: "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM16 2v4M8 2v4M3 10h18",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  check: "M20 6 9 17l-5-5",
  alert: "M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
};

/** Ein Icon als SVG (Größe und Strich setzen die GlassKit-Klassen bzw. app.css). */
export function icon(d, cls = "") {
  return html`<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"></path></svg>`;
}

// ---- Navigation -------------------------------------------------------------

/** Zur Ansicht wechseln (app.js setzt den Hash); replace ersetzt den Verlaufseintrag. */
export function navigate(host, view, id, { replace = false } = {}) {
  host.dispatchEvent(new CustomEvent("navigate", { detail: { view, id, replace }, bubbles: true, composed: true }));
}

// ---- Meldungen --------------------------------------------------------------

/*
 * EIN Toast für die ganze Oberfläche (GlassKit, oben in der Mitte), in zwei Arten:
 *  - toast(): eine kurze Bestätigung, die von selbst verschwindet.
 *  - offerToast(): ein stehendes Angebot mit Knopf und × („Neue Version · Neu laden"). Es bleibt,
 *    bis jemand den Knopf oder das × benutzt. Eine Bestätigung dazwischen ersetzt es kurz, danach
 *    kommt es wieder (wie in EhrenPfoten).
 * Im Top Layer (popover="manual", seit GlassKit 1.39): So liegt er auch über einem offenen Modal,
 * das kein z-index erreicht. Vor jedem Zeigen hide-/showPopover, damit er über einem seitdem
 * geöffneten Dialog liegt; unsichtbar bleibt er offen und lässt den Zeiger durch.
 */

let toastEl = null;
let toastTimer = 0;
/** Das stehende Angebot: { message, label, closeLabel, icon, onAction } oder null. */
let pendingOffer = null;

const toastIcon = (d) => `<svg class="glass-toast__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"></path></svg>`;

function toastHost() {
  if (toastEl) return toastEl;
  toastEl = document.createElement("div");
  toastEl.setAttribute("role", "status");
  toastEl.setAttribute("aria-live", "polite");
  if (typeof toastEl.showPopover === "function") toastEl.setAttribute("popover", "manual");
  document.body.appendChild(toastEl);
  toastEl.addEventListener("click", (e) => {
    const button = e.target.closest("button[data-toast]");
    if (!button || !pendingOffer) return;
    const { onAction } = pendingOffer;
    pendingOffer = null;
    clearTimeout(toastTimer);
    toastEl.classList.remove("is-visible");
    if (button.dataset.toast === "action") onAction();
  });
  return toastEl;
}

function showToast(kind, iconSvg, text, buttons = "") {
  const el = toastHost();
  el.className = `glass-toast${kind ? ` glass-toast--${kind}` : ""} vo-toast`;
  el.innerHTML = `${iconSvg}<span class="glass-toast__text"></span>${buttons}`;
  el.querySelector(".glass-toast__text").textContent = text;
  if (el.hasAttribute("popover")) {
    try {
      if (el.matches(":popover-open")) el.hidePopover();
      el.showPopover();
    } catch {
      /* ohne Top Layer bleibt er an seinem Platz */
    }
  }
  // Nächster Frame: erst dann greift der Übergang von unsichtbar nach sichtbar.
  requestAnimationFrame(() => el.classList.add("is-visible"));
}

function showOffer() {
  const { message, label, closeLabel, icon } = pendingOffer;
  showToast(
    "",
    icon,
    message,
    `<button class="glass-toast__action" type="button" data-toast="action"></button>` +
      `<button class="glass-toast__close" type="button" data-toast="close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON.close}"></path></svg></button>`,
  );
  toastEl.querySelector('[data-toast="action"]').textContent = label;
  toastEl.querySelector('[data-toast="close"]').setAttribute("aria-label", closeLabel);
}

/**
 * Kurze Bestätigung. kind: success | warning | error. Fehler bleiben länger stehen — sie wollen
 * gelesen werden. Steht ein Angebot, kommt es danach zurück.
 */
export function toast(text, kind = "success") {
  showToast(kind, toastIcon(kind === "success" ? ICON.check : ICON.alert), text);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (pendingOffer) showOffer();
    else toastEl.classList.remove("is-visible");
  }, kind === "error" ? 5000 : 2600);
}

/**
 * Ein stehendes Angebot mit Knopf; onAction läuft beim Klick auf den Knopf, das × verwirft es.
 * icon: ein SVG als Text mit der Klasse glass-toast__icon.
 */
export function offerToast(message, { label, closeLabel, icon = "", onAction }) {
  pendingOffer = { message, label, closeLabel, icon, onAction };
  clearTimeout(toastTimer);
  showOffer();
}

/**
 * Rückfrage als GlassKit-Modal wie im Mockup („Agent löschen?"). Als natives <dialog>
 * geöffnet: Fokus, Escape und der inerte Hintergrund kommen vom Browser. Der Fokus startet
 * auf „Abbrechen" — bei einer gefährlichen Aktion soll Enter nichts kaputt machen.
 * Liefert true, wenn bestätigt wurde.
 */
export function confirmDialog({ title, text, ok = "OK", cancel = "Abbrechen", danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    const id = `dlg-${Math.random().toString(36).slice(2, 8)}`;
    dlg.className = "glass-modal-overlay vo-app";
    dlg.setAttribute("role", "alertdialog");
    dlg.setAttribute("aria-labelledby", `${id}-t`);
    dlg.setAttribute("aria-describedby", `${id}-d`);
    dlg.innerHTML = `<div class="glass-modal">
      <div class="glass-modal__header"><h2 class="glass-modal__title" id="${id}-t"></h2></div>
      <div class="glass-modal__body"><p id="${id}-d"></p></div>
      <div class="glass-modal__footer">
        <button class="glass-modal__action" type="button" data-r="0"></button>
        <button class="glass-modal__action ${danger ? "glass-modal__action--danger" : "glass-modal__action--primary"}" type="button" data-r="1"></button>
      </div>
    </div>`;
    dlg.querySelector(".glass-modal__title").textContent = title;
    dlg.querySelector(".glass-modal__body p").textContent = text;
    dlg.querySelector('[data-r="0"]').textContent = cancel;
    dlg.querySelector('[data-r="1"]').textContent = ok;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      dlg.classList.remove("is-active");
      setTimeout(() => {
        dlg.close();
        dlg.remove();
      }, 220);
      resolve(value);
    };
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      finish(false);
    });
    dlg.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-r]");
      if (btn) finish(btn.dataset.r === "1");
      else if (e.target === dlg) finish(false); // Klick auf den abgedunkelten Rand
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    dlg.querySelector('[data-r="0"]').focus();
    requestAnimationFrame(() => dlg.classList.add("is-active"));
  });
}

/** Text kopieren; ohne Clipboard-API (http, ältere Browser) über eine Auswahl. */
export async function copyText(text, okMsg = "Kopiert") {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      if (!ok) throw new Error("copy");
    }
    toast(okMsg);
  } catch {
    toast("Kopieren nicht möglich – Text bitte markieren", "warning");
  }
}

// ---- Popover und Menüs ------------------------------------------------------

/**
 * Schließt ein offenes Popover/Menü bei Klick außerhalb oder Escape. `isOpen` und
 * `close` kennen den Zustand der Ansicht; `anchor` liefert das umschließende Element.
 * Liefert die Abmeldung (für connect()).
 */
export function dismissable(host, { isOpen, close, anchors }) {
  const onDown = (e) => {
    if (!isOpen(host)) return;
    const path = e.composedPath();
    if (anchors(host).some((el) => el && path.includes(el))) return;
    close(host);
  };
  // Escape in einem offenen Dialog gehört dem Dialog. Erledigt markiert das Ereignis als
  // verbraucht, damit z. B. ein Sheet dahinter nicht mit zugeht.
  const onKey = (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || !isOpen(host)) return;
    if (e.target && e.target.closest && e.target.closest("dialog")) return;
    e.preventDefault();
    close(host);
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey);
  return () => {
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey);
  };
}

/** Pfeiltasten in einem geöffneten Menü (role="menu"): Fokus wandert über die Einträge. */
export function menuKeys(e) {
  const items = [...e.currentTarget.querySelectorAll('[role="menuitem"]:not([disabled])')];
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(i + 1) % items.length].focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(i - 1 + items.length) % items.length].focus();
  } else if (e.key === "Home") {
    e.preventDefault();
    items[0].focus();
  } else if (e.key === "End") {
    e.preventDefault();
    items[items.length - 1].focus();
  }
}

// ---- Beschriftungen ---------------------------------------------------------

export const LANGS = {
  auto: "Automatisch",
  de: "Deutsch",
  en: "Englisch",
  fr: "Französisch",
  es: "Spanisch",
  it: "Italienisch",
  nl: "Niederländisch",
  pt: "Portugiesisch",
  pl: "Polnisch",
  tr: "Türkisch",
  multi: "Mehrsprachig",
};

/** Sprache für die Anzeige („de-DE" → „Deutsch"). */
export function langLabel(code) {
  if (!code) return "–";
  const base = String(code).toLowerCase().split(/[-_]/)[0];
  return LANGS[code] || LANGS[base] || code;
}

/** Status eines Anrufs: Beschriftung und Badge-Klasse wie im Mockup. */
export const STATUS = {
  completed: ["Abgeschlossen", "glass-badge--success"],
  failed: ["Fehlgeschlagen", "glass-badge--error"],
  abandoned: ["Nicht angenommen", ""],
  in_progress: ["Läuft", "glass-badge--primary"],
  // Ausgehende Aufträge vor dem Wählen (0.20.0) — in der Liste nie zu sehen, im Detail schon.
  queued: ["Wartet", ""],
  preparing: ["Wird vorbereitet", ""],
};

export function statusOf(r) {
  return STATUS[r && r.status] || [r && r.status ? String(r.status) : "–", ""];
}

export function modeOf(mode) {
  return mode === "passthrough" ? ["Passthrough", "glass-badge--primary"] : ["Agent", "glass-badge--success"];
}

/** Anrufer für die Anzeige: Web-Widget-Kennungen als „Web". */
export function callerLabel(r) {
  if (isExpired(r) && !r.callerNumber) return "Nummer gelöscht";
  const raw = (r && r.callerNumber) || "unbekannt";
  return /^web-/.test(raw) ? "Web" : raw;
}

/**
 * Aufbewahrungsfrist abgelaufen (0.21.6)? Dann sind Transkript, Zusammenfassung, Rufnummern,
 * Werkzeugdaten und Aufnahme gelöscht — die Ansichten sagen das, statt leere Felder zu zeigen.
 */
export function isExpired(r) {
  return !!(r && r.contentExpiredAt);
}

/** Ausgehender Anruf (0.20.0)? Ältere Anrufe kennen das Feld nicht — sie sind eingehend. */
export function isOutbound(r) {
  return !!r && r.direction === "outbound";
}

/**
 * Die Gegenseite für Listen: eingehend der Anrufer, ausgehend die angerufene Nummer mit
 * Pfeil (0.20.0). Wer anruft, steht ausgehend in `callerNumber` — das ist die eigene Nummer.
 */
export function partyLabel(r) {
  if (isOutbound(r)) return `↗ ${r.remoteNumber || r.targetNumber || (isExpired(r) ? "Nummer gelöscht" : "unbekannt")}`;
  return callerLabel(r);
}

const nf = (min, max) => new Intl.NumberFormat("de-DE", { minimumFractionDigits: min, maximumFractionDigits: max });
const NF0 = nf(0, 0);
const NF1 = nf(1, 1);
const NF2 = nf(2, 2);

export function fmtInt(n) {
  return NF0.format(Number(n) || 0);
}

/** Millisekunden als Sekunden mit einer Nachkommastelle („0,6 s"); ohne Wert „–". */
export function fmtSec(ms) {
  const n = Number(ms);
  return ms == null || !Number.isFinite(n) || n <= 0 ? "–" : `${NF1.format(n / 1000)} s`;
}

/** Millisekunden als Sekunden mit zwei Nachkommastellen („0,62 s") für Mittelwerte. */
export function fmtSec2(ms) {
  const n = Number(ms);
  return ms == null || !Number.isFinite(n) || n <= 0 ? "–" : `${NF2.format(n / 1000)} s`;
}

export function fmtDec(n, digits = 2) {
  return nf(digits, digits).format(Number(n) || 0);
}

/** Sekunden als „m:ss" (89 → „1:29"). */
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Dauer eines Anrufs in Sekunden: durationSec, sonst Start bis Ende, sonst die Aufnahme.
 * 0 zählt nicht — ältere Anrufe tragen 0 als Schema-Vorgabe.
 */
export function callDurationSec(r) {
  if (!r) return undefined;
  if (typeof r.durationSec === "number" && r.durationSec > 0) return r.durationSec;
  if (r.startedAt && r.endedAt) {
    const sec = Math.round((new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime()) / 1000);
    if (Number.isFinite(sec) && sec > 0) return sec;
  }
  const rec = r.recording && r.recording.durationSec;
  return typeof rec === "number" && rec > 0 ? rec : undefined;
}

/** Dauer eines Anrufs als „m:ss" oder „–". */
export function fmtCallDuration(r) {
  const sec = callDurationSec(r);
  return sec === undefined ? "–" : fmtDuration(sec);
}

/** Laufzeit eines aktiven Anrufs bis `now` als „m:ss". */
export function liveSince(r, now = Date.now()) {
  const start = new Date(r && r.startedAt).getTime();
  return Number.isNaN(start) ? "–" : fmtDuration(Math.max(0, (now - start) / 1000));
}

// ---- Zeit -------------------------------------------------------------------

const WD_SHORT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const WD_LONG = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MONTHS_SHORT = ["Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sept.", "Okt.", "Nov.", "Dez."];

export { MONTHS, WD_LONG };

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** YYYY-MM-DD in lokaler Zeit (Schlüssel der Kennzahlen-API). */
export function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function hhmm(d) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** „Heute", „Gestern" oder „Mi 2.12." */
export function dayLabel(d) {
  const today = startOfDay(new Date());
  if (sameDay(d, today)) return "Heute";
  if (sameDay(d, addDays(today, -1))) return "Gestern";
  return `${WD_SHORT[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
}

/** „Heute, 14:32" */
export function whenLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return `${dayLabel(d)}, ${hhmm(d)}`;
}

/** „Di, 8. Dez. 2026, 14:32" */
export function whenLong(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return `${WD_SHORT[d.getDay()]}, ${d.getDate()}. ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}, ${hhmm(d)}`;
}

/** Kurzes Datum für Achsen: „Mi 2.12." */
export function shortDay(d) {
  return `${WD_SHORT[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
}

/** Zeitraum-Beschriftung wie im Mockup: „Heute", „Gestern", „5. Dez." oder „2.–8. Dez." */
export function rangeLabel(from, to) {
  const today = startOfDay(new Date());
  if (sameDay(from, to)) {
    if (sameDay(from, today)) return "Heute";
    if (sameDay(from, addDays(today, -1))) return "Gestern";
    return `${from.getDate()}. ${MONTHS_SHORT[from.getMonth()]}`;
  }
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear()) {
    return `${from.getDate()}.–${to.getDate()}. ${MONTHS_SHORT[to.getMonth()]}`;
  }
  return `${from.getDate()}. ${MONTHS_SHORT[from.getMonth()]} – ${to.getDate()}. ${MONTHS_SHORT[to.getMonth()]}`;
}

/** Zeitraum als Notiz im Dashboard: „2.–8. Dezember" oder „9. Nov. – 8. Dez." */
export function rangeNote(from, to) {
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear()) {
    return sameDay(from, to) ? `${to.getDate()}. ${MONTHS[to.getMonth()]}` : `${from.getDate()}.–${to.getDate()}. ${MONTHS[to.getMonth()]}`;
  }
  return `${from.getDate()}. ${MONTHS_SHORT[from.getMonth()]} – ${to.getDate()}. ${MONTHS_SHORT[to.getMonth()]}`;
}

/** Lange Zeitraum-Beschriftung für Diagramme: „2. bis 8. Dezember" */
export function rangeLong(from, to) {
  if (from.getMonth() === to.getMonth()) return `${from.getDate()}. bis ${to.getDate()}. ${MONTHS[to.getMonth()]}`;
  return `${from.getDate()}. ${MONTHS[from.getMonth()]} bis ${to.getDate()}. ${MONTHS[to.getMonth()]}`;
}

/** Zeitzone des Browsers (Tagesgrenzen der Kennzahlen). */
export function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
}

/**
 * Säulen der letzten Tage (GlassKit-Columns): Höhe relativ zum größten Wert, mindestens 10 %
 * für Tage mit Anrufen, der letzte Tag als „aktuell" hervorgehoben — wie im Mockup.
 */
export function columns(values) {
  const max = Math.max(1, ...values);
  return values.map((v, i) => ({
    h: `${v ? Math.max(10, Math.round((v / max) * 100)) : 0}%`,
    cls: i === values.length - 1 ? "glass-columns__col--current" : "",
  }));
}

export function columnsView(values, label) {
  return html`<div class="glass-columns" role="img" aria-label="${label}">
    ${columns(values).map((c) => html`<span class="glass-columns__col ${c.cls}" style="${{ height: c.h }}"></span>`)}
  </div>`;
}

/** Reihen einer GlassKit-Verteilung: Klassen für Farbe 1–3 und „Weitere". */
export const DIST_ROW = ["", "glass-distribution__row--2", "glass-distribution__row--3", "glass-distribution__row--other"];
export const DIST_PART = ["", "glass-distribution__part--2", "glass-distribution__part--3", "glass-distribution__part--other"];
