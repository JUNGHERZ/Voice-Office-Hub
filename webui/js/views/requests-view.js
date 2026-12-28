/*
 * Anrufe (0.19.0, nach dem Mockup): Tabelle (am Telefon eine Liste) mit Modus-Filter,
 * Zeitraum im Kalender, Suche, sortierbaren Spalten und Seiten zu je 10 Anrufen. Das
 * Anrufdetail öffnet als Sheet über der Liste (#/requests/:id); Zurück im Browser schließt es.
 *
 * Abweichung vom Mockup: Statt „Kosten" zeigt die letzte Spalte die Antwortzeit (Median je
 * Anruf). Preise je Anruf liegen nicht vor — eine geschätzte Summe sähe genauer aus, als sie ist.
 */
import { define, html } from "hybrids";

import { api, UnauthorizedError } from "../api.js";
import { layoutProperty } from "../layout.js";
import {
  addDays,
  callDurationSec,
  callerLabel,
  isExpired,
  isOutbound,
  copyText,
  dayKey,
  dayLabel,
  dismissable,
  fmtCallDuration,
  fmtDuration,
  fmtInt,
  fmtSec,
  hhmm,
  icon,
  ICON,
  langLabel,
  liveSince,
  modeOf,
  partyLabel,
  MONTHS,
  navigate,
  rangeLabel,
  sameDay,
  startOfDay,
  statusOf,
  timeZone,
  whenLabel,
  whenLong,
  WD_LONG,
} from "../ui.js";

const PAGE_SIZE = 10;
const SEARCH_DELAY_MS = 300;
const LIST_REFRESH_MS = 20000;
const DETAIL_REFRESH_MS = 2000;
/* Nachlauf-Deckel: bleibt eine Nacharbeit (Summary, Transkription) dauerhaft „pending",
   etwa nach einem Engine-Absturz, soll das offene Detail nicht endlos weiterfragen. */
const POST_CALL_MAX_TICKS = 90; // ~3 Minuten à 2 s

/** Sortierschlüssel, die zuerst aufsteigend sortieren (wie im Mockup Agent und Erste Antwort). */
const ASC_FIRST = new Set(["agent", "first", "latency"]);
const WD = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const SORT_ICON = html`<svg class="glass-table__sort-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"></path></svg>`;

// ---- Daten ------------------------------------------------------------------

function defaultRange(host) {
  const today = startOfDay(new Date());
  host.from = addDays(today, -6);
  host.to = today;
  host.pending = undefined;
}

async function load(host, { silent = false } = {}) {
  const seq = (host._seq = (host._seq || 0) + 1);
  if (!silent) host.loading = true;
  try {
    const res = await api.listRequests({
      limit: PAGE_SIZE,
      skip: (host.page - 1) * PAGE_SIZE,
      mode: host.mode || undefined,
      from: host.from.toISOString(),
      to: addDays(host.to, 1).toISOString(),
      q: host.q.trim() || undefined,
      sort: host.sort,
      dir: host.dir,
    });
    if (seq !== host._seq) return;
    host.items = res.items || [];
    host.total = res.total || 0;
    host.error = "";
    // Seite hinter dem Ende (Anrufe sind weggefallen): auf die letzte Seite springen.
    const pages = Math.max(1, Math.ceil(host.total / PAGE_SIZE));
    if (host.page > pages) {
      host.page = pages;
      load(host);
    }
  } catch (e) {
    if (seq !== host._seq) return;
    if (e instanceof UnauthorizedError) host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
    else if (!silent || !host.items) host.error = "Anrufe konnten nicht geladen werden.";
  } finally {
    if (seq === host._seq) host.loading = false;
  }
}

function reload(host) {
  host.page = 1;
  load(host);
}

async function loadDetail(host, id, { silent = false } = {}) {
  if (!silent) {
    host.detail = undefined;
    host.detailError = "";
  }
  try {
    const res = await api.getRequest(id);
    if (host.requestId !== id) return;
    host.detail = res.request;
    host.detailError = "";
  } catch (e) {
    if (host.requestId !== id || silent) return;
    if (e instanceof UnauthorizedError) host.dispatchEvent(new CustomEvent("unauthorized", { bubbles: true }));
    else host.detailError = e.status === 404 ? "Diesen Anruf gibt es nicht mehr." : "Anruf konnte nicht geladen werden.";
  }
}

/* Weiter nachladen, solange sich etwas ändert: laufender Anruf oder Nacharbeiten (Summary im
   Agent-Modus, Transkription im Passthrough) — beide starten erst nach dem Gesprächsende. */
function needsRefresh(r) {
  if (!r) return false;
  return r.status === "in_progress" || (r.summary && r.summary.status === "pending") || r.transcriptionStatus === "pending";
}

async function loadMarks(host) {
  const start = gridStart(host.calMonth);
  try {
    const res = await api.requestDays({
      from: start.toISOString(),
      to: addDays(start, 42).toISOString(),
      tz: timeZone(),
    });
    host.marks = res.days || [];
  } catch {
    host.marks = [];
  }
}

