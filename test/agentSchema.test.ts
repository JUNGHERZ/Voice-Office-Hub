import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { Agent } from "../src/db/models/Agent.js";

// Reine Schema-Prüfungen: Mongoose validiert und setzt Defaults ohne DB-Verbindung.

test("Neue Felder (0.10.0) werden übernommen statt still verworfen", () => {
  const a = new Agent({
    name: "Stub",
    externalRef: "crm-42",
    greetingPrompt: "Begrüße kurz für Musterfirma.",
    maxDurationSec: 300,
  });
  assert.equal(a.get("externalRef"), "crm-42");
  assert.equal(a.get("greetingPrompt"), "Begrüße kurz für Musterfirma.");
  assert.equal(a.get("maxDurationSec"), 300);
  assert.equal(a.validateSync(), undefined);
});

// Ein PATCH mit unbekanntem Feld verschwand bis 0.9.x stillschweigend (Mongoose `strict`) —
// genau das war die gemeldete Lücke.
test("recording.enabled ist standardmäßig an", () => {
  const a = new Agent({ name: "Stub" });
  assert.equal(a.get("recording.enabled"), true);
  const off = new Agent({ name: "Stub", recording: { enabled: false } });
  assert.equal(off.get("recording.enabled"), false);
});

// Unter 5 Sekunden wäre nicht einmal die Begrüßung zu Ende gesprochen.
test("maxDurationSec: unbrauchbar kleine Werte werden abgewiesen", () => {
  const err = new Agent({ name: "Stub", maxDurationSec: 2 }).validateSync();
  assert.match(String(err), /maxDurationSec/);
  assert.equal(new Agent({ name: "Stub", maxDurationSec: 5 }).validateSync(), undefined);
});

// Anrufkontext je MCP-Server (0.19.6): Vorgabe aus, nur die drei Stufen sind gültig.
test("mcpServers.callContext: Vorgabe none, nur none/ids/full gültig", () => {
  const server = { name: "crm", url: "https://mcp.example.com/mcp" };
  const a = new Agent({ name: "Stub", mcpServers: [server] });
  assert.equal(a.get("mcpServers")[0].callContext, "none");
  for (const level of ["ids", "full"]) {
    assert.equal(new Agent({ name: "Stub", mcpServers: [{ ...server, callContext: level }] }).validateSync(), undefined);
  }
  const err = new Agent({ name: "Stub", mcpServers: [{ ...server, callContext: "alles" }] }).validateSync();
  assert.match(String(err), /callContext/);
});
