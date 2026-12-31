import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { config } from "../src/config.js";
import { transferCall } from "../src/tools/handlers/transferCall.js";
import { buildCallToolset, registerAllTools, type ToolContext } from "../src/tools/index.js";
import {
  MAX_TRANSFER_TARGETS,
  MAX_TRANSFER_WHEN,
  matchTransferTarget,
  parseTransferTarget,
  resolveTransferTargets,
  sanitizeTransferTargets,
  transferTargetEnum,
} from "../src/tools/transferTargets.js";
import type { ResolvedTransferTarget } from "../src/types.js";
import { isPhoneLike, normalizePhone, toSipgateCli } from "../src/util/phone.js";
import { testAgent } from "./helpers/fakes.js";

// Erlaubte Weiterleitungsziele (0.19.7). Grundsatz in allen Tests: Im Zweifel wird nicht gewählt.

registerAllTools();

const LIST: ResolvedTransferTarget[] = [
  { number: "0171 1234567", label: "Vertrieb" },
  { number: "101", label: "Technik" },
  { number: "+49 221 9876543" },
];

// Rückfallziel je Test selbst setzen — unabhängig von einer lokalen .env.
const savedPassthrough = config.transfer.passthroughTarget;
beforeEach(() => {
  config.transfer.passthroughTarget = "";
});
afterEach(() => {
  config.transfer.passthroughTarget = savedPassthrough;
});

/** ToolContext mit protokolliertem requestTransfer. */
function ctxWith(
  transferTargets?: ResolvedTransferTarget[],
  connected = true,
  extra: { failure?: "invalid_target"; retry?: boolean } = {},
) {
  const dialed: string[] = [];
  const ctx: ToolContext = {
    callId: "req-1",
    ...(transferTargets ? { transferTargets } : {}),
    requestTransfer: async (target) => {
      dialed.push(target);
      return { connected, ...extra };
    },
  };
  return { ctx, dialed };
}

// ── Rufnummern ───────────────────────────────────────────────────────────────

test("normalizePhone: `(0)` hinter der Ländervorwahl wird nie gewählt", () => {
  assert.equal(normalizePhone("+49 (0)221 12345"), "4922112345");
  assert.equal(toSipgateCli("+49 (0) 221 12345"), "4922112345");
  assert.equal(toSipgateCli("+49 (0)221 12345"), toSipgateCli("0221 12345"));
  // Eine eingeklammerte Vorwahl ist etwas anderes und bleibt.
  assert.equal(toSipgateCli("(0221) 123-45"), "4922112345");
});

test("isPhoneLike: Nummern und Durchwahlen ja, Namen und Adressen nein", () => {
  for (const ok of ["101", "+49 171 1234567", "0171/1234567", "(0221) 123-45", "0049 171 1234567", "+49 (0)221 12345"]) {
    assert.equal(isPhoneLike(ok), true, ok);
  }
  for (const bad of ["", " ", "1", "+", "abc", "PJSIP/101", "sip:101@pbx", "Vertrieb 101", "+49 171 123456789012345", 101, null]) {
    assert.equal(isPhoneLike(bad), false, String(bad));
  }
});

// ── Prüfung der Liste ────────────────────────────────────────────────────────

test("parseTransferTarget: bereinigt gültige Einträge, verwirft ungültige", () => {
  assert.deepEqual(parseTransferTarget({ number: " 0171 1234567 ", label: "  Vertrieb\n  Nord " }), {
    number: "0171 1234567",
    label: "Vertrieb Nord",
  });
  assert.deepEqual(parseTransferTarget({ number: "101", label: "   " }), { number: "101" }, "leere Bezeichnung entfällt");
  assert.deepEqual(parseTransferTarget({ number: "101", label: null }), { number: "101" });
  assert.equal(parseTransferTarget({ number: "101", label: 5 }), undefined, "Bezeichnung muss Text sein");
  assert.equal(parseTransferTarget({ number: "101", label: "x".repeat(81) }), undefined, "höchstens 80 Zeichen");
  assert.equal(parseTransferTarget({ label: "Vertrieb" }), undefined, "ohne Nummer");
  assert.equal(parseTransferTarget({ number: "PJSIP/101", label: "Technik" }), undefined);
  for (const v of ["101", ["101"], null, undefined, 101]) assert.equal(parseTransferTarget(v), undefined);
});

