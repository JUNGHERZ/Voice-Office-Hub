/**
 * Tool `transfer_call` — Weiterleitung mit Auto-Rückkehr (Vorstufe Warm Transfer).
 * Die eigentliche ARI-Mechanik (Dial, Timeout, Rückkehr zur Agent-Bridge) liefert der
 * callHandler via ctx.requestTransfer. Schlägt die Weiterleitung fehl, kehrt der Agent
 * mit erhaltenem Kontext zurück und das Ergebnis meldet connected:false.
 *
 * Erlaubte Ziele (0.19.7): Hat der Agent `transferTargets`, wählt das Werkzeug nur Ziele
 * daraus. Das Modell sieht die Bezeichnungen in der Beschreibung und im `enum`, gewählt wird
 * die Nummer aus der Liste, nie die Zeichenkette des Modells. Alles andere liefert
 * connected:false mit Grund, und das Gespräch geht weiter. Ohne Liste bleibt alles wie zuvor.
 *
 * Anlass je Ziel (0.21.12): Trägt ein Ziel `when`, bestimmen diese Anlässe, wann verbunden wird,
 * nicht mehr die festen Auslöser. Das steuert nur das Modell, eine Schranke bleibt die Liste.
 */
import { config } from "../../config.js";
import type { ResolvedTransferTarget } from "../../types.js";
import { logger } from "../../util/logger.js";
import type { Tool, ToolDefinitionParts } from "../registry.js";
import {
  matchTransferTarget,
  transferDialString,
  transferTargetEnum,
  transferTargetName,
} from "../transferTargets.js";

const log = logger.child({ mod: "transfer_call" });

// Die Beschreibung sagt bewusst WANN, nicht nur WAS: eine rein beschreibende
// Fassung ("verbindet den Anrufer…") überlässt dem Modell die Auslösung, und das
// führt zu Weiterleitungen mitten in einer laufenden Hilfestellung (live beobachtet
// 2026-08-20: der Agent schlug bei einem Malware-Verdacht einen Spezialisten vor
// und leitete im selben Zug weiter, ohne die Antwort des Anrufers abzuwarten).
const WHAT = "Verbindet den Anrufer mit einem Menschen/einer Durchwahl. ";
const NOT_WHILE_HELPING =
  "NICHT AUFRUFEN, solange du den Anrufer noch durch Schritte führst oder das Problem " +
  "gerade eingrenzt — ein schwieriger Befund ist für sich noch kein Grund weiterzuleiten. ";
const WHEN =
  WHAT +
  "AUFRUFEN, wenn der Anrufer selbst nach einem Menschen verlangt, verärgert ist, oder " +
  "du bei seinem Anliegen nachweislich nicht weiterhelfen kannst. " +
  NOT_WHILE_HELPING +
  "Schlägst DU die Weiterleitung vor, ist das ein Vorschlag: sprich ihn aus und warte die " +
  "Antwort des Anrufers ab, bevor du dieses Tool aufrufst. Hat der Anrufer selbst darum " +
  "gebeten, verbinde direkt. ";
const RETURNS = "Nimmt niemand an, kehrt das Gespräch automatisch zum Assistenten zurück.";

const FREE_TARGET =
  "Gib in 'target' die Ziel-Durchwahl an (nur eine im System bekannte Durchwahl verwenden, " +
  "keine erfundene Nummer). ";

const FREE_PARAMETERS = {
  type: "object",
  properties: {
    target: {
      type: "string",
      description:
        "Ziel-Durchwahl/Nummer. Nur bekannte Durchwahlen verwenden (siehe Anweisungen im Prompt). " +
        "Wenn leer, wird die konfigurierte Standard-Durchwahl genutzt.",
    },
  },
  required: [],
};

/** Namen der Ziele, wie das Modell sie sieht — ohne Dubletten, in Listenreihenfolge. */
function targetNames(targets: ResolvedTransferTarget[]): string {
  return [...new Set(targets.map(transferTargetName))].join(", ");
}

