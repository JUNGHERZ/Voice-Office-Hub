# WebRTC-Web-Widget (einbettbares Browser-Softphone)

Seit 0.6.9 kann jeder Agent zusätzlich zu seinen Rufnummern über ein **einbettbares Web-Widget** angerufen werden: Website-Besucher klicken einen Button, der Browser baut per **SIP over WebSocket** (chan_pjsip) einen Anruf zu Asterisk auf, und ab da läuft **exakt der bestehende Telefonie-Pfad** — Stasis → Engine → Voice-Session, inklusive Live-Ansicht, Transkript, Aufnahme, Summary und Metriken. Die Engine wurde dafür nicht angefasst (einzige Ausnahme: das optionale Transkript-Token, s. u.).

## Architektur

```
Kunden-Website                     Appliance
┌──────────────────────┐            ┌──────────────────────────────────────────┐
│ <script widget.js>   │            │ TLS-Proxy (EasyPanel/Traefik, OrbStack …)│
│  └─ Button + iframe ─┼─ https ───▶│   └─ ALLES → Admin-Server (8080)         │
│      /widget/<key>   │            │        ├─ UI / API / Widget-Seiten       │
│                      │── wss ────▶│        └─ /ws ──proxy──▶ Asterisk :8088  │
│  SIP.js (im iframe)  │            │             (loopback, trägt auch ARI)   │
│                      │◀─ SRTP ───▶│ Asterisk: transport-ws → [webrtc-inbound]│
└──────────────────────┘  (ICE,     │  └─ _XXX → Stasis → Engine (unverändert) │
                      10000-10100)  └──────────────────────────────────────────┘
```

**Ein einziger öffentlicher Port (8080) trägt alles** — UI, API, Widget und den SIP-WebSocket: der Admin-Server proxyt `/ws` loopback-intern an Asterisks HTTP-Server durch. Dadurch funktioniert jeder simple TLS-Proxy davor ohne Pfad-Sonderrouten (EasyPanel-Domain, OrbStack-`*.orb.local`, nginx …), und Asterisks HTTP-Server (der auch ARI trägt) bleibt auf `127.0.0.1` gehärtet.

- **Route:** Der Browser wählt die **Pseudo-Durchwahl** des Agenten (`widget.exten`, z. B. `120`). Sie muss auch in `targetNumbers` stehen — dann greift das normale DDI-Routing. Seit 0.6.12 verwaltet der Server beides automatisch: Beim Aktivieren des Widgets wird eine freie 3-stellige Nummer vergeben (bzw. eine vorhandene 3-stellige DDI mitgenutzt) und in `targetNumbers` ergänzt; API-Clients können weiterhin explizit eine `exten` setzen.
- **Eigener Dialplan-Context `[webrtc-inbound]`:** Web-Anrufer können NUR 3-stellige Pseudo-DDIs wählen (kein Echo-Test, keine E.164-Nummern) — begrenzt den Missbrauchsradius. Die Caller-ID wird pro Anruf eindeutig gesetzt (`web-<uniqueid>`): kollidiert nie mit dem Doppel-INVITE-Dedup und ist in der Anrufliste als „Web" erkennbar.
- **Medien:** WebRTC (DTLS-SRTP, ICE) über die **bestehende RTP-Range 10000–10100/udp**; Codecs `opus,ulaw,alaw` (Ubuntu-Asterisk bringt `codec_opus_open_source` mit; Fallback G.711 ist in jedem Browser Pflicht). `WEBRTC_CODECS` übersteuert.

## Aktivierung

1. `.env`: `WEBRTC_ENABLED=true` (Kill-Switch; Default aus — dann existiert weder Transport noch Endpoint, und alle Widget-Endpoints liefern 404).
2. Agent-Formular → Sektion **„Web-Widget"**: aktivieren, erlaubte Websites eintragen, speichern → **Widget-Key** und **Pseudo-Durchwahl** werden server-seitig vergeben (die Durchwahl erscheint danach automatisch unter den Zielrufnummern).
3. Snippet auf der Kunden-Website einbinden (Button unten rechts):

```html
<script src="https://<appliance-domain>/widget.js" data-widget-key="<KEY>" async></script>
```

Optional: `data-position="bottom-left"`. Zum Testen ohne fremde Website: `https://<appliance-domain>/widget-demo.html?key=<KEY>`.

