/*
 * Geräteklassen der Oberfläche (0.19.0) — dieselben vier wie im Mockup:
 *   phone   < 768 px   schwebende Leiste unten, App-Leiste oben, Inhalte gestapelt
 *   tablet  < 1200 px  schwebende Leiste links mit Beschriftung, Details als Sheet
 *   desktop ≥ 1200 px  feste Seitenleiste, Formular mit Blocknavigation, kompakte Dichte
 *   wide    ≥ 1200 px und Platz für die Agentenliste als eigene Spalte
 *
 * Die Spalten der Split-Flächen richten sich wie bei GlassKits <glk-split> nach der Breite
 * der Fläche selbst, nicht nach dem Fenster: Sie ist das Fenster abzüglich der Navigation.
 * Schwellen wie dort: Agentenliste als Spalte ab 1460 px, Überblick als Spalte ab 1040 px.
 */

const TABLET = 768;
const DESK = 1200;
const RAIL_COLUMN = 1460;
const ASIDE_COLUMN = 1040;

/** Breite, die Navigation und Ränder der Shell je Gerät belegen. */
const SHELL_INSET = { phone: 32, tablet: 96 + 16 + 32, desktop: 224 + 32, wide: 224 + 32 };

function compute(width) {
  const base = width < TABLET ? "phone" : width < DESK ? "tablet" : "desktop";
  const splitW = Math.max(0, width - SHELL_INSET[base]);
  const desk = base === "desktop";
  const wide = desk && splitW >= RAIL_COLUMN;
  const device = wide ? "wide" : base;
  return {
    device,
    phone: base === "phone",
    tablet: base === "tablet",
    desk,
    wide,
    /** Überblick des Agenten als eigene Spalte (sonst als Sheet über der Fläche). */
    asideColumn: desk && splitW >= ASIDE_COLUMN,
  };
}

let layout = compute(window.innerWidth);
const listeners = new Set();

function same(a, b) {
  return a.device === b.device && a.asideColumn === b.asideColumn;
}

window.addEventListener("resize", () => {
  const next = compute(window.innerWidth);
  if (same(next, layout)) return;
  layout = next;
  for (const fn of listeners) fn(layout);
});

/** Aktuelle Geräteklasse (immer dasselbe Objekt, solange sich nichts ändert). */
export function getLayout() {
  return layout;
}

/** Bei jedem Wechsel der Geräteklasse benachrichtigen; liefert die Abmeldung. */
export function onLayout(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Hybrids-Eigenschaft, die mit der Geräteklasse neu rendert:
 *   define({ tag: "x-view", layout: layoutProperty, render: ({ layout }) => … })
 */
export const layoutProperty = {
  value: () => getLayout(),
  connect: (host, key, invalidate) => onLayout(() => invalidate()),
};
