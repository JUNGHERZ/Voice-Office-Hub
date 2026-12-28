import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import type { AriBridge, AriClient } from "ari-client";

import { transferIntoBridge } from "../src/ari/transfer.js";
import { RequestModel } from "../src/db/models/Request.js";
import { settle } from "./helpers/fakes.js";

/**
 * Weiterleitung an ein Ziel, das es nicht gibt (0.21.9). Die Fehlertexte stammen von einem echten
 * Asterisk 20.6: Das Wählen meldet immer „Allocation failed“, ob die Durchwahl fehlt oder ihr
 * Telefon nur nicht angemeldet ist. Erst die Abfrage des Endpunkts trennt beides.
 */
const ariError = (body: Record<string, string>) => new Error(JSON.stringify(body, null, 2));

class FakeTransferClient extends EventEmitter {
  asked: Array<Record<string, string>> = [];
  hangups = 0;
  private readonly outbound: { id: string; originate: () => Promise<void>; hangup: () => Promise<void> };
  endpoints: { get: (q: Record<string, string>) => Promise<unknown> };

  constructor(originate: () => Promise<void>, endpoint: () => Promise<unknown> = async () => ({ state: "offline" })) {
    super();
    this.outbound = { id: "out-1", originate, hangup: async () => { this.hangups++; } };
    this.endpoints = {
      get: async (q) => {
        this.asked.push(q);
        return endpoint();
      },
    };
  }
  Channel = () => this.outbound;
  asAri(): AriClient {
    return this as unknown as AriClient;
  }
}

const bridge = { addChannel: async () => {} } as unknown as AriBridge;
const allocationFailed = async () => {
  throw ariError({ error: "Allocation failed" });
};

test("Durchwahl fehlt: Wählen scheitert, die Abfrage sagt 404 → invalid_target", async () => {
  const client = new FakeTransferClient(allocationFailed, async () => {
    throw ariError({ message: "Endpoint not found" });
  });
  const r = await transferIntoBridge(client.asAri(), bridge, "101");
  assert.equal(r.connected, false);
  assert.equal(r.failure, "invalid_target");
  assert.deepEqual(client.asked, [{ tech: "PJSIP", resource: "101" }]);
  assert.equal(client.listenerCount("StasisStart") + client.listenerCount("ChannelDestroyed"), 0, "Listener aufgeräumt");
});

test("Durchwahl vorhanden, Telefon nicht angemeldet → nicht erreichbar, aber kein falsches Ziel", async () => {
  const client = new FakeTransferClient(allocationFailed);
  const r = await transferIntoBridge(client.asAri(), bridge, "101");
  assert.equal(r.connected, false);
  assert.equal("failure" in r, false);
});

test("Lässt sich die Durchwahl nicht abfragen, gilt sie als vorhanden", async () => {
  const client = new FakeTransferClient(allocationFailed, async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:8088");
  });
  const r = await transferIntoBridge(client.asAri(), bridge, "101");
  assert.equal("failure" in r, false);
});

test("Über den Trunk scheitert das Wählen an der eigenen Leitung, nicht am Ziel", async () => {
  const client = new FakeTransferClient(allocationFailed, async () => {
    throw ariError({ message: "Endpoint not found" });
  });
  const r = await transferIntoBridge(client.asAri(), bridge, "+4930123456@trunk-endpoint");
  assert.equal("failure" in r, false);
  assert.deepEqual(client.asked, [], "gar nicht erst gefragt");
});

test("Der Trunk weist die Nummer zurück: nicht vergeben und falsches Format → invalid_target, sonst nicht", async () => {
  const run = async (ev: Record<string, unknown> | undefined) => {
    const client = new FakeTransferClient(async () => {});
    const pending = transferIntoBridge(client.asAri(), bridge, "+4930123456@trunk-endpoint");
    await settle();
    client.emit("ChannelDestroyed", ev, { id: "out-1" });
    return pending;
  };
  for (const cause of [1, 28]) assert.equal((await run({ cause })).failure, "invalid_target", `Code ${cause}`);
  // besetzt, aufgelegt/abgelehnt, keine Antwort, abgelehnt, ohne Code
  for (const ev of [{ cause: 17 }, { cause: 16 }, { cause: 19 }, { cause: 21 }, {}, undefined]) {
    const r = await run(ev);
    assert.equal(r.connected, false);
    assert.equal("failure" in r, false, JSON.stringify(ev));
  }
});

test("Der Anrufer legt während der Abfrage auf: ein Ergebnis, kein falsches Ziel", async () => {
  let answer!: () => void;
  const client = new FakeTransferClient(
    allocationFailed,
    () => new Promise((_, reject) => { answer = () => reject(ariError({ message: "Endpoint not found" })); }),
  );
  const abort = new AbortController();
  const pending = transferIntoBridge(client.asAri(), bridge, "101", { signal: abort.signal });
  await settle();
  abort.abort();
  answer();
  const r = await pending;
  await settle();
  assert.equal(r.connected, false);
  assert.equal("failure" in r, false, "das Auflegen war zuerst da");
});

// Ein im Schema fehlendes Feld fiele beim Schreiben still heraus, auch aus call.ended.
test("Das Schema am Request behält transfer.failure", () => {
  const doc = (transfer: Record<string, unknown>) => (new RequestModel({ transfer }).toObject() as { transfer: Record<string, unknown> }).transfer;
  assert.deepEqual(doc({ attempted: true, target: "101", connected: false, failure: "invalid_target" }), {
    attempted: true,
    target: "101",
    connected: false,
    failure: "invalid_target",
  });
  assert.equal("failure" in doc({ attempted: true, target: "101", connected: false }), false);
});