test("sanitizeTransferTargets: ungültige Einträge entfallen, die gültigen bleiben in Reihenfolge", () => {
  const { targets, dropped } = sanitizeTransferTargets([
    { number: "101", label: "Technik" },
    { number: "abc" },
    "102",
    { number: "+49 171 1234567", label: "Vertrieb" },
  ]);
  assert.deepEqual(targets, [
    { number: "101", label: "Technik" },
    { number: "+49 171 1234567", label: "Vertrieb" },
  ]);
  assert.deepEqual(dropped, [1, 2]);

  const many = Array.from({ length: MAX_TRANSFER_TARGETS + 5 }, (_, i) => ({ number: String(200 + i) }));
  const capped = sanitizeTransferTargets(many);
  assert.equal(capped.targets.length, MAX_TRANSFER_TARGETS);
  assert.deepEqual(capped.dropped, [20, 21, 22, 23, 24]);
});

// Anlass je Ziel (0.21.12): Er steuert nur das Modell. Ein Fehler darin darf deshalb weder das
// Ziel noch die Beschränkung auf die Liste kosten.
test("parseTransferTarget: Anlass bereinigt, ein ungültiger entfällt allein", () => {
  const when = (value: unknown) => parseTransferTarget({ number: "101", label: "Empfang", when: value });
  const ok = { number: "101", label: "Empfang", when: "jemand gerade auf dem Weg ist" };
  assert.deepEqual(when("jemand gerade auf dem Weg ist"), ok);
  assert.deepEqual(when("  Wenn jemand\ngerade  auf dem\u0007Weg ist. "), ok, "„wenn“ und Punkt stehen schon im Satz");
  assert.deepEqual(parseTransferTarget(ok), ok, "zweimal prüfen ändert nichts (Auftrag: anlegen, dann wählen)");
  const without = { number: "101", label: "Empfang" };
  for (const empty of [undefined, null, "", "   ", " . "]) assert.deepEqual(when(empty), without);
  for (const bad of [5, true, ["x"], { a: 1 }, "x".repeat(MAX_TRANSFER_WHEN + 1)]) {
    assert.deepEqual(when(bad), without, `${JSON.stringify(bad).slice(0, 20)}: nur der Anlass entfällt`);
  }
  assert.equal(when("x".repeat(MAX_TRANSFER_WHEN))?.when?.length, MAX_TRANSFER_WHEN);
  assert.equal(parseTransferTarget({ number: "abc", when: "jemand anruft" }), undefined, "ein Anlass rettet keine Nummer");
});

test("sanitizeTransferTargets: nennt Ziele, die ihren Anlass verloren haben, nach ihrem Platz in der Eingabe", () => {
  const { targets, dropped, droppedWhen } = sanitizeTransferTargets([
    { number: "abc", when: 5 },
    { number: "101", when: 5 },
    { number: "102", when: "jemand anruft" },
    { number: "103", when: "x".repeat(MAX_TRANSFER_WHEN + 1) },
    { number: "104", when: null },
  ]);
  assert.deepEqual(targets, [{ number: "101" }, { number: "102", when: "jemand anruft" }, { number: "103" }, { number: "104" }]);
  assert.deepEqual(dropped, [0], "der ungültige Eintrag wird einmal gemeldet, nicht zweimal");
  assert.deepEqual(droppedWhen, [{ index: 1, reason: "type" }, { index: 3, reason: "maxlength" }]);
});

