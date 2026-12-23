/**
 * Zielnummern und Absender ausgehender Anrufe (0.20.0).
 *
 * Reine Funktionen: Die API prüft damit den Auftrag, die Engine prüft vor dem Wählen noch
 * einmal. Eine Nummer, die hier durchfällt, wird nie gewählt — gleich, auf welchem Weg der
 * Auftrag in die Datenbank kam.
 *
 * Vier Schranken, in dieser Reihenfolge:
 *  1. **Format:** nur E.164 mit `+` und 8 bis 15 Ziffern. Damit fallen Kurzwahlen und
 *     Notrufnummern heraus — die Erkennung „extern“ der Weiterleitung taugt dafür nicht, sie
 *     hielte `112` für eine interne Durchwahl.
 *  2. **Freigabe:** Die Nummer beginnt mit einer Vorwahl aus `OUTBOUND_ALLOWED_PREFIXES`.
 *     Leer heißt: nichts ist erlaubt.
 *  3. **Feste Sperren** je Land, unabhängig von der Freigabe. Für Deutschland eine Liste des
 *     Erlaubten (sie hält länger als eine der Ausnahmen), für Österreich und die Schweiz die
 *     Mehrwertbereiche. Andere Länder haben keine eingebaute Sperre; wer sie freigibt, trägt
 *     die Verantwortung für die Ziele.
 *  4. **Eigene Nummern:** keine Nummer der Appliance selbst — sonst telefonieren zwei Agenten
 *     miteinander, bis `maxDurationSec` greift.
 */
import { looksExternal, toSipgateCli } from "../util/phone.js";

/** E.164: `+`, Ländervorwahl ohne führende Null, insgesamt 8 bis 15 Ziffern. */
const E164 = /^\+[1-9]\d{7,14}$/;

export type NumberRejection = "format" | "prefix_not_allowed" | "blocked_range" | "own_number";

export type NumberCheck = { ok: true; number: string } | { ok: false; reason: NumberRejection };

/**
 * Deutschland (+49): erlaubt sind Nummern, die mit 2 bis 9 weitergehen, außer 700 und 900,
 * dazu die Mobilfunkbereiche 15, 16 und 17. Die Bereiche 10 bis 13, 18 und 19 (Call-by-Call,
 * Auskunft, Mehrwert, Dienste) fallen damit von selbst heraus, auch künftige Dienste darin.
 */
function germanyAllows(national: string): boolean {
  if (/^1[567]/.test(national)) return true;
  if (!/^[2-9]/.test(national)) return false;
  return !/^(700|900)/.test(national);
}

/** Mehrwertbereiche je Ländervorwahl (ohne `+`), gesperrt unabhängig von der Freigabe. */
const BLOCKED_RANGES: Record<string, readonly string[]> = {
  "43": ["900", "901", "930", "931", "939"],
  "41": ["900", "901", "906"],
};

/** Fällt die Nummer in einen fest gesperrten Bereich? `digits` ohne `+`. */
export function isBlockedRange(digits: string): boolean {
  if (digits.startsWith("49")) return !germanyAllows(digits.slice(2));
  for (const [country, ranges] of Object.entries(BLOCKED_RANGES)) {
    if (!digits.startsWith(country)) continue;
    const national = digits.slice(country.length);
    return ranges.some((r) => national.startsWith(r));
  }
  return false;
}

/** Gleiche Nummer, auch in nationaler Schreibweise (`030…` = `+4930…`). */
function sameNumber(a: string, b: string): boolean {
  const na = toSipgateCli(a);
  return na.length > 0 && na === toSipgateCli(b);
}

export interface TargetRules {
  /** Erlaubte Vorwahlen mit `+`, z. B. `["+49", "+43"]`. Leer = nichts erlaubt. */
  allowedPrefixes: readonly string[];
  /** Alle Nummern der Appliance: Nummern aller Agenten und `OUTBOUND_CALLER_ID`. */
  ownNumbers: readonly string[];
}

/** Prüft die Zielnummer eines Auftrags. Liefert sie unverändert zurück, wenn sie wählbar ist. */
export function checkTargetNumber(to: unknown, rules: TargetRules): NumberCheck {
  if (typeof to !== "string" || !E164.test(to)) return { ok: false, reason: "format" };
  if (!rules.allowedPrefixes.some((p) => p.length > 1 && to.startsWith(p))) {
    return { ok: false, reason: "prefix_not_allowed" };
  }
  if (isBlockedRange(to.slice(1))) return { ok: false, reason: "blocked_range" };
  if (rules.ownNumbers.some((own) => sameNumber(own, to))) return { ok: false, reason: "own_number" };
  return { ok: true, number: to };
}

/**
 * Nummern, die ein Agent als Absender zeigen darf: seine eigenen externen Nummern und
 * `OUTBOUND_CALLER_ID`, jeweils als E.164 mit `+`. Interne Durchwahlen zählen nicht.
 */
export function callerIdCandidates(
  agentNumbers: readonly string[],
  outboundCallerId: string,
): string[] {
  const out: string[] = [];
  for (const raw of [...agentNumbers, outboundCallerId]) {
    if (!raw || !looksExternal(raw)) continue;
    const e164 = `+${toSipgateCli(raw)}`;
    if (!out.includes(e164)) out.push(e164);
  }
  return out;
}

export type CallerIdCheck =
  | { ok: true; callerId: string }
  | { ok: false; reason: "not_allowed" | "unavailable" };

/**
 * Absender des Auftrags: ein angegebener `callerId` muss zu den erlaubten Nummern gehören,
 * ohne Angabe gilt die erste davon — wie bei der Weiterleitung die eigene Nummer des Agenten,
 * sonst `OUTBOUND_CALLER_ID`. Gibt es keine, wird nicht gewählt.
 */
export function chooseCallerId(requested: unknown, candidates: readonly string[]): CallerIdCheck {
  if (!candidates.length) return { ok: false, reason: "unavailable" };
  if (requested === undefined || requested === null || requested === "") {
    return { ok: true, callerId: candidates[0]! };
  }
  if (typeof requested !== "string") return { ok: false, reason: "not_allowed" };
  const hit = candidates.find((c) => sameNumber(c, requested));
  return hit ? { ok: true, callerId: hit } : { ok: false, reason: "not_allowed" };
}
