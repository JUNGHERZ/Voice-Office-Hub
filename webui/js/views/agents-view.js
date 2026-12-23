/*
 * Agents (0.19.0, nach dem Mockup): Karten mit Rufnummern, Stimme, Sprache und den Anrufen
 * der letzten sieben Tage; am Telefon eine Liste. Suche über Name und Nummer, Filter nach
 * Status. Ein Klick öffnet das Formular.
 */
import { define, html } from "hybrids";

import { ddiLine, ddisOf, dailyOf, loadAgentStats, loadTtsCatalog, voiceLine } from "../agent-meta.js";
import { api, UnauthorizedError } from "../api.js";
import { layoutProperty } from "../layout.js";
import { columnsView, fmtInt, ICON, icon, langLabel, modeOf, navigate } from "../ui.js";

async function load(host) {
  host.error = "";
  try {
    const [res, providers, stats] = await Promise.all([
      api.listAgents(),
      loadTtsCatalog().catch(() => []),
      loadAgentStats().catch(() => null),
    ]);
    host.providers = providers;
    host.stats = stats;
    host.agents = (res && res.agents) || [];
  } catch (e) {
    if (e instanceof UnauthorizedError) host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
    else host.error = "Agents konnten nicht geladen werden.";
  }
}

const FILTERS = [
  ["all", "Alle"],
  ["on", "Aktiv"],
  ["off", "Inaktiv"],
];

function matches(a, q, filter) {
  const on = a.enabled !== false;
  if (filter === "on" && !on) return false;
  if (filter === "off" && on) return false;
  if (!q) return true;
  const hay = [a.name || "", ...(a.targetNumbers || []), a.passthroughTarget || ""].join(" ").toLowerCase();
  return hay.includes(q);
}

/** Stimme bzw. Ziel: Bei Passthrough sagt das Ziel mehr als ein zweites „Passthrough". */
function voiceBadge(a, providers) {
  return a.mode === "passthrough" ? `→ ${a.passthroughTarget || "–"}` : voiceLine(a, providers);
}

function card(host, a) {
  const off = a.enabled === false;
  const [modeLabel, modeCls] = modeOf(a.mode);
  const daily = dailyOf(host.stats, a._id);
  const sum = daily.reduce((x, y) => x + y, 0);
  const range = host.stats ? host.stats.range : "letzte 7 Tage";
  return html`
    <article class="vo-acard ${off ? "vo-acard--off" : ""}">
      <div class="vo-acard__top">
        <span class="vo-acard__ic" aria-hidden="true">${icon(a.mode === "passthrough" ? ICON.pass : ICON.agent)}</span>
        <div class="vo-acard__t">
          <h2 class="vo-acard__name">
            <button class="vo-stretch" type="button" onclick="${(h) => navigate(h, "agent", a._id)}">${a.name || "Ohne Namen"}</button>
          </h2>
          <p class="vo-acard__ddi">${ddiLine(a)}</p>
        </div>
        <span class="glass-badge ${modeCls}">${modeLabel}</span>
      </div>
      <div class="vo-row">
        <span class="glass-badge">${voiceBadge(a, host.providers)}</span>
        ${a.language && html`<span class="glass-badge">${langLabel(a.language)}</span>`}
        ${a.widget && a.widget.enabled && html`<span class="glass-badge glass-badge--primary">Web-Widget</span>`}
        ${off && html`<span class="glass-badge">Inaktiv</span>`}
        ${a.externalRef &&
        html`<span class="glass-badge" title="${`Kennung des anlegenden Systems: ${a.externalRef}`}">${a.externalRef}</span>`}
        ${a.managedBy &&
        html`<span class="glass-badge" title="${`Der nächste Abgleich von ${a.managedBy} überschreibt Änderungen, die hier gespeichert werden`}">Verwaltet von ${a.managedBy}</span>`}
      </div>
      <div class="vo-acard__figs">
        <div class="glass-figure-line">
          <span class="glass-figure-line__value">${fmtInt(sum)}</span>
          <span class="glass-figure-line__label">${sum === 1 ? "Anruf" : "Anrufe"} · 7 Tage</span>
        </div>
        ${columnsView(daily, `Anrufe pro Tag, ${range}: ${daily.join(", ")}`)}
      </div>
    </article>
  `;
}