// ---- Filter, Sortierung, Seiten ----------------------------------------------

function setMode(host, mode) {
  if (host.mode === mode) return;
  host.mode = mode;
  reload(host);
}

function onSearch(host, e) {
  host.q = e.target.value;
  clearTimeout(host._searchTimer);
  host._searchTimer = setTimeout(() => reload(host), SEARCH_DELAY_MS);
}

function sortBy(host, key) {
  if (host.sort === key) host.dir = host.dir === "asc" ? "desc" : "asc";
  else {
    host.sort = key;
    host.dir = ASC_FIRST.has(key) ? "asc" : "desc";
  }
  reload(host);
}

function ariaSort(host, key) {
  if (host.sort !== key) return "none";
  return host.dir === "asc" ? "ascending" : "descending";
}

function goPage(host, n) {
  const pages = Math.max(1, Math.ceil(host.total / PAGE_SIZE));
  if (n < 1 || n > pages || n === host.page) return;
  host.page = n;
  load(host);
}

/** Seitenknöpfe wie im Mockup: alle bis 7 Seiten, sonst 1 … n−1 n n+1 … letzte. 0 = Lücke. */
function pageList(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out = [1];
  if (page > 3) out.push(0);
  for (let n = Math.max(2, page - 1); n <= Math.min(pages - 1, page + 1); n++) out.push(n);
  if (page < pages - 2) out.push(0);
  out.push(pages);
  return out;
}

// ---- Kalender -----------------------------------------------------------------

function firstOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

/** Montag der Woche, in der der Monat beginnt (6 Wochen = 42 Felder). */
function gridStart(month) {
  const first = firstOfMonth(month);
  return addDays(first, -((first.getDay() + 6) % 7));
}

function toggleCal(host) {
  if (host.calOpen) {
    closeCal(host);
    return;
  }
  host.calMonth = firstOfMonth(host.to);
  host.calOpen = true;
  loadMarks(host);
}

function closeCal(host) {
  host.calOpen = false;
  host.pending = undefined;
}

function moveMonth(host, delta) {
  const next = new Date(host.calMonth.getFullYear(), host.calMonth.getMonth() + delta, 1);
  if (next > startOfDay(new Date())) return;
  host.calMonth = next;
  host.marks = [];
  loadMarks(host);
}

function setRange(host, from, to) {
  host.from = from;
  host.to = to;
  host.pending = undefined;
  reload(host);
}

/** Erster Klick: ein Tag (und Beginn eines Zeitraums); zweiter Klick ab diesem Tag: Ende. */
function pickDay(host, d) {
  const p = host.pending;
  if (p && d >= p) {
    host.from = p;
    host.to = d;
    host.pending = undefined;
  } else {
    host.from = d;
    host.to = d;
    host.pending = d;
  }
  reload(host);
}

function presets() {
  const today = startOfDay(new Date());
  return [
    ["Heute", today, today],
    ["Gestern", addDays(today, -1), addDays(today, -1)],
    ["7 Tage", addDays(today, -6), today],
    [MONTHS[today.getMonth()], firstOfMonth(today), today],
  ];
}

