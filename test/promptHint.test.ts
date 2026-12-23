/**
 * Lagehinweis für ausgehende Gespräche (0.20.1, erweitert in 0.20.2): Lage, eigene
 * Vorstellung und Grenzen. Der Wortlaut ist gegen die Modellkette gemessen, deshalb prüfen
 * die Tests Bausteine und Reihenfolge, nicht einzelne Formulierungen.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OUTBOUND_BOUNDARIES,
  OUTBOUND_SITUATION,
  outboundPromptHint,
  withOutboundHint,
} from "../src/outbound/promptHint.js";

const GREETING = "Hey du, ich bin der Weiterleitungs-Fred. Wie kann ich helfen?";

test("mit Begrüßung: Lage, Vorstellung, Auslassung und Grenzen in dieser Reihenfolge", () => {
  const hint = outboundPromptHint(GREETING);
  assert.ok(hint.startsWith(`${OUTBOUND_SITUATION} `));
  assert.ok(hint.endsWith(` ${OUTBOUND_BOUNDARIES}`));
  const intro = hint.indexOf(`Du stellst dich so vor: „${GREETING}“ `);
  const ellipsis = hint.indexOf("Endet ein Beitrag von dir mit „…“");
  const boundaries = hint.indexOf(OUTBOUND_BOUNDARIES);
  assert.ok(intro > 0 && intro < ellipsis && ellipsis < boundaries);
});

test("Grenzen: keine fremde Identität, kein erfundener Anlass", () => {
  assert.match(OUTBOUND_BOUNDARIES, /Übernimm nie ihren Namen, ihre Rolle oder ihren Auftraggeber/);
  assert.match(OUTBOUND_BOUNDARIES, /Erfinde keinen\.$/);
});

test("ohne Begrüßung entfällt nur die Vorstellung", () => {
  for (const empty of ["", "   "]) {
    const hint = outboundPromptHint(empty);
    assert.equal(hint, `${OUTBOUND_SITUATION} ${OUTBOUND_BOUNDARIES}`);
    assert.ok(!hint.includes("Du stellst dich so vor"));
  }
});

test("Begrüßung ohne Satzzeichen: Punkt hinter dem Anführungszeichen, Leerraum getrimmt", () => {
  assert.ok(outboundPromptHint("  Hallo, hier ist Fred ").includes("„Hallo, hier ist Fred“. Endet"));
  assert.ok(outboundPromptHint("Hallo, hier ist Fred!").includes("„Hallo, hier ist Fred!“ Endet"));
});

test("withOutboundHint: eigener Prompt vorn, Original unverändert, leerer Prompt nur Hinweis", () => {
  const agent = { prompt: "Du bist Fred.  ", greeting: GREETING };
  const hinted = withOutboundHint(agent);
  assert.equal(hinted.prompt, `Du bist Fred.\n\n${outboundPromptHint(GREETING)}`);
  assert.equal(agent.prompt, "Du bist Fred.  ", "das Original bleibt unverändert");
  assert.equal(withOutboundHint({ prompt: "", greeting: "" }).prompt, outboundPromptHint(""));
  assert.equal(withOutboundHint({ prompt: "x" }).prompt, `x\n\n${outboundPromptHint("")}`, "ohne greeting-Feld");
});
