/**
 * Registry der EINGEBAUTEN Tools (transfer_call, end_call, …). Jedes Tool bündelt sein
 * JSON-Schema und seinen Handler. Welche Tools ein Anruf tatsächlich bekommt und wie
 * dispatcht wird, entscheidet das per-Call-Toolset (tools/toolset.ts) — dort werden
 * Registry-Tools mit den am Agent hinterlegten HTTP-Tools zusammengeführt.
 */
import type { ResolvedAgent, ResolvedTransferTarget } from "../types.js";

/** Ausgang einer Weiterleitung, wie der ARI-Layer ihn meldet. */
export interface TransferRequestResult {
  connected: boolean;
  /** `invalid_target` (0.21.9): Das Ziel gibt es nicht, es hat nirgends geklingelt. */
  failure?: "invalid_target";
  /**
   * Nur mit `failure`: Der Anrufer hat noch nichts gehört, das Modell führt das Gespräch weiter
   * und darf ein anderes Ziel nennen. Fehlt es, hat die Engine die Fehlschlag-Ansage gesprochen.
   */
  retry?: boolean;
}

/** Transportneutraler Anruf-Kontext für Tool-Handler (keine ARI-Objekte). */
export interface ToolContext {
  /** Anruf-ID = Mongo-requestId (bewusst NIE die ARI-channelId — gilt auch für künftige Ingress-Wege). */
  callId: string;
  /** Wer anruft — bei einem ausgehenden Gespräch (0.20.0) also die eigene Nummer. */
  callerNumber?: string;
  /** DB-Id des bedienenden Agenten (fehlt beim Default-Agenten). */
  agentId?: string;
  /** Angerufene Nummer: eingehend die DDI des Agenten, ausgehend das Ziel. */
  targetNumber?: string;
  /** Nummer der Gegenseite (0.20.0), in beiden Richtungen — der Mensch am anderen Ende. */
  remoteNumber?: string;
  /**
   * Opake Kennung aus der Antwort des Overlay-Hooks (0.19.6): Sie sagt dem Empfänger, welche
   * Fassung des Agenten gerade spricht. Fehlt, wenn der Anruf nicht über den Hook lief.
   */
  agentRef?: string;
  /** Kennung des Agenten im anbindenden System (Feld `externalRef` am Agenten, 0.19.6). */
  externalRef?: string;
  /** Richtung des Gesprächs (0.19.6). Der Anruf-Handler setzt sie immer. */
  direction?: "inbound" | "outbound";
  /** `web` = Anruf über das Web-Widget, sonst `phone` (0.19.6). Der Anruf-Handler setzt ihn immer. */
  channel?: "phone" | "web";
  /** Testsitzung (0.19.6): nur `true` wird gemeldet, sonst fehlt das Feld überall. */
  test?: boolean;
  /**
   * Erlaubte Weiterleitungsziele des Agenten (0.19.7). Fehlt = jedes Ziel wie bisher,
   * leer = keines. `transfer_call` prüft dagegen, bevor es wählt.
   */
  transferTargets?: ResolvedTransferTarget[];
  /** Weiterleitung anstoßen (vom ARI-Layer implementiert). */
  requestTransfer?: (target: string) => Promise<TransferRequestResult>;
  /** Gespräch beenden/auflegen (vom ARI-Layer implementiert; legt nach Verabschiedung auf). */
  requestHangup?: () => Promise<void>;
}

export type ToolHandler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;

export interface ToolDefinitionParts {
  description: string;
  parameters: Record<string, unknown>;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: ToolHandler;
  /**
   * Definition je Agent (0.19.7), wenn sie von dessen Konfiguration abhängt — etwa die
   * erlaubten Ziele von `transfer_call`. `null` = dem Modell in diesem Anruf gar nicht
   * anbieten. Fehlt die Methode, gelten `description` und `parameters`.
   */
  definitionFor?: (agent: ResolvedAgent) => ToolDefinitionParts | null;
}

const registry = new Map<string, Tool>();

export function registerTool(tool: Tool): void {
  registry.set(tool.name, tool);
}

export function getTool(name: string): Tool | undefined {
  return registry.get(name);
}

/** Alle registrierten eingebauten Tools (für die Admin-API/Tool-Auswahl im UI). */
export function listTools(): Tool[] {
  return [...registry.values()];
}
