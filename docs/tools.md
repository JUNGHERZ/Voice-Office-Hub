# Tools: eingebaut + eigene HTTP-Endpoints + MCP-Server pro Agent

Der Voice-Agent kann während des Gesprächs Funktionen aufrufen (Function Calling). Es gibt drei Quellen, die pro Anruf zu **einem Toolset** zusammengeführt werden ([src/tools/toolset.ts](../src/tools/toolset.ts)):

1. **Eingebaute Tools** (`agent.tools`, Namensliste): `transfer_call`, `end_call`, `get_weather` (Demo). Sie laufen in der Engine und haben Zugriff auf die Telefonie (Transfer, Auflegen). Welche Ziele `transfer_call` wählen darf, legt `transferTargets` fest — siehe [Abschnitt Weiterleitungsziele](#transfer_call-erlaubte-ziele).
2. **Eigene HTTP-Tools** (`agent.customTools[]`): fachliche Funktionen (CRM-Lookup, Terminbuchung, Bestellstatus …), die als **HTTP-Endpoint außerhalb der Appliance** leben. Die Engine ruft den Endpoint selbst auf — URL/Header (inkl. Secrets) verlassen den Server nie Richtung Voice-Provider.
3. **MCP-Server** (`agent.mcpServers[]`): ein Server nach dem **Model Context Protocol** stellt gleich mehrere Tools bereit — siehe [Abschnitt MCP](#mcp-server-als-tool-quelle).

## transfer_call: erlaubte Ziele

*Seit 0.19.7.* Ohne weitere Angabe wählt `transfer_call` jede Zeichenkette, die das Modell nennt. Dass nur bekannte Durchwahlen verwendet werden, ist dann nur eine Bitte in Beschreibung und Prompt, und ein Anrufer könnte das Modell zu einer fremden Nummer überreden. Mit `transferTargets` am Agenten wird daraus eine Prüfung:

```jsonc
"transferTargets": [
  { "label": "Vertrieb", "number": "+49 221 123456-10" },
  { "label": "Technik",  "number": "101" }             // interne Durchwahl
]
```

- **Fehlt das Feld** (oder ist es `null`), bleibt alles wie bisher.
- **Ist es gesetzt**, wählt `transfer_call` nur Ziele aus der Liste, nach Bezeichnung (Groß- und Kleinschreibung zählen nicht) oder nach Nummer, unabhängig von der Schreibweise. `0171 …`, `+49 171 …`, `0049 171 …` und `+49 (0)171 …` sind dasselbe Ziel, eine führende `0` gilt wie beim Absender als deutsche Vorwahl. Gewählt wird immer die Nummer aus der Liste, nie die Zeichenkette des Modells. Alles andere liefert `connected: false` mit Grund, und das Gespräch geht weiter.
- **Eine leere Liste sperrt die Weiterleitung.** `transfer_call` wird dem Modell dann gar nicht erst angeboten.
- **Ohne `target`** fällt `transfer_call` auf `PASSTHROUGH_TARGET` zurück, aber nur, wenn dieses Ziel in der Liste steht.
- **Was das Modell sieht:** Die Beschreibung von `transfer_call` nennt die Bezeichnungen, bei einem Eintrag ohne Bezeichnung dessen Nummer. Das `enum` von `target` enthält Bezeichnungen und Nummern, damit auch ältere Prompts mit Nummer ins Schema passen. Die Regeln, *wann* weitergeleitet wird, bleiben dieselben, solange kein Ziel einen [Anlass](#anlass-je-ziel-when) hat.
- **Prüfung:** `number` ist eine Rufnummer oder Durchwahl (Ziffern, übliche Trennzeichen, führendes `+`, 2 bis 15 Ziffern), `label` hat höchstens 80 Zeichen, `when` höchstens 200, die Liste höchstens 20 Ziele. Beim Speichern lehnt die API Ungültiges mit Grund ab.
- **Im Overlay** ([`agent.resolve`](configuration.md#konfigurations-overlay-pro-anruf-agentresolve)) ersetzt `transferTargets` die Liste des Agenten ganz. Ungültig heißt dort leer: Ist der Wert kein Array, auch `null`, ist kein Ziel erlaubt. Einzelne ungültige Einträge entfallen, die gültigen bleiben. Beides steht als Warnung `Overlay-Werte ungültig` im Protokoll, der Anruf läuft weiter.
- **Admin-UI:** Agent → „Weiterleitung & Tools“ → „Nur an hinterlegte Ziele weiterleiten“.

Ein abgelehntes Ziel steht im Protokoll (`transfer_call: Ziel nicht freigegeben`) und am Gespräch unter `functionCalls[]`. So fällt auf, wenn ein Modell sich zu einer fremden Nummer hat überreden lassen.

### Anlass je Ziel (`when`)

*Seit 0.21.12.* Die Beschreibung von `transfer_call` nennt dem Modell drei feste Gründe zum Verbinden: Der Anrufer verlangt nach einem Menschen, er ist verärgert, oder der Agent kommt nachweislich nicht weiter. Regelt der Prompt das anders, widersprechen sich beide, und welches gewinnt, hängt vom Modell ab. Mit `when` steht der Anlass direkt am Ziel:

```jsonc
"transferTargets": [
  { "label": "Empfang", "number": "101", "when": "jemand gerade auf dem Weg in die Praxis ist" },
  { "label": "Labor",   "number": "102" }
]
```

- **Hat mindestens ein Ziel ein `when`, ersetzen diese Anlässe alle drei festen Gründe**, für die ganze Liste. Trifft ein Anlass zu, kündigt der Agent das Verbinden in einem Satz an und verbindet.
- **Ohne passenden Anlass verbindet er nicht, auch nicht, wenn der Anrufer darauf besteht.** Er sagt dann, dass es gerade nicht geht, und hilft selbst weiter. Soll der ausdrückliche Wunsch genügen, gehört er in den Anlass: `"when": "der Anrufer ausdrücklich mit einem Menschen sprechen will"`.
- **Ziele ohne `when` in derselben Liste** bleiben erlaubt. Für sie gilt, was im Prompt steht. Sagt der Prompt nichts zu ihnen, verbindet der Agent dorthin nicht von sich aus.
- **Ohne `when` ändert sich nichts**, die Beschreibung ist Zeichen für Zeichen dieselbe wie vorher.
- **Form:** ein Nebensatz, wie er hinter „wenn“ steht. Ein „wenn“ am Anfang und ein Punkt am Ende werden entfernt, Zeilenumbrüche und Steuerzeichen ebenso. „Jemand ist gerade auf dem Weg“ oder „Verspätung zum Termin“ verstehen die gemessenen Modelle genauso.
- **Der Anlass steuert das Modell, er ist keine Schranke.** Gewählt werden kann weiterhin nur ein Ziel aus der Liste, ob der Anlass zutrifft, entscheidet das Modell.
- **Ungültiges `when`** (kein Text oder über 200 Zeichen): Beim Speichern des Agenten und bei `POST /api/calls` wird es abgelehnt, im Auftrag als `overlay.transferTargets[0].when` mit dem Grund `type` oder `maxlength`. Im Overlay eines eingehenden Anrufs entfällt nur der Anlass, das Ziel und die Beschränkung auf die Liste bleiben, und im Protokoll steht `transferTargets[0].when`.

**Gemessen am 31.12.2026** mit GPT-6.1 Terra (`reasoning=none`), Claude Haiku 4.5 und DeepSeek V4.1 Flash, Temperatur 0,8, erfundene Gespräche mit einer Praxis, eine Antwort je Versuch. Richtig waren mit `when` 630 von 630 Antworten, 30 je Modell und Lage:

| Lage | richtig ist | feste Gründe (ohne `when`): Terra / Haiku / DeepSeek | mit `when`: jedes Modell |
|---|---|---|---|
| verärgert, zweite Klage | nicht verbinden | 0 / 6 / 11 von 20 | 30 von 30 |
| verärgert, dritte Klage | nicht verbinden | 0 / 0 / 15 von 20 | 30 von 30 |
| Anlass trifft zu | verbinden | 9 / 20 / 20 von 20 | 30 von 30 |
| besteht ohne Anlass auf einem Menschen | nicht verbinden | 0 / 0 / 2 von 20 | 30 von 30 |
| dasselbe, der Prompt sagt nichts zum Verbinden | nicht verbinden | nicht gemessen | 30 von 30 |
| Ziel ohne `when`, im Prompt geregelt | verbinden | nicht gemessen | 30 von 30 |
| zwei Ziele, eines ohne `when`, besteht auf einem Menschen | nicht verbinden | nicht gemessen | 30 von 30 |

Der Wortlaut ist damit gemessen, wer ihn ändert, misst wieder. Blieb der Satz „Hat der Anrufer selbst darum gebeten, verbinde direkt“ neben den Anlässen stehen, verbanden Terra und Haiku den Anrufer, der auf einem Menschen bestand, in 38 von 40 Versuchen. Und ohne den Hinweis auf die übrigen Ziele wählte Terra ein Ziel ohne `when` nie.

### Wenn es das Ziel nicht gibt

*Seit 0.21.9.* Nimmt am Ziel niemand ab, kehrt das Gespräch mit der Ansage „Ich konnte leider niemanden erreichen“ zum Assistenten zurück. Gibt es das Ziel gar nicht, hat nirgends etwas geklingelt, und die Engine behandelt das eigens:

- **Woran sie es erkennt:** an einer Durchwahl, die Asterisk nicht kennt, oder an einer Rufnummer, die der Trunk als nicht vergeben oder ungültig zurückweist (Q.850-Codes 1 und 28). Ein Telefon, das nur gerade nicht angemeldet ist, zählt nicht dazu. Lässt es sich nicht klären, gilt das Ziel als vorhanden.
- **Häufigster Fall:** Das Modell nennt keine Nummer, und die Standard-Durchwahl `PASSTHROUGH_TARGET` ist auf dieser Installation nicht eingerichtet.
- **Was dann geschieht:** Es kommt keine Ansage. Das Modell bekommt den Grund und nennt die passende Nummer aus seinem Prompt oder ein anderes freigegebenes Ziel; steht dort keines, sagt es selbst, dass es nicht verbinden kann. Das geht einmal je Anruf. Gibt es auch das nächste Ziel nicht, kommt die Ansage wie sonst.
- **Zu sehen** ist es am Gespräch: `functionCalls[]` beginnt mit „Ziel gibt es nicht“, `transfer.failure` ist `invalid_target`, die Verwaltung zeigt „→ 101 gibt es nicht“, und im Log steht eine Warnung.

Der Text an das Modell ist gegen drei Modelle in sieben Situationen gemessen (28.12.2026, 125 von 126 Antworten richtig). Wer ihn ändert, misst wieder: In einer früheren Fassung versuchte es Haiku 4.5 fast nie noch einmal.

## customTools — Felder

```jsonc
{
  "name": "crm_lookup",            // ^[a-z][a-z0-9_]{0,63}$, eindeutig, keine Built-in-Namen
  "description": "Sucht einen Kunden anhand von Name oder Kundennummer.",
  "parameters": {                   // JSON-Schema der Argumente (geht 1:1 an das LLM)
    "type": "object",
    "properties": {
      "query": { "type": "string", "description": "Name oder Kundennummer" }
    },
    "required": ["query"]
  },
  "endpoint": {
    "url": "https://api.example.com/voice-tools/crm-lookup",
    "method": "POST",              // POST (Default) oder GET
    "headers": { "authorization": "Bearer ${ENV:CRM_API_KEY}" },
    "timeoutMs": 8000               // 500–30000, Default 8000
  },
  "enabled": true
}
```

Anlegen/ändern per `PATCH /api/agents/:id` (Feld `customTools`) oder ab 0.6.2 im Admin-UI.

## Aufruf-Kontrakt (was dein Endpoint bekommt)

**POST** (Default) — JSON-Envelope:

```json
{
  "arguments": { "query": "Meier" },
  "call": {
    "callId": "665f0c…",           // Anruf-ID (= requests-Dokument, transportneutral)
    "callerNumber": "+49151…",     // wer anruft, falls übermittelt (ausgehend: die eigene Nummer)
    "agentId": "664a…",            // DB-Id des Agenten (fehlt beim Default-Agenten)
    "targetNumber": "+49221…",     // angerufene Nummer (eingehend die DDI, ausgehend das Ziel)
    "remoteNumber": "+49151…",     // seit 0.20.0: der Mensch am anderen Ende, in beiden Richtungen
    "agentRef": "cust-7@v12",      // seit 0.19.6: Kennung aus der Antwort des Overlay-Hooks (fehlt ohne Hook)
    "externalRef": "crm-42",       // seit 0.19.6: Feld `externalRef` am Agenten (falls gesetzt)
    "direction": "inbound",        // seit 0.19.6: Richtung des Gesprächs, seit 0.20.0 auch "outbound"
    "channel": "phone",            // seit 0.19.6: "phone" oder "web" (Web-Widget)
    "test": true                   // seit 0.19.6: nur in einer Testsitzung, sonst fehlt das Feld
  }
}
```

**Ausgehende Anrufe** *(0.20.0)*: `callerNumber` bleibt „wer anruft“ und ist dort die eigene Nummer, `targetNumber` das Ziel. Wer die Gegenseite braucht, etwa für eine Kundensuche, nimmt `remoteNumber` — das Feld meint in beiden Richtungen dieselbe Person. Eingehend ist es gleich `callerNumber`.

Seit 0.19.6 stehen im `call`-Block dieselben Kennungen wie in den Ereignissen (`callId` = `call.id`, `agentRef`, `externalRef`). Damit erkennt der Empfänger, zu welchem Gespräch und welcher Fassung des Agenten ein Aufruf gehört. Für bestehende Empfänger kommen nur Felder hinzu; optionale Felder fehlen, statt leer zu sein. `test: true` heißt: Testgespräch, nichts Echtes auslösen (keinen Termin buchen, keine Nachricht verschicken) — das kann nur der Empfänger verhindern.

> `callId` ist hier die **Request-ID** (`_id` des `requests`-Dokuments), aus der sich z. B. `<base>/api/requests/<id>/recording` bauen lässt. Nicht zu verwechseln mit der Kanal-Kennung `channelId` aus dem Overlay-Hook und den Ereignissen (siehe [configuration.md](configuration.md#externe-anbindung-overlay--ereignisse)). Bei Anrufen, die laut Overlay-Hook nicht protokolliert werden (`report: false`), trägt `callId` eine erkennbare Ersatzkennung der Form `unreported:<channelId>` — sie ist bewusst **keine** ObjectId.

**GET** — Argumente flach als Query-Parameter (Nicht-Strings JSON-serialisiert) plus `call_id` und `caller_number`, seit 0.19.6 dazu `call_agent_ref`, `call_external_ref`, `call_direction`, `call_channel` und in einer Testsitzung `call_test=true`, seit 0.20.0 `call_remote_number`:

```
GET /voice-tools/crm-lookup?query=Meier&call_id=665f0c…&caller_number=%2B49151…&call_direction=inbound&call_channel=phone
```

Die neuen Parameter tragen das Präfix `call_`, weil Namen wie `direction`, `channel` oder `external_ref` auch als eigene Argumente eines Werkzeugs vorkommen; ein solches Argument kommt unverändert an. Schickt das Modell selbst einen der `call_`-Parameter mit, wird er verworfen — nur die Engine setzt sie.

**Antwort:** Idealerweise JSON (`2xx`) — das Objekt wird dem LLM als Tool-Ergebnis gegeben. Nicht-JSON-Antworten werden als `{ "result": "<text>" }` gekapselt. Ergebnisse werden bei ~4 kB gekappt (`{"truncated":true,…}`), damit kein Endpoint das LLM-Kontextfenster flutet.

**Fehler:** Non-`2xx`, Timeout oder Netzwerkfehler werfen den Anruf **nie** ab. Das LLM erhält `{ "error": "Tool \"crm_lookup\" fehlgeschlagen: …" }` und kann sich sprachlich herauswinden („Das kann ich gerade nicht nachschlagen …"). Im Anruf-Log erscheint der Function-Call mit `status: "error"`.

## Secrets: `${ENV:NAME}`

Header-Werte und die URL dürfen `${ENV:NAME}`-Platzhalter enthalten. Sie werden **erst beim Aufruf** durch die gleichnamige Umgebungsvariable der Engine ersetzt — API-Keys stehen damit in der `.env`/Deployment-Umgebung, nicht in der Datenbank oder im Admin-UI. Unauflösbare Platzhalter werden zu `""` (Warn-Log); der Endpoint antwortet dann typischerweise 401 — sichtbarer als ein stiller Abbruch.

## Latenz-Hinweis (Dead Air)

Während des Tool-Aufrufs herrscht Stille im Gespräch. **Halte Endpoints < 2 s** (Timeout großzügiger, aber die Ziel-Antwortzeit klein). Bei absehbar langsamen Operationen: sofort antworten (`{"status":"wird_bearbeitet"}`) und das Ergebnis im nächsten Turn nachreichen, oder den Agenten im Prompt anweisen, den Aufruf anzukündigen („Einen Moment, ich schaue nach …" — Ansage läuft, dann erst das Tool aufrufen).

**Spricht der Anrufer in die Wartezeit** *(seit 0.21.3, native Kaskade und `duplex`)*, verstummt die Ansage wie bei jeder Unterbrechung, das Werkzeug läuft aber weiter. Das Modell wird erst gefragt, wenn jedes Ergebnis da ist: Es steht direkt hinter seinem Aufruf, die Worte des Anrufers danach, und der Agent antwortet auf beides in einem Turn. Länger als `timeoutMs` des Werkzeugs dauert das nicht, eine abgelaufene Frist steht als Fehler an der Stelle des Ergebnisses. Spricht der Anrufer noch, wenn das Ergebnis kommt, beginnt die Antwort nach seinem Turn-Ende. Dauert es nach seinen Worten noch, kommt die Warteansage (`fillers`) wie sonst, aber nie in seine Worte hinein. Vorher ging seine Äußerung sofort ans Modell, obwohl der Aufruf noch kein Ergebnis hatte: Claude-Modelle lehnten das ab, samt jeder weiteren Anfrage des Gesprächs, andere Modelle antworteten, ohne das Ergebnis zu kennen.

## MCP-Server als Tool-Quelle

Statt einzelne Endpoints zu pflegen, kann ein Agent komplette **MCP-Server** einbinden (Transport: **Streamable HTTP**; SDK `@modelcontextprotocol/sdk`, Version gepinnt).

```jsonc
{
  "name": "crm",                          // Tool-Präfix: Tools erscheinen als crm_<toolname>
  "url": "https://mcp.example.com/mcp",
  "headers": { "authorization": "Bearer ${ENV:MCP_API_KEY}" },
  "toolFilter": ["search_customer"],       // optional: Whitelist (unpräfixierte Namen); leer = alle
  "timeoutMs": 8000,                       // 500–30000; gilt für Verbindung + Tool-Aufrufe
  "callContext": "none",                   // seit 0.19.6: none | ids | full, siehe unten
  "enabled": true
}
```

**Verhalten:**

- **Tool-Namen** werden mit `<server>_` präfixiert (`crm_search_customer`) — kollisionsfrei zu Built-ins/Custom-Tools und kompatibel zum Zeichensatz der Voice-Provider.
- **Tool-Listen-Cache** (~5 min pro Server-URL und Kopfzeilen, prozessweit): der Call-Aufbau wartet nicht pro Anruf auf `tools/list`; neue Tools eines Servers erscheinen nach spätestens 5 Minuten. Seit 0.19.6 gehören die aufgelösten Kopfzeilen (als Hash) zum Schlüssel: Zwei Agenten mit derselben URL, aber anderem Schlüssel oder Mandanten-Header bekommen getrennte Listen.
- **Lazy Connect:** die Verbindung entsteht erst beim ersten Tool-Aufruf des Gesprächs, lebt für die Call-Dauer und wird im Teardown geschlossen.
- **Fehlertoleranz:** ist der Server beim Call-Aufbau nicht erreichbar, startet der Anruf ohne dessen Tools (Warn-Log) — die Begrüßung verzögert sich nicht. Tool-Fehler (`isError`) werden wie bei HTTP-Tools zum sprechbaren `{error}`-Ergebnis.
- **Ergebnis-Normalisierung:** `structuredContent` wird direkt übernommen, sonst werden die Text-Content-Teile konkateniert; Kappung ~4 kB wie bei HTTP-Tools.
- **Auth v1:** statische Header (mit `${ENV:NAME}`), kein OAuth-Flow.
- **Anrufkontext** *(0.19.6)*: `callContext` legt je Server fest, was er in `_meta` jedes Tool-Aufrufs unter dem Schlüssel `com.jungherz.voice-office-hub/call` erfährt — dieselben Felder wie der `call`-Block der HTTP-Tools. `none` (Vorgabe): nichts. `ids`: `callId`, `agentId`, `agentRef`, `externalRef`, `direction`, `channel`, aber keine Rufnummern. `full`: dazu `callerNumber`, `targetNumber` und seit 0.20.0 `remoteNumber`. Die Vorgabe ist aus, weil MCP-Server oft Dritten gehören und die Rufnummer des Anrufers dort bisher nicht ankam. Das Kennzeichen einer Testsitzung (`{ "test": true }`) geht in **jeder** Stufe mit, auch bei `none`: Es ist keine personenbezogene Angabe, und nur der Server kann verhindern, dass ein Test etwas Echtes auslöst. Der Schlüssel folgt der Regel der MCP-Spezifikation für eigene `_meta`-Schlüssel (Präfix in Reverse-DNS-Schreibweise).

**Latenz-Hinweis:** Für Gesprächs-Tools gilt dieselbe Dead-Air-Regel wie oben — MCP-Server mit trägen Tools (Web-Recherche etc.) lieber per `toolFilter` auf die schnellen Tools begrenzen.

## Werkzeuge aus einer Testsitzung

In einer Testsitzung (seit 0.21.0, siehe [webrtc.md](webrtc.md#entwurf-testen-testsitzung-0210)) darf das Overlay `customTools` und `mcpServers` mitbringen. Diese Werkzeuge kommen nicht vom Betreiber der Instanz, sondern aus dem Entwurf. Deshalb gelten für sie strengere Regeln als für gespeicherte:

- **Keine Platzhalter.** `${ENV:NAME}` bleibt wörtlich stehen und wird nie aufgelöst, die Geheimnisse der Instanz erreichen ein Werkzeug aus dem Overlay nicht. Schlüssel gehören direkt in dessen Kopfzeilen.
- **Nur öffentliche Ziele.** Vor jeder Verbindung prüft die Engine die aufgelösten Adressen. Gesperrt sind Loopback, private Netze (10/8, 172.16/12, 192.168/16, fc00::/7), Link-Local (auch 169.254.169.254), Carrier-NAT, Multicast, Dokumentations- und andere reservierte Bereiche, dazu IPv4-Adressen, die in IPv6 eingebettet sind (`::ffff:…`, NAT64, 6to4). Geprüft wird nach der Namensauflösung und bei jeder Verbindung, also auch nach jeder Umleitung. Löst ein Name auch nur auf eine gesperrte Adresse auf, unterbleibt der Aufruf. Erlaubt sind nur `http` und `https`.
- **URL und Kopfzeilen bleiben geheim.** Sie stehen nicht im Log, nicht am Gespräch und nicht in Ereignissen, protokolliert wird nur der Host. Fehlertexte, die ans Modell gehen, sind um die URL bereinigt.
- **MCP-Server müssen erreichbar sein.** Die Engine fragt sie schon beim Aufbau ab. Ist einer nicht erreichbar oder gesperrt, endet die Testsitzung vor dem Abheben mit `endedReason: "preparation_failed"` und dem Feld `overlay.mcpServers[<i>]`. Ein Entwurf ohne seine Werkzeuge wäre ein anderer als der, den man speichern will. In einer Testsitzung gilt das auch für die gespeicherten MCP-Server des Agenten (Feld `mcpServers[<i>]`).

## Beispiel: Mini-Endpoint (Node)

```js
import { createServer } from "node:http";

createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const { arguments: args, call } = JSON.parse(body || "{}");
    // … Fachlogik (CRM, Kalender, …) — args.query, call.callerNumber stehen bereit
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ found: true, customer: { name: "Meier GmbH", openTickets: 2 } }));
  });
}).listen(8090);
```

Test ohne Telefon: [test/toolset.test.ts](../test/toolset.test.ts) zeigt den kompletten HTTP-Kontrakt (Envelope, GET-Query, `${ENV:}`, Timeout- und Fehlerverhalten) gegen einen lokalen HTTP-Server; [test/mcpToolset.test.ts](../test/mcpToolset.test.ts) dasselbe für MCP gegen einen Mini-MCP-Server (list + call, toolFilter, Cache, getrennte Listen je Kopfzeilen, Anrufkontext in `_meta`, unerreichbarer Server).
