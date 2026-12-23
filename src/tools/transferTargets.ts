/**
 * Erlaubte Weiterleitungsziele (0.19.7): EINE Stelle für Prüfung, Vergleich und die
 * Werkzeug-Definition von `transfer_call`. Schema, Overlay, Modell und Handler sehen damit
 * dieselbe Liste.
 *
 * Grundsatz: Im Zweifel öffnet nichts. Fehlt die Liste, bleibt alles wie vor 0.19.7. Ist sie
 * gesetzt, wählt `transfer_call` nur Ziele daraus, eine leere Liste heißt keine Weiterleitung.
 * Einzelne ungültige Einträge entfallen, die gültigen bleiben. Ein Fehler in der Konfiguration
 * darf nie genau die Tür öffnen, die die Liste schließen soll.
 */
import type { ResolvedTransferTarget } from "../types.js";
import { isPhoneLike, normalizePhone, toSipgateCli } from "../util/phone.js";

export const MAX_TRANSFER_TARGETS = 20;
export const MAX_TRANSFER_LABEL = 80;

/** Steuerzeichen und mehrfachen Leerraum entfernen — die Bezeichnung landet im Prompt. */
function cleanLabel(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

/** Prüft EINEN Eintrag. Liefert ihn bereinigt oder `undefined`, wenn er ungültig ist. */
export function parseTransferTarget(value: unknown): ResolvedTransferTarget | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { number, label } = value as { number?: unknown; label?: unknown };
  if (!isPhoneLike(number)) return undefined;
  if (label !== undefined && label !== null && typeof label !== "string") return undefined;
  const cleaned = typeof label === "string" ? cleanLabel(label) : "";
  if (cleaned.length > MAX_TRANSFER_LABEL) return undefined;
  return { number: (number as string).trim(), ...(cleaned ? { label: cleaned } : {}) };
}

/**
 * Liste prüfen: Ungültige Einträge und alles über MAX_TRANSFER_TARGETS entfallen, die gültigen
 * bleiben in ihrer Reihenfolge. `dropped` nennt die Indizes der verworfenen Einträge.
 */
export function sanitizeTransferTargets(list: unknown[]): {
  targets: ResolvedTransferTarget[];
  dropped: number[];
} {
  const targets: ResolvedTransferTarget[] = [];
  const dropped: number[] = [];
  list.forEach((item, i) => {
    const target = targets.length < MAX_TRANSFER_TARGETS ? parseTransferTarget(item) : undefined;
    if (target) targets.push(target);
    else dropped.push(i);
  });
  return { targets, dropped };
}

/**
 * Gespeicherter Feldwert → aufgelöste Liste. `undefined` und `null` heißen „keine Liste“
 * (die Oberfläche hebt die Beschränkung mit `null` auf). Ein Array wird geprüft, jeder andere
 * Wert zählt als leere Liste. Für das Overlay gilt strenger auch `null` als ungültig, das
 * regelt applyOverlay() vorher.
 */
export function resolveTransferTargets(value: unknown): ResolvedTransferTarget[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return [];
  return sanitizeTransferTargets(value).targets;
}

/**
 * Vergleichsschlüssel einer Nummer: Ziffern in internationaler Form ohne `+`. Eine führende
 * `0` gilt wie beim Absender als deutsche Vorwahl, `0171 …`, `+49 171 …` und `0049 171 …`
 * sind also dasselbe Ziel. Interne Durchwahlen bleiben ihre Ziffern.
 */
export function transferNumberKey(input: string): string {
  return toSipgateCli(input);
}

function labelKey(value: string): string {
  return cleanLabel(value.normalize("NFC")).toLowerCase();
}

/**
 * Das Ziel zu dem, was das Modell nennt. Zuerst wird nach Bezeichnung gesucht, Groß- und
 * Kleinschreibung und Leerraum zählen nicht. Danach nach Nummer, unabhängig von der
 * Schreibweise. Nach Nummer nur, wenn die Angabe selbst wie eine Nummer aussieht: Aus
 * „Vertrieb 101“ wird keine Durchwahl herausgelesen.
 */
export function matchTransferTarget(
  targets: ResolvedTransferTarget[],
  requested: string,
): ResolvedTransferTarget | undefined {
  const wanted = labelKey(requested);
  if (!wanted) return undefined;
  const byLabel = targets.find((t) => t.label !== undefined && labelKey(t.label) === wanted);
  if (byLabel) return byLabel;
  if (!isPhoneLike(requested)) return undefined;
  const key = transferNumberKey(requested);
  return key ? targets.find((t) => transferNumberKey(t.number) === key) : undefined;
}

/** Wählbare Form eines Listeneintrags: ohne Trennzeichen, damit `PJSIP/1 01` nie entsteht. */
export function transferDialString(target: ResolvedTransferTarget): string {
  return normalizePhone(target.number);
}

/** Name, unter dem das Modell ein Ziel sieht: die Bezeichnung, sonst die Nummer. */
export function transferTargetName(target: ResolvedTransferTarget): string {
  return target.label ?? target.number;
}

/**
 * Werte für das `enum` von `target`: alle Bezeichnungen und alle Nummern, ohne Dubletten.
 * Die Nummern stehen mit drin, damit ältere Prompts mit Nummer weiter ins Schema passen.
 */
export function transferTargetEnum(targets: ResolvedTransferTarget[]): string[] {
  const labels = targets.flatMap((t) => (t.label ? [t.label] : []));
  return [...new Set([...labels, ...targets.map((t) => t.number)])];
}
