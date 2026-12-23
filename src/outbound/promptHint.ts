/**
 * Lagehinweis für ausgehende Gespräche (0.20.1).
 *
 * Der System-Prompt eines Agenten ist meist für eingehende Anrufe geschrieben. Ruft derselbe
 * Agent selbst an, weiß das Modell sonst nicht, wer wen angerufen hat: Im Test auf Dev
 * antwortete es auf ein „Guten Tag, hier ist …“ der Gegenseite mit „Wie kann ich Ihnen
 * helfen?“, als hätte die Gegenseite angerufen.
 *
 * Deshalb hängt die Engine bei jedem ausgehenden Gespräch einen festen Absatz an den Prompt.
 * Das gilt für alle Provider, denn auch der gebündelte baut seinen Prompt aus `agent.prompt`.
 * Der Absatz beschreibt nur die Lage und schreibt keine Formulierung vor. Was der Agent sagen
 * soll, bleibt Sache seines Prompts und des Overlays.
 */
export const OUTBOUND_PROMPT_HINT =
  "Lage: Dies ist ein ausgehender Anruf. Du hast angerufen, die Person hat abgehoben. " +
  "Nicht sie hat dich angerufen: Wer anruft und worum es geht, erfährt sie von dir.";

/** Agent mit angehängtem Lagehinweis, das Original bleibt unverändert. */
export function withOutboundHint<T extends { prompt: string }>(agent: T): T {
  const base = agent.prompt.trimEnd();
  return { ...agent, prompt: base ? `${base}\n\n${OUTBOUND_PROMPT_HINT}` : OUTBOUND_PROMPT_HINT };
}