## Sicherheitsmodell (Threat-Model)

Zwei getrennte Schutzschichten — wichtig zum Verständnis:

1. **Wer darf einbetten? → `widget.allowedOrigins`** wird als `Content-Security-Policy: frame-ancestors` auf der iframe-Seite (`GET /widget/<key>`) durchgesetzt. Fremde Websites können das Widget **nicht** einbetten; die Appliance-Domain (`'self'`, Demo-Seite) ist immer erlaubt.
2. **Wer bekommt SIP-Zugangsdaten? → `POST /api/widget/session`** (öffentlich, aber): Kill-Switch, gültiger + aktivierter Key, Origin-Prüfung, Rate-Limits pro IP und pro Key, Deckel für gleichzeitige Web-Anrufe (`WIDGET_MAX_CONCURRENT`). Erst dann liefert er WS-URL + SIP-Credentials.

3. **Wird der Anruf zugelassen? → das Anruf-Token** (0.11.0). `POST /api/widget/session` prägt je Anruf ein Token (`callToken`), merkt sich `Token → Agent` mit kurzer Frist und gibt es zurück; der Client setzt es als SIP-Header `X-Widget-Token`. Beim `StasisStart` löst die Engine es ein: unbekannt, abgelaufen, schon verbraucht oder für einen **anderen** Agenten ausgestellt → der Anruf endet **vor** dem Answer, ohne Gesprächsdatensatz und ohne Kosten. Eine `info`-Zeile nennt den Grund (`missing`, `unknown`, `expired`, `consumed`, `foreign-agent`) — ohne sie sähe ein falsch konfiguriertes Widget aus wie „Anrufer legen sofort auf". Seit 0.18.3 reist mit dem Token auch die **Sprache des Besuchers**: Das Widget sendet `lang` (`navigator.language`) im Rumpf, ersatzweise zählt der `Accept-Language`-Header; ein Vermittler-Backend kann die Sprache seines Besuchers selbst übergeben. Sie dient nur als Vorbelegung der Begrüßung (siehe [configuration.md](configuration.md#begrüßung-in-der-sprache-des-anrufers-070)).

**Dieselbe Liste gilt für beides** (seit 0.10.2). Der Fetch aus einem eingebetteten iframe trägt die Origin der **einbettenden** Seite — ohne diese Kopplung ließe sich das Widget nur auf der Appliance selbst betreiben. Erlaubt sind also die Appliance-Domain und die Einträge aus `widget.allowedOrigins`; alles andere bleibt bei 403. **Leere Liste = unverändertes Verhalten** (nur die Appliance selbst). Die Einträge werden für beide Zwecke gleich gelesen (CSP-Semantik): `https://*.kunde.de` deckt Unterdomänen ab, **nicht** `https://kunde.de` selbst; Schema und Port müssen übereinstimmen. Ein Eintrag, der die Einbettung erlaubt, erlaubt damit auch die Session — und umgekehrt.

Beachte, was das Freischalten bedeutet: Eine gelistete Seite darf SIP-Zugangsdaten abholen, also mit dem Agenten sprechen. Das ist dieselbe Exposure-Klasse wie unten beschrieben — begrenzt durch Rate-Limits, Concurrent-Deckel und Kill-Switch, nicht durch die Liste.

Das SIP-Passwort ist ein **Deployment-Secret** (`WIDGET_SIP_PASSWORD`, sonst pro Container-Start frisch generiert). Seit 0.11.0 reicht es allein aber nicht mehr: Ohne eingelöste Sitzung endet ein Web-INVITE vor dem Answer. **Worst Case bei Leak:** abgewiesene INVITEs — kein Gespräch, keine API-Kosten, kein Datensatz. Echte ephemere SIP-Zugangsdaten je Sitzung wären der direktere Weg, setzen aber dynamische PJSIP-Konfiguration voraus (Realtime oder ein Reload je Sitzung); die Appliance schreibt `pjsip_webrtc.conf` einmal beim Containerstart. Das Anruf-Token erreicht dasselbe Schutzziel ohne dieses Gerüst.