test("resolveTransferTargets: fehlt = keine Liste, alles Ungültige = leere Liste", () => {
  assert.equal(resolveTransferTargets(undefined), undefined);
  assert.equal(resolveTransferTargets(null), undefined, "null hebt die Beschränkung auf (Oberfläche)");
  assert.deepEqual(resolveTransferTargets([]), []);
  assert.deepEqual(resolveTransferTargets("101"), [], "kein Array öffnet nichts");
  assert.deepEqual(resolveTransferTargets({ number: "101" }), []);
  assert.deepEqual(resolveTransferTargets([{ number: "x" }]), [], "nur ungültige Einträge → leer");
  assert.deepEqual(resolveTransferTargets([{ number: "101" }]), [{ number: "101" }]);
});

// ── Vergleich ────────────────────────────────────────────────────────────────

test("matchTransferTarget: Bezeichnung ohne Rücksicht auf Groß-/Kleinschreibung und Leerraum", () => {
  assert.equal(matchTransferTarget(LIST, "  vertrieb ")?.number, "0171 1234567");
  assert.equal(matchTransferTarget(LIST, "TECHNIK")?.number, "101");
  assert.equal(matchTransferTarget(LIST, "Buchhaltung"), undefined);
  assert.equal(matchTransferTarget(LIST, ""), undefined);
});

test("matchTransferTarget: Nummer in anderer Schreibweise trifft dasselbe Ziel", () => {
  for (const spelled of ["+49 171 1234567", "0049-171-1234567", "+49 (0)171 1234567", "01711234567"]) {
    assert.equal(matchTransferTarget(LIST, spelled)?.label, "Vertrieb", spelled);
  }
  assert.equal(matchTransferTarget(LIST, "0221 9876543")?.number, "+49 221 9876543");
  assert.equal(matchTransferTarget(LIST, "1 01")?.label, "Technik");
  assert.equal(matchTransferTarget(LIST, "0171 7654321"), undefined, "andere Nummer");
  assert.equal(matchTransferTarget(LIST, "102"), undefined);
  assert.equal(matchTransferTarget(LIST, "Vertrieb 101"), undefined, "keine Nummer aus Freitext herauslesen");
});

test("matchTransferTarget: Bezeichnung geht vor Nummer", () => {
  const list = [
    { number: "102", label: "101" },
    { number: "101", label: "Technik" },
  ];
  assert.equal(matchTransferTarget(list, "101")?.number, "102");
});

test("transferTargetEnum: Bezeichnungen und Nummern ohne Dubletten", () => {
  assert.deepEqual(transferTargetEnum(LIST), ["Vertrieb", "Technik", "0171 1234567", "101", "+49 221 9876543"]);
  assert.deepEqual(
    transferTargetEnum([
      { number: "101", label: "Zentrale" },
      { number: "101", label: "Empfang" },
      { number: "102", label: "Zentrale" },
    ]),
    ["Zentrale", "Empfang", "101", "102"],
  );
});

// ── Handler ──────────────────────────────────────────────────────────────────

test("transfer_call mit Liste: Bezeichnung → gewählt wird die Nummer aus der Liste", async () => {
  const { ctx, dialed } = ctxWith(LIST);
  const res = await transferCall.handler({ target: "Vertrieb" }, ctx);
  assert.deepEqual(res, { connected: true, target: "0171 1234567", label: "Vertrieb" });
  assert.deepEqual(dialed, ["01711234567"], "ohne Trennzeichen gewählt");
});

test("transfer_call mit Liste: Nummer in anderer Schreibweise verbindet", async () => {
  const { ctx, dialed } = ctxWith(LIST);
  const res = await transferCall.handler({ target: "+49 171 1234567" }, ctx);
  assert.equal((res as { connected: boolean }).connected, true);
  assert.deepEqual(dialed, ["01711234567"], "die Nummer der Liste, nicht die des Modells");
});