function calendar(host) {
  const { calMonth, from, to, marks } = host;
  const today = startOfDay(new Date());
  const start = gridStart(calMonth);
  const marked = new Set(marks || []);
  const nextDisabled = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1) > today;
  const days = Array.from({ length: 42 }, (_, i) => {
    const d = addDays(start, i);
    const other = d.getMonth() !== calMonth.getMonth();
    const disabled = other || d > today;
    const isStart = sameDay(d, from);
    const isEnd = sameDay(d, to);
    const cls = [
      sameDay(d, today) && "glass-calendar__day--today",
      other && "glass-calendar__day--other",
      isStart && "glass-calendar__day--range-start",
      isEnd && "glass-calendar__day--range-end",
      d > from && d < to && "glass-calendar__day--in-range",
    ]
      .filter(Boolean)
      .join(" ");
    const label = `${WD_LONG[d.getDay()]}, ${d.getDate()}. ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    return html`<button
      class="glass-calendar__day ${cls}"
      type="button"
      aria-pressed="${isStart || isEnd ? "true" : "false"}"
      aria-disabled="${disabled ? "true" : "false"}"
      aria-label="${label}"
      onclick="${(h) => !disabled && pickDay(h, d)}"
    >
      <span>${d.getDate()}</span><span class="glass-calendar__marks">${!other && marked.has(dayKey(d)) && html`<span class="glass-calendar__mark"></span>`}</span>
    </button>`;
  });

  return html`
    <div class="glass-popover is-open vo-pop vo-pop--end vo-calpop" role="dialog" aria-label="Zeitraum wählen">
      <div class="glass-calendar">
        <div class="glass-calendar__presets">
          ${presets().map(([label, a, b]) => {
            const on = sameDay(a, from) && sameDay(b, to);
            return html`<button class="glass-badge glass-badge--interactive ${on ? "glass-badge--selected" : ""}" type="button" aria-pressed="${on ? "true" : "false"}" onclick="${(h) => setRange(h, a, b)}">${label}</button>`;
          })}
        </div>
        <div class="glass-calendar__head">
          <button class="glass-calendar__nav" type="button" aria-label="Voriger Monat" onclick="${(h) => moveMonth(h, -1)}">${icon(ICON.chevronLeft)}</button>
          <div class="glass-calendar__title">${MONTHS[calMonth.getMonth()]} ${calMonth.getFullYear()}</div>
          <button class="glass-calendar__nav" type="button" aria-label="Nächster Monat" aria-disabled="${nextDisabled ? "true" : "false"}" onclick="${(h) => moveMonth(h, 1)}">${icon(ICON.chevronRight)}</button>
        </div>
        <div class="glass-calendar__grid" role="group" aria-label="Zeitraum: erster und letzter Tag">
          ${WD.map((w) => html`<span class="glass-calendar__wd" aria-hidden="true">${w}</span>`)}
          ${days}
        </div>
      </div>
      <div class="vo-pop__foot">
        <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => { defaultRange(h); reload(h); }}">Zurücksetzen</button>
        <button class="glass-btn glass-btn--primary glass-btn--sm glass-btn--auto" type="button" onclick="${closeCal}">Fertig</button>
      </div>
    </div>
  `;
}

// ---- Zeilen -----------------------------------------------------------------------

function agentName(r) {
  return (r.agentId && r.agentId.name) || "–";
}

function rowDuration(r, now) {
  return r.status === "in_progress" ? liveSince(r, now) : fmtCallDuration(r);
}

function open(host, r) {
  host._returnFocus = document.activeElement;
  navigate(host, "request", r._id);
}

function tableRow(host, r) {
  const d = new Date(r.startedAt);
  const [stLabel, stCls] = statusOf(r);
  const [modeLabel, modeCls] = modeOf(r.mode);
  const m = r.metrics || {};
  const who = partyLabel(r);
  const out = isOutbound(r);
  return html`
    <tr class="${r._id === host.requestId ? "is-selected" : ""}">
      <td><span class="vo-nowrap">${hhmm(d)}</span><span class="vo-cell-sub">${dayLabel(d)}</span></td>
      <td>
        <button class="vo-tbtn" type="button" aria-label="${`Details: ${who}, ${whenLabel(r.startedAt)}`}" onclick="${(h) => open(h, r)}">${who}</button>
        <span class="vo-cell-sub">${isExpired(r) ? "Frist abgelaufen" : out ? `von ${r.callerNumber || "–"}` : `→ ${r.targetNumber || "–"}`}</span>
      </td>
      <td>${agentName(r)}</td>
      <td class="vo-opt"><span class="glass-badge ${modeCls}">${out ? "Ausgehend" : modeLabel}</span>${r.test && html` <span class="glass-badge glass-badge--warning" title="Testsitzung: zählt in keiner Statistik">Test</span>`}</td>
      <td><span class="glass-badge ${stCls}">${stLabel}</span></td>
      <td class="glass-table__num">${rowDuration(r, host.now)}</td>
      <td class="glass-table__num vo-opt">${fmtSec(m.timeToFirstAudioMs)}</td>
      <td class="glass-table__num vo-opt">${fmtSec(m.turnLatencyMs)}</td>
    </tr>
  `.key(r._id);
}

function sortHead(host, key, label, cls = "") {
  return html`<th scope="col" class="${cls}" aria-sort="${ariaSort(host, key)}">
    <button class="glass-table__sort" type="button" onclick="${(h) => sortBy(h, key)}">${label}${SORT_ICON}</button>
  </th>`;
}

/*
 * Kopfzeile als EIN Ausdruck direkt nach <tr>: Hybrids setzt in Tabellen nur dann einen
 * Kommentar-Platzhalter, wenn der Ausdruck unmittelbar auf ein öffnendes Tabellen-Tag folgt.
 * Nach </th> wird es ein Text-Platzhalter, den der HTML-Parser aus der Tabelle schiebt —
 * die Spaltenköpfe landeten vor der Tabelle, und das Rendern brach vor den Zeilen ab.
 */
function headCells(host) {
  return [
    sortHead(host, "time", "Zeit"),
    html`<th scope="col">Anrufer → Ziel</th>`,
    sortHead(host, "agent", "Agent"),
    html`<th scope="col" class="vo-opt">Modus</th>`,
    html`<th scope="col">Status</th>`,
    sortHead(host, "dur", "Dauer", "glass-table__num"),
    sortHead(host, "first", "Erste Antwort", "glass-table__num vo-opt"),
    sortHead(host, "latency", "Antwortzeit", "glass-table__num vo-opt"),
  ];
}

function table(host) {
  return html`
    <div class="glass-table-frame">
      <div class="glass-table-wrap">
        <table class="glass-table">
          <thead>
            <tr>${headCells(host)}</tr>
          </thead>
          <tbody>
            ${(host.items || []).map((r) => tableRow(host, r))}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function phoneList(host) {
  return html`
    <div class="glass-list">
      ${(host.items || []).map((r) => {
        const [stLabel, stCls] = statusOf(r);
        return html`
          <button class="glass-list__item glass-list__item--interactive" type="button" onclick="${(h) => open(h, r)}">
            <span class="glass-list__content"><span class="glass-list__title">${partyLabel(r)}</span><span class="glass-list__subtitle">${whenLabel(r.startedAt)} · ${agentName(r)}</span></span>
            <span class="glass-list__trailing">${r.test && html`<span class="glass-badge glass-badge--warning">Test</span> `}<span class="glass-badge ${stCls}">${stLabel}</span></span>
          </button>
        `.key(r._id);
      })}
    </div>
  `;
}

function pager(host) {
  const { page, total, layout } = host;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const shown = total ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)}` : "0";
  return html`
    <nav class="glass-pager ${layout.phone ? "glass-pager--narrow" : ""}" aria-label="Seiten der Anrufe">
      <span class="glass-pager__range" role="status"><span class="glass-pager__shown">${shown}</span> von ${fmtInt(total)}</span>
      <div class="glass-pager__nav">
        <button class="glass-pager__page glass-pager__page--prev" type="button" aria-label="Vorige Seite" aria-disabled="${page <= 1 ? "true" : "false"}" onclick="${(h) => goPage(h, h.page - 1)}">${icon(ICON.chevronLeft)}</button>
        ${pageList(page, pages).map((n) =>
          n === 0
            ? html`<span class="glass-pager__gap" aria-hidden="true">…</span>`
            : html`<button class="glass-pager__page ${n === page ? "glass-pager__page--current" : ""}" type="button" aria-current="${n === page ? "page" : "false"}" aria-label="${`Seite ${n}`}" onclick="${(h) => goPage(h, n)}">${n}</button>`,
        )}
        <button class="glass-pager__page glass-pager__page--next" type="button" aria-label="Nächste Seite" aria-disabled="${page >= pages ? "true" : "false"}" onclick="${(h) => goPage(h, h.page + 1)}">${icon(ICON.chevronRight)}</button>
      </div>
    </nav>
  `;
}

// ---- Anrufdetail (Sheet) ---------------------------------------------------------

const WHO = { agent: "Agent", caller: "Anrufer", callee: "Angerufener", system: "System" };

function parseArgs(a) {
  if (typeof a !== "string") return a;
  try {
    return JSON.parse(a);
  } catch {
    return a;
  }
}

/**
 * Funktionsaufruf wie im Mockup: Argumente als JSON, darunter „→ Ergebnis". Nach der
 * Aufbewahrungsfrist (0.21.6) stehen nur noch Name und Status da, das sagt der Text.
 */
function fnBody(c, expiredAt) {
  if (expiredAt) return `Argumente und Ergebnis gelöscht am ${whenLong(expiredAt)}, Aufbewahrungsfrist abgelaufen.`;
  const args = parseArgs(c.arguments);
  const argText = args == null ? "{}" : typeof args === "string" ? args : JSON.stringify(args, null, 2);
  let res = c.result == null ? "" : typeof c.result === "string" ? c.result : JSON.stringify(c.result);
  if (res.length > 600) res = `${res.slice(0, 600)} …`;
  if (c.status === "error") return `${argText}\n→ Fehler${res ? `: ${res}` : ""}`;
  return res ? `${argText}\n→ ${res}` : argText;
}

/**
 * Transkript-Zeilen inklusive Systemzeilen. Ein Tool-Badge steht an der ersten Agenten-Zeile
 * nach dem Aufruf — das ist die Antwort, die das Ergebnis verwendet (Zeiten ab Gesprächsbeginn).
 */
function transcriptLines(r) {
  const turns = (r.transcript || []).map((t) => ({ who: WHO[t.speaker] || t.speaker || "System", speaker: t.speaker, t: t.t, text: t.text, tools: [] }));
  const start = new Date(r.startedAt).getTime();
  for (const c of r.functionCalls || []) {
    const at = (new Date(c.requestedAt).getTime() - start) / 1000;
    if (!Number.isFinite(at)) continue;
    const line = turns.find((l) => l.speaker === "agent" && l.t >= at);
    if (line) line.tools.push(c.name);
  }
  const sys = (text) => ({ who: "System", speaker: "system", text, tools: [] });
  const transfer = r.transfer || {};
  // Ausgehend nicht angenommen (0.20.0): kein Gespräch, also auch kein fehlendes Transkript.
  const unanswered = isOutbound(r) && !r.answeredAt;
  if (turns.length === 0) {
    if (r.status === "abandoned") turns.push(sys("Nicht angenommen – kein Gespräch."));
    // Aufbewahrungsfrist (0.21.6): Ein Gespräch, das nie stattfand, hatte auch kein Transkript.
    else if (isExpired(r)) {
      if (!unanswered) turns.push(sys("Transkript gelöscht – Aufbewahrungsfrist abgelaufen."));
    } else if (r.mode === "passthrough") {
      if (r.transcriptionStatus === "pending") turns.push(sys("Das Transkript wird erstellt …"));
      else turns.push(sys(`Durchgestellt${transfer.target ? ` an ${transfer.target}` : ""} – kein Transkript (Passthrough).`));
    } else if (r.status !== "in_progress" && !unanswered) turns.push(sys("Kein Transkript vorhanden."));
  }
  if (r.status === "in_progress") turns.push(sys(unanswered ? "Klingelt …" : "Gespräch läuft …"));
  else if (r.mode !== "passthrough" && transfer.attempted && transfer.connected) turns.push(sys(transfer.target ? `Weitergeleitet an ${transfer.target}.` : "Weitergeleitet."));
  else if (r.test && Object.hasOwn(TEST_END_NOTES, r.endedReason || "")) turns.push(sys(testEndNote(r)));
  else if (Object.hasOwn(END_NOTES, r.endedReason || "")) turns.push(sys(END_NOTES[r.endedReason]));
  return turns;
}

/** Testsitzungen (0.21.0): Grund des Abbruchs, dazu die Namen der Felder — nie ihre Werte. */
const TEST_END_NOTES = {
  resolver_unavailable: "Testsitzung beendet: Overlay-Hook nicht erreichbar.",
  resolver_rejected: "Testsitzung beendet: vom Overlay-Hook abgelehnt.",
  invalid_overlay: "Testsitzung beendet: Overlay ungültig.",
  preparation_failed: "Testsitzung beendet: Vorbereitung gescheitert.",
};

function testEndNote(r) {
  const fields = (r.fieldErrors || []).map((e) => `${e.field} (${e.reason})`);
  return `${TEST_END_NOTES[r.endedReason]}${fields.length ? ` Felder: ${fields.join(", ")}.` : ""}`;
}

/** Systemzeile zum Ende eines Anrufs, je Grund (ausgehende Gründe seit 0.20.0). */
const END_NOTES = {
  idle: "Nach Stille aufgelegt.",
  maxDuration: "Maximale Gesprächsdauer erreicht.",
  no_answer: "Niemand hat abgenommen.",
  busy: "Besetzt.",
  rejected: "Abgelehnt.",
  unreachable: "Nicht erreichbar.",
  cancelled: "Abgebrochen.",
  expired: "Frist verstrichen – nicht gewählt.",
  preparation_failed: "Vorbereitung gescheitert – nicht gewählt.",
  engine_restart: "Durch einen Neustart der Engine beendet.",
  voicemail: "Mailbox erreicht – Auftrag wie vorgegeben erledigt.",
};

function metricBadges(r) {
  const m = r.metrics || {};
  const out = [];
  if (m.timeToFirstAudioMs > 0) out.push({ t: `Erste Antwort ${fmtSec(m.timeToFirstAudioMs)}` });
  if (m.turnLatencyMs > 0) out.push({ t: `Antwortzeit ${fmtSec(m.turnLatencyMs)}`, title: "Median vom Ende der Anruferäußerung bis zum ersten Ton der Antwort" });
  if (r.mode === "agent" && callDurationSec(r)) {
    const n = m.bargeIns || 0;
    out.push({ t: `${n} ${n === 1 ? "Barge-in" : "Barge-ins"}` });
  }
  if (m.toolCalls > 0) {
    out.push({
      t: `${m.toolCalls} ${m.toolCalls === 1 ? "Tool" : "Tools"}${m.toolErrors > 0 ? ` (${m.toolErrors} Fehler)` : ""}`,
      cls: m.toolErrors > 0 ? "glass-badge--error" : "",
    });
  }
  if (m.ttsCharacters > 0) {
    // Audiozeit nur bei Anbietern, die danach abrechnen und sie melden (KugelAudio, 0.19.5).
    const audio = typeof m.ttsAudioSeconds === "number";
    out.push({
      t: `TTS ${fmtInt(m.ttsCharacters)} Zeichen${audio ? ` · ${fmtDuration(m.ttsAudioSeconds)} Audio` : ""}`,
      title: [
        [m.ttsProvider, m.ttsModel].filter(Boolean).join(" · "),
        audio ? "Audiozeit laut Anbieter, ohne abgebrochene Sätze" : "",
      ].filter(Boolean).join(" – "),
    });
  }
  return out;
}

function recordingText(r) {
  const rec = r.recording || {};
  if (rec.gridFsId) {
    const sec = rec.durationSec > 0 ? rec.durationSec : callDurationSec(r);
    return sec ? `Aufnahmelänge ${fmtDuration(sec)}` : "Aufnahme vorhanden";
  }
  const agentRecords = !(r.agentId && r.agentId.recording && r.agentId.recording.enabled === false);
  if (!agentRecords) return "Keine Aufnahme – für diesen Agenten aus.";
  if (isExpired(r)) {
    // Aufbewahrungsfrist (0.21.6): Der Hinweis nur, wo es eine Aufnahme gegeben haben kann.
    const neverRecorded = r.status === "abandoned" || (isOutbound(r) && (!r.answeredAt || (r.outbound && r.outbound.recording === false)));
    return neverRecorded ? "Keine Aufnahme vorhanden." : "Keine Aufnahme – Aufbewahrungsfrist abgelaufen.";
  }
  if (r.status === "in_progress") return "Die Aufnahme steht nach dem Gespräch bereit.";
  return "Keine Aufnahme vorhanden.";
}

function closeSheet(host) {
  navigate(host, "requests");
}

function sheetOuter(layout) {
  return layout.phone
    ? "glass-sheet-overlay glass-sheet-overlay--contained vo-float is-active"
    : "glass-sheet-overlay glass-sheet-overlay--end glass-sheet-overlay--modeless glass-sheet-overlay--contained glass-split__sheet is-active";
}

function sheet(host) {
  const { layout, detail: r, detailError, now, playing } = host;
  const closeBtn = html`<button class="glass-sheet__close" type="button" aria-label="Anrufdetail schließen" onclick="${closeSheet}">${icon(ICON.close)}</button>`;
  const grip = layout.phone && html`<div class="glass-sheet__grip" aria-hidden="true"></div>`;
  const onBackdrop = (h, e) => {
    if (e.target === e.currentTarget) closeSheet(h);
  };

  if (!r) {
    return html`
      <section class="${sheetOuter(layout)}" role="dialog" aria-labelledby="sh-title" onclick="${onBackdrop}">
        <div class="glass-sheet" tabindex="-1">
          ${grip}
          <div class="glass-sheet__head">
            <div class="glass-sheet__heading">
              <span class="glass-sheet__eyebrow">Anruf</span>
              <h2 class="glass-sheet__title" id="sh-title">${detailError ? "Nicht verfügbar" : "Lädt …"}</h2>
            </div>
            ${closeBtn}
          </div>
          <div class="glass-sheet__body">
            ${detailError ? html`<p class="vo-status vo-status--error" role="alert">${detailError}</p>` : html`<p class="vo-status">Lädt …</p>`}
          </div>
        </div>
      </section>
    `;
  }

  const [stLabel, stCls] = statusOf(r);
  const [modeLabel, modeCls] = modeOf(r.mode);
  const m = r.metrics || {};
  const live = r.status === "in_progress";
  const sec = callDurationSec(r);
  const lines = transcriptLines(r);
  const fns = r.functionCalls || [];
  const transfer = r.transfer || {};
  const agentId = r.agentId && r.agentId._id;
  const hasRec = !!(r.recording && r.recording.gridFsId);
  const summary = r.summary || {};
  // Aufbewahrungsfrist (0.21.6): Inhalte gelöscht, Werkzeugdaten auch mit eigener, kürzerer Frist.
  const expired = isExpired(r);
  const fnExpiredAt = r.functionCallsExpiredAt || r.contentExpiredAt;
  const copyAll = () =>
    copyText(lines.map((l) => `${l.who}: ${l.text}`).join("\n"), "Transkript kopiert");

  return html`
    <section class="${sheetOuter(layout)}" role="dialog" aria-labelledby="sh-title" onclick="${onBackdrop}">
      <div class="glass-sheet" tabindex="-1">
        ${grip}
        <div class="glass-sheet__head">
          <div class="glass-sheet__heading">
            <span class="glass-sheet__eyebrow">Anruf · ${whenLong(r.startedAt)}</span>
            <h2 class="glass-sheet__title" id="sh-title">${expired && !r.callerNumber && !r.targetNumber ? "Rufnummern gelöscht" : `${callerLabel(r)} → ${r.targetNumber || "–"}`}</h2>
            <div class="glass-sheet__subtitle">
              <span class="glass-badge ${stCls}">${stLabel}</span>
              <span class="glass-badge ${modeCls}">${modeLabel}</span>
              ${isOutbound(r) && html`<span class="glass-badge glass-badge--primary">Ausgehend</span>`}
              ${r.test && html`<span class="glass-badge glass-badge--warning" title="Testsitzung: zählt in keiner Statistik und wirkt nicht auf den Agenten zurück">Test</span>`}
              ${expired && html`<span class="glass-badge glass-badge--warning" title="${`Aufbewahrungsfrist abgelaufen, Inhalte gelöscht am ${whenLong(r.contentExpiredAt)}`}">Frist abgelaufen</span>`}
              ${r.language &&
              html`<span class="glass-badge" title="${m.languageSource === "scorer" ? "Geschätzt aus dem Anrufertext" : "Im Gespräch erkannt"}">${m.languageSource === "scorer" ? "≈ " : ""}${langLabel(r.language)}</span>`}
              <span class="glass-badge">${live ? liveSince(r, now) : sec ? fmtDuration(sec) : "0:00"}</span>
            </div>
          </div>
          ${closeBtn}
        </div>
        <div class="glass-sheet__body">
          <div class="vo-sheet-body">
            <p class="vo-small vo-muted">${agentName(r) === "–" ? "Ohne Agent" : agentName(r)}${live ? ` · läuft seit ${liveSince(r, now)}` : ""}</p>
            ${expired &&
            html`<p class="vo-small">Die Aufbewahrungsfrist ist abgelaufen. Transkript, Zusammenfassung, Rufnummern, Werkzeugdaten und Aufnahme wurden, soweit vorhanden, am ${whenLong(r.contentExpiredAt)} gelöscht. Zeiten, Dauer, Endgrund und Verbrauch bleiben erhalten.</p>`}
            <div class="vo-row">
              ${metricBadges(r).map((b) => html`<span class="glass-badge ${b.cls || ""}" title="${b.title || ""}">${b.t}</span>`)}
              ${transfer.attempted &&
              transfer.target &&
              (transfer.connected
                ? html`<span class="glass-badge glass-badge--primary" title="Weitergeleitet">→ ${transfer.target}</span>`
                : transfer.failure === "invalid_target"
                  ? html`<span class="glass-badge glass-badge--error" title="Dieses Weiterleitungsziel gibt es nicht, es hat nirgends geklingelt. Bitte die Nummer im Agenten prüfen.">→ ${transfer.target} gibt es nicht</span>`
                  : html`<span class="glass-badge glass-badge--warning" title="Weiterleitung nicht zustande gekommen">→ ${transfer.target} nicht erreicht</span>`)}
              ${!transfer.attempted && r.forwardedTo && html`<span class="glass-badge glass-badge--primary">→ ${r.forwardedTo}</span>`}
            </div>
            ${(summary.text || summary.status) &&
            html`<section>
              <h3 class="vo-h3">Zusammenfassung</h3>
              ${summary.text
                ? html`<p class="vo-small">${summary.text}</p>`
                : html`<p class="vo-small vo-muted">${expired ? "Gelöscht – Aufbewahrungsfrist abgelaufen." : summary.status === "pending" ? "Wird erstellt …" : "Zusammenfassung fehlgeschlagen."}</p>`}
            </section>`}
            <section>
              <h3 class="vo-h3">Transkript</h3>
              <div class="vo-tr">
                ${lines.map(
                  (l) => html`<div class="vo-tr__line ${l.speaker === "agent" ? "vo-tr__line--agent" : ""}">
                    <span class="vo-tr__who">${l.who}</span><span>${l.text}</span>
                    ${l.tools.map((t) => html`<span class="vo-tr__tool glass-badge glass-badge--primary">Tool: ${t}</span>`)}
                  </div>`,
                )}
              </div>
            </section>
            ${fns.length > 0 &&
            html`<section class="vo-stack">
              <h3 class="vo-h3">Funktionsaufrufe</h3>
              ${fns.map((c) => {
                const body = fnBody(c, fnExpiredAt);
                return html`<figure class="glass-code glass-code--wrap">
                  <figcaption class="glass-code__caption">${c.name}${c.status === "error" ? " · Fehler" : ""}</figcaption>
                  <button class="glass-code__copy" type="button" aria-label="${`Kopieren: ${c.name}`}" onclick="${() => copyText(body, `${c.name} kopiert`)}">${icon(ICON.copy)}</button>
                  <pre class="glass-code__pre">${body}</pre>
                </figure>`;
              })}
            </section>`}
            <section>
              <h3 class="vo-h3">Aufnahme</h3>
              <div class="vo-row">
                <span class="vo-small">${recordingText(r)}</span>
                ${hasRec &&
                playing !== r._id &&
                html`<button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" onclick="${(h) => { h.playing = r._id; }}">${icon(ICON.play)}Abspielen</button>`}
              </div>
              ${hasRec && playing === r._id && html`<audio class="vo-audio" controls autoplay preload="auto" src="${api.recordingUrl(r._id)}"></audio>`}
            </section>
          </div>
        </div>
        <div class="glass-sheet__actions">
          <button class="glass-btn glass-btn--tertiary glass-btn--sm glass-btn--auto" type="button" disabled="${!agentId}" onclick="${(h) => agentId && navigate(h, "agent", agentId)}">Zum Agenten</button>
          <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" disabled="${expired}" onclick="${copyAll}">Transkript kopieren</button>
        </div>
      </div>
    </section>
  `;
}

// ---- Ansicht ----------------------------------------------------------------------

function render(host) {
  const { layout, items, total, error, loading, mode, q, calOpen, from, to, requestId } = host;
  if (!from) return html``;
  const label = rangeLabel(from, to);
  const empty = items && total === 0;
  return html`
    <div class="glass-split ${layout.desk ? "glass-split--wide" : ""}">
      <div class="glass-split__pane glass-split__main">
        <div class="glass-split__head vo-head">
          <div class="vo-head__titles">
            <h1 class="vo-h1">Anrufe</h1>
            <p class="vo-note">${items ? `${fmtInt(total)} ${total === 1 ? "Anruf" : "Anrufe"} · ${label}` : "Lädt …"}</p>
          </div>
          <div class="vo-head__actions">
            <div class="glass-segmented glass-segmented--sm" role="group" aria-label="Modus">
              <button class="glass-segmented__item" type="button" aria-pressed="${mode === "" ? "true" : "false"}" onclick="${(h) => setMode(h, "")}">Alle</button>
              <button class="glass-segmented__item" type="button" aria-pressed="${mode === "agent" ? "true" : "false"}" onclick="${(h) => setMode(h, "agent")}">Agent</button>
              <button class="glass-segmented__item" type="button" aria-pressed="${mode === "passthrough" ? "true" : "false"}" onclick="${(h) => setMode(h, "passthrough")}">Passthrough</button>
            </div>
            <div class="glass-popover-anchor vo-pop-anchor">
              <button class="glass-btn glass-btn--secondary glass-btn--sm glass-btn--auto" type="button" aria-haspopup="dialog" aria-expanded="${calOpen ? "true" : "false"}" onclick="${toggleCal}">${icon(ICON.calendar)}${label}</button>
              ${calOpen && calendar(host)}
            </div>
            <div class="glass-search vo-search">
              <svg class="glass-search__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.35-4.35"></path></svg>
              <input class="glass-input" type="search" placeholder="Nummer oder Agent …" aria-label="Anrufe durchsuchen" value="${q}" oninput="${onSearch}" />
            </div>
          </div>
        </div>
        <div class="glass-split__body vo-calls-body" aria-busy="${loading ? "true" : "false"}">
          ${error && html`<p class="vo-status vo-status--error" role="alert">${error}</p>`}
          ${!items && !error && html`<p class="vo-status">Lädt …</p>`}
          ${items && (layout.phone ? (empty ? "" : phoneList(host)) : table(host))}
          ${empty && html`<div class="glass-empty"><p class="vo-panel__t">Keine Anrufe</p><p class="vo-note">Filter oder Zeitraum anpassen.</p></div>`}
        </div>
        <div class="glass-split__foot">${pager(host)}</div>
      </div>
      ${requestId && sheet(host)}
    </div>
  `;
}

export default define({
  tag: "requests-view",
  layout: layoutProperty,
  requestId: {
    value: "",
    observe(host, id, last) {
      host.playing = "";
      host._detailTicks = 0;
      if (id) {
        loadDetail(host, id);
        // Fokus ins Sheet, damit Tastatur und Screenreader beim Detail weitermachen.
        requestAnimationFrame(() => {
          const el = host.querySelector(".glass-sheet");
          if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
        });
      } else {
        host.detail = undefined;
        host.detailError = "";
        if (last && host._returnFocus && host._returnFocus.isConnected) host._returnFocus.focus({ preventScroll: true });
        host._returnFocus = undefined;
      }
    },
  },
  mode: "",
  q: "",
  sort: "time",
  dir: "desc",
  page: 1,
  from: undefined,
  to: undefined,
  pending: undefined,
  calOpen: false,
  calMonth: undefined,
  marks: undefined,
  items: undefined,
  total: 0,
  loading: false,
  error: "",
  detail: undefined,
  detailError: "",
  playing: "",
  now: 0,
  render: {
    value: render,
    shadow: false,
    connect(host) {
      if (!host.from) defaultRange(host);
      host.now = Date.now();
      load(host);

      const offPop = dismissable(host, {
        isOpen: (h) => h.calOpen,
        close: closeCal,
        anchors: (h) => [h.querySelector(".vo-pop-anchor")],
      });
      // Escape schließt das Detail, sofern kein Popover oder Dialog das Ereignis schon hatte.
      const onKey = (e) => {
        if (e.key !== "Escape" || e.defaultPrevented || !host.requestId) return;
        if (e.target && e.target.closest && e.target.closest("dialog")) return;
        closeSheet(host);
      };
      document.addEventListener("keydown", onKey);

      const listTimer = setInterval(() => {
        if (document.visibilityState === "visible" && !host.loading) load(host, { silent: true });
      }, LIST_REFRESH_MS);
      const detailTimer = setInterval(() => {
        const r = host.detail;
        if (!host.requestId || !r || !needsRefresh(r)) return;
        if (r.status !== "in_progress" && ++host._detailTicks > POST_CALL_MAX_TICKS) return;
        loadDetail(host, host.requestId, { silent: true });
      }, DETAIL_REFRESH_MS);
      const tick = setInterval(() => {
        const live = (host.items || []).some((r) => r.status === "in_progress") || (host.detail && host.detail.status === "in_progress");
        if (live) host.now = Date.now();
      }, 1000);

      return () => {
        offPop();
        document.removeEventListener("keydown", onKey);
        clearInterval(listTimer);
        clearInterval(detailTimer);
        clearInterval(tick);
        clearTimeout(host._searchTimer);
      };
    },
  },
});
