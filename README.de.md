# Voice-Office-Hub

[🇬🇧 English](README.md) · **🇩🇪 Deutsch**

[![Version](https://img.shields.io/badge/version-0.20.3-f5a623)](CHANGELOG.md) ![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white) ![Docker](https://img.shields.io/badge/Docker-single--container-2496ED?logo=docker&logoColor=white) ![Status](https://img.shields.io/badge/status-active-success) [![License](https://img.shields.io/badge/license-CC%20BY--NC%204.0-lightgrey)](LICENSE) [![Changelog](https://img.shields.io/badge/changelog-0.20.3-blue)](CHANGELOG.md)

> **VOH-Appliance** — Voice-Office-Hub. Teil der **„*-Office-Hub"**-Produktfamilie
> (Schwesterprojekt: Message-Office-Hub für Chat/E-Mail/WhatsApp/SMS).

**Telefonische KI-Agenten als selbst-hostbare Appliance.** Ein Anruf aus Festnetz/Mobilfunk wird von einem KI-Agenten angenommen, natürlich geführt und bei Bedarf an Menschen weitergeleitet — **DSGVO-konform im eigenen Rechenzentrum**, in **einem** Docker-Container.

## ✨ Features

- 📞 **Telefonie-KI-Agent** — nimmt Anrufe über SIP entgegen und führt natürliche Sprachdialoge
- 🔌 **Provider-neutrale Engine** — Voice-Plattformen docken hinter einer Schnittstelle an: Deepgram Voice Agent oder die **eingebaute native Pipeline** pro Agent; ElevenLabs-S2S, OpenAI Realtime und xAI Grok sind als Nähte vorbereitet
- ⚡ **Native Kaskade (eigene Orchestrierung)** — Flux-STT → Streaming-LLM → Streaming-TTS mit Satz-Overlap, zweischichtigem Barge-in-Abbruch und einer Kollisionsbremse, die der Gegenseite den Vortritt lässt, wenn beide sich immer wieder ins Wort fallen (etwa ein anderer Sprachassistent); spürbar schnellere Turns bei rund einem Drittel der Medienkosten des gebündelten Agents
- 🧠 **Modellkette mit Ausweichstufen** — mehrere Sprachmodelle in fester Reihenfolge: Fällt eines aus oder bleibt es zu lange stumm, antwortet das nächste, und das Gespräch läuft weiter; je Modell lässt sich das Nachdenken vor der Antwort abschalten oder begrenzen, damit am Telefon keine Stille entsteht
- 🧪 **Duplex-Turn-Taking — experimentell** — ein zuschaltbarer dritter Pfad (`voiceProvider: duplex`), in dem eine Gesprächsführung ein gemeldetes Turn-Ende zurückhalten darf, wenn der Satz noch unfertig klingt, statt auf einen Fetzen zu antworten. Die Regel stammt aus einem Messanruf, nicht aus einer Vermutung: Flux beendet die meisten Turns über den Stille-Timeout, deshalb trennt das Satzendzeichen — nicht die Turn-Ende-Konfidenz — „fertig“ von „pausiert“. Aus, solange kein Agent ihn wählt; alles andere behält das bewährte Verhalten
- 🇩🇪 **Mehrsprachig** — deutschsprachige Konversation ab Werk (nova-3/Flux + Aura-2, STT-Modell pro Agent wählbar); mit einer mehrsprachigen Stimme spricht derselbe Agent auch mit Anrufern auf Englisch, Französisch, Spanisch, Italienisch, Niederländisch, Portugiesisch oder Russisch, und KugelAudio liest Uhrzeiten, Daten und Preise in der Sprache der Antwort vor
- 🗣️ **TTS-Stimmen** — Deepgram Aura-2, **Azure Neural**, **KugelAudio** (Betreiber in Berlin, EU-Verarbeitung als Standard, im Anruf rund 100 ms bis zum ersten Ton, liest Zahlen und Daten sicher), **Mistral Voxtral** (EU-Verarbeitung, rund 7× günstiger als ElevenLabs, Voice-Cloning ab ~3 s Referenzaudio) oder **ElevenLabs** pro Agent — auswählbar aus einem Server-Katalog, der auch die DSGVO-Einstufung mitführt. API-Keys bleiben im Server-Env, nie in der Datenbank
- 🎧 **Hintergrundatmosphäre** — optionale, leise Dauerschleife pro Agent unter und zwischen der Agent-Sprache (mitgelieferte lizenzfreie Presets: Büro/Raum/Regen)
- 🌐 **Einbettbares Web-Widget** — Besucher rufen den Agenten direkt im Browser an (ein Script-Tag; WebRTC über Asterisk, pegelgesteuerte Sprech-Animation, optionales Live-Transkript)
- 🔀 **Transfer & Auflegen** — Warm-Transfer an Menschen, selbsttätiges Beenden; auf Wunsch nur an hinterlegte Ziele, damit kein Anrufer den Agenten zu einer fremden Nummer überredet, und je Ziel nur bei dem Anlass, den man festlegt
- 📲 **Ausgehende Anrufe** — den Agenten per API anrufen lassen (`POST /api/calls`): Begrüßung und Werkzeuge stehen, bevor es klingelt, auf Wunsch spricht die angerufene Person zuerst (wie lange der Agent bei Stille wartet, bestimmt der Auftrag), eine unterbrochene Begrüßung wird einmal wiederholt, der Agent übernimmt nie die Identität der Gegenseite, und jeder Auftrag wird streng geprüft — unbekannte Felder, Nummern außerhalb der freigegebenen Ländervorwahlen, Mehrwertnummern und die eigenen Nummern der Appliance werden mit Namen abgelehnt; ein Auftrag lässt sich über seinen Schlüssel nachschlagen, ohne einen zweiten Anruf zu riskieren, und die Grenzen sind vorab abfragbar; auf Wunsch des Auftrags erkennt der Agent eine Mailbox an ihrer Ansage, wartet den Piepton ab und hinterlässt statt der Begrüßung die Nachricht aus dem Auftrag oder legt ohne Nachricht auf; standardmäßig aus
- ⏳ **Ansagen statt Totenstille** — kurze Füllansage, während ein langsames Tool arbeitet; Nachfassen, wenn der Anrufer schweigt (eskalierend, optional mit automatischem Auflegen — beendet liegengelassene Anrufe, statt die Leitung laufen zu lassen)
- 🌍 **Ansagen automatisch übersetzt** — hinterlegte Ansagen pflegt man **einmal** in der eigenen Sprache; wechselt der Anrufer die Sprache, übersetzt die Engine sie zur Laufzeit mit — inklusive der im Gespräch verwendeten Anrede (Sie/du)
- 👋 **Begrüßung in der Sprache des Anrufers** — der Agent merkt sich, welche Sprache eine Nummer gesprochen hat, und begrüßt sie beim nächsten Mal direkt so — noch bevor ein Wort gefallen ist; Rufnummern werden dabei pseudonymisiert abgelegt und verfallen von selbst (Opt-in pro Agent)
- 🧩 **Tools / Function-Calling** — eigene Fachlogik als HTTP-Endpoints pro Agent **plus MCP-Server** als Tool-Quellen, beides im Admin-UI pflegbar (`${ENV:}`-Secrets bleiben serverseitig); jeder Aufruf trägt den Anrufkontext (Gespräch, Agent-Fassung, Richtung, Kanal, Testsitzung), bei MCP-Servern je Server einschaltbar
- 📡 **Live-Ansicht & Metriken** — laufende Anrufe mit Live-Transkript; pro Anruf Zeit bis zur ersten Antwort, Barge-ins und Tool-Statistik sowie die Verbrauchsmengen für die eigene Kostenrechnung (LLM-Token, TTS-Zeichen, bei Abrechnung nach Zeit die vom Anbieter gemeldete Audiozeit)
- 🗂️ **Transkript & Aufnahme** — Volltext + Audio (MongoDB/GridFS) + Post-Call-Zusammenfassung; auf Wunsch mit Aufbewahrungsfristen: Aufnahmen und Gesprächsinhalte (Transkript, Zusammenfassung, Rufnummern, Werkzeugdaten) werden nach einer festen Zahl von Tagen gelöscht, Zeiten, Dauer und Verbrauch bleiben für die Abrechnung — Werkzeugdaten auf Wunsch mit eigener, kürzerer Frist
- ☎️ **Passthrough-Modus** — reine Durchleitung + Mitschnitt + Batch-Transkription
- 🎯 **Multi-Agent / DDI-Routing** — pro Rufnummer ein eigener Agent
- 🕘 **Begrüßung aus einem Prompt** — für Eröffnungen, die nicht konstant sind (Tageszeit, wechselnde Angaben): Der Agent formuliert den ersten Satz je Anruf, in der Sprache des Anrufers und noch während es klingelt — mit dem hinterlegten Text als Sicherheitsnetz
- 🔗 **Anbindung externer Systeme** — optional pro Anruf einen Teil der Agent-Konfiguration überlagern (und den Anruf freigeben, auf eine Ansage umleiten oder ablehnen) sowie Gesprächsereignisse zustellen lassen statt zu pollen; beides standardmäßig aus; Overlay-Werte werden je Feld wie ein gespeicherter Agent geprüft, und weder ein ungültiger Wert noch ein ausgefallener Endpunkt legt einen Anschluss lahm; eine leere Liste `customTools` oder `mcpServers` schaltet die eigenen Werkzeuge oder MCP-Server des Agenten für einen Anruf oder Auftrag ab; pflegt ein anderes System einen Agenten selbst, trägt er dessen Namen (`managedBy`), und die Verwaltung weist darauf hin, dass dessen nächster Abgleich hier gespeicherte Änderungen überschreibt
- 📝 **Entwürfe vor dem Speichern testen** — ein angebundenes System lässt einen noch nicht gespeicherten Agenten-Entwurf im Browser sprechen (Testsitzung über das Widget, nur mit `x-api-key`), samt eigener Werkzeuge; fail-closed: fällt der Hook aus oder ist ein Feld falsch, endet der Anruf und der Browser zeigt den Grund, statt dass der gespeicherte Agent spricht; Werkzeuge des Entwurfs erreichen nur öffentliche Adressen und nie die Geheimnisse der Instanz; Testanrufe sind markiert, zählen in keiner Statistik und hinterlassen keine Spuren
- 🖥️ **Admin-UI + API** — Glas-Look-Oberfläche + JSON-API (OpenAPI) zur Verwaltung & Integration
- 📦 **Single-Container-Appliance** — Asterisk + Engine + DB + UI; ein Image, lokal wie Produktion
- 🔒 **Self-hosted & DSGVO** — Anrufe, Aufnahmen, Transkripte bleiben in deiner Infrastruktur

## 📸 Einblicke (Admin-UI)

| Dashboard | Agents | Agent bearbeiten | Anruf-Detail |
|:--:|:--:|:--:|:--:|
| <img src="docs/screenshots/voh_admin_ui_intro1.png" alt="Dashboard" width="210"> | <img src="docs/screenshots/voh_admin_ui_intro3.png" alt="Agents-Liste" width="210"> | <img src="docs/screenshots/voh_admin_ui_intro4.png" alt="Agent bearbeiten" width="210"> | <img src="docs/screenshots/voh_admin_ui_intro2.png" alt="Anruf-Detail mit Transkript" width="210"> |

## Wie es funktioniert

Telefonisch erreichbarer KI-Voice-Agent: ein Anrufer aus dem öffentlichen Telefonnetz landet über **Asterisk** (ARI) in unserer **Node.js/TypeScript**-Engine, die pro Anruf eine Session gegen einen **Voice-Agent-Provider hinter einer neutralen Schnittstelle** orchestriert — heute die **Deepgram Voice Agent API** (Listen → Think → Speak); weitere Plattformen (ElevenLabs, OpenAI Realtime, xAI Grok) und eine eigene STT→LLM→TTS-Pipeline docken an derselben Naht an. Der Agent kann **Tools** aufrufen (HTTP-Endpoints und **MCP-Server** pro Agent), **weiterleiten**, **auflegen** und das Gespräch als **Transkript + Audio** (MongoDB/GridFS) sowie eine **Post-Call-Zusammenfassung** ablegen.

Alles läuft in **einem Docker-Container** (Asterisk + Node-Kern + MongoDB + Node-Admin-UI/API), lokal wie in Produktion — Unterschied nur über die `.env`.

Die Telefonie-Seite bindet einen **frei wählbaren SIP-Trunk-Provider** an — **sipgate** (produktiv getestet), easybell, Placetel, fonial, Telekom CompanyFlex, Twilio/Telnyx u. a. —, konfiguriert über die `.env` (ein Trunk pro Appliance, Registrierung **oder** statische IP-Auth). Anbieter-Übersicht: **[docs/trunks.md](docs/trunks.md)**.

Die **Admin-UI** ist eine API-First-App: ein Node/**Fastify**-Service stellt eine **JSON-API** (Agents-CRUD, Anrufe/Requests, OpenAPI) bereit; das Frontend ist eine **[Hybrids.js](https://hybrids.js.org/)**-SPA im **[GlassKit](https://glasskit.jungherz.com/)**-Glas-Look (Web Components, ohne Build). Erreichbar auf `UI_PORT` (Default `8080`), sobald `ADMIN_PASSWORD` gesetzt ist; OpenAPI unter `/openapi.json`, Swagger-UI unter `/docs`.

## Eingesetzt bei

Voice-Office-Hub entsteht im Rahmen des Produkts **[MonaHilft](https://monahilft.de)** und wird dort **produktiv** eingesetzt.

Setzt deine Organisation VOH ebenfalls ein? Wir führen hier gern weitere Nutzer auf — einfach per PR/Issue melden:

- **[MonaHilft](https://monahilft.de)** — produktiver Einsatz (telefonische KI-Agenten)
- _… dein Unternehmen?_

## 🏢 Für Unternehmen (B2B)

Voice-Office-Hub ist als **Appliance für den Unternehmenseinsatz** konzipiert — für Organisationen, die telefonische KI-Agenten **in der eigenen Infrastruktur** betreiben wollen, statt Gespräche an eine fremde Cloud-Plattform zu geben.

- 🔒 **Datenhoheit & DSGVO** — self-hosted im eigenen RZ; Anrufe/Aufnahmen/Transkripte bleiben bei dir. Auch die Stimmen können in der EU bleiben: KugelAudio (Berlin) und Mistral Voxtral (Paris) verarbeiten dort von Haus aus, Azure mit einer EU-Region.
- 🧩 **Integrierbar** — JSON-API (OpenAPI) + Function-Calling binden CRM, Ticketing oder Fachsysteme an.
- 📦 **Schnell ausgerollt** — ein Container, Konfiguration per `.env`; vom Softphone-Test bis zum SIP-Trunk dasselbe Image.
- 🎛️ **Anpassbar** — Agenten, Prompts, Stimmen und Routing pro Rufnummer; Branding/Funktionen erweiterbar.
- 🧠 **Modell-flexibel** — STT/TTS/LLM wählbar (Deepgram, eigene Modelle via Requesty).

### 🎯 Typische Anwendungsfälle

- **Hotline-Entlastung** — Standardanfragen automatisch beantworten, Lastspitzen abfangen.
- **Terminvereinbarung & -verschiebung** — direkt im Gespräch, Anbindung an Kalender-/Praxissystem.
- **After-Hours / 24-7-Annahme** — auch außerhalb der Geschäftszeiten erreichbar bleiben.
- **Vorqualifizieren & weiterleiten** — Anliegen erfassen und per Warm-Transfer an die richtige Stelle.
- **Rückruf- & Nachrichtenerfassung** — strukturiert inkl. Transkript und Zusammenfassung.
- **Telefonische Auskunft** — FAQ, Status, Öffnungszeiten in natürlicher Sprache.

### ⚖️ Self-hosted statt SaaS

| | Voice-Office-Hub (self-hosted) | Cloud-SaaS |
|---|---|---|
| **Datenhoheit** | ✅ Daten im eigenen RZ | ❌ Gespräche bei Drittanbieter |
| **DSGVO** | ✅ volle Kontrolle | ⚠️ AVV/Drittland-Themen |
| **Kostenmodell** | Lizenz/Appliance, planbar | meist pro Minute |
| **Anpassbarkeit** | ✅ offen (API, Tools, Prompts) | begrenzt |
| **Vendor-Lock-in** | gering (eigener Betrieb) | hoch |

**Beratung & Umsetzung:** Die **Jungherz GmbH** unterstützt bei Konzeption, Customizing und Betrieb — von der Trunk-Anbindung über maßgeschneiderte Agenten/Tools bis zum Deployment im eigenen Rechenzentrum. 👉 Kontakt & Referenz: **[Jungherz GmbH](https://www.jungherz.com/)** oder ein Issue in diesem Repo.

## Architektur (Kurzfassung)

```
PSTN → Asterisk (ARI + externalMedia/AudioSocket) → Node-Engine → Voice-Provider (heute Deepgram;
                                                        │          ElevenLabs/OpenAI Realtime/Grok andockbar)
                                                        │                → MongoDB/GridFS
                                Think via Requesty (z. B. Gemini 3.1 Flash Lite)
                                Summary via eigenes Modell (z. B. GPT-4.1 Mini)
                                Tools: HTTP-Endpoints + MCP-Server pro Agent
```

Details: [docs/architecture.md](docs/architecture.md) (inkl. der beiden Nähte für künftige Provider und einen WebRTC-Ingress).

## Quickstart (lokal, OrbStack)

```bash
cp .env.example .env        # ausfüllen: DEEPGRAM_API_KEY, REQUESTY_API_KEY, ARI_PASSWORD, ...
./run.sh build
./run.sh up
./run.sh logs
```

Dann einmalig die Demo-Agents anlegen (`docker exec voh-appliance node /app/dist/scripts/seedAgents.js`), ein **SIP-Softphone** (Zoiper/Linphone) am Container-Asterisk registrieren (`softphone`/`softphone`, setzt `DEV_SOFTPHONE_ENABLED=true` voraus) und die `120` (Vertrieb-Demo) oder `121` (Support-Demo, Flux) anrufen. Für Transfer-Tests ein zweites Softphone als `101`/`101` registrieren (Ziel von `transfer_call`); die `199` ist ein reiner Asterisk-Echo-Test (Mikro-Check). Anrufe an Nummern ohne Agent werden per Default abgewiesen (`UNKNOWN_NUMBER_BEHAVIOR=reject`).

MongoDB lässt sich im Dev per GUI-Client (z. B. NoSQL Booster) auf `127.0.0.1:27100` (DB `voiceagent`) inspizieren.

## Entwicklung ohne Container

```bash
npm install
npm run dev        # benötigt erreichbares Asterisk (ARI) + MongoDB
```

## Dokumentation

- [docs/architecture.md](docs/architecture.md) — Komponenten, Datenfluss, Datenmodell, Implementierungsstand
- [docs/trunks.md](docs/trunks.md) — unterstützte SIP-Trunk-Anbieter (sipgate, easybell, Placetel, Telekom, Twilio …) & deren Konfiguration
- [docs/asterisk-sipgate.md](docs/asterisk-sipgate.md) — Asterisk + sipgate-Trunk, ausführliches Beispiel
- [docs/configuration.md](docs/configuration.md) — ENV, Betriebsmodi, Agent-Felder, Betrieb
- [docs/tools.md](docs/tools.md) — Tools pro Agent: HTTP-Endpoint-Kontrakt & MCP-Server
- [docs/tts-provider.md](docs/tts-provider.md) — TTS-Engines: Auswahl, Kosten, DSGVO/EU-Residency, Stimm-Migration
- [docs/backlog.md](docs/backlog.md) — offene Punkte & Ideen (Web/WebRTC, Admin-UI, Denoising, Flux …)
- [CHANGELOG.md](CHANGELOG.md) — Versionsverlauf

## Lizenz

**Creative Commons Attribution-NonCommercial 4.0 (CC BY-NC 4.0)** — © 2026 Jungherz GmbH. Siehe [LICENSE](LICENSE): Nutzung/Weitergabe/Bearbeitung mit Namensnennung erlaubt, **keine kommerzielle Nutzung** ohne gesonderte Vereinbarung.