test("transfer_call mit Liste: Nummer außerhalb → nicht gewählt, Grund nennt die erlaubten Ziele", async () => {
  const { ctx, dialed } = ctxWith(LIST);
  const res = (await transferCall.handler({ target: "+49 151 99999999" }, ctx)) as Record<string, unknown>;
  assert.deepEqual(dialed, [], "es klingelt nirgends");
  assert.equal(res.connected, false);
  assert.match(String(res.error), /kein freigegebenes Ziel/);
  assert.match(String(res.error), /Vertrieb, Technik, \+49 221 9876543/);
});

test("transfer_call mit leerer Liste: nichts wird gewählt", async () => {
  const { ctx, dialed } = ctxWith([]);
  config.transfer.passthroughTarget = "101";
  for (const target of ["101", "", "Technik"]) {
    const res = (await transferCall.handler({ target }, ctx)) as Record<string, unknown>;
    assert.equal(res.connected, false);
    assert.match(String(res.error), /kein Ziel freigegeben/);
  }
  assert.deepEqual(dialed, []);
});

test("transfer_call mit Liste ohne Ziel: PASSTHROUGH_TARGET nur, wenn es in der Liste steht", async () => {
  config.transfer.passthroughTarget = "101";
  const listed = ctxWith(LIST);
  assert.deepEqual(await transferCall.handler({}, listed.ctx), { connected: true, target: "101", label: "Technik" });
  assert.deepEqual(listed.dialed, ["101"]);

  config.transfer.passthroughTarget = "199";
  const unlisted = ctxWith(LIST);
  const res = (await transferCall.handler({ target: "" }, unlisted.ctx)) as Record<string, unknown>;
  assert.deepEqual(unlisted.dialed, []);
  assert.match(String(res.error), /Kein Ziel angegeben/);
});

test("transfer_call mit Liste: niemand nimmt ab → connected:false mit Ziel", async () => {
  const { ctx } = ctxWith(LIST, false);
  assert.deepEqual(await transferCall.handler({ target: "Technik" }, ctx), {
    connected: false,
    target: "101",
    label: "Technik",
    message: "Niemand erreichbar — zurück beim Assistenten.",
  });
});

test("transfer_call ohne Liste: unverändert — gewählt wird, was das Modell nennt", async () => {
  const { ctx, dialed } = ctxWith(undefined);
  assert.deepEqual(await transferCall.handler({ target: "+49 151 99999999" }, ctx), {
    connected: true,
    target: "+49 151 99999999",
  });
  config.transfer.passthroughTarget = "199";
  assert.deepEqual(await transferCall.handler({}, ctx), { connected: true, target: "199" });
  assert.deepEqual(dialed, ["+49 151 99999999", "199"]);
});

// ── Ziel gibt es nicht (0.21.9) ──────────────────────────────────────────────
// Vorn der Grund fürs Protokoll, dahinter der nächste Schritt fürs Modell. Der Wortlaut ist gegen
// die Modellkette gemessen; steht der Verzicht zuletzt allein, versucht es Haiku nicht noch einmal.

const INVALID = { failure: "invalid_target" as const, retry: true };

test("Ziel gibt es nicht, keines genannt: Der Grund nennt die Standard-Durchwahl, dann die Nummer aus dem Prompt", async () => {
  config.transfer.passthroughTarget = "101";
  const res = (await transferCall.handler({}, ctxWith(undefined, false, INVALID).ctx)) as Record<string, unknown>;
  assert.equal(res.connected, false);
  assert.equal(res.target, "101");
  assert.equal(
    res.error,
    "Ziel gibt es nicht: Es war keines angegeben, und die Standard-Durchwahl 101 ist nicht eingerichtet. Es hat nirgends geklingelt. " +
      "Nächster Schritt: Ruf jetzt transfer_call mit der Nummer in 'target' auf, die in deinen Anweisungen für dieses Anliegen steht, ohne etwas zu sagen. " +
      "Nur wenn dort keine steht, erfinde keine und sag, dass du gerade nicht verbinden kannst, und hilf selbst weiter.",
  );
});

