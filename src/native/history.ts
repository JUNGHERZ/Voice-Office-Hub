/**
 * Konversationshistorie der NativeSession im OpenAI-Chat-Format. Hält den
 * System-Prompt fix und trimmt alte Turns nach Zeichenbudget — dabei bleiben
 * `tool_calls`-Nachrichten immer mit ihren `tool`-Antworten zusammen (eine
 * verwaiste tool-Message quittiert die API mit 400).
 *
 * Ein Ergebnis steht immer direkt hinter seinem Aufruf (0.21.3), auch wenn es erst kommt,
 * nachdem der Anrufer etwas gesagt hat. Claude-Modelle lehnen jede Anfrage ab, in der
 * zwischen Aufruf und Ergebnis etwas anderes steht, und weil der Verlauf so bliebe, auch
 * jede weitere des Gesprächs.
 */
import type { ChatMessage, LlmToolCall } from "./types.js";

export class ConversationHistory {
  private readonly system: ChatMessage;
  private turns: ChatMessage[] = [];

  constructor(
    systemPrompt: string,
    /** Zeichenbudget über alle Turn-Inhalte (ohne System-Prompt); undefined/"max" = kein Trim. */
    private readonly contextChars?: number | "max",
  ) {
    this.system = { role: "system", content: systemPrompt };
  }

  addUser(text: string): void {
    this.turns.push({ role: "user", content: text });
    this.trim();
  }

  addAssistant(text: string): void {
    this.turns.push({ role: "assistant", content: text });
    this.trim();
  }

  /**
   * Letzten Assistententurn ersetzen (0.12.0, Sprechuhr). Nötig, weil der Text
   * geschrieben wird, sobald der LLM-Stream durch ist — die Sprachausgabe braucht
   * danach aber noch Sekunden. Ein Barge-in fällt fast immer in genau dieses
   * Fenster: Historie steht, gehört wurde nur ein Teil.
   *
   * Nur ein REINER Assistententurn wird ersetzt. Steht am Ende ein Tool-Aufruf oder
   * ein Tool-Ergebnis, gehört die Kürzung nicht dorthin.
   *
   * @returns false, wenn nichts Passendes am Ende stand.
   */
  replaceLastAssistant(text: string): boolean {
    const last = this.turns[this.turns.length - 1];
    if (!last || last.role !== "assistant" || last.tool_calls) return false;
    last.content = text;
    this.trim();
    return true;
  }

  addAssistantToolCalls(content: string, calls: LlmToolCall[]): void {
    this.turns.push({ role: "assistant", content: content || null, tool_calls: calls });
    this.trim();
  }

  /**
   * Ergebnis direkt hinter seinen Aufruf stellen (0.21.3), nicht ans Ende: Was seit dem
   * Aufruf dazukam (die Worte des Anrufers, eine Ansage), steht danach. Mehrere Ergebnisse
   * eines Aufrufs stehen in der Reihenfolge der Aufrufe.
   *
   * Gesucht wird der jüngste Aufruf mit dieser Kennung. Manche Anbieter vergeben Kennungen
   * wie `call_0` in jeder Antwort neu, und offen sein kann nur die letzte Runde.
   *
   * @returns false, wenn der Aufruf nicht mehr im Verlauf steht (weggekürzt) oder sein
   *   Ergebnis schon hat. Das Ergebnis entfällt dann: Eine tool-Nachricht ohne ihren Aufruf
   *   lehnt jede API ab.
   */
  addToolResult(id: string, name: string, result: unknown): boolean {
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const calls = this.turns[i]?.tool_calls;
      const order = calls?.findIndex((c) => c.id === id) ?? -1;
      if (!calls || order < 0) continue;
      let end = i + 1;
      while (this.turns[end]?.role === "tool") end++;
      const answers = this.turns.slice(i + 1, end);
      if (answers.some((m) => m.tool_call_id === id)) return false;
      // Vor das erste Ergebnis eines späteren Aufrufs, sonst ans Ende der Ergebnisse.
      const later = answers.findIndex((m) => calls.findIndex((c) => c.id === m.tool_call_id) > order);
      this.turns.splice(later < 0 ? end : i + 1 + later, 0, {
        role: "tool",
        tool_call_id: id,
        content: JSON.stringify({ name, result }),
      });
      this.trim();
      return true;
    }
    return false;
  }

  /**
   * Aufrufe, deren Ergebnis noch fehlt (0.21.3). Solange einer offen ist, darf keine Anfrage
   * an das Modell gehen. `end_call` bleibt immer offen: Danach wird aufgelegt.
   */
  pendingToolCalls(): Array<{ id: string; name: string }> {
    const open: Array<{ id: string; name: string }> = [];
    for (let i = 0; i < this.turns.length; i++) {
      const calls = this.turns[i]?.tool_calls;
      if (!calls?.length) continue;
      const answered = new Set<string | undefined>();
      for (let j = i + 1; this.turns[j]?.role === "tool"; j++) answered.add(this.turns[j]?.tool_call_id);
      for (const c of calls) if (!answered.has(c.id)) open.push({ id: c.id, name: c.function.name });
    }
    return open;
  }

  messages(): ChatMessage[] {
    return [this.system, ...this.turns];
  }

  private charCount(): number {
    let total = 0;
    for (const m of this.turns) {
      total += (m.content ?? "").length;
      for (const c of m.tool_calls ?? []) total += c.function.arguments.length + c.function.name.length;
    }
    return total;
  }

  private trim(): void {
    const budget = this.contextChars;
    if (budget === undefined || budget === "max") return;
    while (this.turns.length > 1 && this.charCount() > budget) {
      const removed = this.turns.shift();
      // Eine assistant-Nachricht mit tool_calls nimmt ihre tool-Antworten mit.
      if (removed?.tool_calls?.length) {
        while (this.turns[0]?.role === "tool") this.turns.shift();
      }
    }
    // Nie mit einem Ergebnis ohne seinen Aufruf beginnen: Das lehnt jede API ab.
    while (this.turns[0]?.role === "tool") this.turns.shift();
  }
}