**Wenn `WIDGET_REQUIRE_SESSION=false` gesetzt ist**, gilt der Absatz oben nicht: Dann ist das SIP-Passwort wieder das einzige Merkmal, und ein Angreifer kann mit dem KI-Agenten sprechen (API-Kosten) — dieselbe Exposure-Klasse wie die öffentliche Rufnummer des Agenten. Er kann **nicht** über den Trunk raustelefonieren (der Context kennt keine E.164-Ziele). Gegenmittel: Kill-Switch, Rate-Limits, Container-Neustart (neues Passwort), „Schlüssel rotieren" im Agent-Formular (macht geleakte Embed-Keys wertlos).

**Restrisiko, bis 0.10.x:** Mit den SIP-Credentials waren alle 3-stelligen Extens im `[webrtc-inbound]`-Context wählbar — also auch andere Agents. Wo je Agent abgerechnet wird, war das eine Kostenverschiebung zwischen Mandanten. Die Sitzungsbindung schließt das: Ein Token gilt für **den** Agenten, für den es ausgestellt wurde. Mit `WIDGET_REQUIRE_SESSION=false` besteht das Restrisiko fort — Passthrough-Agents (deren ausgehendes Bein Geld kostet) sollten dann keine 3-stellige Exten tragen, solange das Widget aktiv ist.

### Aufruf aus einer fremden Seite (CORS)

Die Widget-Endpunkte antworten mit `Access-Control-Allow-Origin: <origin>` und `Vary: Origin`, **wenn** der Origin des Aufrufers in `widget.allowedOrigins` des zugehörigen Agenten steht (0.11.1) — für den Session-Endpunkt, den Transkript-Abruf und den Strom gleichermaßen. Ohne diese Kopfzeile hält der Browser die Antwort zurück, gleich was serverseitig erlaubt ist; die Origin-Freigabe aus 0.10.2 wäre aus einer eingebetteten Seite heraus also wirkungslos geblieben. Dem eigenen Widget fällt das nicht auf, weil es same-origin im iframe der Appliance läuft.

Der Session-Endpunkt beantwortet zusätzlich den Preflight (`OPTIONS`), den ein POST mit `application/json` auslöst. Dort ist der Widget-Schlüssel noch unbekannt — ein Preflight trägt keinen Rumpf —, die Vorabfrage wird deshalb unspezifisch beantwortet. Das gibt nichts preis: Ob die eigentliche Antwort gelesen werden darf, entscheidet deren eigene Kopfzeile, und die kennt den Agenten. Credentials werden nicht verwendet.

### Sitzung über einen Vermittler statt aus dem Browser

Wird die Sitzung serverseitig geholt — damit der Widget-Schlüssel den Browser nie erreicht —, zählt `WIDGET_SESSION_RATE_IP` nicht mehr Besucher, sondern Worker: Aus „10 pro Minute und Besucher" wird „10 pro Minute für die ganze Appliance". Deshalb wertet `POST /api/widget/session` optional den Header `x-api-key` aus (derselbe Schlüssel wie für die Management-API). Stimmt er, **entfällt die IP-Prüfung** — ein authentifizierter Aufrufer ist ein Vermittler, kein Besucher, und bringt sein eigenes Gate mit.

Was **bleibt**: der Deckel je Widget-Schlüssel (`WIDGET_SESSION_RATE_KEY`, wirkt je Agent und ist damit die passende Größe für einen Vermittler), `WIDGET_MAX_CONCURRENT`, der Kill-Switch, die Origin-Prüfung und die Sitzungsbindung. Ohne den Header ändert sich nichts; ein **falscher** Header steht wie gar keiner.

Zwei Punkte dazu:

- Ein Server-zu-Server-Aufruf schickt keinen `Origin`, und ohne diesen Header lässt der Endpunkt seit jeher durch — ein Vermittler braucht also **keinen** Eintrag in `allowedOrigins`. Schickt sein HTTP-Client doch einen, muss der Wert gelistet sein (sonst 403, und der Fehler wird beim Schlüssel gesucht).
- `ADMIN_API_KEY` ist der volle Management-Schlüssel. Ein eigener, schmalerer wäre sauberer, wäre hier aber Fassade: Wer Agenten samt `widget.allowedOrigins` über die API anlegt, hält ihn ohnehin. Ein zweites Geheimnis brächte keine Trennung, nur eine zweite Rotationspflicht.

### Entwurf testen: Testsitzung (0.21.0)

