/**
 * Abgesicherter Abruf für Werkzeuge aus einem Overlay (0.21.0).
 *
 * Ein Overlay kommt von außen. Ohne Schranke könnte ein Entwurfs-Werkzeug über `127.0.0.1` die
 * eigene Verwaltung aufrufen, die Metadaten eines Cloud-Hosts lesen oder Dienste im internen
 * Netz erreichen. Deshalb gilt für diese Werkzeuge:
 *
 *   - nur `http` und `https`;
 *   - geprüft wird jede Verbindung, und zwar dort, wo sie entsteht: im Connector, NACH der
 *     Namensauflösung. Eine Umleitung baut eine neue Verbindung auf und läuft damit durch
 *     dieselbe Prüfung. Und weil die geprüfte Adresse genau die ist, mit der verbunden wird,
 *     rutscht auch ein Name nicht durch, der zwischen Prüfung und Verbindung auf eine interne
 *     Adresse umzieht (DNS-Rebinding);
 *   - eine Adresse als Literal (`http://127.0.0.1/`, `http://[::1]/`) kennt keine
 *     Namensauflösung, in die man sich einhängen könnte — die prüft der Connector selbst;
 *   - liefert ein Name mehrere Adressen und ist auch nur eine davon intern, wird nicht
 *     verbunden.
 *
 * Gesperrt sind alle Bereiche, die nicht ins öffentliche Internet führen: Loopback, private
 * Netze, Link-Local (samt 169.254.169.254), Carrier-Grade-NAT, Multicast, reservierte und
 * Dokumentationsbereiche sowie IPv6-Formen, die eine IPv4-Adresse tragen (gemappt, NAT64,
 * 6to4) mit gesperrter IPv4-Adresse darin.
 */
import dns from "node:dns";
import net from "node:net";

import { Agent, buildConnector, fetch as undiciFetch } from "undici";

/** Fehler, wenn ein Ziel gesperrt ist. Die Meldung nennt bewusst weder Adresse noch Namen. */
export class BlockedAddressError extends Error {
  constructor() {
    super("Ziel nicht erlaubt: interne oder reservierte Adresse");
    this.name = "BlockedAddressError";
  }
}

type Prefix = [bytes: number[], bits: number];

const V4_BLOCKED: Prefix[] = [
  [[0, 0, 0, 0], 8], // „dieses Netz“
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10], // Carrier-Grade-NAT
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16], // Link-Local, Metadaten von Cloud-Hosts
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24], // Dokumentation
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15], // Messnetze
  [[198, 51, 100, 0], 24], // Dokumentation
  [[203, 0, 113, 0], 24], // Dokumentation
  [[224, 0, 0, 0], 4], // Multicast
  [[240, 0, 0, 0], 4], // reserviert, samt 255.255.255.255
];

const V6_BLOCKED: Prefix[] = [
  [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 96], // ::/96 (unbestimmt, Loopback, IPv4-kompatibel)
  [[0, 0x64, 0xff, 0x9b, 0, 1], 48], // 64:ff9b:1::/48, lokales NAT64
  [[1, 0, 0, 0, 0, 0, 0, 0], 64], // 100::/64, Discard
  [[0x20, 0x01, 0, 0], 32], // Teredo
  [[0x20, 0x01, 0x0d, 0xb8], 32], // Dokumentation
  [[0xfc], 7], // Unique Local
  [[0xfe, 0x80], 10], // Link-Local
  [[0xfe, 0xc0], 10], // Site-Local (veraltet)
  [[0xff], 8], // Multicast
];

function inPrefix(bytes: number[], [base, bits]: Prefix): boolean {
  for (let i = 0; i < bits; i++) {
    const byte = i >> 3;
    const mask = 0x80 >> (i & 7);
    if (((bytes[byte] ?? 0) & mask) !== ((base[byte] ?? 0) & mask)) return false;
  }
  return true;
}

function v4Bytes(ip: string): number[] | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return undefined;
  const bytes = parts.map(Number);
  return bytes.every((b) => b <= 255) ? bytes : undefined;
}

