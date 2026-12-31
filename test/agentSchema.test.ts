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

// Erlaubte Weiterleitungsziele (0.19.7). Der wichtigste Fall ist der erste: Ein Mongoose-Default
// `[]` hätte die Weiterleitung JEDES Agenten gesperrt.
test("transferTargets: ohne Angabe kein Feld, gültige Einträge ja, ungültige mit Grund nein", () => {
  const plain = new Agent({ name: "Stub" });
  assert.equal(plain.get("transferTargets"), undefined, "kein Default []");
  assert.equal("transferTargets" in plain.toObject(), false);

  const ok = new Agent({
    name: "Stub",
    transferTargets: [{ number: " +49 171 1234567 ", label: " Vertrieb " }, { number: "101" }],
  });
  assert.equal(ok.validateSync(), undefined);
  assert.deepEqual(ok.toObject().transferTargets, [{ number: "+49 171 1234567", label: "Vertrieb" }, { number: "101" }]);
  assert.deepEqual(new Agent({ name: "Stub", transferTargets: [] }).toObject().transferTargets, [], "leer bleibt leer");
  assert.equal(new Agent({ name: "Stub", transferTargets: null }).validateSync(), undefined, "null hebt die Beschränkung auf");

  const reason = (transferTargets: unknown) => String(new Agent({ name: "Stub", transferTargets }).validateSync());
  assert.match(reason([{ number: "PJSIP/101" }]), /keine Rufnummer oder Durchwahl/);
  assert.match(reason([{ label: "Vertrieb" }]), /Nummer fehlt/);
  assert.match(reason([{ number: "101", label: "x".repeat(81) }]), /höchstens 80 Zeichen/);
  assert.match(reason(Array.from({ length: 21 }, (_, i) => ({ number: String(200 + i) }))), /höchstens 20 Ziele/);

  // Anlass je Ziel (0.21.12): gespeichert, wie eingegeben; bereinigt wird beim Auflösen.
  const when = new Agent({ name: "Stub", transferTargets: [{ number: "101", when: "  Wenn jemand auf dem Weg ist. " }] });
  assert.equal(when.validateSync(), undefined);
  assert.deepEqual(when.toObject().transferTargets, [{ number: "101", when: "Wenn jemand auf dem Weg ist." }]);
  assert.match(reason([{ number: "101", when: "x".repeat(201) }]), /Anlass höchstens 200 Zeichen/);
});