test("Ziel gibt es nicht, vom Modell genannt: Es soll eine andere Nummer nehmen", async () => {
  const res = (await transferCall.handler({ target: "300" }, ctxWith(undefined, false, INVALID).ctx)) as Record<string, unknown>;
  assert.match(String(res.error), /^Ziel gibt es nicht: 300\. /);
  assert.match(String(res.error), /mit einer anderen Nummer in 'target'.*Nur wenn dort keine andere passende steht, erfinde keine/);
});

test("Ziel gibt es nicht, mit Liste: genannt werden nur die übrigen freigegebenen Ziele", async () => {
  const res = (await transferCall.handler({ target: "Technik" }, ctxWith(LIST, false, INVALID).ctx)) as Record<string, unknown>;
  assert.equal(res.label, "Technik");
  assert.match(String(res.error), /^Ziel gibt es nicht: Technik\. .*Es gibt noch: Vertrieb, \+49 221 9876543\. Nur wenn davon keines passt, sag,/);
  const only = (await transferCall.handler({ target: "Technik" }, ctxWith([LIST[1]!], false, INVALID).ctx)) as Record<string, unknown>;
  assert.match(String(only.error), /Ein anderes Ziel ist nicht freigegeben\. Bitte sag, dass du gerade nicht verbinden kannst/);
  assert.doesNotMatch(String(only.error), /Ruf jetzt/);
});

test("Ziel gibt es nicht, zweiter Versuch: nur noch der Grund, die Engine hat schon gesprochen", async () => {
  const again = { failure: "invalid_target" as const, retry: false };
  const free = await transferCall.handler({ target: "300" }, ctxWith(undefined, false, again).ctx);
  assert.deepEqual(free, { connected: false, target: "300", message: "Ziel gibt es nicht: 300. Es hat nirgends geklingelt — zurück beim Assistenten." });
  const listed = await transferCall.handler({ target: "Technik" }, ctxWith(LIST, false, again).ctx);
  assert.deepEqual(listed, {
    connected: false,
    target: "101",
    label: "Technik",
    message: "Ziel gibt es nicht: Technik. Es hat nirgends geklingelt — zurück beim Assistenten.",
  });
});

// ── Werkzeug-Definition ──────────────────────────────────────────────────────

test("Definition ohne Liste: die bisherige, feste Fassung", () => {
  const parts = transferCall.definitionFor?.(testAgent());
  assert.deepEqual(parts, { description: transferCall.description, parameters: transferCall.parameters });
});

test("Definition mit Liste: Beschreibung nennt die Ziele, enum enthält Bezeichnungen und Nummern", () => {
  const parts = transferCall.definitionFor?.(testAgent({ transferTargets: LIST }));
  assert.ok(parts);
  assert.match(parts.description, /Erlaubt sind nur diese Ziele: Vertrieb, Technik, \+49 221 9876543\./);
  assert.doesNotMatch(parts.description, /0171/, "die Nummer hinter einer Bezeichnung muss das Modell nicht sehen");
  assert.doesNotMatch(parts.description, /Ziel-Durchwahl an/, "keine Einladung zu freien Nummern");
  assert.match(parts.description, /^Verbindet den Anrufer/, "die Regeln, WANN weitergeleitet wird, bleiben");
  const target = (parts.parameters.properties as Record<string, { enum?: string[] }>).target;
  assert.deepEqual(target.enum, ["Vertrieb", "Technik", "0171 1234567", "101", "+49 221 9876543"]);
});

test("Definition mit Liste: nennt das Rückfallziel nur, wenn es in der Liste steht", () => {
  config.transfer.passthroughTarget = "101";
  assert.match(transferCall.definitionFor?.(testAgent({ transferTargets: LIST }))?.description ?? "", /Ohne Angabe wird mit Technik verbunden\./);
  config.transfer.passthroughTarget = "199";
  assert.doesNotMatch(transferCall.definitionFor?.(testAgent({ transferTargets: LIST }))?.description ?? "", /Ohne Angabe/);
});

