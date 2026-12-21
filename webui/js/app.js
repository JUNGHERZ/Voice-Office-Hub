/*
 * Bootstrap der Admin-SPA (Schale seit 0.19.0 nach dem Mockup):
 *  - Auth-Check (/api/me) → Login-Gate oder App.
 *  - Schale je Gerät (layout.js): Telefon mit schwebender Leiste unten und App-Leiste oben,
 *    Tablet mit schwebender Leiste links, Desktop mit fester Seitenleiste.
 *  - Hash-Routing (#/dashboard, #/live, #/agents, #/agents/new, #/agents/:id, #/requests,
 *    #/requests/:id) mit Deep-Links, Vor/Zurück und Rücksprung nach dem Login.
 *  - Theme dunkel → hell → automatisch (folgt dem System), gespeichert in localStorage.
 *  - Punkt am Live-Reiter, solange Anrufe laufen. App-Shell-Cache via Service Worker, neue
 *    Versionen bietet ein Toast „Neu laden" an (sw-update.js).
 *  - Kein Vergrößern auf Telefon und Tablet, auch nicht mit zwei Fingern (no-zoom.js).
 *
 * Routing-Variante HASH: Der statische Server liefert keinen SPA-Fallback für tiefe Pfade.
 * Die Schale selbst ist bewusst kein Hybrids-Element: Sie tauscht nur die Ansicht und baut
 * die Navigation neu, wenn die Geräteklasse wechselt — die Ansicht bleibt dabei stehen.
 */
import { api } from "./api.js";
import { getLayout, onLayout } from "./layout.js";
import { preventZoom } from "./no-zoom.js";
import { registerServiceWorker } from "./sw-update.js";

// View-Definitionen registrieren (Seiteneffekt: define()).
import "./views/login-view.js";
import "./views/dashboard-view.js";
import "./views/live-view.js";
import "./views/agents-view.js";
import "./views/agent-form-view.js";
import "./views/requests-view.js";

// ---- Theme ----------------------------------------------------------------

const THEME_KEY = "vh_theme";
const THEME_NEXT = { dark: "light", light: "auto", auto: "dark" };
const THEME_NAME = { dark: "Dunkel", light: "Hell", auto: "Automatisch" };

/** App-Hintergrund je Theme (--gl-color-bg-dark aus GlassKit) — Quelle für die Fensterleiste. */
const THEME_BG = { dark: "#0e2530", light: "#e8ecf1" };
const systemLight = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

let themeMode = "dark";

function storedTheme() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "auto" ? v : "dark";
  } catch {
    return "dark";
  }
}

/**
 * Fensterleiste (Chrome-PWA) bzw. Statusleiste (Android) nachziehen. Die beiden
 * media-abhängigen <meta theme-color> in index.html folgen nur der OS-Einstellung.
 */
function applyThemeColor(theme) {
  let tag = document.querySelector('meta[name="theme-color"]:not([media])');
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute("name", "theme-color");
    document.head.appendChild(tag);
  }
  tag.setAttribute("content", THEME_BG[theme] || THEME_BG.dark);
}

/** Modus setzen: „auto" folgt dem System und zeigt im Schalter das Auto-Symbol. */
function applyTheme(mode, { persist = true } = {}) {
  themeMode = mode;
  const resolved = mode === "auto" ? (systemLight && systemLight.matches ? "light" : "dark") : mode;
  const root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  if (mode === "auto") root.setAttribute("data-theme-mode", "auto");
  else root.removeAttribute("data-theme-mode");
  applyThemeColor(resolved);
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch {
      /* ignore */
    }
  }
  for (const btn of document.querySelectorAll("[data-action='theme']")) {
    btn.setAttribute("aria-label", themeLabel());
  }
}

function themeLabel() {
  return `Theme wechseln (jetzt: ${THEME_NAME[themeMode]})`;
}

systemLight?.addEventListener?.("change", () => {
  if (themeMode === "auto") applyTheme("auto", { persist: false });
});

// ---- Routing (hash-basiert) -----------------------------------------------

/** Reiter der Navigation je Ansicht. */
const TAB_FOR_VIEW = {
  dashboard: "dashboard",
  live: "live",
  agents: "agents",
  agent: "agents",
  "agent-new": "agents",
  requests: "requests",
  request: "requests",
};

