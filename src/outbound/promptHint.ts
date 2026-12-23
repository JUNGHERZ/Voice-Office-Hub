/**
 * Lagehinweis für ausgehende Gespräche (0.20.1, erweitert in 0.20.2).
 *
 * Der System-Prompt eines Agenten ist meist für eingehende Anrufe geschrieben. Ruft derselbe
 * Agent selbst an, weiß das Modell sonst nicht, wer wen angerufen hat: Im Test auf Dev
 * antwortete es auf ein „Guten Tag, hier ist …“ der Gegenseite mit „Wie kann ich Ihnen
 * helfen?“, als hätte die Gegenseite angerufen.
 *
 * 0.20.2: Im nächsten Test nahm eine KI-Assistentin ab und fiel der Begrüßung zweimal ins
 * Wort. Der Name des Agenten stand nur in seiner Begrüßung, im Verlauf blieb davon „Hey…“.
 * Das Modell sollte sagen, wer anruft, und nahm die einzige Identität, die im Gespräch
 * vorkam: die der Assistentin, samt ihrem Auftraggeber. Deshalb nennt der Hinweis jetzt die
 * eigene Begrüßung als Vorstellung, erklärt die Auslassung „…“ (so kürzt die Engine einen
 * unterbrochenen Beitrag, siehe NativeSession.recordSpokenSoFar) und zieht zwei Grenzen:
 * keine fremde Identität, kein erfundener Anlass. Gemessen am Verlauf dieses Anrufs gegen
 * alle drei Modelle der Dev-Kette: vorher 6/10 und 9/10 Antworten als die Assistentin,
 * nachher 0/30; ein realistischer Auftrag nennt seinen Anlass unverändert.
 *
 * Die Engine hängt den Absatz bei jedem ausgehenden Gespräch an den Prompt. Das gilt für
 * alle Provider, denn auch der gebündelte baut seinen Prompt aus `agent.prompt`. Der Absatz
 * beschreibt die Lage und die Grenzen und schreibt keine Formulierung vor. Was der Agent
 * sagen soll, bleibt Sache seines Prompts und des Overlays.
 */

/** Wer wen angerufen hat (0.20.1). */
export const OUTBOUND_SITUATION =
  "Lage: Dies ist ein ausgehender Anruf. Du hast angerufen, die Person hat abgehoben. " +
  "Nicht sie hat dich angerufen: Wer anruft und worum es geht, erfährt sie von dir.";

/**
 * Grenzen (0.20.2): Die Gegenseite ist jemand anderes, und ein Anlass, den die Anweisungen
 * nicht nennen, wird nicht erfunden.
 */
export const OUTBOUND_BOUNDARIES =
  "Die Person am anderen Ende ist nicht du: Übernimm nie ihren Namen, ihre Rolle oder " +
  "ihren Auftraggeber. Als Anlass deines Anrufs nennst du nur, was in deinen Anweisungen " +
  "steht. Erfinde keinen.";

/**
 * Eigene Vorstellung (0.20.2). Endet die Begrüßung ohne Satzzeichen, schließt ein Punkt
 * hinter dem Anführungszeichen den Satz.
 */
function introduction(greeting: string): string {
  const end = /[.!?…]$/u.test(greeting) ? "" : ".";
  return (
    `Du stellst dich so vor: „${greeting}“${end} ` +
    "Endet ein Beitrag von dir mit „…“, wurde er unterbrochen und kam nicht ganz an. " +
    "Weiß die Person deshalb noch nicht, wer du bist, stell dich zuerst vor."
  );
}

/** Der ganze Absatz. Ohne Begrüßung entfällt nur die Vorstellung. */
export function outboundPromptHint(greeting: string): string {
  const g = greeting.trim();
  return [OUTBOUND_SITUATION, ...(g ? [introduction(g)] : []), OUTBOUND_BOUNDARIES].join(" ");
}

/**
 * Agent mit angehängtem Lagehinweis, das Original bleibt unverändert. `greeting` ist die
 * Begrüßung, die tatsächlich gesprochen wird (nach Overlay, Übersetzung oder Erzeugung).
 */
export function withOutboundHint<T extends { prompt: string; greeting?: string }>(agent: T): T {
  const hint = outboundPromptHint(agent.greeting ?? "");
  const base = agent.prompt.trimEnd();
  return { ...agent, prompt: base ? `${base}\n\n${hint}` : hint };
}
