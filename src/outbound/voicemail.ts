/**
 * Mailbox erkennen (0.21.2): an dem, was die Gegenseite vor der Begrüßung sagt.
 *
 * Ein Auftrag mit `voicemail` lässt den Agenten erst zuhören. Sagt die Gegenseite etwas, das
 * nur eine Ansage sagt („… nach dem Signalton“, „Mailbox“, „hinterlassen Sie eine Nachricht“),
 * wartet er das Ende der Ansage ab, spricht statt der Begrüßung die Nachricht und legt auf.
 *
 * Bewusst nur eindeutige Wendungen — im Zweifel ist es ein Mensch. Die beiden Fehler wiegen
 * verschieden: Eine Mailbox, die für einen Menschen gehalten wird, bekommt die Begrüßung aufs
 * Band, wie ohne `voicemail`. Ein Mensch, der für eine Mailbox gehalten wird, hört eine Nachricht
 * und ein Auflegen. Deshalb zählt „nicht erreichbar“ allein nicht, so meldet sich auch ein
 * Assistent, der danach ein Gespräch führt. Und das Angebot „Möchten Sie eine Nachricht
 * hinterlassen?“ ist eine Frage an den Anrufer, keine Ansage.
 */

/** Was ein Auftrag bei einer Mailbox tun lässt. `message: null` = auflegen ohne Nachricht. */
export interface VoicemailPlan {
  message: string | null;
}

/** Längste Nachricht. Eine Mailbox nimmt meist zwei bis drei Minuten auf, gesprochen wird kürzer. */
export const MAX_VOICEMAIL_MESSAGE_LENGTH = 1_000;

/**
 * Kleinbuchstaben, Satzzeichen zu Leerzeichen, vorn und hinten ein Leerzeichen. Die Muster
 * suchen mit Leerzeichen statt `\b`: Die Wortgrenze in JavaScript kennt keine Umlaute, „für“
 * hätte nach dem „f“ schon eine.
 */
function normalize(text: string): string {
  return ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

/** Nur eine Mailbox nennt sich so. Mit Beugung („des Anrufbeantworters“). */
const MAILBOX_WORD =
  / (mailbox|mobilbox|sprachbox|sprachspeicher|anrufbeantworter|combox|voicemail|voicebox|answering machine|voice mail)\p{L}* /u;

/** „… nach dem Signalton“, auch mit Beiwort („nach dem kurzen Ton“). */
const TONE_CUE =
  / (nach|beim) dem (\p{L}+ )?(signal ?ton|piep ?ton|pieps?|ton|tonsignal|signal|beep) | (after|at) the (\p{L}+ )?(tone|beep|signal) /u;

/** Aufforderung, eine Nachricht zu hinterlassen — als Ansage. */
const LEAVE_MESSAGE =
  / hinterlass\p{L}*( \p{L}+){0,5} (nachricht|botschaft|mitteilung)\p{L}* | (nachricht|botschaft|mitteilung)\p{L}*( \p{L}+){0,3} hinterlass\p{L}* | leave( \p{L}+){0,4} (message|name and number) | record your message /u;

/** Dieselbe Aufforderung als Angebot einer Person: Dann ist es ein Gespräch, keine Ansage. */
const OFFER =
  / (möchten|möchtest|wollen|willst|wollten) (sie|du|ihr)( \p{L}+){0,4} (nachricht|botschaft)\p{L}* | (would|do) you (like|want) to leave /u;

/** „Sprechen Sie jetzt“, „Sprechen Sie nach dem …“ */
const SPEAK_NOW = / sprechen sie (bitte )?(jetzt|nach|ihre nachricht)/u;

/**
 * Ansage des Netzes vor der Mailbox: „Der Teilnehmer ist zurzeit nicht erreichbar.“ In der
 * englischen steht auch „die“: So schreibt die Spracherkennung „The person you are calling“,
 * wenn sie auf Deutsch eingestellt ist (gemessen am 28.12.2026).
 */
const NETWORK =
  / (der|die) (\p{L}*teilnehmer|gesprächspartner|angerufene|gewünschte)\p{L}*( \p{L}+){0,5} (nicht erreichbar|nicht zu erreichen) | (the|die) (person|party|subscriber|number|customer) you (are calling|have called|have dialed|have dialled|called|dialed|dialled) /u;

/** Klingt das, was die Gegenseite bisher gesagt hat, eindeutig nach einer Mailbox? */
export function looksLikeVoicemail(text: string): boolean {
  const t = normalize(text);
  if (t.trim() === "") return false;
  if (MAILBOX_WORD.test(t) || TONE_CUE.test(t) || SPEAK_NOW.test(t) || NETWORK.test(t)) return true;
  return LEAVE_MESSAGE.test(t) && !OFFER.test(t);
}

/**
 * Endet die Ansage mit der Aufforderung (Ton, Nachricht, „jetzt“)? Dann folgt höchstens noch
 * der Ton, und der Agent darf nach kürzerer Stille sprechen. Ohne sie kann die Ansage nach
 * einer Pause weitergehen.
 */
export function hasEndCue(text: string): boolean {
  const tail = normalize(text).slice(-120);
  return TONE_CUE.test(tail) || SPEAK_NOW.test(tail) || / (nachricht|botschaft|mitteilung|message)\p{L}* /u.test(tail);
}

/**
 * Pegel eines Stücks PCM (16 bit, little endian): Effektivwert. Damit erkennt die Sitzung den
 * Ton der Mailbox, den die Spracherkennung nicht meldet.
 */
export function pcmRms(chunk: Buffer): number {
  const samples = Math.floor(chunk.length / 2);
  if (samples === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples; i++) {
    const s = chunk.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / samples);
}
