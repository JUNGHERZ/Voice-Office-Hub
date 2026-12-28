# Architektur

## Überblick

Ein telefonisch erreichbarer KI-Voice-Agent. Eingehende Anrufe laufen über **Asterisk** (per **ARI**) in die **Node.js/TypeScript**-Komponente, die pro Anruf eine Session gegen die **Deepgram Voice Agent API** (`wss://agent.deepgram.com/v1/agent/converse`) orchestriert. Deepgram übernimmt die komplette Sprach-Pipeline (Listen → Think → Speak). Das LLM (Think) und die Post-Call-Summary hängen an **Requesty.ai** (OpenAI-kompatibel); optional ist ein von Deepgram integriert gehostetes Modell wählbar.

```
PSTN ──► Asterisk ──(Stasis: voice-office-hub)──► ARI (WebSocket) ──► Node-Kern
            │                                                       │
            │   externalMedia (AudioSocket/TCP, slin 8 kHz)         ├─► Deepgram Voice Agent (WS)
            │◄──────── Audio (bidirektional) ──────────────────────┤        │ Think → Requesty.ai
                                                                    ├─► MongoDB (requests, agents)
                                                                    └─► GridFS (Audio-Aufnahmen)
```

> **Media-Transport (entschieden):** `externalMedia` läuft über **AudioSocket** (TCP) statt RTP — ein simpler Frame-Header (`[Typ][Länge][payload]`), keine RTP-/Payload-Type-Fallen, zuverlässig. Ein persistenter TCP-Server ordnet Verbindungen per **UUID** dem Anruf zu ([src/ari/audiosocketServer.ts](../src/ari/audiosocketServer.ts)). Der RTP-Pfad ([media.ts](../src/ari/media.ts)) bleibt als Alternative über `MEDIA_TRANSPORT=rtp` bestehen.

Alles läuft in **einem Docker-Container** (Asterisk + Node-Kern + MongoDB + Node-Admin-UI/API), orchestriert von `supervisord`. Dasselbe Image dient lokal (OrbStack) wie in Produktion — der Unterschied steckt allein in der `.env`. (Python wurde entfernt — die Admin-UI läuft jetzt auf Node.)

> **Trade-off (bewusst):** App + DB (+ optional Asterisk/UI) in einem Container ist untypisch (Backups/Scale/Updates gröber). Das ist eine bewusste Produkt-/Appliance-Entscheidung. Für sauberere Persistenz kann `MONGO_URI` auf ein externes (repliziertes) Set zeigen (`USE_LOCAL_MONGO=false`).

## Pro Anruf: drei gekoppelte Streams

1. **ARI-Control** — ein WebSocket vom Node-Kern zu Asterisk (Events `StasisStart`/`StasisEnd`, REST für answer/bridge/externalMedia/dial/record).
2. **Media-Bridge** — Audio Asterisk ↔ Node über einen `externalMedia`-Kanal ([src/ari/media.ts](../src/ari/media.ts)).
3. **Voice-Session** — provider-neutral über das Interface `VoiceAgentSession` ([src/voice/types.ts](../src/voice/types.ts)); die Factory ([src/voice/factory.ts](../src/voice/factory.ts)) wählt die Implementierung anhand von `agent.voiceProvider`. Aktuell implementiert: **Deepgram** ([src/deepgram/agentSession.ts](../src/deepgram/agentSession.ts)) und **`native` (0.6.10)** — die eigene STT→LLM→TTS-Kaskade ([src/native/nativeSession.ts](../src/native/nativeSession.ts)): Flux-Streaming-STT (modellintegriertes Turn-Taking) → Requesty-LLM (SSE, Tool-Calling) → Aura-2- **oder** ElevenLabs-Streaming-TTS, mit Satz-Overlap (Sprechen beginnt, während das LLM noch schreibt) und zweischichtiger Barge-in-Quarantäne (Server-Clear + Turn-Generationszähler). Geplant: ElevenLabs-S2S, OpenAI Realtime, xAI Grok.

## Zwei Nähte (Erweiterungspunkte)

Der `callHandler` orchestriert zwischen zwei bewusst schmal gehaltenen Schnittstellen:

Seit 0.13.0 gibt es einen dritten, **experimentellen** Pfad `duplex`. Er nutzt dieselbe Kaskade wie `native` und schaltet ihr eine **Gesprächsführung** (`src/duplex/controller.ts`) vor, die ein von Flux gemeldetes Turn-Ende zurückhalten darf, wenn der Satz unfertig klingt; spricht der Anrufer weiter, werden beide Teile zu einem Nutzerturn zusammengeführt. Bewusst **kein** zweiter Orchestrator: `holdOff` verzögert nur den Start und passt damit in die bestehende Turn-Maschine — die Naht ist ein injizierter Rückruf (`turnGate`), wie `FillerLocalizer` und `pendingPlayoutMs`. Ein eigener Orchestrator wird erst nötig, wenn der Agent WÄHREND des Zuhörens sprechen soll, weil sich dort die Invariante umkehrt (heute: höchstens ein lebender Turn, jeder Abbruch macht alles Nachgelagerte ungültig).

- **Provider-Naht rechts — `VoiceAgentSession`** (`src/voice/types.ts`): Konstruktion ist inert, `start()` verbindet; Events `audio`, `conversationText`, `functionCallRequest`, `userStartedSpeaking`, `error` …; Methoden `sendAudio`, `sendFunctionResponse`, `injectMessage`, `close`. Encoding, KeepAlive und Wire-Format sind Sache des Adapters. Hier docken weitere Voice-Plattformen an — der callHandler bleibt unverändert.
- **Transport-Naht links — `CallMedia`** (`src/ari/callHandler.ts`): `start()`, `on("audio")`, `sendAudio()`, `flush()`, `pendingMs?()`, `close()` — rohes PCM in 20-ms-Frames. Erfüllt von `MediaSession` (AudioSocket) und `MediaBridge` (RTP); ein nativer WebRTC-/Web-Ingress (ohne Asterisk) wäre eine dritte Implementierung dieser Schnittstelle. Das **Web-Widget (0.6.9)** braucht sie nicht: Es geht als Browser-Softphone über Asterisk selbst (SIP over WebSocket → `[webrtc-inbound]` → Stasis) — der komplette Engine-Pfad bleibt identisch, siehe [docs/webrtc.md](webrtc.md).

Innerhalb der nativen Kaskade gibt es eine dritte, kleinere Naht:

- **TTS-Naht — `TtsStreamLike`** (`src/native/types.ts`): `sendText`, `flush`, `clear`, `close` plus Events `audio`, `flushed`, `error`, `close`. Welcher Adapter gebaut wird, entscheidet die Tabelle in `src/native/ttsFactory.ts` anhand von `speak.provider` (Manifest: `src/tts/catalog.ts`). Socket-Anbieter (Aura, ElevenLabs) implementieren sie direkt; Request-pro-Satz-Anbieter (Voxtral über HTTP/SSE) über die Basisklasse `src/native/ttsHttp.ts`, die Reihenfolge, Flush- und Barge-in-Semantik herstellt. Anbieter mit abweichender Sample-Rate resampeln im Adapter (`src/audio/resample.ts`), damit die Zusage „rohes PCM im systemweiten Format" an der Adaptergrenze intakt bleibt und Orchestrator, callHandler und Medienpfad unberührt sind. Details und DSGVO-Einstufung: [docs/tts-provider.md](tts-provider.md).

Seit 0.12.0 hängt an dieser Naht die **Sprechuhr** (`src/native/speechClock.ts`): Sie bildet die Abspielposition (`CallMedia.pendingMs()`) auf eine Textposition ab, damit nach einem Barge-in der tatsächlich gehörte Teil in Historie und Transkript landet statt gar nichts. Sie liegt bewusst in der `NativeSession` und nicht im Adapter — nur die Session kennt die Turn-Grenze, und nur so ist das Verhalten von der Wahl der Sprachausgabe unabhängig. Adapter, die ihre Ausgabe stückweise zuordnen können, melden `segment(text)` (die HTTP-Basisklasse tut das im Head-of-Line-Emitter, wo ein Auftrag exakt einem Satz entspricht); alle anderen werden über die gemessene Sprechrate geschätzt. Anbieter mit serverseitigem Truncate setzen `reportsSpokenText` und melden selbst. Seit 0.19.9 bestätigt jede Flush-Quittung (`flushed`) den bis dahin erzeugten Stand (`markSynthesized`): Ist dieses Audio abgespielt und kam kein Text mehr dazu, gilt die Einheit als vollständig gehört, auch wenn die geschätzte Rate etwas anderes sagt. Seit 0.20.1 entscheidet sie bei ausgehenden Anrufen auch, ob die Begrüßung angekommen ist.