Ein Vermittler mit `x-api-key` kann eine Sitzung als **Testsitzung** holen, um einen Entwurf zu sprechen, bevor er gespeichert ist. Der Anruf läuft wie jeder Web-Anruf über das Widget, der Agent dafür kommt aber aus dem Overlay-Hook (`RESOLVER_URL`, siehe [configuration.md](configuration.md#konfigurations-overlay-pro-anruf-agentresolve)): Der gespeicherte Agent liefert nur die Grundwerte, der Entwurf steht im Overlay. Ohne gültigen `x-api-key` wird `test` ignoriert, die Sitzung ist dann eine gewöhnliche.

```http
POST /api/widget/session
x-api-key: <ADMIN_API_KEY>
Content-Type: application/json

{ "key": "<widget.key>",
  "test": true,
  "direction": "outbound",      // optional: einen ausgehenden Anruf nachstellen
  "firstSpeaker": "callee" }    // optional: der Browser spricht zuerst (nur mit "outbound")
```

Die Antwort trägt zusätzlich `"test": true`, bei nachgestelltem ausgehendem Anruf auch `"direction": "outbound"`. Fehlt etwas, das eine Testsitzung braucht, lehnt der Endpunkt gleich ab, statt den gespeicherten Agenten sprechen zu lassen:

| Status | `error` | Grund |
|---|---|---|
| 409 | `resolver_not_configured` | kein `RESOLVER_URL`: Ohne Hook gibt es keinen Entwurf. |
| 409 | `session_required` | `WIDGET_REQUIRE_SESSION=false`: Ohne eingelöste Sitzung trägt der Anruf kein Test-Kennzeichen. |
| 400 | `invalid_session` | `firstSpeaker: "callee"` ohne `direction: "outbound"` (`errors: [{field: "firstSpeaker", reason: "requires_outbound"}]`). |
| 400 | `unsupported` | `firstSpeaker: "callee"` bei einem Agenten mit Deepgram-Voice-Agent; das geht nur mit der nativen Kaskade. |

**Fail-closed.** Ein normaler Anruf läuft weiter, wenn der Hook ausfällt (fail-open). In einer Testsitzung spricht der gespeicherte Agent dagegen nie. Der Hook bekommt im Umschlag zusätzlich `"test": true` und bei nachgestelltem ausgehendem Anruf `"direction": "outbound"`. Scheitert der Versuch, bevor jemand spricht, legt die Engine das Gespräch trotzdem an, hebt nicht ab und beendet es mit einem Grund:

| `endedReason` | wann |
|---|---|
| `resolver_unavailable` | Hook nicht erreichbar, Timeout, Nicht-200, unlesbare Antwort oder unbekanntes `verdict` |
| `resolver_rejected` | `verdict: "reject"` |
| `invalid_overlay` | ein Overlay-Feld ist unbekannt oder ungültig. Im normalen Anruf wird es verworfen, hier bricht es ab. |
| `preparation_failed` | ein MCP-Server ist beim Aufbau nicht erreichbar, oder der Agent ist eine Durchleitung (`mode`) |

**Mehr Felder im Overlay.** In einer Testsitzung darf das Overlay außer den üblichen Feldern auch `customTools`, `mcpServers`, `idlePrompts`, `ambience`, `summary` und `recording` setzen, also den ganzen Entwurf. Für Werkzeuge daraus gelten strengere Regeln als für gespeicherte: keine `${ENV:…}`-Platzhalter, nur öffentliche Ziele, URL und Kopfzeilen bleiben geheim (Details in [tools.md](tools.md#werkzeuge-aus-einer-testsitzung)).

**Grund im Browser.** Bei Testsitzungen liefern `GET /api/widget/call/<token>` und der Strom zusätzlich `test: true`, nach dem Ende `endedReason` und, wenn es um Felder geht, `errors: [{field, reason}]`. Das sind nur Feldnamen, nie Werte. Das gilt auch bei abgeschaltetem `widget.showTranscript` (dann ohne Turns) und auch, wenn nie ein Gespräch zustande kam. Kam der Anruf gar nicht bei der Engine an, bleibt es bei 404.

```
event: status
data: {"status":"failed","test":true,"endedReason":"invalid_overlay","errors":[{"field":"overlay.speak.provider","reason":"enum"}]}
```

**Keine Spuren.** Eine Testsitzung zählt in keiner Statistik (Übersicht und Kennzahlen je Agent), schreibt keine Übersetzungen und kein Anrufer-Gedächtnis und wird nur aufgenommen, wenn das Overlay `recording.enabled: true` setzt. In der Anrufliste steht sie mit dem Abzeichen „Test“. Jedes Ereignis trägt `call.test: true`, `call.failed` dazu `call.errors`. HTTP-Werkzeuge sehen `call.test: true` im Umschlag, MCP-Server in `_meta`, auch bei `callContext: "none"`.

**Ausgehenden Anruf nachstellen.** Mit `direction: "outbound"` führt der Entwurf das Gespräch wie einen ausgehenden Anruf: Lagehinweis im Prompt, die Begrüßung muss ankommen, Werkzeuge sehen `direction: "outbound"`, und legt der Browser auf, endet das Gespräch mit `endedReason: "callee"`. Mit `firstSpeaker: "callee"` wartet der Agent, bis der Browser zuerst spricht, wie bei einem echten Anruf, bei dem sich die angerufene Person zuerst meldet. Schweigt er, begrüßt der Agent nach 3 Sekunden; eine andere Frist (`firstSpeakerWaitMs`) gibt es nur am Auftrag. Gewählt wird dabei nichts, der Browser spielt die angerufene Seite.

## Live-Transkript im Widget (optional)

Das Widget kann das Gespräch live mitschreiben (einklappbares Panel „Transkript anzeigen"), abschaltbar pro Agent (`widget.showTranscript`). Mechanik: Das Widget generiert pro Anruf ein 128-bit-Token und sendet es als SIP-Header `X-Widget-Token`; der Dialplan reicht es als drittes Stasis-Argument durch, die Engine speichert es am Request. `GET /api/widget/call/<token>` liefert dann Status + Transkript-Turns (Polling alle 2 s) — nur für laufende Anrufe plus 120 s Nachlauf, rate-limitiert, Token nie erratbar.

### Als Strom statt im Raster (0.11.1)

`GET /api/widget/call/<token>/stream` liefert dieselben Turns als **Server-Sent-Events**, sobald sie entstehen:

```
event: turn
data: {"t":12.4,"end":14.9,"speaker":"agent","text":"Guten Abend, hier ist …"}

event: status
data: {"status":"completed"}
```

Jedes `turn`-Ereignis trägt den Turn-Index als `id:`; beim automatischen Reconnect schickt der Browser ihn als `Last-Event-ID` zurück, und der Strom setzt lückenlos fort. Nach dem Gesprächsende kommt ein `status`-Ereignis, dann schließt der Strom. Der Polling-Endpunkt bleibt unverändert bestehen und ist der Rückfall (das mitgelieferte Widget wechselt selbsttätig dorthin, wenn `EventSource` fehlt oder der Strom endgültig abbricht).

SSE und nicht WebSocket, weil es eine Einbahnstraße ist und gewöhnliches HTTP bleibt: Es läuft über denselben Port und denselben TLS-Proxy wie alles andere — dieselbe Begründung wie beim Single-Port-Design.

Zwei Dinge, die man wissen sollte:

- **Die Turns kommen satzweise, nicht wortweise.** Gespeichert wird ein Turn, wenn er steht (beim Agenten, sobald das Modell fertig geschrieben hat — also kurz **vor** dem Ton; beim Anrufer beim End-of-Turn). Zwischenergebnisse gibt es in der Sprachkaskade, sie werden aber bewusst nicht persistiert und stehen deshalb auch nicht im Strom. Ein schnellerer Takt ändert daran nichts.
- **Ein Strom belegt eine HTTP/1.1-Verbindung.** Browser erlauben davon rund sechs je Domain. Für ein Widget mit einem Strom je Seite ist das reichlich; wer viele Ströme parallel öffnet, sollte es wissen.

## Sprech-Animation

Der „Orb" im Widget pulsiert **echt pegelgesteuert**: ein Web-Audio-`AnalyserNode` misst das Agent-Audio (ein zweiter dezent das eigene Mikrofon — kleiner Punkt). Der schwebende Button der Kundenseite erhält per postMessage nur grobe Zustände (`idle/connecting/in-call/agent-speaking`) — nie Audio oder Inhalte. `prefers-reduced-motion` wird respektiert.

## Betrieb

### Lokal (OrbStack)

`WEBRTC_ENABLED=true` in der `.env`, Container neu bauen/starten — mehr nicht: `/ws` läuft über den normalen Admin-Port 8080. Demo per `http://localhost:8080/widget-demo.html?key=<KEY>` (Chrome erlaubt Mikrofon auf localhost) **oder** über die OrbStack-HTTPS-Domain `https://voh-appliance.orb.local/widget-demo.html?key=<KEY>` — dank Single-Port-Design funktioniert auch dieses TLS-Tunneling ohne Zusatzkonfiguration.

### Produktion (EasyPanel/Traefik)

- **Kein neuer Host-Port, keine Sonderroute.** Die bestehende Domain (→ interner Port 8080) reicht — `/ws` proxyt der Admin-Server selbst. `/ari` bleibt komplett intern (Asterisks HTTP-Server hört weiter nur auf 127.0.0.1).
- **Medien:** Die RTP-Range 10000–10100/udp ist für den Trunk bereits **host-mode** publiziert — WebRTC nutzt dieselbe Range. `PUBLIC_IP` muss gesetzt sein (ICE/SDP), sonst droht einseitiges Audio.
- **Komprimierung:** Widget-Seite und sip.js packt die Appliance selbst (Brotli oder gzip, seit 0.19.3). Beim ersten Öffnen lädt der Browser 207 statt 901 KB, denn sip.js besteht aus 191 Modulen. Der Proxy muss dafür nichts tun.
- **Verifikation nach Redeploy:** `pjsip show transports` (transport-ws), `http show status` (/ws-Handler), `curl -i https://<domain>/ws` → 426; Browser-Test mit `chrome://webrtc-internals` (Candidate-Pair = `PUBLIC_IP:10000-10100`).

### Grenzen / Ausbaustufen

- **TURN:** Besucher hinter symmetrischem NAT/UDP-blockenden Firewalls (~5–10 %) scheitern ohne TURN-Server. V1 nutzt STUN (`WIDGET_STUN_SERVER`); ein TURN-Eintrag ist eine dokumentierte Ausbaustufe (die `iceServers`-Liste der Session-Antwort ist der Andockpunkt).
- **Ephemere SIP-Credentials** (statt Deployment-Passwort) und ein Engine-seitiges Admission-Control pro Agent sind spätere Härtungsstufen.

## ENV-Referenz

| Variable | Default | Zweck |
| --- | --- | --- |
| `WEBRTC_ENABLED` | `false` | Kill-Switch für Transport, Endpoint und alle Widget-Endpoints. |
| `WIDGET_SIP_PASSWORD` | *(generiert)* | Deployment-SIP-Passwort des Widget-Endpoints; leer = pro Container-Start frisch. |
| `WIDGET_SIP_USER` | `webwidget` | SIP-Benutzer des Widget-Endpoints. |
| `WEBRTC_CODECS` | `!all,opus,ulaw,alaw` | Codec-Liste des Endpoints (bei Opus-Problemen: `!all,ulaw,alaw`). |
| `WIDGET_STUN_SERVER` | Google-STUN | ICE-Server für den Browser. |
| `WIDGET_WS_URL` | *(leer)* | Feste WS-URL (Sonder-Proxys); leer = aus dem Request-Host abgeleitet. |
| `WIDGET_MAX_CONCURRENT` | `5` | Max. gleichzeitige Web-Anrufe. |
| `WIDGET_SESSION_RATE_IP` / `_KEY` | `10` / `30` | Session-Anfragen pro Minute (IP / Key). Der IP-Deckel entfällt bei gültigem `x-api-key` (siehe „Sitzung über einen Vermittler"). |
| `WIDGET_REQUIRE_SESSION` *(0.11.0)* | `true` | Web-Anruf nur mit eingelöster Sitzung. `false` = Verhalten vor 0.11.0 (Notausgang für einen Fremdclient, der das Anruf-Token noch nicht mitschickt). |
| `WIDGET_SESSION_TTL_SEC` *(0.11.0)* | `300` | Wie lange eine ausgestellte Sitzung auf ihr INVITE warten darf. Zwischen beidem liegt die Mikrofon-Freigabe des Browsers — knapper anzusetzen lässt echte Anrufe an der Nachfrage scheitern. |
| `WIDGET_STREAM_INTERVAL_MS` *(0.11.1)* | `250` | Takt des Transkript-Stroms. Ein Nachschlag je Takt für **alle** offenen Ströme zusammen. |
| `WIDGET_STREAM_MAX` *(0.11.1)* | `50` | Gleichzeitig offene Transkript-Ströme; darüber 503. |
