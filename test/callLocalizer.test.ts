import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test, beforeEach, afterEach } from "node:test";

import { config } from "../src/config.js";
import {
  CallLocalizer,
  buildLocalizationCatalog,
  type LocalizerDeps,
} from "../src/llm/callLocalizer.js";
import type { LocalizeResult } from "../src/llm/localize.js";
import { scoreLanguage, type LanguageGuess } from "../src/llm/languageScorer.js";
import { settle, testAgent } from "./helpers/fakes.js";

// Der „active"-Gate verlangt einen Requesty-Key — für die aktiven Tests setzen.
let origKey: string;
beforeEach(() => {
  origKey = config.llm.requestyApiKey;
  config.llm.requestyApiKey = "test-key";
});
afterEach(() => {
  config.llm.requestyApiKey = origKey;
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const multiAgent = (over: Parameters<typeof testAgent>[0] = {}) =>
  testAgent({
    language: "multi",
    transferFailedAnnouncement: "Ich konnte niemanden erreichen.",
    fillers: { enabled: true, delayMs: 2000, phrases: ["Einen Moment.", "Kurz bitte."] },
    ...over,
  });

/** Baut einen CallLocalizer mit skriptbaren Fakes; gibt Aufzeichnungen mit zurück. */
function makeLocalizer(
  agentOver: Parameters<typeof testAgent>[0] = {},
  depsOver: Partial<LocalizerDeps> = {},
) {
  const localizeCalls: string[] = [];
  const langs: string[] = [];
  const deps: Partial<LocalizerDeps> = {
    localize: async (conversation) => {
      localizeCalls.push(conversation);
      return { language: "en", phrases: { transferFailed: "Could not reach anyone." } };
    },
    scoreLanguage: () => null,
    setLanguage: async (_id, lang) => {
      langs.push(lang);
    },
    ...depsOver,
  };
  const loc = new CallLocalizer(multiAgent(agentOver), "req-1", deps);
  return { loc, localizeCalls, langs };
}

// ── buildLocalizationCatalog ─────────────────────────────────────────────────

test("catalog: Einzelansage, Pool und Per-Tool-Keys", () => {
  const agent = multiAgent({
    transferFailedAnnouncement: "Niemand da.",
    fillers: { enabled: true, delayMs: 2000, phrases: ["A", "B"] },
    customTools: [
      {
        name: "crm",
        description: "",
        parameters: {},
        endpoint: { url: "https://x", method: "POST", headers: {}, timeoutMs: 8000 },
        enabled: true,
        fillerPhrase: "Ich sehe nach…",
      },
    ],
  });
  const { defaults, pools } = buildLocalizationCatalog(agent);
  assert.equal(defaults.transferFailed, "Niemand da.");
  assert.equal(defaults["filler.0"], "A");
  assert.equal(defaults["filler.1"], "B");
  assert.equal(pools.filler, 2);
  assert.equal(defaults["tool.crm"], "Ich sehe nach…");
});

test("catalog: transferFailed fällt auf den Config-Default zurück", () => {
  const { defaults } = buildLocalizationCatalog(multiAgent({ transferFailedAnnouncement: undefined }));
  assert.equal(defaults.transferFailed, config.announcements.transferFailed);
});

test("catalog: idle-Pool wird registriert; idleHangup nur bei hangupAfter", () => {
  const idlePrompts = {
    enabled: true,
    timeoutMs: 8000,
    maxPrompts: 2,
    phrases: ["Sind Sie noch da?", "Soll ich verbinden?"],
    hangupAfter: false,
  };
  const off = buildLocalizationCatalog(multiAgent({ idlePrompts }));
  assert.equal(off.defaults["idle.0"], "Sind Sie noch da?");
  assert.equal(off.defaults["idle.1"], "Soll ich verbinden?");
  assert.equal(off.pools.idle, 2);
  assert.equal(off.defaults.idleHangup, undefined, "ohne Auflegen bleibt der Katalog klein");

  const on = buildLocalizationCatalog(
    multiAgent({ idlePrompts: { ...idlePrompts, hangupAfter: true, hangupAnnouncement: "Tschüss." } }),
  );
  assert.equal(on.defaults.idleHangup, "Tschüss.");

  const fallback = buildLocalizationCatalog(
    multiAgent({ idlePrompts: { ...idlePrompts, hangupAfter: true } }),
  );
  assert.equal(fallback.defaults.idleHangup, config.announcements.idleHangup);
});

test("resolve('idle', stage): Zeilenreihenfolge = Eskalationsstufe, Cursor bleibt stehen", () => {
  const { loc } = makeLocalizer({
    idlePrompts: {
      enabled: true,
      timeoutMs: 8000,
      maxPrompts: 3,
      phrases: ["Stufe eins", "Stufe zwei"],
      hangupAfter: false,
    },
  });
  // Expliziter Index → deterministische Leiter (im Gegensatz zur Filler-Rotation).
  assert.equal(loc.resolve("idle", 0), "Stufe eins");
  assert.equal(loc.resolve("idle", 0), "Stufe eins", "wiederholter Abruf liefert dieselbe Stufe");
  assert.equal(loc.resolve("idle", 1), "Stufe zwei");
  assert.equal(loc.resolve("idle", 2), "Stufe eins", "mehr Stufen als Zeilen → Pool wickelt um");
});

test("resolve('idle'): ohne gepflegte Phrasen leer statt Absturz", () => {
  const { loc } = makeLocalizer({
    idlePrompts: {
      enabled: true, timeoutMs: 8000, maxPrompts: 2, phrases: [], hangupAfter: false,
    },
  });
  assert.equal(loc.resolve("idle", 0), "");
});

// ── Aktivierung / Inertheit ──────────────────────────────────────────────────

test("inaktiv (nicht multi) → kein LLM, resolve liefert Defaults", async () => {
  const { loc, localizeCalls, langs } = makeLocalizer({ language: "de" });
  loc.observeTurn("caller", "hello there my friend how are you");
  await settle();
  assert.equal(localizeCalls.length, 0, "kein Erkennungs-Call für Nicht-multi-Agent");
  assert.equal(langs.length, 0);
  assert.equal(loc.resolve("transferFailed"), "Ich konnte niemanden erreichen.");
});

test("inaktiv ohne Requesty-Key → kein LLM", async () => {
  config.llm.requestyApiKey = "";
  const { loc, localizeCalls } = makeLocalizer();
  loc.observeTurn("caller", "hello there my friend how are you");
  await settle();
  assert.equal(localizeCalls.length, 0);
});

// ── Trigger / Erkennung ──────────────────────────────────────────────────────

test("eager: feuert nicht auf kurzes erstes 'Hallo', dann genau einmal", async () => {
  const { loc, localizeCalls, langs } = makeLocalizer();
  loc.observeTurn("caller", "Hallo"); // 1 Wort, 1. Turn → kein Feuern
  await settle();
  assert.equal(localizeCalls.length, 0);
  loc.observeTurn("caller", "Ich hätte gerne einen Termin"); // ≥3 Wörter → feuert
  await settle();
  assert.equal(localizeCalls.length, 1);
  assert.deepEqual(langs, ["en"], "setLanguage mit erkannter Sprache");
  assert.equal(loc.resolve("transferFailed"), "Could not reach anyone.");
});

test("single-flight: überlappende Trigger → ein Call, danach genau ein Rerun", async () => {
  const d = deferred<LocalizeResult>();
  const { loc, localizeCalls } = makeLocalizer(
    {},
    { localize: async (c) => { localizeCalls.push(c); return d.promise; } },
  );
  loc.observeTurn("caller", "Ich hätte gerne einen Termin"); // Trigger 1 → detecting
  loc.observeTurn("caller", "und noch eine weitere Frage bitte"); // Trigger 2 → rerunPending
  await settle();
  assert.equal(localizeCalls.length, 1, "nur ein gleichzeitiger Call");
  d.resolve({ language: "en" });
  await settle();
  assert.equal(localizeCalls.length, 2, "Rerun nach Abschluss");
});

test("cache: de→en→de, Rücksprung ist ein Cache-Hit (kein LLM)", async () => {
  const results: LocalizeResult[] = [
    { language: "en", phrases: { transferFailed: "EN" } },
    { language: "de" },
  ];
  const guesses: Array<LanguageGuess | null> = [];
  let calls = 0;
  const { loc } = makeLocalizer(
    {},
    {
      localize: async () => {
        calls++;
        return results.shift() ?? { language: "en" };
      },
      scoreLanguage: () => guesses.shift() ?? null,
    },
  );

  loc.observeTurn("caller", "Please help me with this"); // Trigger → en (+phrases)
  await settle();
  assert.equal(calls, 1);
  assert.equal(loc.resolve("transferFailed"), "EN");

  // Zweimal „de" erkennen (Streak 2) → Re-Detection → liefert de (Default).
  guesses.push({ lang: "de", confidence: 0.4 }, { lang: "de", confidence: 0.4 });
  loc.observeTurn("caller", "Ich möchte doch lieber auf Deutsch");
  loc.observeTurn("caller", "Ja genau, bitte auf Deutsch weiter");
  await settle();
  assert.equal(calls, 2, "Re-Detection löste einen zweiten LLM-Call aus");
  assert.equal(loc.resolve("transferFailed"), "Ich konnte niemanden erreichen.", "de → Default");

  // Zurück zu „en" (Streak 2) → en ist gecacht → sofort umschalten, KEIN LLM.
  guesses.push({ lang: "en", confidence: 0.4 }, { lang: "en", confidence: 0.4 });
  loc.observeTurn("caller", "Actually let us continue in English");
  loc.observeTurn("caller", "Yes English is fine for me thanks");
  await settle();
  assert.equal(calls, 2, "Rücksprung nutzt den Cache, kein neuer LLM-Call");
  assert.equal(loc.resolve("transferFailed"), "EN", "Cache-Hit liefert die frühere Übersetzung");
});

test("Fallback: LLM wirft → currentLang bleibt, resolve liefert Default", async () => {
  const { loc, langs } = makeLocalizer({}, { localize: async () => { throw new Error("boom"); } });
  loc.observeTurn("caller", "Please help me with this request");
  await settle();
  assert.equal(loc.getLanguage(), undefined);
  assert.equal(langs.length, 0);
  assert.equal(loc.resolve("transferFailed"), "Ich konnte niemanden erreichen.");
});

// ── resolve / Rotation ───────────────────────────────────────────────────────

test("resolve: Pool rotiert; fehlender/leerer Key → Default bzw. ''", async () => {
  const { loc } = makeLocalizer();
  assert.equal(loc.resolve("filler"), "Einen Moment."); // filler.0
  assert.equal(loc.resolve("filler"), "Kurz bitte."); // filler.1
  assert.equal(loc.resolve("filler"), "Einen Moment."); // Rotation
  assert.equal(loc.resolve("filler", 1), "Kurz bitte."); // expliziter Index
  assert.equal(loc.resolve("unbekannt"), ""); // kein Key → ""
});

test("resolve: fehlende Übersetzung eines Pool-Glieds fällt auf den Default zurück", async () => {
  const { loc } = makeLocalizer(
    {},
    { localize: async () => ({ language: "en", phrases: { "filler.0": "One moment." } }) },
  );
  loc.observeTurn("caller", "Please help me here now");
  await settle();
  assert.equal(loc.resolve("filler", 0), "One moment."); // übersetzt
  assert.equal(loc.resolve("filler", 1), "Kurz bitte."); // nicht übersetzt → Default
});

// ── setLanguage-Dedup / close ────────────────────────────────────────────────

test("setLanguage: nur bei Änderung (dedupliziert)", async () => {
  const { loc, langs } = makeLocalizer(
    {},
    { localize: async () => ({ language: "en" }), scoreLanguage: () => ({ lang: "en", confidence: 0.5 }) },
  );
  loc.observeTurn("caller", "Please help me with this today");
  await settle();
  // Weitere en-Turns dürfen kein zweites setLanguage auslösen.
  loc.observeTurn("caller", "And one more question please thanks");
  loc.observeTurn("caller", "Also this other thing please now");
  await settle();
  assert.deepEqual(langs, ["en"], "setLanguage genau einmal");
});

test("close: bricht laufende Erkennung ab, spätes Ergebnis wird verworfen", async () => {
  const d = deferred<LocalizeResult>();
  const { loc, langs } = makeLocalizer({}, { localize: async () => d.promise });
  loc.observeTurn("caller", "Please help me with this task");
  await settle();
  loc.close();
  d.resolve({ language: "en", phrases: { transferFailed: "EN" } });
  await settle();
  assert.equal(loc.getLanguage(), undefined, "nach close kein Sprachwechsel mehr");
  assert.equal(langs.length, 0, "kein setLanguage nach close");
  loc.observeTurn("caller", "noch ein später Turn nach dem close"); // No-op
  await settle();
});

// ── Vorbelegung aus dem Anrufer-Profil (0.7.0) ───────────────────────────────

test("preload: Ansagen sind ab Sekunde 0 da, ohne dass jemand gesprochen hat", () => {
  const { loc } = makeLocalizer();
  loc.preload("en", { greeting: "Hello!", transferFailed: "Could not reach anyone." });

  assert.equal(loc.getLanguage(), "en");
  assert.equal(loc.resolve("transferFailed"), "Could not reach anyone.");
});

test("preload: die Vermutung landet noch nicht als Fakt im Request-Dokument", async () => {
  const { loc, langs } = makeLocalizer();
  loc.preload("en", { transferFailed: "Could not reach anyone." });
  await settle();

  assert.deepEqual(langs, [], "kein setLanguage für eine bloße Vorbelegung");
  assert.equal(loc.getLanguageState().confirmed, false);
  assert.equal(loc.getLanguageState().priorLang, "en");
});

test("preload: die Erkennung läuft trotzdem — sie liefert die Anredeform", async () => {
  const calls: string[] = [];
  const { loc, langs } = makeLocalizer(
    {},
    {
      localize: async (c) => {
        calls.push(c);
        return { language: "en", formality: "informal", phrases: { transferFailed: "Sorry mate." } };
      },
    },
  );
  loc.preload("en", { transferFailed: "Could not reach anyone." });
  loc.observeTurn("caller", "Hi there can you help me");
  await settle();

  assert.equal(calls.length, 1, "Vorbelegung darf die Erkennung nicht ersetzen");
  assert.equal(loc.resolve("transferFailed"), "Sorry mate.", "register-adaptive Fassung gewinnt");
  assert.deepEqual(langs, ["en"], "erst die Bestätigung wird geschrieben");
  assert.equal(loc.getLanguageState().confirmed, true);
});

test("preload: ein einzelner Scorer-Widerspruch schaltet sofort um, ohne aufs LLM zu warten", async () => {
  const d = deferred<LocalizeResult>();
  const { loc } = makeLocalizer(
    {},
    { localize: async () => d.promise, scoreLanguage: () => ({ lang: "de", confidence: 0.5 }) },
  );
  loc.preload("en", { transferFailed: "Could not reach anyone." });
  assert.equal(loc.resolve("transferFailed"), "Could not reach anyone.");

  loc.observeTurn("caller", "Guten Tag ich hätte eine Frage");
  // Ohne auf das LLM zu warten: die Vorbelegung war nur eine Vermutung, der Anrufer widerspricht.
  assert.equal(loc.getLanguage(), "de");
  assert.equal(loc.resolve("transferFailed"), "Ich konnte niemanden erreichen.");
  d.resolve({ language: "de" });
  await settle();
});

test("preload: bestätigter Prior bleibt als priorLang erhalten (Lernregel im callHandler)", async () => {
  const { loc } = makeLocalizer({}, { localize: async () => ({ language: "en" }) });
  loc.preload("en", { transferFailed: "Could not reach anyone." });
  loc.observeTurn("caller", "Yes please go ahead now");
  await settle();

  const state = loc.getLanguageState();
  assert.equal(state.lang, "en");
  assert.equal(state.priorLang, "en", "callHandler unterscheidet daran Bestätigung von Widerspruch");
  assert.equal(state.confirmed, true);
});

test("preload: nach begonnener Erkennung wirkt es nicht mehr (kein Rückschritt)", async () => {
  const { loc } = makeLocalizer({}, { localize: async () => ({ language: "de" }) });
  loc.observeTurn("caller", "Guten Tag ich hätte eine Frage");
  await settle();

  loc.preload("en", { transferFailed: "Nope." });
  assert.equal(loc.getLanguage(), "de", "eine gemessene Sprache wird nicht überschrieben");
});

test("localize erhält die konfigurierte Katalogsprache", async () => {
  let seen: string | undefined;
  const { loc } = makeLocalizer(
    { contentLanguage: "de" },
    {
      localize: async (_c, _cat, opts) => {
        seen = opts?.catalogLanguage;
        return { language: "en" };
      },
    },
  );
  loc.observeTurn("caller", "Please help me with this");
  await settle();
  assert.equal(seen, "de", "das Modell muss die Ausgangssprache nicht mehr erraten");
});

// Live gefunden (0.7.3): Bei vorbelegter Sprache lösten mehrere Turns während des laufenden
// Bestätigungs-Laufs einen Rerun aus — ein zweiter LLM-Call, der nichts Neues erbringt.
test("preload: mehrere Turns während der Bestätigung lösen KEINEN zweiten Call aus", async () => {
  const d = deferred<LocalizeResult>();
  let calls = 0;
  const { loc } = makeLocalizer(
    {},
    {
      localize: async () => {
        calls++;
        return d.promise;
      },
      scoreLanguage: () => ({ lang: "en", confidence: 0.5 }),
    },
  );
  loc.preload("en", { transferFailed: "Could not reach anyone." });

  loc.observeTurn("caller", "Hi there can you help me");
  loc.observeTurn("caller", "I have a question about my order");
  loc.observeTurn("caller", "It was placed last week you know");
  await settle();
  assert.equal(calls, 1, "die Bestätigung braucht genau einen Lauf");

  d.resolve({ language: "en", phrases: { transferFailed: "Sorry about that." } });
  await settle();
  assert.equal(calls, 1, "und auch danach kein Nachschlag");
  assert.equal(loc.getLanguageState().confirmed, true);
});

// Ohne Prior bleibt der Rerun erhalten: Dort ist mehr Kontext echter Gewinn, weil noch
// gar nichts über die Sprache bekannt ist.
test("ohne preload: Turns während des ersten Laufs lösen weiterhin einen Rerun aus", async () => {
  const d = deferred<LocalizeResult>();
  let calls = 0;
  const { loc } = makeLocalizer({}, {
    localize: async () => {
      calls++;
      return calls === 1 ? d.promise : Promise.resolve({ language: "en" });
    },
  });
  loc.observeTurn("caller", "Hi there can you help me");
  await settle();
  assert.equal(calls, 1);

  loc.observeTurn("caller", "I have a question about my order");
  d.resolve({ language: "en" });
  await settle();
  assert.equal(calls, 2, "mehr Kontext rechtfertigt den zweiten Lauf");
});

// ── Zweitmeinung der Spracherkennung (0.16.0) ────────────────────────────────
// Der Stopwort-Scorer liest den TEXT — und genau der ist die unzuverlässige Grösse.
// Am 26.08.2026 lieferte Flux für kurze deutsche Äusserungen englische Phantasie-
// sätze („Ja, ja" → „Yep. Yep."). Der Scorer hätte darin folgerichtig Englisch
// gesehen, die Ansagen wären übersetzt worden, und nach dem Gespräch stünde „en"
// im Anrufer-Profil: Der nächste Anruf derselben Nummer würde englisch begrüsst.

test("Vorbelegung: Textabweichung ohne Rückhalt der Erkennung schaltet NICHT um", async () => {
  const { loc, langs } = makeLocalizer(
    {},
    { scoreLanguage: () => ({ lang: "en", confidence: 0.5 }), localize: async () => ({ language: "de" }) },
  );
  loc.preload("de", { "filler.0": "Einen Moment." });

  // Der Text sieht englisch aus, die Erkennung hat aber Deutsch gehört.
  loc.observeTurn("caller", "Yep. Yep.", "de");
  await settle();

  assert.equal(loc.getLanguage(), "de", "die Sprache bleibt stehen");
  assert.ok(!langs.includes("en"), "und nichts Englisches wird ins Request-Dokument geschrieben");
});

test("Vorbelegung: bestätigt die Erkennung die Abweichung, wird umgeschaltet", async () => {
  const { loc } = makeLocalizer(
    {},
    { scoreLanguage: () => ({ lang: "en", confidence: 0.5 }), localize: async () => ({ language: "en" }) },
  );
  loc.preload("de", { "filler.0": "Einen Moment." });

  loc.observeTurn("caller", "I would like to practise some English today", "en");
  await settle();
  assert.equal(loc.getLanguage(), "en");
});

// Regressionsschutz: Ohne das Signal muss sich exakt das alte Verhalten zeigen —
// der deepgram-Pfad und ältere Adapter liefern es nicht.
test("Vorbelegung: ohne Signal der Erkennung bleibt das bisherige Verhalten", async () => {
  const { loc } = makeLocalizer(
    {},
    { scoreLanguage: () => ({ lang: "en", confidence: 0.5 }), localize: async () => ({ language: "en" }) },
  );
  loc.preload("de", { "filler.0": "Einen Moment." });
  loc.observeTurn("caller", "Yep. Yep."); // kein sttLanguage
  await settle();
  assert.equal(loc.getLanguage(), "en", "wie bisher: der Text allein entscheidet");
});

test("Re-Detection: ein Widerspruch bricht die Abweichungsserie, statt sie zu zählen", async () => {
  const { loc, langs } = makeLocalizer(
    {},
    { scoreLanguage: () => ({ lang: "en", confidence: 0.5 }), localize: async () => ({ language: "de" }) },
  );
  // Sprache steht bestätigt auf de.
  loc.observeTurn("caller", "Guten Tag ich hätte da eine Frage", "de");
  await settle();
  assert.equal(loc.getLanguage(), "de");

  // Drei „englische" Turns, denen die Erkennung durchweg widerspricht.
  for (const t of ["Yep. Yep.", "Yeah. I", "Nine nine is my discounts."]) {
    loc.observeTurn("caller", t, "de");
  }
  await settle();
  assert.equal(loc.getLanguage(), "de", "die Hysterese kommt nie ins Zählen");
  assert.deepEqual(langs, ["de"]);
});

// ── Gesprächssprache bei jedem Anruf (0.18.3) ────────────────────────────────
// Die Schätzung läuft mit dem echten Stopwort-Scorer — sie soll gerade dort Daten liefern,
// wo der Localizer ruht.

test("estimateLanguage: auch bei ruhendem Localizer, und nur der Anrufertext zählt", () => {
  const { loc, localizeCalls, langs } = makeLocalizer(
    { language: "de" }, // einsprachig → Localizer ruht
    { scoreLanguage: (text) => scoreLanguage(text) },
  );
  loc.observeTurn("agent", "Hello there, how can I help you with that today?");
  loc.observeTurn("caller", "Ich hätte gern einen Termin für die nächste Woche.");
  loc.observeTurn("caller", "Und bitte nicht am Montag, das ist schlecht für mich.");

  assert.equal(loc.estimateLanguage(), "de", "Agententext darf die Schätzung nicht kippen");
  assert.equal(localizeCalls.length, 0, "ruhend heißt: kein LLM");
  assert.deepEqual(langs, [], "geschrieben wird erst am Gesprächsende (callHandler)");
});

test("estimateLanguage: zu wenig Text ergibt keine Schätzung", () => {
  const { loc } = makeLocalizer({ language: "de" }, { scoreLanguage: (text) => scoreLanguage(text) });
  loc.observeTurn("caller", "Ja.");
  assert.equal(loc.estimateLanguage(), undefined);
});

// ── Andere Schriften (0.21.11) ───────────────────────────────────────────────
// Der Scorer kennt nur lateinisch geschriebene Sprachen. Wer erst auf Deutsch fragt und dann ins
// Russische wechselt, blieb deshalb als „de“ am Gespräch stehen.

test("Re-Detection: ein Wechsel in eine andere Schrift wird bemerkt", async () => {
  const { loc, localizeCalls, langs } = makeLocalizer(
    {},
    {
      scoreLanguage: (text) => scoreLanguage(text),
      localize: async (sample) => ({ language: /[а-я]/i.test(sample) ? "ru" : "de" }),
    },
  );
  loc.observeTurn("caller", "Guten Tag, sprechen Sie auch Russisch?");
  await settle();
  assert.deepEqual(langs, ["de"]);
  loc.observeTurn("caller", "Я хотел бы записаться на приём.");
  loc.observeTurn("caller", "Можно в пятницу утром?");
  await settle();
  assert.deepEqual(langs, ["de", "ru"], "zwei Turns in Folge, dann urteilt das Modell neu");
  assert.equal(loc.getLanguage(), "ru");
  assert.ok(localizeCalls.length <= 2);
});

// ── Anrufer und Antwort stimmen überein (0.21.11) ───────────────────────────
// Ausschnitte aus Testanrufen vom 28.12.2026, geschrieben wie von der Spracherkennung geliefert.

const PT_ASKED = "A qué horas estão abertos na sextafeira e quanto custa uma consulta?";
const PT_ANSWERED = "À sexta-feira estamos abertos das 8:30 às 14:30. Uma consulta custa 49,90 euros.";

test("Übereinstimmung: sie gilt gegen das Urteil des One-Shots, in beiden Reihenfolgen", async () => {
  for (const answerFirst of [true, false]) {
    const result = deferred<LocalizeResult>();
    const translated: string[] = [];
    const { loc, langs } = makeLocalizer(
      {},
      {
        localize: () => result.promise,
        translate: async (_c, _from, to) => {
          translated.push(to);
          return { transferFailed: "Não consegui falar com ninguém." };
        },
      },
    );
    loc.observeTurn("agent", "Praxis Beispiel, guten Tag.");
    loc.observeTurn("caller", PT_ASKED);
    if (answerFirst) loc.observeTurn("agent", PT_ANSWERED);
    result.resolve({ language: "es", phrases: { transferFailed: "No pude localizar a nadie." } });
    await settle();
    if (!answerFirst) loc.observeTurn("agent", PT_ANSWERED);
    await settle();
    assert.equal(loc.getLanguage(), "pt");
    assert.equal(langs.at(-1), "pt", "steht so am Gespräch");
    assert.deepEqual(translated, ["pt"]);
    assert.equal(loc.resolve("transferFailed"), "Não consegui falar com ninguém.");
    assert.equal(loc.getLanguageState().confirmed, true);
  }
});

test("Übereinstimmung: wer erst auf Deutsch fragt und dann wechselt, wird sofort umgestellt", async () => {
  const translated: string[] = [];
  const { loc, langs } = makeLocalizer(
    {},
    {
      localize: async () => ({ language: "de" }),
      translate: async (_c, from, to) => {
        translated.push(`${from}>${to}`);
        return {};
      },
    },
  );
  loc.observeTurn("caller", "Guten Tag, können wir auch Englisch sprechen?");
  await settle();
  loc.observeTurn("agent", "Ja, wir können gerne auf Englisch weitersprechen.");
  assert.equal(loc.getLanguage(), "de", "beide sprechen noch deutsch");
  loc.observeTurn("caller", "Und how much does a check-up cost?");
  loc.observeTurn("agent", "A check-up costs 49.90 euros. Would you like to book an appointment?");
  assert.equal(loc.getLanguage(), "en", "nach einem Wechsel hin und zurück, ohne neues Modellurteil");
  await settle();
  assert.deepEqual(langs, ["de", "en"]);
  assert.deepEqual(translated, ["de>en"]);
});

test("Übereinstimmung: ein Zeuge allein genügt nicht", async () => {
  const { loc } = makeLocalizer({}, { localize: async () => ({ language: "de" }) });
  loc.observeTurn("caller", "Hallo, ich möchte heute ein bisschen Englisch üben.");
  await settle();
  // Sprachlehrer: Der Assistent spricht Englisch, der Anrufer weiter Deutsch.
  loc.observeTurn("agent", "Great! Let's start. What did you do on Friday?");
  loc.observeTurn("caller", "Das habe ich nicht ganz verstanden, was heißt das?");
  loc.observeTurn("agent", "It means: What did you do on Friday?");
  assert.equal(loc.getLanguage(), "de");
  // Hörfehler: zwei englische Wörter aus einer deutschen Äußerung, das Modell fällt darauf herein.
  loc.observeTurn("caller", "You all good customer?");
  loc.observeTurn("agent", "I'm sorry, I did not get that. How can I help you?");
  assert.equal(loc.getLanguage(), "de");
});

// Fest deutscher Agent, die Erkennung hört mit deutschem Hinweis: Vom Englischen bleibt ein
// Gemisch, in dem deutsche Wörter überwiegen. Die Antwort des Assistenten klärt es.
test("estimateLanguage: ein verhörter Satz zählt zusammen mit der Antwort darauf", () => {
  const { loc, langs } = makeLocalizer({ language: "de" }, { scoreLanguage: (t) => scoreLanguage(t) });
  loc.observeTurn("agent", "Praxis Beispiel, guten Tag.");
  loc.observeTurn("caller", "Und");
  loc.observeTurn("agent", "Entschuldigung, ich habe Sie nicht ganz verstanden, wie kann ich Ihnen helfen?");
  loc.observeTurn("caller", "Danke. Und wenn are you open on Monday?");
  assert.equal(loc.estimateLanguage(), "de", "allein sieht der Satz deutsch aus");
  loc.observeTurn("agent", "We're open on Monday from 8:30 to 17:00.");
  assert.equal(loc.estimateLanguage(), "en");
  assert.equal(loc.getLanguage(), undefined, "ruhend bleibt ruhend");
  assert.deepEqual(langs, []);
});

test("estimateLanguage: auch Sprachen, die der Scorer nicht kennt", () => {
  for (const [text, lang] of [
    ["Добрый день, во сколько вы открыты в пятницу?", "ru"],
    ["Bună ziua, la ce oră sunteți deschiși vineri?", "ro"],
  ] as const) {
    const { loc } = makeLocalizer({ language: "de" }, { scoreLanguage: (t) => scoreLanguage(t) });
    loc.observeTurn("caller", text);
    assert.equal(loc.estimateLanguage(), lang);
  }
});