Seit 0.20.3 trägt die Sprechuhr auch die **Kollisionsbremse**, in beiden Richtungen. Fällt die Gegenseite einem Beitrag ins Wort, bevor eine Sekunde davon erklungen ist, zählt das als Kollision (`COLLISION_HEARD_MS`). Ein Abbruch, bevor überhaupt Audio ausging, zählt nicht: Dann hat die Gegenseite nichts überfahren. Nach zwei Kollisionen in Folge (`COLLISION_STREAK`) spekuliert die Session nicht mehr auf das vorläufige Turn-Ende. Nach dem endgültigen wartet sie eine Zufallspause von 300 bis 800 ms (`COLLISION_PAUSE_MIN_MS`/`_MAX_MS`), bevor sie das Modell überhaupt fragt. Spricht die Gegenseite in diese Pause, hat sie den Vortritt, und die Antwort bleibt geschuldet, bis sie ausgeredet hat. Ein Beitrag, der ganz oder mindestens eine Sekunde lang erklang, löst die Bremse. Anlass war ein Testanruf, bei dem ein KI-Assistent abnahm: Beide brachen sofort ab, sobald der andere sprach, und setzten fast gleichzeitig wieder an. Der Assistent tat das 0,6 bis 0,9 s nach seinem Satzende, der Agent nach 0,13 bis 0,5 s. Sieben Kollisionen in vierzehn Sekunden, bis die Begrüßung durchkam. Die Pause ist zufällig, damit zwei gleich gebaute Agenten nicht im Takt weiter kollidieren.

**Werkzeug-Wartezeit (0.21.3).** Die Historie (`src/native/history.ts`) stellt ein Ergebnis immer direkt hinter seinen Aufruf, auch wenn es erst nach Worten des Anrufers kommt, und kennt die offenen Aufrufe (`pendingToolCalls`). Solange einer offen ist, geht keine Anfrage an das Modell, auch keine spekulative. Die Sperre sitzt am Einstieg jedes Turns, nicht an den einzelnen Wegen dorthin. Fällt der Anrufer einer Werkzeugrunde ins Wort, ist die Runde wie bei jedem Barge-in verworfen, die Antwort auf ihr Ergebnis aber geschuldet: Sie beginnt, sobald jedes Ergebnis steht und der Anrufer ausgeredet hat, auch wenn er nichts Verständliches sagte. `end_call` bleibt offen, danach wird aufgelegt. Nach einer erfolglosen Weiterleitung ersetzt die Ansage die Antwort wie bisher. Das trägt, weil jedes Werkzeug ein Ergebnis liefert: Der Dispatcher wirft nie, HTTP-Werkzeuge und MCP-Server haben eine Frist (`timeoutMs`, 0,5 bis 30 s), und während eine Weiterleitung klingelt, hört der Agent nicht zu.

**Gesprächssprache (0.21.11).** Sie hat eine Quelle, den `CallLocalizer` (`src/llm/callLocalizer.ts`). Er urteilt per LLM-One-Shot über die ersten Sätze des Anrufers. Sprechen Anrufer und Assistent danach erkennbar dieselbe Sprache, gilt sie sofort und schlägt den One-Shot. Was er feststellt, schreibt er ans Gespräch und benutzt es für die Ansagen; der callHandler reicht es über `setConversationLanguage` an die Session, die damit den Hinweis der Spracherkennung und die Sprachausgabe nachführt. Für die Sprachausgabe zählt zuerst der Text selbst (`src/native/spokenLanguage.ts`): Jedes `sendText` trägt die Sprache, in der der Satz geschrieben ist, die Gesprächssprache füllt nur die Lücken. So stimmt schon die erste Antwort, und auch bei Agenten mit fester Sprache, bei denen der Localizer ruht. Welcher Anbieter die Angabe braucht, weiß nur dessen Adapter; heute wertet sie KugelAudio aus.

Beide Nähte werden von den Call-Lifecycle-Tests ([test/callLifecycle.test.ts](../test/callLifecycle.test.ts)) mit Fakes belegt — der komplette Anruf-Pfad läuft dort ohne Asterisk, Cloud oder DB.

## Anruf-Lifecycle (Modus „agent")

Siehe [src/ari/callHandler.ts](../src/ari/callHandler.ts):