function routeToPath({ view, id }) {
  switch (view) {
    case "live":
      return "/live";
    case "agents":
      return "/agents";
    case "agent-new":
      return "/agents/new";
    case "agent":
      return `/agents/${id || ""}`;
    case "requests":
      return "/requests";
    case "request":
      return `/requests/${id || ""}`;
    default:
      return "/dashboard";
  }
}

function parseHash(hash) {
  const raw = (hash || "").replace(/^#/, "").replace(/^\//, "");
  const [seg, sub] = raw.split("/").filter(Boolean);
  switch (seg) {
    case "live":
      return { view: "live", id: null };
    case "agents":
      if (sub === "new") return { view: "agent-new", id: null };
      if (sub) return { view: "agent", id: sub };
      return { view: "agents", id: null };
    case "requests":
      if (sub) return { view: "request", id: sub };
      return { view: "requests", id: null };
    default:
      return { view: "dashboard", id: null };
  }
}

function currentRoute() {
  return parseHash(window.location.hash);
}

/** Tag des Ansichts-Elements je Route; Anruf-Detail ist ein Sheet über der Anrufliste. */
const TAG_FOR_VIEW = {
  dashboard: "dashboard-view",
  live: "live-view",
  agents: "agents-view",
  agent: "agent-form-view",
  "agent-new": "agent-form-view",
  requests: "requests-view",
  request: "requests-view",
};

// ---- Schale ---------------------------------------------------------------

const root = document.getElementById("app");
let current = { view: "dashboard", id: null };
let authed = false;
let pendingRoute = null;
let suppressHashChange = false;

/** Elemente der Schale (nur solange die App angezeigt wird). */
let shell = null;
let liveCount = 0;

const LOGO = `<span class="vo-logo" aria-hidden="true"><svg viewBox="0 0 512 512"><path d="M150 150v60M203 120v120M256 96v168M309 120v120M362 150v60"></path><text x="256" y="430">HUB</text></svg></span>`;

const THEME_TOGGLE = () => `
  <button class="glass-theme-toggle" type="button" data-action="theme" aria-label="${themeLabel()}">
    <svg class="icon-moon" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
    <svg class="icon-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"></circle><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"></path></svg>
    <svg class="icon-auto" viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"></circle><path d="M12 1.5v1.5M12 21v1.5M4.57 4.57l1.06 1.06M18.37 18.37l1.06 1.06M1.5 12H3M21 12h1.5M4.57 19.43l1.06-1.06M18.37 5.63l1.06-1.06"></path><path d="M9.5 15.4 12 8.8l2.5 6.6M10.4 13.1h3.2"></path></svg>
  </button>`;

const LOGOUT = `<button class="glass-pill" type="button" data-action="logout" aria-label="Abmelden"><svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><path d="M16 17l5-5-5-5"></path><path d="M21 12H9"></path></svg></button>`;

const TABS = [
  {
    key: "dashboard",
    label: "Dashboard",
    icon: '<svg viewBox="0 0 24 24"><path d="M3 11l9-8 9 8"></path><path d="M5 10v10h14V10"></path></svg>',
  },
  {
    key: "live",
    label: "Live",
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"></circle><path d="M16.24 7.76a6 6 0 0 1 0 8.49"></path><path d="M7.76 16.24a6 6 0 0 1 0-8.49"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path><path d="M4.93 19.07a10 10 0 0 1 0-14.14"></path></svg>',
  },
  {
    key: "agents",
    label: "Agents",
    icon: '<svg viewBox="0 0 24 24"><circle cx="9" cy="7" r="4"></circle><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>',
  },
  {
    key: "requests",
    label: "Anrufe",
    icon: '<svg viewBox="0 0 24 24"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>',
  },
];

function navClasses(layout) {
  if (layout.phone) return { wrap: "glass-tab-bar-dock", nav: "glass-tab-bar--floating" };
  if (layout.tablet) {
    return {
      wrap: "vo-navwrap",
      nav: "glass-tab-bar--floating glass-tab-bar--vertical glass-tab-bar--rail glass-tab-bar--labels vo-rail",
    };
  }
  return { wrap: "vo-navwrap", nav: "glass-tab-bar--vertical vo-side" };
}

function liveAria() {
  return liveCount > 0 ? `Live, ${liveCount} laufende${liveCount === 1 ? "r Anruf" : " Anrufe"}` : "Live";
}

function navHtml(layout) {
  const active = TAB_FOR_VIEW[current.view] || "dashboard";
  const tabs = TABS.map((t) => {
    const on = t.key === active;
    const badge =
      t.key === "live"
        ? `<span class="glass-tab-bar__badge glass-tab-bar__badge--dot" data-live-dot ${liveCount > 0 ? "" : "hidden"}></span>`
        : "";
    const aria = t.key === "live" ? ` aria-label="${liveAria()}" data-live-tab` : "";
    return `<button class="glass-tab-bar__item ${on ? "is-active" : ""}" type="button" data-nav="${t.key}" ${on ? 'aria-current="page"' : ""}${aria}>
      <span class="glass-tab-bar__icon">${t.icon}${badge}</span>
      <span class="glass-tab-bar__label">${t.label}</span>
    </button>`;
  }).join("");
  if (layout.phone) return tabs;
  return `
    <div class="glass-tab-bar__leading">
      <a class="vo-brand" href="#/dashboard">${LOGO}<span class="vo-brand__text"><span class="vo-brand__name">Voice-Office-Hub</span><span class="vo-brand__sub">Admin</span></span></a>
    </div>
    ${tabs}
    <div class="glass-tab-bar__trailing">
      <div class="vo-trail">
        <span class="vo-trail__who">admin</span>
        ${THEME_TOGGLE()}
        ${LOGOUT}
      </div>
    </div>`;
}

const APPBAR = () => `
  <header class="vo-appbar">
    ${LOGO}
    <span class="vo-appbar__name">Voice-Office-Hub</span>
    ${THEME_TOGGLE()}
    ${LOGOUT}
  </header>`;

/** Schale aufbauen bzw. an die Geräteklasse anpassen — die Ansicht bleibt erhalten. */
function renderChrome() {
  const layout = getLayout();
  // Desktop: kompakte Dichte wie im Mockup (kleinere Steuerelemente, mehr auf einen Blick).
  if (layout.desk) document.documentElement.setAttribute("data-density", "compact");
  else document.documentElement.removeAttribute("data-density");
  if (!shell) {
    const el = document.createElement("div");
    el.innerHTML = `<div class="vo-navwrap"><nav class="glass-tab-bar" aria-label="Hauptnavigation"></nav></div>
      <main class="vo-content"><div class="vo-appbar-slot vo-contents"></div><div class="vo-contents" data-slot></div></main>`;
    el.addEventListener("click", onShellClick);
    root.replaceChildren(el);
    shell = {
      el,
      wrap: el.querySelector(".vo-navwrap"),
      nav: el.querySelector("nav"),
      appbar: el.querySelector(".vo-appbar-slot"),
      slot: el.querySelector("[data-slot]"),
    };
  }
  const cls = navClasses(layout);
  shell.el.className = `vo-shell vo-shell--${layout.device} vo-app`;
  shell.wrap.className = cls.wrap;
  shell.nav.className = `glass-tab-bar ${cls.nav}`;
  shell.nav.innerHTML = navHtml(layout);
  shell.appbar.innerHTML = layout.phone ? APPBAR() : "";
}

/** Nur den aktiven Reiter umstellen (Routenwechsel). */
function markActiveTab() {
  if (!shell) return;
  const active = TAB_FOR_VIEW[current.view] || "dashboard";
  for (const btn of shell.nav.querySelectorAll("[data-nav]")) {
    const on = btn.dataset.nav === active;
    btn.classList.toggle("is-active", on);
    if (on) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
}

/**
 * Darf die aktuelle Ansicht verlassen werden? Das Agent-Formular fragt bei ungespeicherten
 * Änderungen nach (`mayLeave`); alle anderen Ansichten lassen sofort gehen.
 */
async function mayLeave() {
  const el = shell && shell.slot.firstElementChild;
  return !el || typeof el.mayLeave !== "function" || (await el.mayLeave());
}

async function onShellClick(e) {
  const target = e.target.closest("[data-nav], [data-action]");
  if (!target || !shell || !shell.el.contains(target)) return;
  if (target.dataset.nav) {
    if (await mayLeave()) navigate(target.dataset.nav);
  } else if (target.dataset.action === "theme") {
    applyTheme(THEME_NEXT[themeMode] || "dark");
  } else if (target.dataset.action === "logout") {
    if (await mayLeave()) logout();
  }
}

/** Rendert die Route; Anrufliste und Anruf-Detail teilen sich ein Element. */
function renderRoute(view, id) {
  const prev = current;
  current = { view, id: id || null };
  if (!shell) renderChrome();
  const tag = TAG_FOR_VIEW[view] || "dashboard-view";
  const existing = shell.slot.firstElementChild;
  // Anrufliste und Anruf-Detail teilen sich ein Element, ebenso alle Agenten: Beim Wechsel in
  // der Agentenleiste bleiben Leiste, gewählter Block und Überblick stehen.
  const reuse = existing && existing.localName === tag && (tag === "requests-view" || tag === "agent-form-view");
  if (reuse && tag === "requests-view") {
    existing.requestId = view === "request" ? id || "" : "";
  } else if (reuse) {
    existing.agentId = view === "agent" ? id || "" : "";
  } else {
    const el = document.createElement(tag);
    el.classList.add("vo-view");
    if (tag === "agent-form-view") el.agentId = view === "agent" ? id || "" : "";
    if (tag === "requests-view") el.requestId = view === "request" ? id || "" : "";
    shell.slot.replaceChildren(el);
    // Seite nach oben, wenn die Ansicht wechselt (am Telefon scrollt das Dokument).
    if (prev.view !== view) window.scrollTo(0, 0);
  }
  markActiveTab();
}

function setHash(route, { replace = false } = {}) {
  const path = "#" + routeToPath(route);
  if (window.location.hash === path) {
    renderRoute(route.view, route.id);
    return;
  }
  if (replace) {
    suppressHashChange = true;
    window.history.replaceState(null, "", window.location.pathname + window.location.search + path);
    suppressHashChange = false;
    renderRoute(route.view, route.id);
  } else {
    window.location.hash = path; // → hashchange → renderRoute
  }
}

function navigate(view, id, opts) {
  if (!authed) return;
  setHash({ view, id }, opts);
}

// ---- Live-Zähler ----------------------------------------------------------

let liveTimer = 0;

async function pollLive() {
  clearTimeout(liveTimer);
  if (!authed) return;
  try {
    const res = await api.listRequests({ status: "in_progress", limit: 1 });
    setLiveCount(res.total || 0);
  } catch {
    /* still weiterversuchen */
  }
  liveTimer = setTimeout(pollLive, document.hidden ? 30000 : 10000);
}

function setLiveCount(n) {
  if (n === liveCount) return;
  liveCount = n;
  if (!shell) return;
  shell.nav.querySelector("[data-live-dot]")?.toggleAttribute("hidden", n === 0);
  shell.nav.querySelector("[data-live-tab]")?.setAttribute("aria-label", liveAria());
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && authed) pollLive();
});

