import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { hasEndCue, looksLikeVoicemail, pcmRms } from "../src/outbound/voicemail.js";

/** Mailbox erkennen (0.21.2): nur an eindeutigen Wendungen — im Zweifel ein Mensch. */

test("Mailbox-Ansagen werden erkannt: Netz, Anbieter, eigene Ansagen, Englisch", () => {
  for (const text of [
    "Hallo, Sie sind verbunden mit der Mailbox von 0171 1234567. Bitte hinterlassen Sie eine Nachricht nach dem Signalton.",
    "Der gewünschte Gesprächspartner ist zurzeit nicht erreichbar.",
    "Der Mobilfunkteilnehmer ist zurzeit nicht erreichbar.",
    "Ich bin gerade nicht erreichbar, hinterlassen Sie mir bitte eine Nachricht.",
    "Hallo, hier ist Jonas. Ich bin gerade nicht am Platz. Sprechen Sie nach dem Piep.",
    "Wenn Sie möchten, können Sie eine Nachricht hinterlassen.",
    "Sie können mir gerne eine Nachricht hinterlassen, ich rufe zurück.",
    "Willkommen bei der Combox von Swisscom.",
    "Bitte sprechen Sie jetzt.",
    "Hi, this is John. Please leave a message after the tone.",
    "The person you are calling is not available.",
    // So schreibt eine auf Deutsch eingestellte Spracherkennung denselben Satz (gemessen).
    "Die Person you are calling is not available.",
  ]) {
    assert.equal(looksLikeVoicemail(text), true, text);
  }
});

test("Menschen und Assistenten, die ein Gespräch führen, bleiben Menschen", () => {
  for (const text of [
    "",
    "Müller?",
    "Hallo?",
    "Ja, hallo, hier ist Schmidt.",
    "Praxis Dr. Muster, Sie sprechen mit Frau Lange, was kann ich für Sie tun?",
    // „nicht erreichbar“ allein: So meldet sich auch ein Assistent, der danach ein Gespräch führt.
    "Hallo, hier ist die KI-Assistentin von Jonas. Jonas ist gerade nicht erreichbar. Wie kann ich helfen?",
    "Die Person, die Sie erreichen möchten, ist gerade nicht erreichbar. Wie kann ich helfen?",
    // Ein Angebot ist eine Frage an den Anrufer, keine Ansage.
    "Herr Meier ist nicht da. Möchten Sie eine Nachricht hinterlassen?",
    "Would you like to leave a message?",
    "Ich bin mit dem Auto unterwegs, worum geht es?",
    "Hello, who is this?",
  ]) {
    assert.equal(looksLikeVoicemail(text), false, text);
  }
});

test("Ende der Ansage: Aufforderung am Schluss verkürzt das Warten, Umlaute und Beugung zählen", () => {
  assert.equal(hasEndCue("Bitte hinterlassen Sie eine Nachricht nach dem Signalton."), true);
  assert.equal(hasEndCue("Please leave a message after the beep"), true);
  assert.equal(hasEndCue("Sie sind verbunden mit der Mailbox von Jonas."), false);
  assert.equal(looksLikeVoicemail("Sie sind beim Anrufbeantworter der Familie Müller."), true);
  assert.equal(looksLikeVoicemail("Bitte nach dem kurzen Ton sprechen."), true);
});

test("Pegel: Stille, Rauschen und ein Ton", () => {
  assert.equal(pcmRms(Buffer.alloc(0)), 0);
  assert.equal(pcmRms(Buffer.alloc(320)), 0);
  const tone = Buffer.alloc(320);
  for (let i = 0; i < 160; i++) tone.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 1000 * i) / 8000)), i * 2);
  const rms = pcmRms(tone);
  assert.ok(rms > 5000 && rms < 6000, String(rms));
  const noise = Buffer.alloc(320);
  for (let i = 0; i < 160; i++) noise.writeInt16LE(i % 2 ? 60 : -60, i * 2);
  assert.equal(pcmRms(noise), 60);
});