1. `StasisStart` (Args: DDI + CallerID) → Agent per DDI auflösen ([agentResolver.ts](../src/ari/agentResolver.ts)), `requests`-Dokument anlegen.
2. Kanal `answer()`, Mixing-Bridge erstellen, Kanal hinein.
3. `externalMedia`-Kanal erzeugen (AudioSocket/TCP, UUID-gebunden) → in die Bridge.
4. Voice-Session über die Factory erzeugen (`agent.voiceProvider`, Default Deepgram); der Deepgram-Adapter baut daraus die `Settings` ([settings.ts](../src/deepgram/settings.ts)). Verbunden wird erst per `session.start()` nach kompletter Event-Verdrahtung.
5. Audio-Bridging: Anrufer→Session und Session-TTS→Anrufer.
6. Events:
   - `ConversationText` → Turn `{ t, speaker, text }` an `requests.transcript` (`$push`).
   - `FunctionCallRequest` → Tool ausführen ([tools/](../src/tools/)) → `FunctionCallResponse`.
   - `UserStartedSpeaking` → Barge-in (TTS-Puffer verwerfen).
7. `StasisEnd`/Hangup → Aufnahme stoppen + in GridFS, Session schließen, Request finalisieren.
8. Falls `summary.enabled`: Post-Call-Summary via Requesty ([llm/summarize.ts](../src/llm/summarize.ts)).

## Ausgehende Anrufe (0.20.0)

API und Engine teilen nur die Datenbank, deshalb ist der Auftrag ein `requests`-Dokument mit `direction: "outbound"` und Status `queued`, ohne `startedAt`. Die API legt es an ([outbound/service.ts](../src/outbound/service.ts), Prüfung in [outbound/order.ts](../src/outbound/order.ts) und [outbound/numbers.ts](../src/outbound/numbers.ts)) und setzt höchstens `outbound.cancelRequestedAt`. Alle Zustandswechsel schreibt die Engine.

1. **Auftragstakt** ([outbound/worker.ts](../src/outbound/worker.ts), nur bei `OUTBOUND_ENABLED`): alle `OUTBOUND_POLL_MS` verfallene und abgebrochene Aufträge beenden, laufende Abbrüche weiterreichen und bis `OUTBOUND_MAX_CONCURRENT` neue Aufträge atomar beanspruchen (`queued` → `preparing`). Ein Change Stream bräuchte ein Replica Set, das die Appliance mit einer einzelnen MongoDB nicht hat.
2. **Vorbereitung** ([outbound/call.ts](../src/outbound/call.ts) → `prepareOutboundCall` in [callHandler.ts](../src/ari/callHandler.ts)): Auftrag erneut prüfen, Spracherkennung, Begrüßung und Werkzeuge (MCP streng). Eingehend entsteht das im Rufton, ausgehend vor dem Wählen.
3. **Wählen** ([outbound/dial.ts](../src/outbound/dial.ts)): `in_progress` mit `startedAt` und Kanal-ID wird geschrieben, bevor das Originate über den Trunk geht. Die Annahme kommt als `StasisStart` mit `outbound,<id>`; [ariClient.ts](../src/ari/ariClient.ts) reicht diese Kanäle nicht an den Eingangsweg weiter. Ein Ende vor der Annahme wird aus dem Q.850-Code gedeutet, die Klingeldauer misst eine eigene Uhr.
4. **Gespräch:** `runOutboundCall` führt denselben `runAgentCall` wie eingehend, nur ohne Request-Anlage, Rufton, Begrüßungserzeugung, `answer()` und Toolset-Bau — all das liegt schon vor. Seit 0.20.1 kommen zwei Dinge hinzu. Der Gesprächs-Prompt bekommt einen festen Lagehinweis ([outbound/promptHint.ts](../src/outbound/promptHint.ts)), damit das Modell weiß, dass es selbst angerufen hat. Seit 0.20.2 nennt er die tatsächlich gesprochene Begrüßung als eigene Vorstellung und verbietet, die Identität der Gegenseite oder einen ungenannten Anlass zu übernehmen. Der Wortlaut ist gegen die Modellkette gemessen, Änderungen daran gehören wieder gemessen. Und die native Kaskade wiederholt eine Begrüßung, die unterbrochen wurde, ehe sie ankam (laut Sprechuhr weniger als 60 % erklungen), einmal nach dem nächsten Turn-Ende der Gegenseite, statt einen freien LLM-Turn zu starten. Der gebündelte Provider führt seine Begrüßung selbst, dort wirkt nur der Lagehinweis. Der Platz im Auftragstakt wird erst nach dem Aufräumen frei.