// ---- Auth-Flows -----------------------------------------------------------

async function logout() {
  try {
    await api.logout();
  } catch {
    /* ignore */
  }
  authed = false;
  clearTimeout(liveTimer);
  showLogin();
}

function showLogin() {
  shell = null;
  document.documentElement.removeAttribute("data-density");
  root.replaceChildren(document.createElement("login-view"));
}

function showApp(route) {
  authed = true;
  shell = null;
  const target = route || currentRoute();
  setHash(target, { replace: true });
  pollLive();
}

// ---- Event-Bus ------------------------------------------------------------

root.addEventListener("navigate", (e) => {
  const { view, id, replace } = e.detail || {};
  if (view) navigate(view, id, { replace: Boolean(replace) });
});
root.addEventListener("auth-changed", () => {
  const target = pendingRoute || currentRoute();
  pendingRoute = null;
  showApp(target);
});
// Ansichten melden laufende Anrufe mit (Live-Ansicht pollt ohnehin schneller).
root.addEventListener("live-count", (e) => setLiveCount(Number(e.detail) || 0));
// Abgelaufene Session in einer Ansicht → zurück zur Anmeldung.
root.addEventListener("unauthorized", () => {
  if (!authed) return;
  authed = false;
  pendingRoute = currentRoute();
  showLogin();
});

window.addEventListener("hashchange", async (e) => {
  if (suppressHashChange || !authed) return;
  const route = currentRoute();
  // Zurück/Vor oder eine getippte Adresse: Die URL ist schon gewechselt. Wer die Änderungen
  // behalten will, bekommt die alte Adresse zurück (replaceState löst kein hashchange aus).
  if (!(await mayLeave())) {
    window.history.replaceState(null, "", e.oldURL);
    return;
  }
  renderRoute(route.view, route.id);
});

onLayout(() => {
  if (shell) renderChrome();
});

// ---- Start ----------------------------------------------------------------

async function start() {
  applyTheme(storedTheme(), { persist: false });
  preventZoom();
  registerServiceWorker();
  const requested = currentRoute();
  try {
    await api.me();
    showApp(requested);
  } catch {
    pendingRoute = requested;
    showLogin();
  }
}

start();
