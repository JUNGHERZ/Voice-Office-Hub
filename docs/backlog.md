# Backlog & Ideen (noch nicht umgesetzt)

Gesammelte Ideen/Erkenntnisse aus den Testgesprächen. Reihenfolge = grobe Priorität, nicht final.

## Audio / Conversation Experience

### 1. Hintergrundgeräusche (Ambience) optional pro Agent
**✅ Umgesetzt in 0.6.8.** `agent.ambience { enabled, preset, volume }`; der AudioSocket-Playout-Takt läuft bei aktiver Ambience durchgehend und mischt einen Loop in jedes Frame (Sprechpausen = reine Atmosphäre statt Stille; `pendingMs()`/Barge-in-Semantik unverändert). Presets `office`/`room`/`rain` werden **prozedural generiert** (lizenzfrei per Konstruktion, keine Binär-Assets, sampleRate-neutral); eigene Loops via `AMBIENCE_DIR` (`<preset>.raw`). Pausiert bei Mensch-Übernahme; nur AudioSocket-Transport; Teil der Aufnahme. **Ausbaustufe:** eigene Uploads pro Agent (GridFS) + weitere kuratierte Presets.

### 2. Background Speech Denoising (Umgebungsgeräusche aus dem Anrufer-Audio filtern)
**Frage des Nutzers:** VAPI bietet das (siehe https://docs.vapi.ai/documentation/assistants/conversation-behavior/background-speech-denoising). Wie bei uns?
- **Befund:** **Deepgram hat KEINE eingebaute Rauschunterdrückung** in den Voice-Agent-Settings. Deepgram empfiehlt dafür ausdrücklich einen externen Denoiser (Krisp). VAPI/LiveKit binden genau das ein (Krisp bzw. ai-coustics).
- **Optionen für uns:**
  1. Auf die inhärente Robustheit von nova-3 vertrauen (echte Telefonate sind bandbegrenzt; Mobil-/ Festnetz-Hardware entrauscht bereits etwas).
  2. Eigenen Denoiser in die Eingangs-Pipeline (Anrufer→Deepgram) setzen: **RNNoise** (frei) oder **Krisp SDK** (kommerziell) vor dem `sendAudio` an Deepgram.
  3. Hinweis Deepgram („Noise-Reduction-Paradox"): zu starke Entrauschung kann die STT-Genauigkeit senken — konservativ einstellen.
- **Aufwand:** RNNoise-Integration ~1–2 Tage; Krisp je nach Lizenz mehr.

### 2b. Kontextuelle Stille-Nachfrage (LLM statt fester Phrasen)
**Nutzer-Wunsch (2026-07-26): „definitiv in einer späteren Version".** Ergänzung zum in 0.6.27 gebauten Stille-Reengagement (`agent.idlePrompts`, fester Phrasen-Pool je Eskalationsstufe).

- **Teil 1 — umgesetzt in 0.14.0.** Die Ursache war die eigene Vorgabe: Jeder Agent trug `language_hints: ["de", "en"]`, ohne Feld im Panel. Der Hinweis wird jetzt aus `contentLanguage` abgeleitet — genau einer, oder gar keiner. Ein einsprachiges deutsches Flux-Modell existiert nicht; `language_hint` auf `flux-general-multi` ist der einzige Hebel, erreicht laut Deepgram aber „accuracy comparable to a dedicated monolingual model".

**Teil 2 — offen: zur Laufzeit nachziehen.** Deepgram beschreibt das als „Detect-then-Lock": Der Hinweis lässt sich **mitten im Strom** per `Configure`-Nachricht ändern, ohne die Verbindung neu aufzubauen. Damit fällt der Haupteinwand gegen die dynamische Variante weg (kein taubes Fenster). Nützlich für Agenten, die wirklich mehrsprachig bedienen: Start beim abgeleiteten Hinweis, und wenn der Anrufer nachweislich eine andere Sprache spricht, umschalten. Die Erkennung dafür existiert (`detectContentLanguage()` in `src/llm/languageScorer.ts`, gefüttert über `localizer.observeTurn()`).

**Für Teil 2 zu klären:**
- Genaues Wire-Format der `Configure`-Nachricht (nicht geraten übernehmen — einmal gegen die echte API prüfen).
- Ab wann gilt die Sprache als sicher? Zwei lange Turns dürften reichen; genau die kurzen, unsicheren Beiträge sollen nicht mitentscheiden.
- Zusammenspiel mit der Laufzeit-Übersetzung der Ansagen: Ein bewusster Sprachwechsel im Gespräch darf nicht gegen eine Festlegung arbeiten.

**Nutzen:** Vermutlich grösser als jede weitere Feinjustierung am Duplex-Pfad. Eine falsch erkannte Äusserung kostet einen ganzen Gesprächszug; ein zu früh beantworteter Satzfetzen kostet eine Wiederholung.

## Architektur / Engine-Weiterentwicklung (Architektur-Review 2026-07-18)

### 4. ✅ Umgesetzt in 0.6.0 (2026-07-20): Voice-Provider-Abstraktion (`VoiceAgentSession`)
Interface + Factory in `src/voice/`, Deepgram als erster Adapter (`start()` statt Konstruktor-Connect), Agent-Feld `voiceProvider` end-to-end (Schema/Resolver/Formular), DI-Naht `CallHandlerDeps` + transportneutraler `CallMedia`-Kontrakt (WebRTC-Andockpunkt). Details: [architecture.md → „Zwei Nähte"](architecture.md) + CHANGELOG 0.6.0.

### 5. ✅ Umgesetzt in 0.6.1/0.6.2 (2026-07-20): Externe Tool-Endpoints pro Agent
`agent.customTools[]` (Schema-validiert) + per-Call-Toolset (`src/tools/toolset.ts`): POST-Envelope/GET-Query, `${ENV:NAME}`-Secrets (bleiben in der Server-Umgebung, nicht in der DB), hartes Timeout, Fehler → sprechbares `{error}`-Ergebnis + `status:"error"` im Log (Call hängt nie). Editor im Agent-Formular (0.6.2), Kontrakt in `docs/tools.md`. Offen (Phase 2): verschlüsselter Secret-Store zusammen mit Trunk-Credentials.

### 6. Audio-Pipeline auf 16 kHz (`slin16`) umstellen — BLOCKIERT durch Asterisk-AudioSocket
**Stand 2026-07-23 (0.6.24/0.6.25):** Engine-Seite ist FERTIG — die komplette Kette (Framing, Flux, Aura, ElevenLabs `pcm_16000`, Deepgram-VA, Ambience, Rampen/DC-Blocker, `wav16`-Aufnahmen) leitet sich aus `AUDIO_SAMPLE_RATE` ab; Tests gegen lokale `.env` abgeschirmt. **Blocker:** Der AudioSocket-Treiber von Asterisk ≤ 22.6 (Appliance: 20.6) überträgt IMMER slin@8k — `format=slin16` setzt nur NativeFormats, 16-kHz-Audio läuft halb so schnell („Murmelstimmen", live erlebt). Boot-Guard warnt seit 0.6.25.
- **Weg A (empfohlener Spike, 1–2 h):** RTP-Transport — `chan_rtp` kann `slin16` schon in 20.6. Danach Playout-Engine (Takt/Rampen/DC/Noise/pendingMs/Ambience) zwischen AudioSocket- und RTP-Pfad teilen (~1 Tag). Risiko zu prüfen: Opus↔slin16-Transcode im Widget (Community-Berichte über Probleme in anderer Konstellation).
- **Weg B:** Asterisk ≥ 22.7 selbst bauen (Multi-Format-AudioSocket, Message-Typen 0x11–0x18 → auch unser Server braucht die neuen Typen). Falle: Opus-Codec ist im Vanilla-Source NICHT enthalten (Ubuntu patcht `codec_opus_open_source` ein) — ohne Opus-Patch wäre das Widget auf G.711/8k gezwungen und der 16k-Gewinn dahin. 1–2 Tage.
- **Weg C (passiv):** Distro abwarten — Ubuntu 25.10/26.04 liefern erst 22.5.2, keine planbare Option.
- **Nutzen unverändert:** primär Web-Widget (Breitband Ende-zu-Ende); Trunk bleibt 8 kHz.

### 7. ✅ Umgesetzt in 0.6.3/0.6.4 (2026-07-20): Live-Call-Ansicht + Latenz-Metriken (v1)
Tab „Live" (laufende Anrufe, tickende Dauer, 3-s-Polling; Partial-Index auf `in_progress`), Anruf-Detail lädt bei laufendem Anruf alle 2 s still nach (Live-Transkript). Metriken pro Anruf in `requests.metrics`: `timeToFirstAudioMs` (Answer→Begrüßungs-Audio), `bargeIns` (nur bei hörbarem Agent gezählt), `toolCalls`/`toolErrors`, Provider/STT-Modell — als Badges im Detail.
- **Ausbaustufe (offen):** Standalone-Mongo → Single-Node-Replica-Set, dann Change Streams → SSE statt Polling (EventSource mit Cookie-Auth funktioniert Same-Origin); zusätzliche Messpunkte Playout-Underruns + Provider-Fehler/Reconnects; Metriken-Aggregation (Durchschnitt pro Agent) im Dashboard.

### 8. ✅ Umgesetzt in 0.6.0 (2026-07-20): Call-Lifecycle-Tests gegen FakeSession
14 Fälle in `test/callLifecycle.test.ts` (Dedup/Doppel-INVITE, Unknown-DDI-Reject, Audio-Bridging, Barge-in, Transkript-Reihenfolge, FunctionCall-Korrelation, `end_call`-Drain mit Mock-Timern, Transfer connected/failed/Klingelphase, Cleanup-Idempotenz, Fehlerpfade)
+ WS-Loopback-Test des Deepgram-Adapters; Fakes in `test/helpers/`.

### 9. ElevenLabs Conversational AI als zweites Voice-Backend (Voraussetzung 4 ✅; + 6 oder µ-law)
**Idee:** ElevenLabs-Agents-Plattform als alternatives Komplett-Backend (STT + Turn-Taking + LLM + TTS) neben Deepgram — nicht zu verwechseln mit `speak.provider: eleven_labs` (nur TTS-Stimme innerhalb der Deepgram-Pipeline, heute schon möglich).
- **Umsetzung:** `src/elevenlabs/agentSession.ts` als zweiter Adapter (`wss://api.elevenlabs.io/v1/convai/conversation`): Audio als base64-JSON statt binär, Mapping `interruption`→Barge-in, `client_tool_call`→`dispatchTool`, `conversation_initiation_client_data` statt `Settings`. Audio: `ulaw_8000` oder `pcm_16000` (→ 6). Design-Entscheidung: ElevenLabs-Agents per API provisionieren (`agent_id` am Mongo-Agent speichern) vs. generischer Agent mit per-Call-Overrides (passt besser zum DB-zentrierten Modell, hat aber Override-Einschränkungen).
- **Aufwand:** ~2–4 Tage inkl. Telefontests.

### 10. Kaskaden-Modus „NativeSession": STT + LLM + TTS direkt, ohne Voice-Agent-Layer (Voraussetzung 4 ✅)
**✅ Umgesetzt in 0.6.10** — exakt entlang des unten skizzierten Mittelwegs: Flux-Standalone-STT (EndOfTurn/EagerEndOfTurn), Requesty-SSE-LLM mit Tool-Calling, Streaming-TTS-Matrix (Aura-2 oder ElevenLabs), Satz-Overlap, Generationszähler-Quarantäne („late work is quarantined"), einmaliger STT-Reconnect. Erster Live-Test 2026-07-21: gefühlt schneller als der Deepgram-Agent, Barge-in sauber; gemessene Turn-Latenz ~2,5–2,8 s (davon ~2,2–2,4 s LLM-First-Token → Tuning-Hebel: schnelleres think-Modell, später EagerEndOfTurn-Spekulation — Flag `NATIVE_EAGER_EOT` existiert). **Ausbaustufen:** voll-lokale Bausteine (Whisper/Ollama/Piper) für das On-Prem-Tier, Filler-Sätze, 16-kHz-Pfad (→ 6). **Frage des Nutzers (2026-07-19):** Geht es auch ganz ohne externe Agentschicht — nur STT, LLM, TTS — wie [AVA](https://github.com/hkjarral/AVA-AI-Voice-Agent-for-Asterisk) und [Agent Voice Response](https://github.com/agentvoiceresponse)?
- **Befund:** Ja — in unserer Architektur ist das schlicht ein weiterer `VoiceAgentSession`-Adapter (`CascadeSession`), der intern Streaming-STT → LLM (Requesty, vorhanden) → Streaming-TTS verkettet; `callHandler`/`MediaSession` bleiben unberührt. Beide Referenzprojekte belegen die Machbarkeit. Bemerkenswert: **beide** bieten neben der Kaskade weiterhin integrierte Agent-Provider an (OpenAI Realtime, Deepgram VA, Gemini Live, ElevenLabs) — die Kaskade ersetzt die Agentschicht in der Praxis nicht, sie ergänzt sie.
- **Selbst zu lösen (der eigentliche Preis):** (a) Turn-Taking/Endpointing — wann ist der Anrufer fertig?; (b) Barge-in-Abbruchketten — laufende LLM-/TTS-Streams canceln, verspätete Chunks verwerfen (AVA: „late LLM/TTS work is quarantined"); (c) Latenz-Engineering — LLM-Token an Satzgrenzen in Streaming-TTS überlappen, Filler/Ringback zur Überbrückung (AVA erreicht damit „sub-2s perceived"). Tools/Transkripte werden dagegen *einfacher* (natives LLM-Tool-Calling, Transkript fällt ohnehin an).
- **Pragmatischer Mittelweg:** **Flux als Standalone-STT** (→ 3) liefert `EndOfTurn`/`EagerEndOfTurn`/`TurnResumed` → das schwerste Teilproblem (Endpointing) ist ausgelagert, bleibt aber Kaskade; `EagerEndOfTurn` erlaubt spekulativen LLM-Start (Abbruch bei `TurnResumed`).
- **Strategischer Nutzen:** Voll-lokale Appliance möglich (Vosk/Whisper/Sherpa + Ollama + Piper/Kokoro wie bei AVA) → DSGVO-/On-Prem-Tier ohne Cloud; Kostenkontrolle pro Baustein; Unabhängigkeit von Deepgram-Ausfällen. Passt zum Single-Container-Appliance-Konzept — AVRs Microservice-Zoo (Docker-Compose je Provider) wäre dagegen ein Architekturbruch.
- **Aufwand:** ~1–2 Wochen bis produktionsreifes Turn-Taking/Barge-in — deutlich mehr als ein S2S-Adapter (→ 9). Reihenfolge: erst 4, dann als dritte Session-Implementierung.

## Produkt / Schnittstellen (Zukunft)

### Multi-Channel-Plattform: Telefonie + Web (WebRTC)
**✅ V1 umgesetzt in 0.6.9** — einbettbares Web-Widget über Route (a): Browser-Softphone (sip.js) per SIP-over-WebSocket an Asterisk (`transport-ws`, Context `[webrtc-inbound]`, Pseudo-DDI), dahinter der unveränderte Stasis/Engine-Pfad. Pegelgesteuerte Sprech-Animation (AnalyserNode-Orb) + optionales Live-Transkript (token-gebunden). Telefonie und Web teilen sich Agent-Definitionen/Tools/Auswertung — genau wie hier skizziert. Doku: docs/webrtc.md. **Ausbaustufen:** TURN-Server (Besucher hinter symmetrischem NAT), ephemere SIP-Credentials, Engine-seitiges Admission-Control pro Agent; **Widget-Optik/Theming** (minimalistischere Varianten, Farben/Branding pro Agent — Nutzer-Wunsch vom ersten Test 2026-07-21); Route (b) (nativer Media-Ingress als dritte `CallMedia`-Implementierung, ohne Asterisk) bleibt als Latenz-Optimierung offen.

## Summary über den weitergeleiteten Gesprächsteil (Konzept)

**Idee des Nutzers:** Heute fasst die Post-Call-Summary nur den **Agent-Teil** des Gesprächs zusammen (Live-Transkript aus `ConversationText`). Optional sollte sich auch der Teil zusammenfassen lassen, der **nach der Weiterleitung** mit einem Menschen (oder einer anderen KI) geführt wird — entweder ergänzend oder als zweite, getrennte Summary.

- **Befund:** Den weitergeleiteten Teil haben wir aktuell **nicht** als Transkript. Nach `transfer_call` ist der Agent stumm; Anrufer ↔ Ziel laufen über eine **neue** Bridge, ohne laufendes Deepgram-STT. Um ihn zusammenzufassen, muss dieser Teil **aufgenommen** und danach **batch-transkribiert** werden (Deepgram Pre-recorded + Diarization) — also exakt die **Passthrough-Maschinerie**. Deshalb sinnvoll **nach** dem Passthrough-Modul (wiederverwendbar).
- **Technischer Knackpunkt:** Die `bridge.record`-Aufnahme hängt an der **Agent-Bridge**. Nach dem Transfer wandert der Anrufer in eine andere Bridge → die laufende Aufnahme erfasst den weitergeleiteten Teil vermutlich **nicht** mehr. Zu verifizieren; ggf. **Transfer-Bridge separat aufnehmen**. Das ist der eigentliche Aufwand, nicht das Zusammenfassen.
- **Recht/DSGVO (größer als beim Agent-Teil):** Am anderen Ende sitzt ein **Mensch/fremde KI, oft extern**, dessen Nummer/Einwilligung wir nicht kontrollieren. Aufzeichnung + Transkription dieses Teils braucht eine sauberere Einwilligungslogik (z. B. Ansage vor dem Verbinden).
- **Konzept-Vorschlag:** per-Agent-Flag (z. B. `summary.includeTransferredSegment`) → Transfer-Bridge aufnehmen, nach Hangup batch-transkribieren, dann **kombinierte Summary** über *Agent-Transkript + weitergeleitetes Transkript* (optional zwei getrennte Summaries „KI-Teil" / „Beratungs-Teil").
- **Reihenfolge:** nach Passthrough-Modul; Einwilligungs-Logik vor Produktivbetrieb.

## Sizing / Lasttest (Schätzung, ungemessen)

**Frage des Nutzers:** Wie viele parallele Anrufe schafft ein All-in-One-Container (Asterisk + Node-Engine + MongoDB + Admin-UI) auf z. B. einem 10-Kern-ARM-Server, bevor man horizontal skalieren muss?

- **Kerneinsicht:** STT/LLM/TTS laufen **in der Cloud** (Deepgram/Requesty), **nicht** lokal. Der Container ist im Kern ein **Audio-Relay + Control-Plane** → **CPU ist selten der Engpass**. Pro Anruf: ~256 kbit/s Audio (slin 8 kHz, kein Transcoding), leichte Buffer-Kopien je 20-ms-Frame, ein Jitter-Timer, inkrementelle Mongo-`$push`-Writes, wenige MB RAM.
- **Realistische Engpässe (in dieser Reihenfolge):**
  1. **Deepgram-Concurrency & Kosten** — die eigentliche, kommerzielle Decke (nicht Hardware).
  2. **Node.js Single-Thread-Event-Loop** — Playout-Tick alle 20 ms je Anruf; bei 100 Anrufen ~5.000 Timer-Wakeups/s in *einem* Thread. Der erste spürbare Effekt unter Last ist **Playout-Jitter (Knacken/Verzögerung)**, nicht CPU-Sättigung. Gegenmittel: mehrere Node-Worker pro Container, bevor man horizontal skaliert.
  3. **SIP-Trunk-Kanäle** (extern, z. B. sipgate 2/10/50) — limitiert oft früher als die Engine.
- **Hausnummer (geschätzt, nicht gemessen):** ~**50–150** gleichzeitige Anrufe pro Container auf einem dedizierten 10-Kern-ARM; limitierend eher Node-Event-Loop + Deepgram-Limits als CPU/RAM.
- **Belastbar nur per Lasttest:** z. B. **SIPp** erzeugt N parallele Anrufe gegen den Container; dabei Event-Loop-Lag, Playout-Underruns und Deepgram-Fehlerquote messen. Erst dann sind Kundenzusagen seriös. (Bewusst (noch) nicht in der Doku.)

## Admin-UI (Erweiterungen, Zukunft)

> **Basis umgesetzt:** Node/Fastify **API-First** (JSON-Management-API + OpenAPI/Swagger, Auth via UI-Session **oder** Header `x-api-key`), Hybrids/GlassKit-SPA mit Login, **Agents-CRUD**, Anrufliste/Detail (Transkript, Summary, Transfer-Status, **Aufnahme-Player** via GridFS), PWA. Damit ist auch die früher separat geplante externe Management-API abgedeckt (die UI ist nur ein Client). Offen sind nur noch folgende Erweiterungen:

- **Trunk-/Telefonie-Anbindung — entschiedene Strategie (phasiert):**
  - **Phase 1 — umgesetzt:** **ENV-gesteuerter Einzel-Trunk** pro Appliance (`TRUNK_*` → [entrypoint](../docker/entrypoint.sh) generiert `pjsip_trunk.conf` via `#include`). Siehe [configuration.md → SIP-Trunk (Appliance)](configuration.md#sip-trunk-appliance). Deckt Single-Tenant-Deployments ab — **MonaHilft** sowie **Kunden-Self-Host/RZ**.
  - **Phase 2 — offen/später:** **Trunk-Verwaltung über die Admin-UI** — Trunks in der DB pflegen (Provider auswählen, SIP-ID/Passwort hinterlegen, aktivieren), daraus pjsip generieren + `pjsip reload` auslösen; **SIP-Credentials verschlüsselt** ablegen.
  - **Phase 3 — offen/später:** **Multi-Trunk** (mehrere Provider/Failover, Multi-Tenant). Nur nötig für **Failover / Multi-Provider / Multi-Tenant** — für den Standard-Einzelkunden nicht erforderlich. Das Datenmodell ist bereits N-Trunk-fähig gedacht.

- **Ausgehende Anrufe in der Oberfläche — offen (Nutzer-Wunsch 2026-12-29).** Beauftragt wird bisher nur über die API, siehe [Ausgehende Anrufe beauftragen](configuration.md#ausgehende-anrufe-beauftragen-api). Die Oberfläche zeigt gewählte Anrufe an: Kachel im Dashboard (Anzahl, Annahmequote), Pfeil und Badge „Ausgehend“ in der Anrufliste, „Klingelt …“ und der Endgrund im Detail. Laufende lassen sich in der Live-Ansicht beenden. Es fehlt:
  - **Anruf starten (Hauptwunsch):** einen Anruf direkt aus der Oberfläche auslösen, über ein Formular am Agenten mit Zielnummer, Begrüßung für diesen Anruf, Frist, Klingeldauer, Mailbox-Nachricht und Aufnahme (`POST /api/calls`). Abgelehnte Felder nennt die API einzeln (`fields`), die Meldung kann also direkt am Eingabefeld stehen. Zum Ausprobieren ohne echten Anruf gibt es die Testsitzung mit `direction: "outbound"` (0.21.0).
  - **Vorher zu klären:** Rückfrage vor dem Wählen, denn es klingelt bei einem echten Menschen und lässt sich nicht zurücknehmen. Eigene Begrüßung im Formular als Pflicht, weil die gespeicherte meist für eingehende Anrufe geschrieben ist. Einschalten und Vorwahlen besser weiter nur über ENV, als Schranke außerhalb der Oberfläche.
  - **Kleine Lücken, für die es die API schon gibt:** ein Filter nach Richtung in der Anrufliste (`direction`), „Ausgehend“ und „Klingelt“ in der Live-Ansicht (dort steht auch während des Klingelns „Läuft“) und eine Anzeige der Grenzen aus `GET /api/calls/limits` (eingeschaltet, erlaubte Vorwahlen, gleichzeitige Anrufe, Klingeldauer).
  - **Aufträge sehen und abbrechen:** Wartende, verfallene und vor dem Wählen abgebrochene Aufträge sind nirgends aufgelistet. Die Anrufliste lässt sie bewusst weg, und `GET /api/calls` findet nur einen einzelnen über seinen `idempotencyKey`. Nötig ist zuerst eine Auflistung in der API (Status, Agent, Zeitraum), dann eine Ansicht mit „Abbrechen“ (`POST /api/calls/:id/cancel`).

## Bekannte offene Punkte (separat)

- **Passthrough-Diarization mit Zwei-Geräte-Setup verifizieren.** Der Passthrough-Pfad (Routing → Aufnahme → Batch-Transkription → Summary) ist end-to-end verifiziert, aber die **Sprecher-Trennung `caller`/`callee`** noch nicht: Im Test liefen beide Softphones auf **einem PC** (Headset-Echo) → Deepgram hört **eine** akustische Quelle und labelt alles als `caller`. Mit zwei getrennten Geräten (z. B. 101 vom Handy/zweiten Rechner) oder einem echten Trunk-Anruf erneut prüfen, dass die Diarization sauber auf zwei Sprecher aufteilt. (Der Live-sipgate-Trunk steht dafür inzwischen bereit — ein Passthrough-Agent auf eine echte DDI legen und gegenprüfen.)

- **Akustisches Echo** ohne Headset (Selbsthören): Capture-seitig (Headset/Softphone-AEC/echtes Telefon). Optional serverseitiges Halbduplex (schwächt Barge-in). Vom Nutzer vorerst zurückgestellt.
- **Leichtes Knacken** in der Ausgabe (selten): wahrscheinlich Playout-Grenzübergänge (Übergang Audio↔Stille bei Underrun/Ende). Jitter-Puffer erhöht (80 ms); falls es bleibt → kurze Fade-In/Out an den Frame-Grenzen.
- **end_call: Hangup-Nachlauf feinjustieren.** Aktuell wird datengetrieben aufgelegt (Puffer leer
  + >800 ms kein Audio mehr). Idee: nach dem Ende des Audio-Streams noch eine kleine, konfigurierbare Pause (~0,5–1 s) abwarten, bevor wirklich aufgelegt wird — wirkt natürlicher (kein „Schnitt" direkt nach dem letzten Wort). Wert experimentell testen (`HANGUP_GRACE_MS`).
- **GPT‑5 + integriertes LLM:** wir senden `temperature: 0.5`; GPT‑5-Modelle (managed) erlauben nur die Default-Temperatur → „Failed to think". Code-Fix: Temperatur bei GPT‑5 weglassen, dann läuft `gpt-5-mini` auch integriert. Aktuell läuft `think` über Requesty (`openai/gpt-4o-mini`).
- **Deepgram managed-Google/Gemini:** zeitweise 403 (Billing-Sperre in Deepgrams Google-Projekt) → nicht nutzbar bis Deepgram das behebt.
- **GlassKit `glk-select`: Optionen wurden nur einmal übernommen** — *erledigt in glasskit-elements 1.12.0.* `_moveOptions()` lief in einem einmaligen `requestAnimationFrame`; spätere Änderungen der `<option>`-Kinder erreichten das innere `<select>` nie. Betraf jeden Select mit dynamischer Liste — bei uns Provider, Modelle und Stimmen im TTS-Panel. GlassKit hat es generisch in `base.js` gelöst (MutationObserver → `projectLightDom()`, plus Wertwiederherstellung und öffentliches `refresh()`); damit sind auch `glk-tab-item` und `glk-modal` mit erledigt. Unser Workaround `syncSelectOptions()` ist entfernt, `package.json` verlangt jetzt `^1.12.0`.