function row(host, a) {
  const off = a.enabled === false;
  const [modeLabel, modeCls] = modeOf(a.mode);
  const ddi0 = ddisOf(a)[0];
  const sub = `${ddi0 ? `DDI ${ddi0} · ` : ""}${voiceBadge(a, host.providers)}${off ? " · inaktiv" : ""}`;
  return html`
    <button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => navigate(h, "agent", a._id)}">
      <span class="glass-list__leading"><span class="vo-agicon">${icon(a.mode === "passthrough" ? ICON.pass : ICON.agent)}</span></span>
      <span class="glass-list__content">
        <span class="glass-list__title">${a.name || "Ohne Namen"}</span>
        <span class="glass-list__subtitle">${sub}</span>
      </span>
      <span class="glass-list__trailing"><span class="glass-badge ${modeCls}">${modeLabel}</span></span>
    </button>
  `;
}

function render(host) {
  const { layout, agents, q, filter, error } = host;
  const all = agents || [];
  const active = all.filter((a) => a.enabled !== false).length;
  const shown = all.filter((a) => matches(a, q.trim().toLowerCase(), filter));
  const count = agents
    ? `${all.length} ${all.length === 1 ? "Agent" : "Agents"} · ${active} aktiv`
    : "Lädt …";
  return html`
    <div class="glass-split">
      <div class="glass-split__pane glass-split__main">
        <div class="glass-split__head vo-head">
          <div class="vo-head__titles"><h1 class="vo-h1">Agents</h1><p class="vo-note">${count}</p></div>
          <div class="vo-head__actions">
            <div class="glass-search vo-search">
              <svg class="glass-search__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path></svg>
              <input
                class="glass-input"
                type="search"
                placeholder="Name oder Nummer …"
                aria-label="Agents durchsuchen"
                value="${q}"
                oninput="${(h, e) => {
                  h.q = e.target.value;
                }}"
              />
            </div>
            <div class="glass-segmented glass-segmented--sm" role="group" aria-label="Status">
              ${FILTERS.map(
                ([key, label]) => html`<button
                  class="glass-segmented__item"
                  type="button"
                  aria-pressed="${filter === key ? "true" : "false"}"
                  onclick="${(h) => {
                    h.filter = key;
                  }}"
                >${label}</button>`,
              )}
            </div>
            <button class="glass-btn glass-btn--primary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => navigate(h, "agent-new")}">
              ${icon(ICON.plus)}Neuer Agent
            </button>
          </div>
        </div>
        <div class="glass-split__body">
          ${error && html`<p class="vo-status vo-status--error" role="alert">${error}</p>`}
          ${agents && !all.length
            ? html`<div class="glass-empty"><p class="vo-panel__t">Noch keine Agents</p><p class="vo-note">„Neuer Agent“ legt den ersten an.</p></div>`
            : ""}
          ${shown.length && !layout.phone ? html`<div class="vo-cards">${shown.map((a) => card(host, a).key(a._id))}</div>` : ""}
          ${shown.length && layout.phone ? html`<div class="glass-list">${shown.map((a) => row(host, a).key(a._id))}</div>` : ""}
          ${all.length && !shown.length ? html`<p class="vo-note">Kein Agent passt zu Suche und Filter.</p>` : ""}
        </div>
      </div>
    </div>
  `;
}

export default define({
  tag: "agents-view",
  layout: layoutProperty,
  agents: undefined,
  providers: undefined,
  stats: undefined,
  q: "",
  filter: "all",
  error: "",
  render: {
    value: render,
    shadow: false,
    connect(host) {
      load(host);
    },
  },
});
