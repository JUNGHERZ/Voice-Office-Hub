/*
 * Dashboard (0.19.0, nach dem Mockup): Kacheln, Anrufe pro Tag, Verteilungen und am Desktop
 * eine Spalte mit laufenden und letzten Anrufen. Zeitraum 7 oder 30 Tage.
 *
 * Abweichung vom Mockup: Statt „Kosten je Minute" zeigt die vierte Kachel die Antwortzeit
 * und ihre Bausteine. Pro Anruf liegen nur Mengen vor, keine Preise — eine Kostenzahl aus
 * geschätzten Tarifen sähe genauer aus, als sie ist.
 */
import { define, html } from "hybrids";

import { api, UnauthorizedError } from "../api.js";
import { layoutProperty } from "../layout.js";
import {
  addDays,
  callerLabel,
  partyLabel,
  DIST_PART,
  DIST_ROW,
  fmtInt,
  fmtSec2,
  hhmm,
  liveSince,
  navigate,
  rangeLong,
  rangeNote,
  shortDay,
  startOfDay,
  statusOf,
  timeZone,
  whenLabel,
} from "../ui.js";

const LIVE_MS = 5000;
const STATS_MS = 60000;

const FIRST_NAMES = { fast: "unter 0,8 s", mid: "0,8–1,5 s", slow: "über 1,5 s" };
const PART_NAMES = { think: "LLM (erstes Token)", sentence: "Erster Satz", tts: "TTS" };

function period(days) {
  const today = startOfDay(new Date());
  const from = addDays(today, -(days - 1));
  const to = addDays(today, 1);
  return { from, to, last: today };
}

async function loadStats(host) {
  const p = period(host.days);
  try {
    const res = await api.statsOverview({ from: p.from.toISOString(), to: p.to.toISOString(), tz: timeZone() });
    host.stats = res;
    host.loadedAt = new Date();
    host.error = "";
  } catch (e) {
    if (e instanceof UnauthorizedError) host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
    else if (!host.stats) host.error = "Kennzahlen konnten nicht geladen werden.";
  }
}

async function loadLive(host) {
  try {
    const res = await api.listRequests({ status: "in_progress", limit: 20 });
    host.live = res.items || [];
    host.dispatchEvent(new CustomEvent("live-count", { detail: res.total || 0, bubbles: true }));
  } catch {
    /* still weiterversuchen */
  }
}

function setDays(host, days) {
  if (host.days === days) return;
  host.days = days;
  host.stats = undefined;
  loadStats(host);
}

/** Obergrenze der Achse: wie im Mockup in 50er-Schritten, bei wenigen Anrufen feiner. */
function niceTop(max) {
  if (max >= 50) return Math.ceil(max / 50) * 50;
  return [2, 4, 6, 8, 10, 20, 30, 40, 50].find((t) => t >= max) || 50;
}

/** Zeilen einer Verteilung (Liste) und Teile der Kachel-Leiste. */
function dist(parts, countOf) {
  const sum = parts.reduce((s, p) => s + p.value, 0);
  const max = Math.max(1, ...parts.map((p) => p.value));
  return parts.map((p, i) => ({
    name: p.name,
    g: p.value,
    part: DIST_PART[i] || DIST_PART[3],
    row: DIST_ROW[i] || DIST_ROW[3],
    w: `${Math.round((p.value / max) * 100)}%`,
    count: countOf(p),
    share: sum ? `${Math.round((p.value / sum) * 100)} %` : "–",
  }));
}

function bar(rows, label) {
  return html`<div class="glass-distribution" role="img" aria-label="${label}">
    ${rows.map((p) => html`<span class="glass-distribution__part ${p.part}" style="${{ flexGrow: p.g }}"></span>`)}
  </div>`;
}

function list(rows) {
  return html`<div class="glass-distribution glass-distribution--list">
    ${rows.map(
      (r) => html`<div class="glass-distribution__row ${r.row}">
        <span class="glass-distribution__name glass-badge glass-badge--tone"><span>${r.name}</span></span>
        <span class="glass-distribution__bar" style="${{ width: r.w }}"></span>
        <span class="glass-distribution__count">${r.count}</span>
        <span class="glass-distribution__share">${r.share}</span>
      </div>`,
    )}
  </div>`;
}

