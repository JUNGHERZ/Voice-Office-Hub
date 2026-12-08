/*
 * Live (0.19.0, nach dem Mockup): laufende Anrufe als Karten mit der letzten Äußerung,
 * „Details" und „Beenden". Die Dauer tickt im Sekundentakt, die Liste lädt alle 3 s nach.
 *
 * Bewusst Polling statt Push: Admin-Prozess und Engine teilen nur MongoDB (Standalone,
 * keine Change Streams). „Beenden" legt über die Telefonanlage auf; die Engine verbucht
 * das wie ein Auflegen des Anrufers.
 */
import { define, html } from "hybrids";

import { api, ApiError, UnauthorizedError } from "../api.js";
import { callerLabel, confirmDialog, langLabel, liveSince, navigate, toast } from "../ui.js";

const POLL_MS = 3000;

async function poll(host) {
  try {
    const res = await api.listRequests({ status: "in_progress", limit: 50, withLast: "true" });
    host.items = res.items || [];
    host.error = "";
    host.dispatchEvent(new CustomEvent("live-count", { detail: res.total || 0, bubbles: true }));
  } catch (e) {
    if (e instanceof UnauthorizedError) host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
    // Fehler nur zeigen, solange noch nie Daten kamen — sonst still weiterversuchen.
    else if (!host.items) host.error = "Live-Daten konnten nicht geladen werden.";
  }
}

function who(r) {
  return `${callerLabel(r)} → ${r.targetNumber || "–"}`;
}

async function hangup(host, r) {
  const ok = await confirmDialog({
    title: "Anruf beenden?",
    text: `${who(r)} wird sofort aufgelegt – ohne Verabschiedung durch den Agenten.`,
    ok: "Beenden",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.hangupRequest(r._id);
    toast("Anruf beendet");
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) toast(e.message || "Der Anruf läuft nicht mehr.", "warning");
    else toast(e.message || "Anruf konnte nicht beendet werden.", "error");
  }
  poll(host);
}

function card(r, now) {
  const agent = (r.agentId && r.agentId.name) || "Ohne Agent";
  const last = r.lastTurn && r.lastTurn.text;
  return html`
    <article class="vo-livecard">
      <div class="vo-row">
        <span class="glass-badge glass-badge--primary">Läuft</span>
        <strong>${who(r)}</strong>
        <span class="vo-small vo-muted">seit ${liveSince(r, now)}</span>
      </div>
      <p class="vo-small">${agent}${r.language ? ` · ${langLabel(r.language)}` : ""}</p>
      ${last
        ? html`<p class="vo-livecard__q">„${last}“</p>`
        : html`<p class="vo-livecard__q">Noch keine Äußerung.</p>`}
      <div class="vo-row">
        <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(host) => navigate(host, "request", r._id)}">Details</button>
        <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" onclick="${(host) => hangup(host, r)}">Beenden</button>
      </div>
    </article>
  `.key(r._id);
}

function render({ items, error, now }) {
  const list = items || [];
  const n = list.length;
  return html`
    <div class="glass-split">
      <div class="glass-split__pane glass-split__main">
        <div class="glass-split__head vo-head">
          <div class="vo-head__titles">
            <h1 class="vo-h1">Live</h1>
            <div class="vo-head__meta">
              <span class="vo-dot ${n ? "" : "vo-dot--idle"}" aria-hidden="true"></span>
              <span class="vo-small vo-muted">${items ? `${n} ${n === 1 ? "laufender Anruf" : "laufende Anrufe"}` : "Lädt …"}</span>
            </div>
          </div>
        </div>
        <div class="glass-split__body">
          ${error && html`<p class="vo-status vo-status--error" role="alert">${error}</p>`}
          ${items && n === 0
            ? html`<div class="glass-empty"><p class="vo-panel__t">Gerade keine laufenden Anrufe</p><p class="vo-note">Neue Anrufe erscheinen hier von selbst.</p></div>`
            : html`<div class="vo-live">${list.map((r) => card(r, now))}</div>`}
        </div>
      </div>
    </div>
  `;
}

export default define({
  tag: "live-view",
  items: undefined,
  error: "",
  now: 0,
  render: {
    value: render,
    shadow: false,
    connect(host) {
      host.now = Date.now();
      poll(host);
      const pollTimer = setInterval(() => poll(host), POLL_MS);
      const tick = setInterval(() => {
        if (host.items && host.items.length) host.now = Date.now();
      }, 1000);
      return () => {
        clearInterval(pollTimer);
        clearInterval(tick);
      };
    },
  },
});
