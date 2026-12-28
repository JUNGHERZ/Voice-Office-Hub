/**
 * Wartezeit auf das erste Wort der Gegenseite (0.21.7), für Aufträge mit `firstSpeaker: "callee"`
 * oder `voicemail`. Schweigt die Gegenseite so lange, begrüßt der Agent.
 *
 * Die Frist zieht in zwei Richtungen: Kurz klingt die Leitung nicht tot, wenn jemand abhebt und
 * nichts sagt. Lang fängt eine Mailbox-Ansage auf, die spät beginnt, denn mit dem Ablauf gilt die
 * Gegenseite als Mensch. Deshalb steht sie am Auftrag, und ohne Angabe bleibt es bei 3 Sekunden.
 *
 * Eigenes Blatt ohne Importe: Die Prüfung in der API und die native Kaskade brauchen dieselben
 * Zahlen, sollen einander aber nicht laden.
 */
export const DEFAULT_FIRST_SPEAKER_WAIT_MS = 3000;
/** Darunter fiele die Begrüßung in fast jede Meldung: Kaum jemand spricht in der ersten Sekunde. */
export const MIN_FIRST_SPEAKER_WAIT_MS = 1000;
/** Darüber legen die meisten auf, ehe sie etwas hören. */
export const MAX_FIRST_SPEAKER_WAIT_MS = 5000;