function render(host) {
  const { layout, stats, live, days, error, now, loadedAt } = host;
  const desk = layout.desk;
  const p = period(days);
  const s = stats;
  const total = s ? s.total : 0;
  const series = s ? s.daily.map((d) => d.count) : [];
  const top = niceTop(Math.max(0, ...series));
  const chartLabel = s ? `Anrufe pro Tag, ${rangeLong(p.from, p.last)}: ${series.join(", ")}` : "";
  const spark = series.map((v, i) => ({
    h: `${Math.round((v / top) * 100)}%`,
    cls: i === series.length - 1 ? "glass-columns__col--current" : "",
  }));
  const cols = () => spark.map((c) => html`<span class="glass-columns__col ${c.cls}" style="${{ height: c.h }}"></span>`);
  const range = rangeNote(p.from, p.last);

  const firstRows = s
    ? dist(
        s.firstAnswer.buckets.map((b) => ({ name: FIRST_NAMES[b.key], value: b.count })),
        (r) => fmtInt(r.value),
      )
    : [];
  const partRows = s
    ? dist(
        s.latency.parts.map((x) => ({ name: PART_NAMES[x.key], value: x.ms })),
        (r) => fmtSec2(r.value),
      )
    : [];
  const agentRows = s ? dist(s.byAgent.map((a) => ({ name: a.name, value: a.count })), (r) => fmtInt(r.value)) : [];
  const answered = s && s.answered.pct != null ? s.answered.pct : null;
  // Ausgehende Anrufe (0.20.0) zählen eigens — die Kachel erscheint erst, wenn es welche gibt.
  const outbound = s && s.outbound && s.outbound.total > 0 ? s.outbound : null;

  const liveItems = live || [];
  const recent = (s && s.recent) || [];

  return html`
    <div class="glass-split ${desk ? "" : "vo-split--stack"}">
      <div class="glass-split__pane glass-split__main">
        <div class="glass-split__head vo-head">
          <div class="vo-head__titles">
            <h1 class="vo-h1">Dashboard</h1>
            <p class="vo-note">${loadedAt ? `Stand ${hhmm(loadedAt)}` : "Lädt …"}</p>
          </div>
          <div class="vo-head__actions">
            <div class="glass-segmented glass-segmented--sm" role="group" aria-label="Zeitraum">
              <button class="glass-segmented__item" type="button" aria-pressed="${days === 7 ? "true" : "false"}" onclick="${(h) => setDays(h, 7)}">7 Tage</button>
              <button class="glass-segmented__item" type="button" aria-pressed="${days === 30 ? "true" : "false"}" onclick="${(h) => setDays(h, 30)}">30 Tage</button>
            </div>
          </div>
        </div>
        <div class="glass-split__body">
          ${error && html`<p class="vo-status vo-status--error" role="alert">${error}</p>`}
          <div class="vo-tiles">
            <section class="vo-tile">
              <h2 class="vo-tile__k">Anrufe</h2>
              <p class="vo-tile__v">${s ? fmtInt(total) : "–"}</p>
              <div class="vo-tile__foot">
                <span class="vo-note">${range}</span>
                <div class="glass-columns" role="img" aria-label="${chartLabel}">${cols()}</div>
              </div>
            </section>
            <section class="vo-tile">
              <h2 class="vo-tile__k">Angenommen</h2>
              <p class="vo-tile__v">${answered != null ? `${answered} %` : "–"}</p>
              <div class="glass-meter glass-meter--success" role="meter" aria-label="Angenommene Anrufe" aria-valuenow="${answered ?? 0}" aria-valuemin="0" aria-valuemax="100">
                <div class="glass-meter__fill" style="${{ width: `${answered ?? 0}%` }}"></div>
              </div>
            </section>
            ${outbound &&
            html`<section class="vo-tile">
              <h2 class="vo-tile__k">Ausgehend</h2>
              <p class="vo-tile__v">${fmtInt(outbound.total)}</p>
              <span class="vo-note">${outbound.pct != null ? `${outbound.pct} % angenommen` : "noch kein Ergebnis"}</span>
            </section>`}
            <section class="vo-tile">
              <h2 class="vo-tile__k">Ø Erste Antwort</h2>
              <p class="vo-tile__v">${s ? fmtSec2(s.firstAnswer.avgMs) : "–"}</p>
              ${firstRows.length
                ? bar(firstRows, `Erste Antwort: ${firstRows.map((r) => `${r.name} ${r.share}`).join(", ")}`)
                : html`<span class="vo-note">Noch keine Messwerte.</span>`}
            </section>
            <section class="vo-tile">
              <h2 class="vo-tile__k">Ø Antwortzeit</h2>
              <p class="vo-tile__v">${s ? fmtSec2(s.latency.avgMs) : "–"}</p>
              ${partRows.length
                ? bar(partRows, `Antwortzeit: ${partRows.map((r) => `${r.name} ${r.count}`).join(", ")}`)
                : html`<span class="vo-note">Noch keine Messwerte.</span>`}
            </section>
          </div>
          <div class="vo-panels">
            <section class="vo-panel vo-panel--wide">
              <div class="vo-panel__h"><h2 class="vo-panel__t">Anrufe pro Tag</h2><span class="vo-note">${range}</span></div>
              ${s &&
              html`<div class="glass-columns glass-columns--axis" role="img" aria-label="${chartLabel}">
                <div class="glass-columns__plot">${cols()}</div>
                <div class="glass-columns__axis" aria-hidden="true"><span>${fmtInt(top)}</span><span>${fmtInt(top / 2)}</span><span>0</span></div>
                <div class="glass-columns__periods" aria-hidden="true"><span>${shortDay(p.from)}</span><span>${shortDay(p.last)}</span></div>
              </div>`}
            </section>
            <section class="vo-panel">
              <div class="vo-panel__h"><h2 class="vo-panel__t">Erste Antwort</h2><span class="vo-note">Anteil der Anrufe</span></div>
              ${firstRows.length ? list(firstRows) : html`<p class="vo-note">Noch keine Messwerte.</p>`}
            </section>
            <section class="vo-panel">
              <div class="vo-panel__h"><h2 class="vo-panel__t">Antwortzeit nach Baustein</h2><span class="vo-note">Ø je Antwort</span></div>
              ${partRows.length ? list(partRows) : html`<p class="vo-note">Noch keine Messwerte.</p>`}
            </section>
            <section class="vo-panel vo-panel--wide">
              <div class="vo-panel__h"><h2 class="vo-panel__t">Anrufe nach Agent</h2></div>
              ${agentRows.length ? list(agentRows) : html`<p class="vo-note">Keine Anrufe im Zeitraum.</p>`}
            </section>
          </div>
        </div>
      </div>
      <section class="glass-split__pane glass-split__aside" aria-label="Live und letzte Anrufe">
        <div class="glass-split__head">
          <h2 class="vo-panel__t vo-grow">Live</h2>
          <span class="glass-badge ${liveItems.length ? "glass-badge--primary" : ""}">${liveItems.length} ${liveItems.length === 1 ? "läuft" : "laufen"}</span>
        </div>
        <div class="glass-split__body">
          <div class="vo-stack">
            ${liveItems.length === 0 && html`<p class="vo-note">Gerade keine laufenden Anrufe.</p>`}
            ${liveItems.map(
              (r) => html`
                <article class="vo-livecard">
                  <div class="vo-row"><span class="vo-dot" aria-hidden="true"></span><strong class="vo-small">${callerLabel(r)} → ${r.targetNumber || "–"}</strong></div>
                  <p class="vo-small vo-muted">${(r.agentId && r.agentId.name) || "–"} · seit ${liveSince(r, now)}</p>
                  <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => navigate(h, "request", r._id)}">Details</button>
                </article>
              `.key(r._id),
            )}
            <h2 class="vo-h3" style="margin-top: 8px">Letzte Anrufe</h2>
            <div class="glass-list glass-list--bare">
              ${recent.map((r) => {
                const [label, cls] = statusOf(r);
                return html`
                  <button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => navigate(h, "request", r._id)}">
                    <span class="glass-list__content"><span class="glass-list__title">${partyLabel(r)}</span><span class="glass-list__subtitle">${whenLabel(r.startedAt)} · ${(r.agentId && r.agentId.name) || "–"}</span></span>
                    <span class="glass-list__trailing"><span class="glass-badge ${cls}">${label}</span></span>
                  </button>
                `.key(r._id);
              })}
              ${s && recent.length === 0 && html`<p class="vo-note">Noch keine Anrufe.</p>`}
            </div>
          </div>
        </div>
        <div class="glass-split__foot">
          <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => navigate(h, "requests")}">Alle Anrufe anzeigen</button>
        </div>
      </section>
    </div>
  `;
}

export default define({
  tag: "dashboard-view",
  layout: layoutProperty,
  days: 7,
  stats: undefined,
  live: undefined,
  error: "",
  now: 0,
  loadedAt: undefined,
  render: {
    value: render,
    shadow: false,
    connect(host) {
      host.now = Date.now();
      loadStats(host);
      loadLive(host);
      const liveTimer = setInterval(() => loadLive(host), LIVE_MS);
      const statsTimer = setInterval(() => loadStats(host), STATS_MS);
      // Die Dauer laufender Anrufe tickt im Sekundentakt mit.
      const tick = setInterval(() => {
        if (host.live && host.live.length) host.now = Date.now();
      }, 1000);
      return () => {
        clearInterval(liveTimer);
        clearInterval(statsTimer);
        clearInterval(tick);
      };
    },
  },
});
