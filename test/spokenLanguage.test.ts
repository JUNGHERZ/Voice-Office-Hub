import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { scriptLanguage } from "../src/llm/languageScorer.js";
import { homeLanguage, SpokenLanguage, textLanguage } from "../src/native/spokenLanguage.js";
import { testAgent } from "./helpers/fakes.js";

// Antworten, wie ein Agent sie gibt, mit Ziffern: Genau dort entscheidet die Sprache, ob
// „halb neun“ oder „eight thirty“ zu hören ist.
const ANSWERS: Array<[string, string]> = [
  ["de", "Ihr Termin ist am 7. Januar um 14:30 Uhr."],
  ["en", "We're open on Friday from 8:30 to 14:30."],
  ["en", "Absolutely. Would 11:00 AM on 9 February work better?"],
  ["fr", "Votre rendez-vous est le 7 janvier à 14h30."],
  ["es", "Su cita es el 7 de enero a las 14:30."],
  ["it", "Il suo appuntamento è il 7 gennaio alle 14:30."],
  ["pt", "A sua consulta é no dia 7 de janeiro às 14:30."],
  ["nl", "Uw afspraak is op 7 januari om 14:30 uur."],
  ["pl", "Wizyta jest 7 stycznia o godzinie 14:30."],
  ["tr", "Randevunuz 7 Ocak saat 14:30'da."],
  ["ro", "Programarea dumneavoastră este pe 7 ianuarie la ora 14:30."],
  ["ru", "Ваш приём назначен на 7 января в 14:30."],
  ["uk", "Ваш прийом призначено на 7 січня о 14:30."],
  ["ar", "موعدك يوم 7 يناير الساعة 14:30."],
  ["el", "Το ραντεβού σας είναι στις 7 Ιανουαρίου στις 14:30."],
  ["ja", "金曜日は8:30から14:30まで営業しています。"],
  ["zh", "我们周五8:30开门。"],
];

test("textLanguage: erkennt die Sprache einer Antwort, auch wenn Deutsch erwartet war", () => {
  for (const [lang, text] of ANSWERS) assert.equal(textLanguage(text, "de"), lang, text);
});

// Der Hauptfall sind deutsche Gespräche. Ein fremder Name darf die Uhrzeit dahinter nicht in
// eine andere Sprache kippen.
test("textLanguage: Namen, Straßen und Adressen machen aus einem deutschen Satz keinen fremden", () => {
  for (const text of [
    "Fit for You liegt in der Oxford Street 18.",
    "The Barber Shop hat von 9 bis 18 Uhr geöffnet.",
    "Ihr Termin bei Dr. Yılmaz ist um 14:30.",
    "La Piazza hat ab 17:00 Uhr geöffnet.",
    "Unser Angebot Buy One Get One gilt bis 31.12.",
    "Schreiben Sie an info@fit-for-you.com, wir antworten bis 17:00.",
    "Der Check-in ist ab 15:00 möglich, die Happy Hour beginnt um 17:00.",
    "Dr. Yılmaz, 14:30.",
    "Frau Şahin, 0211 123456.",
  ]) {
    assert.ok([undefined, "de"].includes(textLanguage(text, "de")), text);
  }
});

// Die häufigsten Auskünfte am Telefon sind kurz. „a“ und „euros“ gibt es auch im Spanischen und
// Französischen; in einem Testanruf blieb es deshalb beim Deutschen („costs neunundvierzig Euro“).
test("textLanguage: kurze Preise und Zeiten genügen", () => {
  for (const [lang, text] of [
    ["en", "A checkup costs 49.90 euros."],
    ["en", "That's 49.90 euros."],
    ["en", "We open at 8:30."],
    ["fr", "C'est 49,90 euros."],
    ["es", "Son 49,90 euros."],
    ["it", "Sono 49,90 euro."],
    ["pt", "Abrimos às 8:30."],
    ["nl", "Dat is 49,90 euro."],
    ["pl", "Badanie kosztuje 49,90 euro."],
    ["tr", "18:00'e kadar."],
    ["ro", "Sunt 49,90 euro."],
  ] as const) {
    assert.equal(textLanguage(text, "de"), lang, text);
  }
  // Und zurück: Großgeschriebene Hauptwörter gibt es nur im Deutschen.
  assert.equal(textLanguage("Das macht 49,90 Euro.", "en"), "de");
  assert.equal(textLanguage("Montag ab 8:30 Uhr.", "en"), "de");
});