/**
 * Regeln, WANN verbunden wird, wenn mindestens ein Ziel einen Anlass hat (0.21.12); sonst
 * `undefined`, dann gilt WHEN. Die Anlässe ersetzen alle festen Auslöser. Auch die beiden Sätze
 * zu Vorschlag und Bitte des Anrufers entfallen: Mit „Hat der Anrufer selbst darum gebeten,
 * verbinde direkt“ verbanden GPT-6.1 Terra und Haiku 4.5 jeden, der auf einem Menschen bestand,
 * auch ohne Anlass. Stattdessen steht da, was in diesem Fall zu tun ist. Ziele ohne Anlass
 * bleiben erlaubt; ohne den Verweis auf die Anweisungen wählte Terra sie nie.
 * Der Wortlaut ist gegen drei Modelle gemessen, Änderungen daran gehören wieder gemessen.
 */
function occasionRules(targets: ResolvedTransferTarget[]): string | undefined {
  const own = targets.filter((t) => t.when);
  if (!own.length) return undefined;
  const occasions = [...new Set(own.map((t) => `${transferTargetName(t)}, wenn ${t.when}`))].join("; ");
  const ownNames = new Set(own.map(transferTargetName));
  const others = targets.filter((t) => !ownNames.has(transferTargetName(t)));
  return (
    WHAT +
    `AUFRUFEN nur, wenn einer dieser Anlässe vorliegt: ${occasions}. ` +
    "Dann sag in einem Satz, dass du verbindest, und verbinde direkt. " +
    `Liegt keiner davon vor, verbinde nicht${others.length ? ` mit ${targetNames(own)}` : ""}, auch nicht, ` +
    "wenn der Anrufer darum bittet oder darauf besteht: Sag ihm dann, dass das gerade nicht geht, " +
    "und hilf selbst weiter. " +
    (others.length ? `Für ${targetNames(others)} gilt, was in deinen Anweisungen steht. ` : "") +
    NOT_WHILE_HELPING
  );
}

/** Rückfallziel ohne Angabe: `PASSTHROUGH_TARGET`, aber nur, wenn es in der Liste steht. */
function listedFallback(targets: ResolvedTransferTarget[]): ResolvedTransferTarget | undefined {
  const fallback = config.transfer.passthroughTarget;
  return fallback ? matchTransferTarget(targets, fallback) : undefined;
}

/** Definition bei gesetzter Liste; `null` bei leerer Liste (dann gibt es nichts zu wählen). */
function listedDefinition(targets: ResolvedTransferTarget[]): ToolDefinitionParts | null {
  if (!targets.length) return null;
  const fallback = listedFallback(targets);
  const withoutTarget = fallback ? ` Ohne Angabe wird mit ${transferTargetName(fallback)} verbunden.` : "";
  return {
    description:
      (occasionRules(targets) ?? WHEN) +
      `Erlaubt sind nur diese Ziele: ${targetNames(targets)}. ` +
      `Gib in 'target' genau eines davon an, andere werden abgelehnt.${withoutTarget} ` +
      RETURNS,
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: transferTargetEnum(targets),
          description: `Bezeichnung des Ziels aus der Liste der erlaubten Ziele.${withoutTarget}`,
        },
      },
      required: [],
    },
  };
}

/** Ziel aus der Liste oder der Grund, warum nicht gewählt wird. */
function pickListed(
  targets: ResolvedTransferTarget[],
  requested: string,
): { target: ResolvedTransferTarget } | { error: string } {
  if (!targets.length) {
    return { error: "Weiterleitung nicht möglich: Für diesen Assistenten ist kein Ziel freigegeben." };
  }
  const target = requested ? matchTransferTarget(targets, requested) : listedFallback(targets);
  if (target) return { target };
  return {
    error: requested
      ? `Nicht verbunden: „${requested}“ ist kein freigegebenes Ziel. Freigegeben: ${targetNames(targets)}.`
      : `Nicht verbunden: Kein Ziel angegeben. Freigegeben: ${targetNames(targets)}.`,
  };
}