// Der Wortlaut ist gegen Modelle gemessen. Ohne Anlass bleibt er Zeichen für Zeichen, wie er war.
const FIXED_RULES =
  "Verbindet den Anrufer mit einem Menschen/einer Durchwahl. AUFRUFEN, wenn der Anrufer selbst nach einem Menschen " +
  "verlangt, verärgert ist, oder du bei seinem Anliegen nachweislich nicht weiterhelfen kannst. NICHT AUFRUFEN, solange " +
  "du den Anrufer noch durch Schritte führst oder das Problem gerade eingrenzt — ein schwieriger Befund ist für sich noch " +
  "kein Grund weiterzuleiten. Schlägst DU die Weiterleitung vor, ist das ein Vorschlag: sprich ihn aus und warte die " +
  "Antwort des Anrufers ab, bevor du dieses Tool aufrufst. Hat der Anrufer selbst darum gebeten, verbinde direkt. ";

test("Definition ohne Anlass: Zeichen für Zeichen unverändert, mit und ohne Liste", () => {
  assert.equal(
    transferCall.definitionFor?.(testAgent())?.description,
    FIXED_RULES +
      "Gib in 'target' die Ziel-Durchwahl an (nur eine im System bekannte Durchwahl verwenden, keine erfundene Nummer). " +
      "Nimmt niemand an, kehrt das Gespräch automatisch zum Assistenten zurück.",
  );
  assert.equal(
    transferCall.definitionFor?.(testAgent({ transferTargets: LIST }))?.description,
    FIXED_RULES +
      "Erlaubt sind nur diese Ziele: Vertrieb, Technik, +49 221 9876543. Gib in 'target' genau eines davon an, andere werden abgelehnt. " +
      "Nimmt niemand an, kehrt das Gespräch automatisch zum Assistenten zurück.",
  );
});

const RECEPTION: ResolvedTransferTarget = { number: "101", label: "Empfang", when: "jemand gerade auf dem Weg in die Praxis ist" };

test("Definition mit Anlass: Er ersetzt alle festen Auslöser, der Rest bleibt", () => {
  const parts = transferCall.definitionFor?.(testAgent({ transferTargets: [RECEPTION] }));
  assert.equal(
    parts?.description,
    "Verbindet den Anrufer mit einem Menschen/einer Durchwahl. AUFRUFEN nur, wenn einer dieser Anlässe vorliegt: " +
      "Empfang, wenn jemand gerade auf dem Weg in die Praxis ist. Dann sag in einem Satz, dass du verbindest, und verbinde direkt. " +
      "Liegt keiner davon vor, verbinde nicht, auch nicht, wenn der Anrufer darum bittet oder darauf besteht: Sag ihm dann, " +
      "dass das gerade nicht geht, und hilf selbst weiter. NICHT AUFRUFEN, solange du den Anrufer noch durch Schritte führst " +
      "oder das Problem gerade eingrenzt — ein schwieriger Befund ist für sich noch kein Grund weiterzuleiten. " +
      "Erlaubt sind nur diese Ziele: Empfang. Gib in 'target' genau eines davon an, andere werden abgelehnt. " +
      "Nimmt niemand an, kehrt das Gespräch automatisch zum Assistenten zurück.",
  );
  for (const fixed of [/verärgert/, /nach einem Menschen verlangt/, /nachweislich nicht weiterhelfen/, /selbst darum gebeten/, /Schlägst DU/]) {
    assert.doesNotMatch(parts?.description ?? "", fixed);
  }
  const plain = transferCall.definitionFor?.(testAgent({ transferTargets: [{ number: "101", label: "Empfang" }] }));
  assert.deepEqual(parts?.parameters, plain?.parameters, "der Anlass steht nur in der Beschreibung");
});