test("textLanguage: ein Satz ohne Zeugnis bleibt unentschieden", () => {
  for (const text of ["14:30.", "0211 123456", "Okay.", "", "…"]) assert.equal(textLanguage(text, "de"), undefined, text);
});

test("scriptLanguage: geteilte Schriften folgen der erwarteten Sprache, wenn nichts sie unterscheidet", () => {
  assert.equal(scriptLanguage("Да, конечно.", "bg"), "bg");
  assert.equal(scriptLanguage("Да, конечно."), "ru");
  assert.equal(scriptLanguage("Так, звісно, о 14:30.", "ru"), "uk", "eigene Buchstaben schlagen die Erwartung");
  assert.equal(scriptLanguage("月曜日午前8時半開店です"), "ja", "Kana verrät Japanisch");
  assert.equal(scriptLanguage("Wir liefern an 你好 GmbH."), undefined, "ein Name in fremder Schrift zählt nicht");
});

test("SpokenLanguage: die Gesprächssprache gilt, wo der Satz nichts verrät", () => {
  const s = new SpokenLanguage("de");
  s.startAnswer();
  assert.equal(s.ofAnswer("14:30."), "de");
  s.startAnswer();
  s.expect("en"); // der Localizer hat Englisch erkannt, gesprochen ist von dieser Antwort noch nichts
  assert.equal(s.ofAnswer("14:30."), "en");
});

test("SpokenLanguage: der Text schlägt die Gesprächssprache", () => {
  const s = new SpokenLanguage("de");
  s.expect("en");
  s.startAnswer();
  // Der Anrufer spricht Englisch, das Modell antwortet laut Prompt trotzdem deutsch.
  assert.equal(s.ofAnswer("Wir haben am Freitag von 8:30 bis 14:30 Uhr geöffnet."), "de");
  s.startAnswer();
  assert.equal(s.ofAnswer("14:30."), "de", "und dabei bleibt es bis zum nächsten Zeugnis");
});

test("SpokenLanguage: die Antwort bis hierher zählt mit", () => {
  const s = new SpokenLanguage("de");
  s.startAnswer();
  assert.equal(s.ofAnswer("Sure thing, Mister Brown."), "de", "ein Wort ist noch zu wenig");
  assert.equal(s.ofAnswer("Starting at 8:30."), "en", "je Satz eines, zusammen reicht es");
  assert.equal(s.ofAnswer("14:30."), "en");
});

test("SpokenLanguage: der Localizer greift nicht in eine angefangene Antwort ein", () => {
  const s = new SpokenLanguage("de");
  s.startAnswer();
  s.ofAnswer("Wir haben am Freitag geöffnet.");
  s.expect("en"); // Urteil über den Anrufer, die Antwort läuft aber deutsch
  assert.equal(s.ofAnswer("14:30."), "de");
  s.startAnswer();
  assert.equal(s.ofAnswer("14:30."), "en", "ab der nächsten gilt es");
});

test("SpokenLanguage: eine Ansage sagt nichts über die nächste Antwort", () => {
  const s = new SpokenLanguage("de");
  s.expect("en");
  s.startAnswer();
  assert.equal(s.ofPhrase("Einen Moment bitte, ich schaue nach."), "de", "noch nicht übersetzt, also deutsch vorlesen");
  assert.equal(s.ofAnswer("14:30."), "en");
});

// Der Localizer kennt mehr Sprachen als die Wortlisten. Ähnlich klingende dürfen sie nicht
// verdrängen; zurück in die Sprache des Agenten geht es trotzdem.
test("SpokenLanguage: eine Sprache ohne Wortliste hält sich gegen ihre Verwandten", () => {
  const s = new SpokenLanguage("de");
  s.expect("cs");
  s.startAnswer();
  assert.equal(s.ofAnswer("Máme otevřeno od 8:30 do 14:30, a to je v pátek."), "cs");
  s.startAnswer();
  assert.equal(s.ofAnswer("Wir haben am Freitag von 8:30 bis 14:30 Uhr geöffnet."), "de");
});

test("homeLanguage: ausdrücklich gesetzt, sonst Gesprächssprache, sonst Sprache der Agenten-Texte", () => {
  const speak = { provider: "kugelaudio", model: "kugel-3.5", voice: "2835" } as never;
  assert.equal(homeLanguage(testAgent({ language: "de-DE", speak })), "de");
  assert.equal(homeLanguage(testAgent({ language: "multi", contentLanguage: "en", speak })), "en");
  assert.equal(
    homeLanguage(testAgent({ language: "de", speak: { provider: "kugelaudio", language: "en-US" } as never })),
    "en",
  );
});