/** IPv6 als 16 Bytes; versteht `::`, eine IPv4-Schreibweise am Ende und Zonen (`%eth0`). */
function v6Bytes(ip: string): number[] | undefined {
  let s = ip.split("%")[0] ?? "";
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  if (s.slice(lastColon + 1).includes(".")) {
    const v4 = v4Bytes(s.slice(lastColon + 1));
    if (!v4) return undefined;
    tail = v4;
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const parse = (part: string): number[] | undefined => {
    if (!part) return [];
    const groups = part.split(":");
    if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return undefined;
    return groups.map((g) => Number.parseInt(g, 16));
  };
  const head = parse(halves[0] ?? "");
  const rest = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !rest) return undefined;
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<number>(halves.length === 2 ? missing : 0).fill(0), ...rest];
  const bytes = groups.flatMap((g) => [g >> 8, g & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

/** Ist diese Adresse (IPv4 oder IPv6, ohne Klammern) gesperrt? Unlesbares gilt als gesperrt. */
export function isBlockedAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "");
  const family = net.isIP(ip.split("%")[0] ?? "");
  if (family === 4) {
    const b = v4Bytes(ip);
    return !b || V4_BLOCKED.some((p) => inPrefix(b, p));
  }
  if (family !== 6) return true;
  const b = v6Bytes(ip);
  if (!b) return true;
  // IPv4 im IPv6-Gewand: gemappt (::ffff:a.b.c.d), NAT64 (64:ff9b::/96), 6to4 (2002::/16).
  if (inPrefix(b, [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff], 96])) return isBlockedV4(b.slice(12));
  if (inPrefix(b, [[0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], 96])) return isBlockedV4(b.slice(12));
  if (inPrefix(b, [[0x20, 0x02], 16])) return isBlockedV4(b.slice(2, 6));
  return V6_BLOCKED.some((p) => inPrefix(b, p));
}

function isBlockedV4(bytes: number[]): boolean {
  return V4_BLOCKED.some((p) => inPrefix(bytes, p));
}

type LookupAll = (
  hostname: string,
  options: dns.LookupAllOptions,
) => Promise<dns.LookupAddress[]>;

export interface SafeFetchOptions {
  /** Namensauflösung — Tests reichen eine eigene ein. */
  lookup?: LookupAll;
  /** Sperrprüfung — Tests lassen damit einen lokalen Testserver zu. */
  isBlocked?: (address: string) => boolean;
}

/**
 * Baut einen `fetch`, der nur öffentliche Ziele erreicht. Kompatibel mit dem globalen `fetch`
 * (Antwort, Kopfzeilen, Rumpf als Strom) — der MCP-Transport nimmt ihn als eigenen `fetch`.
 */
export function createSafeFetch(opts: SafeFetchOptions = {}): typeof fetch {
  const resolveAll: LookupAll = opts.lookup ?? ((host, o) => dns.promises.lookup(host, o));
  const blocked = opts.isBlocked ?? isBlockedAddress;

  // Node ruft `lookup` mit `all: true` (Happy Eyeballs) oder ohne — beide Formen bedienen.
  const guardedLookup = (
    hostname: string,
    options: dns.LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
  ): void => {
    resolveAll(hostname, { ...options, all: true })
      .then((addresses) => {
        if (!addresses.length) throw Object.assign(new Error("Name nicht auflösbar"), { code: "ENOTFOUND" });
        if (addresses.some((a) => blocked(a.address))) throw new BlockedAddressError();
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      })
      .catch((err: NodeJS.ErrnoException) => callback(err, ""));
  };

  const base = buildConnector({ lookup: guardedLookup } as never);
  const connector: buildConnector.connector = (options, callback) => {
    const host = String(options.hostname ?? "").replace(/^\[|\]$/g, "");
    if (net.isIP(host) && blocked(host)) {
      callback(new BlockedAddressError(), null);
      return;
    }
    base(options, callback);
  };
  const dispatcher = new Agent({ connect: connector });

  const safeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedAddressError();
    // Eigener Zähler für Umleitungen: undici folgt ihnen selbst, jede neue Verbindung läuft
    // dabei wieder durch den Connector oben.
    return (await undiciFetch(input as never, { ...(init as object), dispatcher } as never)) as unknown as Response;
  };
  return safeFetch as typeof fetch;
}

/** Der Abruf für Overlay-Werkzeuge im Betrieb. */
export const safeFetch = createSafeFetch();

/**
 * Entfernt eine Adresse aus einem Fehlertext und lässt nur den Host stehen. Fehler aus Netz
 * und MCP-Client können die volle URL samt Schlüssel im Query-String enthalten.
 */
export function redactUrl(text: string, url: string): string {
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    /* keine gültige URL — dann wird sie unten trotzdem entfernt */
  }
  let out = text;
  const variants = new Set([url, url.replace(/\/$/, "")]);
  try {
    const parsed = new URL(url);
    variants.add(parsed.href);
    variants.add(parsed.href.replace(/\/$/, ""));
    variants.add(`${parsed.origin}${parsed.pathname}`);
  } catch {
    /* s. o. */
  }
  for (const v of [...variants].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.split(v).join(host || "<adresse>");
  }
  // Was dann noch nach Query-String aussieht, kommt ebenfalls weg.
  return out.replace(/\?[^\s"')]+/g, "?…");
}

/** Host einer URL für das Protokoll, sonst ein Platzhalter. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "<ungültig>";
  }
}