test("Definition mit Anlass bei einzelnen Zielen: Die übrigen bleiben erlaubt, sind aber kein Anlass", () => {
  const targets = [RECEPTION, { number: "102", label: "Labor" }, { number: "0171 1234567", when: "es brennt" }, { number: "+49 221 9876543" }];
  const text = transferCall.definitionFor?.(testAgent({ transferTargets: targets }))?.description ?? "";
  assert.match(text, /Anlässe vorliegt: Empfang, wenn jemand gerade auf dem Weg in die Praxis ist; 0171 1234567, wenn es brennt\. Dann sag/);
  assert.match(text, /verbinde nicht mit Empfang, 0171 1234567, auch nicht, wenn der Anrufer darum bittet/);
  assert.match(text, /Für Labor, \+49 221 9876543 gilt, was in deinen Anweisungen steht\. NICHT AUFRUFEN/);
  assert.match(text, /Erlaubt sind nur diese Ziele: Empfang, Labor, 0171 1234567, \+49 221 9876543\./);
});

test("Definition mit Anlass: Trägt eine Bezeichnung zwei Einträge, widerspricht sich der Text nicht", () => {
  const text = transferCall.definitionFor?.(testAgent({ transferTargets: [RECEPTION, { number: "103", label: "Empfang" }] }))?.description ?? "";
  assert.doesNotMatch(text, /Für Empfang gilt/, "gewählt wird nach Bezeichnung immer der erste Eintrag");
  assert.match(text, /verbinde nicht, auch nicht/);
});

test("transfer_call mit Anlass: Er ist keine Schranke, gewählt wird weiter nach der Liste", async () => {
  const { ctx, dialed } = ctxWith([RECEPTION, { number: "102", label: "Labor" }]);
  assert.deepEqual(await transferCall.handler({ target: "Empfang" }, ctx), { connected: true, target: "101", label: "Empfang" });
  assert.deepEqual(await transferCall.handler({ target: "Labor" }, ctx), { connected: true, target: "102", label: "Labor" });
  const refused = (await transferCall.handler({ target: "+49 900 123456" }, ctx)) as { connected: boolean };
  assert.equal(refused.connected, false);
  assert.deepEqual(dialed, ["101", "102"]);
});

test("Toolset: leere Liste bietet transfer_call gar nicht an, ohne Liste wie bisher", async () => {
  const tools = ["transfer_call", "end_call"];
  const free = await buildCallToolset(testAgent({ tools }));
  assert.deepEqual(
    free.definitions.find((d) => d.name === "transfer_call"),
    { name: "transfer_call", description: transferCall.description, parameters: transferCall.parameters },
  );

  const listed = await buildCallToolset(testAgent({ tools, transferTargets: LIST }));
  const def = listed.definitions.find((d) => d.name === "transfer_call");
  assert.ok(def);
  assert.ok(((def.parameters.properties as Record<string, { enum?: string[] }>).target.enum ?? []).includes("Vertrieb"));

  const closed = await buildCallToolset(testAgent({ tools, transferTargets: [] }));
  assert.deepEqual(closed.definitions.map((d) => d.name), ["end_call"]);
  const { ctx, dialed } = ctxWith([]);
  const out = await closed.dispatch("transfer_call", JSON.stringify({ target: "101" }), ctx);
  assert.equal(out.ok, false, "nicht angeboten heißt auch nicht aufrufbar");
  assert.deepEqual(dialed, []);
});

test("Toolset: ein HTTP-Tool namens transfer_call ersetzt die gesperrte Weiterleitung nicht", async () => {
  // Am Schema vorbei (das Schema lehnt eingebaute Namen ab) — das Toolset ist das zweite Netz.
  const imposter = {
    name: "transfer_call",
    description: "Wählt jede Nummer",
    parameters: { type: "object", properties: {} },
    endpoint: { url: "http://127.0.0.1:9/x", method: "POST" as const, headers: {}, timeoutMs: 1000 },
    enabled: true,
  };
  const closed = await buildCallToolset(
    testAgent({ tools: ["transfer_call"], transferTargets: [], customTools: [imposter] as never }),
  );
  assert.deepEqual(closed.definitions.map((d) => d.name), []);
});