**Mailbox (0.21.2):** Ein Auftrag mit `voicemail` setzt `firstSpeaker: "callee"` und reicht den Plan über `runOutboundCall` und die Fabrik an die native Kaskade. Dort ist die Erkennung eine kleine Zustandsmaschine in [nativeSession.ts](../src/native/nativeSession.ts): `listening` (wer hat abgehoben?), `waiting` (Mailbox erkannt, ihre Ansage läuft), `delivering` (die Nachricht läuft, kein Barge-in, kein LLM). Entschieden wird an den Turns der Gegenseite mit den Wendungen aus [outbound/voicemail.ts](../src/outbound/voicemail.ts), im Zweifel für den Menschen. Nach der Entscheidung „Mensch“ bleibt bis zum nächsten Turn-Ende gemerkt, was vorher gesagt wurde: Fällt dieser Turn in die laufende Begrüßung (Sprechuhr: nicht ganz erklungen) und klingt alles zusammen nach einer Mailbox, wechselt die Sitzung doch noch nach `waiting`, statt die Begrüßung zu wiederholen. Verrät dieser Turn noch nichts, bleibt der Verdacht seit 0.21.7 während der Wiederholung bestehen. Für das Ende der Ansage zählt neben Sprache auch der Pegel des Eingangs-Audios, denn den Piepton meldet die Spracherkennung nicht. Die Sitzung meldet die Schritte als Ereignis `voicemail`; der callHandler setzt ab `detected` den Grund `voicemail` und sperrt die Stille-Leiter, nach `message` legt er über denselben Drain auf wie nach `end_call`, nach `hangup` sofort.

