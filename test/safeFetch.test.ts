import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";

import { createSafeFetch, hostOf, isBlockedAddress, redactUrl } from "../src/util/safeFetch.js";

/**
 * Abgesicherter Abruf für Werkzeuge aus einem Overlay (0.21.0): nur öffentliche Ziele, geprüft
 * nach der Namensauflösung und bei jeder Verbindung — also auch nach einer Umleitung.
 */

test("Sperrliste: interne, reservierte und eingebettete Adressen gesperrt, öffentliche frei", () => {
  const blocked = [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1",
    "::1", "::", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::",
    "fe80::1", "fd00::1", "ff02::1", "[::1]", "::127.0.0.1", "fe80::1%eth0", "kein-ip",
  ];
  for (const ip of blocked) assert.equal(isBlockedAddress(ip), true, ip);
  const open = ["8.8.8.8", "1.1.1.1", "172.32.0.1", "::ffff:8.8.8.8", "64:ff9b::808:808", "2606:4700:4700::1111", "2002:808:808::"];
  for (const ip of open) assert.equal(isBlockedAddress(ip), false, ip);
});

const server = createServer((req, res) => {
  if (req.url === "/umleiten") {
    res.writeHead(302, { location: `http://127.0.0.1:${(server.address() as AddressInfo).port}/ziel` });
    res.end();
    return;
  }
  res.end(`ok ${req.url}`);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
after(() => {
  server.closeAllConnections();
  server.close();
});

async function blockedReason(p: Promise<Response>): Promise<string> {
  try {
    const res = await p;
    return `durchgelassen (${res.status})`;
  } catch (err) {
    return String((err as { cause?: unknown }).cause ?? err);
  }
}

test("Literal, localhost und IPv6-Loopback werden nicht verbunden; nur http(s)", async () => {
  const strict = createSafeFetch();
  for (const u of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://[::1]:${port}/`, "file:///etc/passwd"]) {
    assert.match(await blockedReason(strict(u)), /BlockedAddressError/, u);
  }
});

test("Name, der auf eine interne Adresse zeigt → gesperrt (geprüft nach der Auflösung)", async () => {
  const f = createSafeFetch({ lookup: async () => [{ address: "127.0.0.1", family: 4 }] });
  assert.match(await blockedReason(f(`http://werkzeug.example:${port}/`)), /BlockedAddressError/);
  const mixed = createSafeFetch({
    lookup: async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ],
  });
  assert.match(await blockedReason(mixed(`http://werkzeug.example:${port}/`)), /BlockedAddressError/, "eine interne genügt");
});

test("Erlaubter Name, Umleitung auf eine interne Adresse → gesperrt", async () => {
  let first = true;
  // Der Testserver gilt genau einmal als öffentlich — die Umleitung danach nicht mehr.
  const f = createSafeFetch({
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    isBlocked: (a) => {
      if (a === "127.0.0.1" && first) {
        first = false;
        return false;
      }
      return isBlockedAddress(a);
    },
  });
  assert.match(await blockedReason(f(`http://werkzeug.example:${port}/umleiten`)), /BlockedAddressError/);
});

test("Zugelassenes Ziel antwortet normal (Status, Rumpf)", async () => {
  const f = createSafeFetch({ isBlocked: () => false });
  const res = await f(`http://127.0.0.1:${port}/hallo`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ok /hallo");
});

test("redactUrl/hostOf: nur der Host bleibt, Query-Strings verschwinden", () => {
  const url = "https://crm.example.com/api/v1?key=geheim";
  assert.equal(hostOf(url), "crm.example.com");
  const text = redactUrl(`Error POSTing to endpoint ${url}: 404 (siehe https://x.example/a?token=abc)`, url);
  assert.ok(!text.includes("geheim") && !text.includes("abc"), text);
  assert.match(text, /crm\.example\.com/);
});
