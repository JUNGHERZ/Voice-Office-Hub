import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { patchUpdate, takeManagedByRemoval } from "../src/admin/routes/agents.js";
import { Agent } from "../src/db/models/Agent.js";

/**
 * `managedBy` (0.20.4): Ein anbindendes System markiert per API, dass es den Agenten verwaltet.
 * Die Oberfläche zeigt es nur an und schickt es beim Speichern nie mit — ein Speichern dort darf
 * die Angabe deshalb nicht löschen. Entfernen geht über die API mit `null` oder leerem Text.
 */

// 1 ─ Schema: getrimmt, höchstens 64 Zeichen, ohne DB-Verbindung prüfbar.
test("managedBy wird getrimmt übernommen", () => {
  const a = new Agent({ name: "Stub", managedBy: "  Partner-CRM  " });
  assert.equal(a.get("managedBy"), "Partner-CRM");
  assert.equal(a.validateSync(), undefined);
});

test("managedBy über 64 Zeichen wird abgewiesen", () => {
  const a = new Agent({ name: "Stub", managedBy: "x".repeat(65) });
  assert.ok(a.validateSync()?.errors.managedBy, "zu lang");
  assert.equal(new Agent({ name: "Stub", managedBy: "x".repeat(64) }).validateSync(), undefined);
});

test("Ohne managedBy fehlt das Feld, statt leer zu sein", () => {
  const a = new Agent({ name: "Stub" });
  assert.equal(a.get("managedBy"), undefined);
});

// 2 ─ Anlegen: leer oder null heißt „keins“, nicht "" oder null speichern.
test("takeManagedByRemoval: null und leerer Text nehmen den Schlüssel heraus", () => {
  for (const value of [null, "", "   "]) {
    const body: Record<string, unknown> = { name: "A", managedBy: value };
    assert.equal(takeManagedByRemoval(body), true, `Wert ${JSON.stringify(value)}`);
    assert.equal("managedBy" in body, false);
  }
});

test("takeManagedByRemoval: ein Wert oder ein fehlender Schlüssel bleibt, wie er ist", () => {
  const set: Record<string, unknown> = { managedBy: "Partner-CRM" };
  assert.equal(takeManagedByRemoval(set), false);
  assert.equal(set.managedBy, "Partner-CRM");
  const none: Record<string, unknown> = { name: "A" };
  assert.equal(takeManagedByRemoval(none), false);
  assert.deepEqual(none, { name: "A" });
});

// 3 ─ Ändern: Der wichtigste Fall ist das Speichern aus der Oberfläche ohne den Schlüssel.
test("patchUpdate: ohne managedBy bleibt der Body das Update, die Angabe also stehen", () => {
  const body = { name: "Neu", prompt: "P" };
  assert.equal(patchUpdate(body), body);
});

test("patchUpdate: null entfernt die Angabe, die übrigen Felder kommen nach $set", () => {
  assert.deepEqual(patchUpdate({ name: "Neu", managedBy: null }), {
    $set: { name: "Neu" },
    $unset: { managedBy: 1 },
  });
});

test("patchUpdate: nur das Entfernen ergibt kein leeres $set", () => {
  assert.deepEqual(patchUpdate({ managedBy: "  " }), { $unset: { managedBy: 1 } });
});

test("patchUpdate: ein neuer Wert ist ein gewöhnliches Feld-Update", () => {
  const body = { managedBy: "Partner-CRM" };
  assert.equal(patchUpdate(body), body);
});