/**
 * Das Ziel gibt es nicht (0.21.9). Vorn steht der Grund für das Protokoll. Darf das Modell noch
 * einmal, folgt, was es tun soll: Die Engine hat dann nichts gesagt, es spricht selbst weiter.
 * Der Wortlaut ist gegen die Modellkette gemessen, Änderungen daran gehören wieder gemessen.
 */
function invalidTargetResult(
  what: string,
  retry: boolean | undefined,
  next: string,
): { error: string } | { message: string } {
  const reason = `Ziel gibt es nicht: ${what} Es hat nirgends geklingelt`;
  if (!retry) return { message: `${reason} — zurück beim Assistenten.` };
  return { error: `${reason}. ${next} sag, dass du gerade nicht verbinden kannst, und hilf selbst weiter.` };
}

export const transferCall: Tool = {
  name: "transfer_call",
  description: WHEN + FREE_TARGET + RETURNS,
  parameters: FREE_PARAMETERS,
  definitionFor(agent) {
    return agent.transferTargets
      ? listedDefinition(agent.transferTargets)
      : { description: WHEN + FREE_TARGET + RETURNS, parameters: FREE_PARAMETERS };
  },
  async handler(args, ctx) {
    const requested = String(args.target ?? "").trim();

    if (ctx.transferTargets) {
      const pick = pickListed(ctx.transferTargets, requested);
      if ("error" in pick) {
        // Im Protokoll steht, was das Modell wollte — nur so fällt ein überredetes Modell auf.
        log.warn("transfer_call: Ziel nicht freigegeben — nicht gewählt", {
          requested: requested.slice(0, 60),
          allowed: ctx.transferTargets.length,
        });
        return { connected: false, error: pick.error };
      }
      if (!ctx.requestTransfer) return { connected: false, error: "Transfer in diesem Kontext nicht verfügbar." };
      const shown = { target: pick.target.number, ...(pick.target.label ? { label: pick.target.label } : {}) };
      const { connected, failure, retry } = await ctx.requestTransfer(transferDialString(pick.target));
      if (connected) return { connected: true, ...shown };
      if (failure === "invalid_target") {
        const others = ctx.transferTargets.filter((t) => t !== pick.target);
        const next = others.length
          ? "Nächster Schritt: Ruf jetzt transfer_call mit einem anderen freigegebenen Ziel auf, das zu diesem " +
            `Anliegen passt, ohne etwas zu sagen. Es gibt noch: ${targetNames(others)}. Nur wenn davon keines passt,`
          : "Ein anderes Ziel ist nicht freigegeben. Bitte";
        return { connected: false, ...shown, ...invalidTargetResult(`${transferTargetName(pick.target)}.`, retry, next) };
      }
      return { connected: false, ...shown, message: "Niemand erreichbar — zurück beim Assistenten." };
    }

    const target = requested || config.transfer.passthroughTarget;
    if (!target) return { connected: false, error: "Keine Zielrufnummer konfiguriert." };
    if (!ctx.requestTransfer) return { connected: false, error: "Transfer in diesem Kontext nicht verfügbar." };

    const { connected, failure, retry } = await ctx.requestTransfer(target);
    if (connected) return { connected: true, target };
    if (failure === "invalid_target") {
      const what = requested
        ? `${target}.`
        : `Es war keines angegeben, und die Standard-Durchwahl ${target} ist nicht eingerichtet.`;
      const next =
        `Nächster Schritt: Ruf jetzt transfer_call mit ${requested ? "einer anderen" : "der"} Nummer in 'target' auf, ` +
        "die in deinen Anweisungen für dieses Anliegen steht, ohne etwas zu sagen. Nur wenn dort keine " +
        `${requested ? "andere passende " : ""}steht, erfinde keine und`;
      return { connected: false, target, ...invalidTargetResult(what, retry, next) };
    }
    return { connected: false, target, message: "Niemand erreichbar — zurück beim Assistenten." };
  },
};