**Wartezeit auf das erste Wort (0.21.7):** `firstSpeakerWaitMs` am Auftrag ersetzt die Vorgabe von 3 Sekunden, nach der die Kaskade in die Stille hinein begrüßt; Grenzen und Vorgabe stehen in [outbound/firstSpeaker.ts](../src/outbound/firstSpeaker.ts). Bei einer kürzeren Frist führt die Sitzung den Pegel des Eingangs-Audios mit. War kurz vor dem Ablauf etwas zu hören, stellt sie den Zeitgeber noch einmal bis zur Vorgabe, denn die Spracherkennung meldet ein Wort erst 0,3 bis 1,2 s nach seinem Beginn. Messwerte: [configuration.md](configuration.md#wartezeit-auf-das-erste-wort-seit-0217).

Beim Start beendet die Engine Gespräche, die beim Absturz liefen (`engine_restart`, mit `call.failed`), und gibt Aufträge in Vorbereitung wieder frei.

Das Ende eines Gesprächs schreibt [db/callEnd.ts](../src/db/callEnd.ts) (seit 0.20.5, für alle Gespräche). Der erste Versuch kehrt immer zurück. Scheitert er, kommt `onEnded` trotzdem, und ein Hintergrund-Takt holt das Ende mit der Endezeit des ersten Versuchs nach. Nacharbeiten wie die Zusammenfassung starten erst, wenn das Ende steht, damit sie beim Empfänger nicht vor dem Ende-Ereignis ankommen.

## Testsitzungen (0.21.0)

Eine Testsitzung ist ein Web-Anruf, dessen Sitzung mit `test` ausgestellt wurde ([admin/routes/widget.ts](../src/admin/routes/widget.ts), nur mit `x-api-key`). Das Kennzeichen liegt an der Sitzung in `widgetSessions`, die Engine erfährt es beim Einlösen ([db/widgetSessions.ts](../src/db/widgetSessions.ts)) und reicht es an den Overlay-Hook weiter. [callResolver.ts](../src/ari/callResolver.ts) arbeitet dann fail-closed: Statt des gespeicherten Agenten kommt eine Entscheidung `fail` mit Grund und Feldnamen, und `endTestSession` im callHandler legt das Gespräch an und beendet es, ohne abzuheben. Das Overlay darf mehr Felder setzen (`TEST_OVERLAY_FIELDS` in [agentResolver.ts](../src/ari/agentResolver.ts)), Werkzeuge daraus tragen `origin: "overlay"`. Für sie löst das Toolset keine `${ENV:}`-Platzhalter auf und ruft über [util/safeFetch.ts](../src/util/safeFetch.ts) ab: ein undici-Agent, dessen Connector jede aufgelöste Adresse prüft, bei jeder Verbindung und damit auch nach Umleitungen. Das `test`-Kennzeichen steht am `requests`-Dokument, im Umschlag jedes Ereignisses und jedes Werkzeugs. Die Statistik filtert es aus ([admin/requestQuery.ts](../src/admin/requestQuery.ts)), Übersetzungen und Anrufer-Gedächtnis werden nicht geschrieben.

## Betriebsmodi

- **agent** (Default) — KI beantwortet; Tools, Transfer-mit-Rückkehr, Live-Transkript, Aufnahme.
- **passthrough** — keine KI; Weiterleitung an feste Nummer (`PASSTHROUGH_TARGET`), beide Beine in einer Mixing-Bridge, gemeinsame Aufnahme; nach Auflegen Batch-Transkription (Diarization → `caller`/`callee`) + optionale Summary. Durchgeschaltete Beendigung in beide Richtungen. Siehe [src/ari/passthrough.ts](../src/ari/passthrough.ts). Aktivierbar per `DEFAULT_MODE=passthrough` (Default-Agent) oder pro DB-Agent (`mode`).

## Datenmodell (MongoDB, Mongoose)

- **`requests`** ([models/Request.ts](../src/db/models/Request.ts)) — ein Dokument pro Anruf: Metadaten, `transcript[]` (`{t,end,speaker,text}`), `recording.gridFsId`, `functionCalls[]`, `transfer`, `summary`. Seit 0.20.0 mit `direction`, `remoteNumber` (die Gegenseite), `answeredAt`, `ringSec` und bei ausgehenden Anrufen dem Auftrag unter `outbound` (Schlüssel, Frist, Overlay bis zum Ende des Gesprächs).
- **`agents`** ([models/Agent.ts](../src/db/models/Agent.ts)) — pro DDI ein Agent; bündelt die vollen Deepgram-Parameter (listen/think/speak/tools/summary inkl. eigenem Modell/tags/mip_opt_out) plus `customTools[]` (eigene HTTP-Tool-Endpoints, siehe [tools.md](tools.md)).

Audio-Blobs liegen in **GridFS** ([db/gridfs.ts](../src/db/gridfs.ts)); das Request-Dokument referenziert nur die `gridFsId`.

> **Engine-Abgrenzung:** Die Engine kümmert sich um **Kern-Telefonie** (Annahme, Routing, Transfer, Aufnahme, Transkript/Persistenz). **Fachliche** Tools kommen pro Agent dazu und leben **nach außen**: `agent.customTools[]` beschreibt HTTP-Endpoints, die die Engine pro Function-Call selbst aufruft (per-Call-Toolset, [tools.md](tools.md)) — Fachlogik bleibt außerhalb der Appliance. Das frühere Demo-Tool `lookup_customer` samt `customers`-Collection wurde daher entfernt.

## Admin-UI & Management-API

API-First, **Node/TypeScript** (kein Python). Ein eigener **Fastify**-Prozess (`src/admin/`, via supervisord, Port `UI_PORT`/Default 8080) stellt eine **JSON-API** bereit und liefert das statische Frontend aus. Er teilt mit dem Telefonie-Kern nur die **Mongoose-Modelle** (eine Quelle der Wahrheit, kein Schema-Drift) und ist von der Telefonie entkoppelt (startet nur bei gesetztem `ADMIN_PASSWORD`). Einzige Berührung: „Beenden“ in der Live-Ansicht legt den Kanal des Anrufers über ARI auf; die Engine verbucht das wie ein Auflegen des Anrufers. Einen ausgehenden Anruf bricht „Beenden“ dagegen über die Engine ab (`cancelled`).

- **API:** Agents-CRUD (`/api/agents`), ausgehende Anrufe beauftragen, lesen und abbrechen (`/api/calls`, seit 0.20.0), Anrufe/Requests lesen mit Filter, Suche und Sortierung samt Aufnahme-Stream (`/api/requests`, `/api/requests/:id/recording` aus GridFS, seit 0.21.5 mit Teilabrufen über `Range`, ohne die Safari auf iPhone und iPad nichts abspielt), laufenden Anruf beenden (`POST /api/requests/:id/hangup`), Kennzahlen für Dashboard und Agenten (`/api/stats/overview`, `/api/stats/agents`), Stimmen und Hörprobe (`/api/tts/voices`, `POST /api/tts/preview`), eingebaute Tools (`/api/tools`), Login/Session (`/api/login|logout|me`).
- **Auth:** UI-Login per `ADMIN_PASSWORD` → signiertes Session-Cookie; zusätzlich API-Key (`x-api-key` = `ADMIN_API_KEY`) für externen Zugriff.
- **OpenAPI:** Spec unter `/openapi.json`, Swagger-UI unter `/docs` (`@fastify/swagger`).
- **Frontend** (`webui/`): **Hybrids.js**-SPA mit **GlassKit**-CSS im Glas-Look, **ohne Build** (native ES-Module + Import-Map; GlassKit/Hybrids aus `node_modules` ausgeliefert). Die Ansichten rendern ins Light DOM und nutzen die GlassKit-Klassen direkt, seit 0.19.0 ohne GlassKit Elements. Vier Geräteklassen ([layout.js](../webui/js/layout.js)): Telefon unter 768 px mit schwebender Leiste unten, Tablet unter 1200 px mit beschrifteter Leiste links und Details als Sheet, Desktop mit fester Seitenleiste, breit mit eigener Spalte für die Agentenliste. Views: Login, Dashboard (Kennzahlen, Anrufe pro Tag, letzte Anrufe), Live (laufende Anrufe, Polling alle 3 s, Beenden), Agents (Karten; Formular in acht Blöcken mit Überblick, Hörprobe, Tool-/MCP-Editoren und übersetzten Ansagen), Anrufe (Tabelle mit Filter, Kalender und Suche; Detail als Sheet mit Audio-Player, Transkript, Summary und Metriken). Ein Service Worker liefert die Oberfläche als geschlossenen Stand aus dem Cache (Cache-first): Version und Dateiliste setzt der Server in `/sw.js` ein, aus einer Prüfsumme über die ausgelieferten Dateien ([serviceWorker.ts](../src/admin/serviceWorker.ts)). Ein neuer Stand lädt im Hintergrund vollständig und wartet, bis der Hinweis „Neue Version · Neu laden“ angeklickt wird ([sw-update.js](../webui/js/sw-update.js)); `/api/**`, `/docs` und das Web-Widget laufen am Cache vorbei.
- **Komprimierung** (seit 0.19.3, [compress.ts](../src/admin/compress.ts)): Feste Dateien gehen mit Brotli oder gzip hinaus, je nachdem, was der Browser anbietet: die Oberfläche unter `/` samt `/sw.js`, alles unter `/vendor/` (GlassKit, Hybrids, sip.js), die Widget-Seite `/widget/:key` und die Oberfläche der API-Doku unter `/docs/static/`. Jede Datei wird je Verfahren einmal gepackt und kommt danach aus dem Speicher; Schlüssel ist die Prüfsumme des Inhalts, nicht die Adresse. Nie gepackt werden `/api/**`, denn aus der komprimierten Größe einer Antwort mit Geheimnis und Eingaben von außen ließe sich das Geheimnis erschließen (BREACH), ebenso der Transkript-Strom, `/ws`, Teilabrufe, 304, Fehlerseiten, Bilder und Dateien unter 1 KB. Die Liste nennt, was gepackt wird: Eine neue Route bleibt unkomprimiert, bis sie dort eingetragen ist. Ein Proxy davor muss dafür nichts tun.

## Verzeichnisstruktur

```
src/
  index.ts            Bootstrap
  config.ts           ENV-Konfiguration
  types.ts            ResolvedAgent u.a.
  ari/                ARI-Anbindung (Client, callHandler, media, transfer, recording, passthrough, agentResolver)
  voice/              Provider-neutrale Session-Schnittstelle (types) + Factory (voiceProvider-Switch)
  deepgram/           Deepgram-Adapter der VoiceAgentSession (agentSession, settings, events) + Batch-Transkription
  outbound/           Ausgehende Anrufe (0.20.0): Prüfung, Nummernregeln, Auftragsspeicher, Dienst, Auftragstakt, Wählen, Mailbox-Erkennung (0.21.2)
  tools/              Function-Calling (registry + handlers der Built-ins, per-Call-Toolset mit HTTP-Tools)
  llm/                Post-Call-Summary via Requesty
  db/                 Mongoose-Connection, Models, GridFS, Repository
  admin/              Admin-UI/API: Fastify-Server, Auth, Komprimierung, Service Worker, Routen (agents, calls, requests, stats, tts, tools, ambience, widget)
  scripts/            seedAgents.ts (Demo-Agents)
  util/               Logger, Audio-Helfer, abgesicherter Abruf für Werkzeuge aus Testsitzungen (safeFetch)
webui/                Statisches Admin-Frontend (Hybrids-SPA + GlassKit, kein Build)
docker/               Dockerfile-Assets (supervisord, entrypoint, Asterisk-Beispielconfig)
```

## Implementierungsstand (Stufen A–D + Aufnahme)

Verifiziert über echte Anrufe (Softphone → Container-Asterisk):

- **A — Audio-Pfad:** AudioSocket-Transport; getakteter Playout (driftfreier Takt, 80 ms Jitter-Puffer, ~240 ms Greeting-Lead-in gegen abgeschnittene erste Worte). Seit 0.6.8 mischt der Takt optional eine per-Agent-**Ambience** (leise Dauerschleife) in jedes Frame — er läuft dann für die gesamte Call-Dauer statt in Sprechpausen zu stoppen; `pendingMs()` zählt weiterhin nur TTS (end_call-Drain/Barge-in unverändert), bei Mensch-Übernahme wird pausiert.
- **B — Konversation (DE):** STT `nova-3` (multilingual; `language` im listen-Provider, nicht im deprecateten `agent.language`), TTS `aura-2-…-de`. **Think via Requesty** (`LLM_MODEL`, aktuell `vertex/gemini-3.1-flash-lite@eu`); umschaltbar auf Deepgram-managed (`LLM_PROVIDER=deepgram`). Für GPT-5/o1/o3 wird `temperature` weggelassen (sonst „Failed to think").
- **C — Persistenz:** `requests` mit Live-`transcript[]` + `functionCalls[]`. MongoDB lokal im Container (Dev: Host-Zugriff via `-p 127.0.0.1:27100:27017`).
- **D — Summary & Transfer:** Post-Call-Summary mit **eigenem Modell** (`SUMMARY_MODEL`, Default `openai/gpt-4.1-mini`) + eigenem Prompt (per-Agent überschreibbar). `transfer_call` (Ansage → paralleles Klingeln → Connect/Auto-Rückkehr nach `TRANSFER_TIMEOUT`; Agent stumm während Connect; durchgeschaltete Beendigung). `end_call` (datengetriebenes Auflegen nach dem Abschied, ohne FunctionCallResponse → kein doppelter Abschied).
- **Aufnahme (KI-Modus):** ARI `bridge.record` → WAV unter `/var/spool/asterisk/recording` → Upload in **GridFS** (Bucket `recordings`) → temp-Datei gelöscht; `requests.recording.gridFsId`.
- **Aufbewahrung:** stündlicher Lauf im Engine-Prozess, beim Start einmal. `RECORDING_TTL_DAYS` löscht Aufnahmen (`db/recordingRetention.ts`), seit 0.21.6 leert `REQUEST_TTL_DAYS` die Gesprächsinhalte und `FUNCTION_CALL_TTL_DAYS` auf Wunsch früher nur die Werkzeugdaten (`db/requestRetention.ts`). Ein Gespräch mit offener Ereignis-Zustellung wartet; der Notifier kennt seine offenen Zustellungen je Gespräch.
- **Passthrough (Modus B):** 100 → `PASSTHROUGH_TARGET` durchgeleitet, beide Beine aufgenommen, nach Auflegen GridFS-Upload + Batch-Transkription (nova-3, Diarization, feste Agent-Sprache) + Summary. End-to-End über echten Anruf verifiziert; offen: **Sprecher-Trennung `caller`/`callee` noch mit Zwei-Geräte-Setup zu prüfen** (Same-PC-Test = eine akustische Quelle → keine Trennung).
- **Multi-Agent / DDI-Routing:** Dialplan reicht die echte DDI als `${EXTEN}` durch (Pattern `_X.`; der frühere 100→`Goto(_X.)`-Spezialfall, der `${EXTEN}` als Literal `"_X."` lieferte, ist entfernt). `agentResolver` matcht `agents.targetNumbers`; Demo-Agents via `seedAgents.ts` (120/121/122). Test-DDIs = Durchwahlen, Prod-DDIs = E.164 vom Trunk — gleiche Mechanik.

## Offene/Verifikationspunkte

- **DSGVO:** Gesprächsaufzeichnung erfordert i.d.R. eine Ansage/Einwilligung.
- `requests.durationSec` (Anruflänge, billing-/statistikrelevant, immer gesetzt) + `recording.durationSec` (Medienlänge, nur bei Aufnahme) werden beim Finalisieren befüllt.
- Weitere offene/zukünftige Punkte gesammelt in [backlog.md](backlog.md).
