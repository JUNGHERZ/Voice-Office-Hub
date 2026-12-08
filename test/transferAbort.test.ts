import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import type { AriBridge, AriClient } from "ari-client";

import { transferIntoBridge } from "../src/ari/transfer.js";
import { settle } from "./helpers/fakes.js";

/**
 * Ziel-Kanal, der wie echtes ARI erst nach dem Originate existiert: Ein Auflegen davor
 * schlägt fehl (404) und zählt nicht — genau diese Lücke soll der Nachhol-Hangup schließen.
 */
class FakeOutbound {
  id = "out-1";
  exists = false;
  hangups = 0;
  originates = 0;
  private release!: () => void;
  readonly originated = new Promise<void>((res) => { this.release = res; });

  originate = async (_opts: Record<string, unknown>) => {
    this.originates++;
    await this.originated;
    this.exists = true;
  };
  hangup = async () => {
    if (!this.exists) throw new Error("Channel not found");
    this.hangups++;
  };
  /** Asterisk hat den Kanal angelegt — das Ziel klingelt. */
  ring(): void {
    this.release();
  }
}

class FakeTransferClient extends EventEmitter {
  outbound = new FakeOutbound();
  Channel = () => this.outbound;
  asAri(): AriClient {
    return this as unknown as AriClient;
  }
}

const bridge = { addChannel: async () => {} } as unknown as AriBridge;

test("Transfer: schon abgebrochen → gar nicht erst wählen", async () => {
  const client = new FakeTransferClient();
  const abort = new AbortController();
  abort.abort();
  const r = await transferIntoBridge(client.asAri(), bridge, "101", { signal: abort.signal });
  assert.equal(r.connected, false);
  assert.equal(client.outbound.originates, 0, "kein Originate, das Ziel klingelt nie");
});

test("Transfer: Anrufer legt während des Klingelns auf → Ziel-Kanal wird aufgelegt", async () => {
  const client = new FakeTransferClient();
  const abort = new AbortController();
  const pending = transferIntoBridge(client.asAri(), bridge, "101", { signal: abort.signal });
  client.outbound.ring();
  await settle();

  abort.abort();
  const r = await pending;
  await settle();
  assert.equal(r.connected, false);
  assert.equal(client.outbound.hangups, 1, "Klingeln beim Ziel beendet");
  assert.equal(client.listenerCount("StasisStart"), 0, "Listener aufgeräumt");
  assert.equal(client.listenerCount("ChannelDestroyed"), 0);
});

test("Transfer: Abbruch, solange der Kanal noch entsteht → Auflegen wird nachgeholt", async () => {
  const client = new FakeTransferClient();
  const abort = new AbortController();
  const pending = transferIntoBridge(client.asAri(), bridge, "101", { signal: abort.signal });
  await settle();

  abort.abort();
  const r = await pending;
  assert.equal(r.connected, false, "der Aufrufer wartet nicht auf das Originate");
  assert.equal(client.outbound.hangups, 0, "der Kanal existiert noch nicht");

  client.outbound.ring(); // Asterisk legt ihn jetzt doch noch an
  await settle();
  assert.equal(client.outbound.hangups, 1, "der entstandene Kanal wird sofort wieder aufgelegt");
});

test("Transfer: angenommen → ein späterer Abbruch legt das Gespräch nicht auf", async () => {
  const client = new FakeTransferClient();
  const abort = new AbortController();
  const pending = transferIntoBridge(client.asAri(), bridge, "101", { signal: abort.signal });
  client.outbound.ring();
  await settle();
  client.emit("StasisStart", {}, { id: "out-1" });
  const r = await pending;
  assert.equal(r.connected, true);

  abort.abort();
  await settle();
  assert.equal(client.outbound.hangups, 0, "die Weiterleitung steht — Auflegen regelt der callHandler");
});
