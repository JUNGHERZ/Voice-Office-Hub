# TTS-Provider: Auswahl, Kosten und DSGVO-Einstufung

Welche Stimme ein Agent spricht, entscheidet `speak.provider` — einstellbar im Agenten-Panel. Dieses Dokument beschreibt die verfügbaren Engines, ihre Kosten, ihre datenschutzrechtliche Einstufung und wie man bestehende Stimmen migriert.

Die maßgebliche Quelle im Code ist das Manifest **`src/tts/catalog.ts`**. Daraus speisen sich das Mongoose-Enum, die Auswahlfelder im Panel, die DSGVO-Badges und die Tabellen unten. Wer einen Provider ergänzt, ergänzt ihn dort.

---

## Überblick

| Provider | Pfad | Transport | Sprachen | Preis / 1000 Zeichen | Gemessene TTFA | Verarbeitung |
|---|---|---|---|---|---|---|
| **Deepgram Aura** | native + Voice-Agent | WebSocket `/v1/speak` | en, de u. a. | $0,030 | **218 ms** | 🟢 EU-Endpoint möglich |
| **Mistral Voxtral** | nur native | HTTP + SSE `/v1/audio/speech` | 9 inkl. Deutsch (Stimme siehe unten) | **$0,016** | **400 ms** | 🟢 **EU** |
| **Deepgram Flux TTS** | native + Voice-Agent | WebSocket `/v2/speak` | **nur Englisch** (7 Stimmen) | $0,045 (bis 12.09.2026 frei) | **159 ms** (EU-Endpoint 113 ms) | 🟢 EU-Endpoint (s. u.) |
| **Azure Neural TTS** | nur native | HTTP + REST `/cognitiveservices/v1` | 150+ Locales, echte deutsche Stimmen | $0,016 (Commitment ab $0,0075) | **199 ms** | 🟢 **EU** (regionsabhängig) |
| **Speechify Simba** | nur native | HTTP chunked `/audio/stream` | 3.0 (Default): de, en, es, fr, it, pt · 3.2: nur en | **$0,006–0,010** | 667 ms | 🟡 USA |
| **Fish Audio S2** | nur native | WebSocket + MessagePack | 80+ | $0,015 / 1k **Bytes** (`s2.1-pro-free`: $0) | 324 ms | 🔴 **Drittland** |
| **ElevenLabs** | native + Voice-Agent | WebSocket `stream-input` | 30+ | ≈ $0,11 | **146 ms** | 🟡 USA |
| **KugelAudio (elbic)** | nur native | WebSocket `/ws/tts/stream` | 39, jede Stimme spricht alle ([gemessen in zwölf](#kugelaudio-in-anderen-sprachen)) | ≈ $0,056 — abgerechnet wird **Audiozeit**: 0,0525 €/min | **149 ms** ¹ | 🟢 **EU** (Berlin, EU-Host als Default) |

TTFA = Zeit bis zum ersten Audio-Byte, Median über drei deutsche Sätze mit je frischer Verbindung (`npm run tts-bench`, gemessen 2026-08-18 von einem Entwicklerrechner in Deutschland). Auf Kosten pro gesprochener Minute umgerechnet: ElevenLabs $0,126 · Aura $0,028 · **Voxtral $0,015** · KugelAudio 0,0525 € (≈ $0,061).

¹ Gemessen am 2026-12-08 mit dem Bench. Die Werte schwanken von Tag zu Tag deutlich; am selben Tag lagen Aura bei 101 ms, Azure bei 176 ms und ElevenLabs Flash bei 251 ms. In echten Anrufen kam der erste Ton von KugelAudio im Median nach 101 ms (siehe „Stand der Messungen").

„Pfad" meint den `voiceProvider` des Agents: Die **Deepgram-Voice-Agent-API** reicht nur ihre eigenen Stimmen und ElevenLabs durch. Alle übrigen Engines laufen ausschließlich in der **nativen Kaskade** (`voiceProvider: "native"`). Stellt man am Agenten trotzdem einen nativ-only-Provider ein, fällt der Voice-Agent-Pfad mit einer Warnung auf die Deepgram-Stimme zurück — ein Anruf scheitert nie an der TTS-Auswahl.

---

## Auswahlhilfe

**Deutscher Agent, DSGVO im Vordergrund → Mistral Voxtral.** Einzige Engine im Feld mit EU-Verarbeitung als Standard und mit Abstand die günstigste — rund ein Achtel der ElevenLabs-Kosten. Der Preis dafür ist Latenz: 400 ms gegenüber 146 ms bei ElevenLabs, also gut eine Viertelsekunde mehr, bis das erste Wort kommt. Das ist im Gespräch spürbar, aber nicht disqualifizierend.

**Niedrigste Latenz zählt mehr als alles andere → ElevenLabs.** Der warm gehaltene Socket mit `auto_mode` ist im Feld unerreicht (146 ms) — und mit $0,126 je gesprochener Minute rund achtmal so teuer wie Voxtral.

**Guter Mittelweg → Deepgram Aura.** 218 ms und $0,028/min, dazu derselbe Anbieter wie beim STT und ein EU-Endpoint.

**Für deutsche Telefonagenten → Azure Neural TTS.** Gemessen 199 ms bis zum ersten Ton — nur 60 ms hinter ElevenLabs, dabei rund ein Zehntel der Kosten, echte deutsche Stimmen und Verarbeitung in `westeurope`. Damit ist es der einzige Anbieter im Feld, der Latenz, Kosten, deutsche Sprachqualität und EU-Residency zugleich erfüllt; alle anderen geben mindestens eines davon auf.

**Europäischer Anbieter, schnelle Antwort, Zahlen ohne Prompt-Regel → KugelAudio.** Im selben Bench schneller als Azure und ElevenLabs, in echten Anrufen rund 0,1 s bis zum ersten Ton, Betreiber in Berlin, EU-Host als Standard. Daten, Uhrzeiten, Beträge und Telefonnummern liest es so sicher wie Azure — ElevenLabs Flash und Turbo verzählen sich dabei (siehe „Zahlen, Daten, Abkürzungen"). Der Preis: abgerechnet wird jede erzeugte Sprachsekunde, die TTS kostet damit je Gesprächsminute etwa das Drei- bis Vierfache von Azure, aber rund die Hälfte von ElevenLabs.

Die Herstellerangaben taugen für diese Entscheidung nicht: Mistral nennt 70–90 ms, das ist reine Modellzeit; die eigene Doku spricht von ~0,8 s End-to-End — gemessen sind es 400 ms. Deshalb das Messharness (siehe „Messen").

---

## DSGVO und EU-Residency

Anrufaudio und Transkripte sind personenbezogene Daten. Wo die TTS-Engine verarbeitet, ist damit eine Frage der Auftragsverarbeitung, nicht des Geschmacks.

| Provider | Betreiber | Verarbeitung | Einstufung |
|---|---|---|---|
| **Mistral Voxtral** | Mistral AI SAS, Paris (FR) | EU per Default; 30 Tage Missbrauchs-Retention, Zero Data Retention im Scale-Tarif | 🟢 **EU** — keine Drittlandübermittlung |
| **Deepgram** (Aura, Flux-STT, Voice Agent) | Deepgram Inc. (US) | `api.eu.deepgram.com` seit 10.01.2026 allgemein verfügbar; unterstützt `/v1/speak`, `/v2/listen`, `/v1/agent/converse`. Gleiche Keys, nur andere Domain | 🟢 **mit EU-Endpoint** — ohne ihn 🟡 |
| **ElevenLabs** | ElevenLabs Inc. (US) | Mit **EU-Data-Residency** (nur Enterprise) liegt die Speicherung in der EU; zusammen mit Zero Retention Mode auch die Verarbeitung. Ohne sie USA. | 🟢 **mit EU-Residency** — ohne sie 🟡 |
| **Azure Neural TTS** | Microsoft Ireland Operations Ltd. | Verarbeitung in der **gewählten Region** — `westeurope` (Niederlande) oder `germanywestcentral` (Frankfurt) bleiben in der EU | 🟢 **EU** bei EU-Region — eine US-Region hebelt die Einstufung still aus |
| **Speechify** *(geplant)* | Speechify Inc. (US) | laut Datenschutzerklärung Verarbeitung und Speicherung in den USA | 🟡 SCC/DPF erforderlich |
| **Fish Audio** *(geplant)* | Shanghai Qita Dynamic Technology Co., Ltd (CN) | keine Residency-Zusage | 🔴 **Drittland ohne Angemessenheitsbeschluss** |
| **Deepgram Flux TTS** | Deepgram Inc. (US) | `api.eu.deepgram.com` bedient `/v2/speak` **nachweislich** (live geprüft, von Deutschland aus schneller als global) — Deepgram führt den Pfad in seiner Regionsliste aber nicht auf | 🟢 **mit EU-Endpoint** — für eine belastbare Zusage bei Deepgram bestätigen lassen |
| **KugelAudio (elbic)** | KugelAudio / elbic, Berlin (DE) | Der Default-Host dieses Projekts `api.eu.elbic.com` verarbeitet in der EU; der globale Host `api.elbic.com` kann außerhalb der EU antworten. EU-AVV verfügbar; Zero Retention nur als Selbstauskunft, ISO 27001 oder SOC 2 nicht belegt. Jede Ausgabe trägt ein KI-Wasserzeichen (AI Act Art. 50) | 🟢 **EU** mit dem Default-Host — Zertifizierungen fehlen bislang |

**Empfohlene Konfiguration für deutsche Installationen** — alle drei Anbieter auf ihre EU-Endpunkte legen:

```bash
# Deepgram: ein Schalter für STT, Aura-TTS, Flux-TTS und die Voice-Agent-API
DEEPGRAM_REGION=eu

# ElevenLabs — NUR mit Enterprise-Vertrag, sonst schlägt die Verbindung fehl
ELEVENLABS_BASE_URL=wss://api.eu.residency.elevenlabs.io/v1

# Mistral, Azure und KugelAudio brauchen nichts: EU ist dort der Standard bzw. die Region
# (KugelAudio: KUGELAUDIO_BASE_URL nur setzen, wer bewusst den globalen Host will)
```

**Warum ein Schalter und nicht vier URLs (0.8.12).** Bis 0.8.11 mussten `NATIVE_STT_URL`, `NATIVE_TTS_URL`, `NATIVE_TTS_FLUX_URL` und `DEEPGRAM_AGENT_URL` einzeln umgestellt werden — und genau das ging schief: Auf dem Live-Dev war keine davon gesetzt, das Anruferaudio lief also monatelang über `api.deepgram.com` in die USA, obwohl dieser Abschnitt es anders empfahl. Eine vergessene Zeile fällt bei vier Variablen niemandem auf; ein Schalter kann nicht halb greifen. Die vier URLs bleiben als Escape-Hatch bestehen und gewinnen weiterhin — laufen sie und die Region auseinander, warnt die Engine beim Start mit den Namen der Abweichler, und das Startlog nennt immer den tatsächlich verwendeten STT-Host.

Der Unterschied ist nicht nur rechtlich. Von Nürnberg aus gemessen, echter Flux-WebSocket auf `flux-general-multi`:

| Endpunkt | Verbindung offen | TCP-RTT |
|---|---:|---:|
| `api.deepgram.com` (USA) | 514 ms | 143 ms |
| `api.eu.deepgram.com` (Frankfurt) | 52 ms | 7 ms |

Die 462 ms schlagen voll auf `timeToFirstAudioMs` durch, weil `start()` die Begrüßung erst nach `Promise.all([stt.start(), tts.start()])` spricht. Die laufende Round-Trip-Zeit verzögert zusätzlich jedes EndOfTurn um rund 136 ms — auf jedem Turn, nicht nur beim Verbindungsaufbau.

Ein Sonderfall, der beim manuellen Umstellen leicht danebengeht: Die Voice-Agent-URL liegt global auf einer **eigenen** Domain (`agent.deepgram.com`), in der EU dagegen auf derselben `api.eu`-Domain wie alles andere. Ein `agent.eu.deepgram.com` existiert nicht — wer stumpf ein `eu.` einsetzt, baut eine tote URL.

`ELEVENLABS_BASE_URL` gilt **systemweit** — die native Kaskade und die Dritt-TTS-Durchreiche der Voice-Agent-API nutzen dieselbe Basis. Es gibt keinen Weg, versehentlich nur den einen Pfad umzustellen.

**Warum die EU-URL nicht der Default ist:** ElevenLabs bietet Data Residency ausschließlich im Enterprise-Tarif. Ein normaler Account bekommt auf dem Residency-Host keine Verbindung — als Default würde die Variable also jede Installation ohne Enterprise-Vertrag beim ersten ElevenLabs-Anruf brechen. Sie gehört deshalb bewusst in die `.env` der jeweiligen Installation.

Die Badges im Agenten-Panel zeigen dieselbe Einstufung direkt bei der Auswahl, damit die Entscheidung nicht erst in der Doku auffällt.

### Geklonte Stimmen sind personenbezogene Daten

Eine Stimme, die eine identifizierbare Person nachbildet, ist ein personenbezogenes Datum — zusätzlich zum Persönlichkeitsrecht an der eigenen Stimme. Praktisch heißt das:

- **Einwilligung der Sprecherin bzw. des Sprechers** einholen und dokumentieren, und zwar ausdrücklich für die Synthese, nicht nur für die Aufnahme.
- **Löschfrist festlegen.** Mistrals Voice-API kennt dafür `retention_notice` (Standard 30 Tage); die Admin-API setzt den Wert bei jedem Anlegen mit.
- **Nicht mehr benötigte Klone löschen** (`DELETE /api/tts/voices/:id`).

---

## Stimmen migrieren (ElevenLabs → Voxtral)

Voxtral klont zero-shot aus ~3 Sekunden Referenzaudio, in Blindtests wurde es gegenüber ElevenLabs Flash v2.5 in 68,4 % der Vergleiche bevorzugt. Ein Wechsel ist damit realistisch — mit zwei Einschränkungen.

**Für Deutsch führt kein Weg am Klonen vorbei.** Die Cloud-API hält nur zehn Preset-Stimmen bereit, alle englisch (acht Varianten einer US-Stimme, zwei britische), davon eine einzige weibliche. Voxtral ist ein Cloning-Modell — die eigentliche Stimme bringt man selbst mit. Deutscher Text mit einer englischen Preset-Stimme funktioniert zwar (cross-lingual, geprüft), klingt aber entsprechend. Ein deutscher Produktionsagent braucht eine geklonte Stimme.

> **Nicht aus ElevenLabs-Ausgaben klonen.** Die Nutzungsbedingungen von ElevenLabs untersagen, erzeugtes Audio als Eingabe für Modelltraining oder für konkurrierende Dienste zu verwenden. Ein paar Sekunden generierte Sprache in Voxtral zu klonen wäre genau das.

**Der saubere Weg** ist, aus derselben **Originalaufnahme** neu zu klonen, aus der die ElevenLabs-Stimme entstanden ist — also aus dem Rohmaterial der Sprecherin bzw. des Sprechers, an dem die eigenen Nutzungsrechte bestehen. Drei Sekunden genügen.

```bash
# Referenzaufnahme (WAV/MP3) base64-kodieren und anlegen
BASE64=$(base64 -i stimme-original.wav)
curl -X POST http://localhost:8080/api/tts/voices \
  -H "x-api-key: $ADMIN_API_KEY" -H "Content-Type: application/json" \
  -d "{\"name\":\"Empfang\",\"sampleAudio\":\"$BASE64\",\"sampleFilename\":\"stimme-original.wav\",\"retentionNotice\":30}"
```

Die zurückgegebene `id` trägt man am Agenten als Stimme ein (Panel: Feld „Eigene/geklonte Stimm-ID"). Bestehende Stimmen listet `GET /api/tts/voices`, Löschen `DELETE /api/tts/voices/:id`.

---

## Zahlen, Daten, Abkürzungen

Ein Telefonagent nennt ständig Termine, Uhrzeiten, Beträge und Rufnummern. Liest die Stimme sie falsch, nennt der Agent eine falsche Auskunft. Gemessen am 2026-12-08: dieselben zehn Sätze über die Produktions-Adapter bei 8 kHz, das Audio danach von Deepgram transkribiert, ohne Zahlenformatierung (`smart_format=false`, `numerals=false`). KugelAudio am 2026-12-21 noch einmal, nachdem der Anbieter die Aussprache nachgebessert hatte.

| Satzteil | KugelAudio kugel-3.5 | Azure (Seraphina, Katja) | ElevenLabs Flash / Turbo v2.5 |
|---|---|---|---|
| „14.03.2026 um 14:30 Uhr" | ✅ vierzehnten März zweitausendsechsundzwanzig um vierzehn Uhr dreißig | ✅ | ❌ „vierzehnten dritten …", Jahr verzählt |
| „3. Juni, von 8 bis 17 Uhr" | ✅ | ✅ | ✅ |
| „249,90 € inklusive 19 %" | ✅ zweihundertneunundvierzig Euro neunzig Cent | ✅ | ❌ falscher Betrag |
| „0221 4567890", „+49 176 …" | ✅ Ziffer für Ziffer, Pausen zwischen Gruppen | ✅ Ziffer für Ziffer | ❌ Ziffern verschluckt, „+49" unverständlich |
| „12a, 50667 Köln" | ✅ fünf null sechs sechs sieben | ✅ | ❌ |
| „1998", „1.250" | ⚠️ „im Jahr 1998", „seit 1998" und „von 1998 bis 2005" richtig, ein Jahr ohne solches Wort davor („wurde 1998 gegründet") als eintausendneunhundertachtundneunzig — verständlich, aber unüblich | ✅ neunzehnhundertachtundneunzig | ❌ Jahr verzählt |
| „2,5 Stunden", „3,7 km" | ✅ | ✅ | ✅ |
| „A-4711-23" | ✅ A, vier sieben eins eins, zwei drei | ⚠️ „siebenundvierzig elf **bis** dreiundzwanzig" | ❌ unverständlich |
| „z. B.", „ca.", „10 Min." | ✅ zum Beispiel, circa, zehn Minuten — am 2026-12-08 kamen „z. B." und „Min." noch verstümmelt heraus | ✅ zum Beispiel, circa, Minuten | ⚠️ teils |
| „9:00 und 9:30 Uhr am 05.01." | ✅ neun Uhr … am fünften Januar | ✅ | ❌ „null fünften ersten" |

**ElevenLabs Flash und Turbo lesen Ziffern selbst und verzählen sich dabei** — aus 249,90 € wurde ein anderer Betrag, aus 2026 ein anderes Jahr. Wer diese Modelle einsetzt, braucht weiterhin die Prompt-Regel, Zahlen, Daten und Uhrzeiten ausgeschrieben zu formulieren.

**KugelAudio normalisiert serverseitig**, und zwar vor der Synthese: Das Protokoll meldet den normalisierten Text in `generation_started` mit (Telefonnummern mit eingefügten Pausen `<|break_500|>`). Ganz deckungsgleich mit dem Audio ist diese Meldung nicht — bei „im Jahr 1998" steht dort „eintausendneunhundert…", gesprochen wird „neunzehnhundert…". Die Prompt-Regel für Zahlen entfällt bei KugelAudio. Seit einem Update des Anbieters im Dezember 2026 löst der Normalisierer auch „z. B." und „Min." auf, und „seit 1998" klingt wie „im Jahr 1998".

**Abkürzungen bei KugelAudio, nachgemessen am 2026-12-21.** Viele gängige spricht das Modell selbst richtig aus, der Normalisierer lässt sie stehen. Bei Wochentagen und Monaten und bei „bzw." stimmt es noch nicht:

| Abkürzung | KugelAudio kugel-3.5 |
|---|---|
| „z. B.", „z.B.", „ca.", „Min." | ✅ zum Beispiel, circa, Minuten |
| „Dr.", „Kunden-Nr.", „inkl. MwSt.", „zzgl.", „usw.", „Goethestr.", „3. OG" | ✅ Doktor, Kundennummer, inklusive Mehrwertsteuer, zuzüglich, und so weiter, Goethestraße, dritten Obergeschoss |
| „bzw." | ❌ „bezüglich" — das ändert den Sinn |
| „d. h." | ⚠️ „das heißt, h" |
| „Mo. bis Fr.", „Mo.–Fr.", „Sa." | ❌ unverständlich, etwa „Mofa" |
| „Mi., 7. Jan." | ❌ „Mi sieben, Jan" — Wochentag und Monat bleiben abgekürzt, aus dem siebten wird „sieben" |

Für KugelAudio gehört damit weiter in den Prompt: Wochentage und Monate ausschreiben, kein „bzw." und kein „d. h.". Die einfachere Regel „keine Abkürzungen" deckt alles ab. Wochentage, Monate, „bzw." und „d. h." kamen in zwei Durchgängen gleich falsch heraus, im zweiten hörte zusätzlich `nova-3` mit; bei „bzw." hörten beide „bezüglich".

**Azure liest am robustesten**, einschließlich der Abkürzungen. Einzige Schwäche im Test: Bindestriche in Kennungen liest es als Spanne („bis").

Eine Falle beim Nachmessen: **`nova-3` ist für Zahlen kein neutrales Ohr.** Auch mit abgeschalteter Formatierung schreibt es eine Ziffernfolge wie „fünf null sechs sechs sieben" als „fünfzigtausendsechshundertsiebenundsechzig" und macht aus „eintausendneunhundert…" ein „neunzehnhundert…". Die Tabelle oben stützt sich deshalb auf `nova-2`, das wörtlicher transkribiert.

Zahlenlastige Sätze sprechen sich außerdem langsamer: Die zehn Testsätze kamen bei KugelAudio auf 9,4 Zeichen je Sekunde gegenüber rund 18 bei normalem Text. Wo nach Audiozeit abgerechnet wird, kostet ein solcher Satz je Zeichen also etwa doppelt so viel.

---

## Technische Hinweise

### Voxtral gibt 24 kHz aus — die Telefonstrecke fährt 8 kHz

Voxtral synthetisiert fest mit 24 kHz. Die Umsetzung auf `AUDIO_SAMPLE_RATE` übernimmt `src/audio/resample.ts`: ein Polyphase-FIR mit Fenster-Sinc-Prototyp, Cutoff 3600 Hz, ~96 Taps. Gemessene Kurve: bis 3 kHz flach, bei 4 kHz (der Ziel-Nyquistfrequenz) −48,7 dB, darüber −71 dB und mehr.

Der Filter ist nicht optional. Ohne ihn faltet sich alles zwischen 4 und 12 kHz — Zischlaute, Plosive — zurück ins Sprachband und wird als metallisches Sirren hörbar. Die vorhandenen Filter im Medienpfad helfen nicht: der DC-Blocker in `audiosocketServer.ts` ist ein 6-Hz-*Hoch*pass, die Rampen sind 5-ms-Hüllkurven.

### HTTP-TTS klingt anders als WebSocket-TTS

Aura und ElevenLabs halten einen Socket offen; Voxtral fährt **einen Request je Satz**. Streng seriell heißt das: an jeder Satzgrenze eine Lücke in Höhe der Request-Latenz. Läuft die Playout-Queue dabei leer, blendet die Medienstrecke aus und wieder ein — als Kerbe hörbar.

Gegenmittel ist `NATIVE_HTTP_TTS_CONCURRENCY=2`: der nächste Satz wird vorgeholt, während der aktuelle noch spielt. Die Ausgabereihenfolge bleibt garantiert (Head-of-Line-Emitter in `src/native/ttsHttp.ts`). Der Standard ist `1`; auf `2` erhöhen, wenn Antworten zerhackt klingen.

### Azure: REST statt WebSocket — und was das kostet

Azure kann Text streamen (Tokens direkt in den Socket, ohne auf Satzgrenzen zu warten), aber nur über den WebSocket-v2-Endpunkt — und den unterstützt Microsoft ausschließlich in den SDKs für **C#, C++ und Python**. Für Node gibt es weder SDK-Feature noch öffentlich dokumentiertes Wire-Format; ein Nachbau wäre geraten, nicht spezifiziert.

Der Adapter fährt deshalb REST: ein `POST /cognitiveservices/v1` je Satz, SSML im Body. Architektonisch ist Azure damit in derselben Klasse wie Voxtral — mit demselben Vorbehalt bei den Satzgrenzen (siehe „HTTP-TTS klingt anders"). Dafür sind `raw-8khz-16bit-mono-pcm` und `raw-16khz-16bit-mono-pcm` native Formate: **kein Resampling**, anders als bei Voxtral.

Der Sprechtext wird XML-escaped, bevor er ins SSML geht. Das ist nicht Kosmetik — ein kaufmännisches Und aus der LLM-Antwort („Meyer & Sohn") würde das Dokument sonst zerreißen und Azure mit 400 antworten lassen; der Satz fiele stumm aus.

Stimmen stehen bei Azure im **Modellfeld**, nicht im Stimmfeld: der Name *ist* die Stimme (`de-DE-KatjaNeural`), genau wie bei Aura.

**Stimmauswahl (0.8.11).** Der Katalog führt zehn kuratierte Stimmen — acht deutschsprachige plus zwei englische —, die im Agenten-Panel als Dropdown erscheinen. Region `westeurope` bietet insgesamt 774 Stimmen, davon 27 deutsche; alles außerhalb der Auswahl geht weiterhin über das Freitextfeld, und die vollständige, regionsaktuelle Liste holt `GET /api/tts/voices?provider=azure` direkt bei Azure ab. Der Katalog bleibt bewusst eine Einstiegsauswahl statt einer Kopie: eine gepflegte Liste von 774 Einträgen veraltet, und erfundene Namen hatten wir schon (siehe Voxtral).

Gemessen in `westeurope` (Median aus drei Läufen bei warmer Verbindung, derselbe Satz):

| Stimme | TTFA | Audiodauer |
|---|---:|---:|
| `de-DE-ConradNeural` | 61 ms | 8,20 s |
| `de-DE-KatjaNeural` | 93 ms | 8,80 s |
| `de-DE-FlorianMultilingualNeural` | 97 ms | 7,14 s |
| `de-DE-SeraphinaMultilingualNeural` *(Default)* | 132 ms | 8,35 s |
| `de-DE-AmalaNeural` | 211 ms | 9,12 s |
| `de-DE-Seraphina:DragonHDLatestNeural` | 299 ms | 7,45 s |
| `de-DE-Mia:MAI-Voice-2-Flash` | 503 ms | 6,80 s |

**Der Default ist `de-DE-SeraphinaMultilingualNeural`, obwohl Conrad doppelt so schnell antwortet.** Grund ist die Laufzeit-Übersetzung: der `callLocalizer` wechselt die Sprache mitten im Gespräch, und die mehrsprachigen Stimmen decken laut Azure über 90 weitere Locales mit derselben Klangfarbe ab. Eine einsprachige Stimme wechselte dabei hörbar die Identität. Für rein deutsche Agenten ohne Übersetzung ist Conrad oder Katja die schnellere Wahl.

**Die `MAI-Voice-2`-Stimmen sind trotz des Namenszusatzes „Flash" nichts für die Telefonie**: 503 ms bis zur ersten Silbe sind das Vier- bis Achtfache der klassischen Neural-Stimmen. Ihre 18 Sprechstile sind für Vorproduktion gedacht, nicht für ein Gespräch, das auf die erste Silbe wartet.

Ein Hinweis zur Messung: mit **kalter** Verbindung liegen dieselben Stimmen bei 233–254 ms statt 61–132 ms — der TLS-Handshake dominiert. Innerhalb eines Anrufs mit dicht aufeinanderfolgenden Sätzen ist die Verbindung warm, nach einer längeren Hörpause nicht mehr. Das ist derselbe Effekt, den der Abschnitt „HTTP-TTS klingt anders als WebSocket-TTS" weiter oben beschreibt; die dortigen Zahlen sind entsprechend die pessimistischere Referenz.

**Sprechtempo (0.8.10).** `speak.speed` wirkt bei Azure als `<prosody rate>` im SSML — als Prozentwert relativ zur Standardgeschwindigkeit, also 1.2 → `+20%`. Der Multiplikator wird auf 0,5–2,0 geklemmt (darüber rendert Azure die Stimme nicht mehr sauber); außerhalb des Bereichs gibt es eine Warnzeile, keinen Fehler. Ist nichts gesetzt, bleibt das `prosody`-Tag ganz weg — ein `rate='+0%'` wäre wirkungslos, aber zusätzliche Angriffsfläche im XML-Dokument.

Gemessen an `de-DE-SeraphinaMultilingualNeural`, derselbe Satz:

| `speak.speed` | Audiodauer |
|---|---:|
| unset / 1.0 | 8,35 s |
| 1.1 | 7,64 s |
| 1.2 | 6,94 s |
| 1.3 | 6,21 s |

Die mehrsprachigen Neural-Stimmen sprechen von Haus aus eher ruhig; 1.1–1.2 klingt am Telefon flüssiger, ohne gehetzt zu wirken. Die DragonHD-Varianten sind schon ohne `prosody` rund 20 % schneller, kosten aber etwa 100 ms mehr bis zur ersten Silbe.

### Speechify: warum simba-3.0 und kein SSML

Default ist `simba-3.0`, nicht das neuere `simba-3.2` — **nur 3.0 spricht Deutsch** (dazu en, es, fr, it, pt-BR). 3.2 ist streaming-nativ und schneller, aber englisch-only.

Die dokumentierten `*_32`-Stimmen gehören zu 3.2 und damit zu Englisch. Der Katalog führt 983 Stimmen, davon **44 mit `de-DE` für simba-3.0** (live abgerufen 2026-08-18). Im Manifest steht eine Auswahl — die `-agent`-Varianten (`katharina-agent`, `benedikt-agent`, `henrik-agent`) sind ausdrücklich für Sprachassistenten gebaut. Die vollständige Liste holt `GET /api/tts/voices?provider=speechify&model=simba-3.0`.

Emotion und Tempo gingen bei Speechify nur über SSML. Das ist bewusst nicht verdrahtet: Das LLM müsste Markup erzeugen, der Satz-Chunker schneidet aber an `.`/`!`/`?` — also mitten durch ein Tag —, und das Markup landete im DB-Transkript und im Sprach-Scorer. Großer Radius für einen kosmetischen Gewinn.

Falls der Dienst statt rohem PCM doch einen WAV-Container liefert, schneidet der Adapter den Header ab; sonst wäre er am Satzanfang als Knacks zu hören.

### Fish Audio: Drittland, MessagePack und eine offene Frage

Fish ist der einzige Anbieter im Feld mit **roter** Einstufung: betrieben von Shanghai Qita Dynamic Technology Co., Ltd, ohne Angemessenheitsbeschluss. Anrufaudio und -text sind personenbezogen. Der Provider ist deshalb doppelt gesperrt — ohne `FISH_AUDIO_ENABLED=true` erscheint er weder im Panel noch baut ihn der Anruf (Fallback auf Aura). Vor dem Einschalten gehören eine eigene Transfer-Folgenabschätzung und SCC dazu.

Technisch fällt Fish zweimal aus der Reihe: Es serialisiert mit **MessagePack** statt JSON (die einzige neue Laufzeitabhängigkeit des ganzen Blocks), und es rechnet in **UTF-8-Bytes** statt in Zeichen ab — deutsche Umlaute und ß kosten doppelt. `metrics.ttsCharacters` trägt bei Fish deshalb Bytes; eine zeichengenaue Zahl wäre für die Kostenrechnung schlicht falsch.

**`sample_rate: 8000` wird akzeptiert** — die offene Frage aus dem Plan ist damit beantwortet. Gegengeprüft mit demselben Satz bei 8000, 16000 und 44100 Hz: die Bytezahlen skalieren mit der Rate (1,76 s / 2,09 s / 1,95 s Sprache), bei einem ignorierten Parameter wäre dreimal dieselbe Datenmenge gekommen. Es wird also **nicht resampelt**.

Scheitert ein Handshake, liest der Adapter den Antwort-Body aus: Statt `Unexpected server response: 402` steht die Erklärung des Dienstes im Log.

### ElevenLabs meldet kein Turn-Ende

Der reale `stream-input`-Endpoint sendet `isFinal` erst beim Verbindungsende, nicht als Antwort auf `flush` — geprüft mit `auto_mode=true` und `=false`, in beiden Fällen gleich. Das `flushed`-Event des Adapters feuert deshalb erst beim Schließen. Produktiv hat das heute keine Folge (einziger Verbraucher wäre `agentAudioDone`, und das Auflegen wartet über `MediaSession.pendingMs()`), aber wer ein verlässliches Turn-Ende braucht, muss auf `multi-stream-input` mit `close_context` wechseln — den Endpoint nutzt der Voice-Agent-Pfad bereits.

### KugelAudio: nativer Endpoint statt ElevenLabs-Kompatibilität

KugelAudio bietet eine ElevenLabs-kompatible Schicht an, die der vorhandene ElevenLabs-Adapter unverändert bedienen könnte. Sie schließt den Socket aber nach jedem Stream und kennt weder ein serverseitiges Abbrechen noch ein Turn-Ende. Der Adapter `src/native/ttsKugel.ts` spricht deshalb den nativen Endpoint `/ws/tts/stream` an. Live geprüft am 2026-12-08 gegen `api.eu.elbic.com` mit `kugel-3.5` bei 8 kHz:

- **Eine Verbindung je Anruf.** Die Config (`voice_id`, `model_id`, `sample_rate`, `language`, `speed`) geht einmal je Verbindung raus und gilt für alle folgenden Turns. Die Verbindung übersteht 70 s Leerlauf; schließt der Server trotzdem, verbindet der nächste Satz neu und schickt die Config erneut.
- **Turn-Ende ist verlässlich**, anders als bei ElevenLabs: Auf `{"flush":true}` folgen das restliche Audio, `final` und `session_closed` mit dem Verbrauch des Turns.
- **Barge-in ohne Reconnect.** `{"cancel":true}` bestätigt der Server rund 40 ms später mit `interrupted`. Dazwischen kann noch ein Audio-Frame des alten Turns eintreffen; der Adapter verwirft deshalb alles bis zur Bestätigung (dieselbe Quarantäne wie bei Auras `Cleared`). Bleibt die Bestätigung 2 s aus, hebt er die Quarantäne mit einer Warnung auf, damit der Agent nicht verstummt.
- **Sprache** *(seit 0.21.11)*: Uhrzeiten, Daten und Preise liest der Server in der Sprache vor, die man ihm nennt. Die Engine nennt sie zu jedem Text neu, siehe [KugelAudio in anderen Sprachen](#kugelaudio-in-anderen-sprachen). `speak.language` ist nur noch der Startwert; ohne ihn beginnt der Agent in seiner STT-Sprache, bei `multi` in der Sprache von Begrüßung und Prompt (`contentLanguage`).
- **Nie mehr als ein Turn beim Server** *(seit 0.21.11)*: Ein Cancel trifft dort nur den laufenden Turn. Lag ein zweiter schon in der Warteschlange, etwa die Antwort hinter einer Warteansage, sprach ihn der Server nach dem Abbruch trotzdem (gemessen am 28.12.2026). Der Adapter schickt den nächsten Turn deshalb erst nach dem `final` des vorigen; hörbar ist das nicht, weil der Server dem Abspielen voraus ist. Bleibt ein `final` aus, verbindet er nach 3 Sekunden ohne jede Nachricht neu.
- **Abrechnung nach Audiozeit:** 0,0525 € je erzeugter Minute. `metrics.ttsCharacters` zählt wie bei allen Anbietern die gesendeten Zeichen. Die vom Anbieter gemeldete Audiozeit steht seit 0.19.5 in `metrics.ttsAudioSeconds` (Sekunden, zwei Nachkommastellen) und damit auch im Ereignis `call.ended`; dieselbe Zahl schreibt der Adapter am Anrufende ins Log (`KugelAudio-Verbrauch laut Anbieter`, dort zusätzlich die Cent). Ein abgebrochener Turn meldet keinen Verbrauch: Mit Barge-ins oder Auflegen mitten in einer Antwort ist der Wert eine Untergrenze. Ein Gespräch mit `ttsAudioSeconds: 0` bei `ttsCharacters` über null hatte keinen einzigen vollständig gesprochenen Turn.
- `speed` ist auf 0,8–1,2 begrenzt; der Server liefert 8000, 16000, 22050, 24000 und 44100 Hz, ohne Resampling auf unserer Seite.

### KugelAudio in anderen Sprachen

Jede KugelAudio-Stimme spricht die 39 Sprachen des Modells mit derselben Klangfarbe. Eine deutsche Stimme behält dabei einen Akzent. Gemessen am 28.12.2026 mit Sandra Kessler (`kugel-3.5`, 8 kHz): dieselben zwei Sätze je Sprache, einer mit Datum, Uhrzeit und Preis, das Audio danach von zwei Spracherkennungen beurteilt.

| Sprache | Stimme verständlich | Zahlen und Uhrzeiten | Anrufer wird verstanden (`flux-general-multi`) |
|---|---|---|---|
| Englisch, Französisch, Spanisch, Italienisch, Niederländisch, Portugiesisch, Russisch | ja | in der Sprache der Antwort | ja |
| Türkisch, Polnisch, Rumänisch | ja | in der Sprache der Antwort | nein |
| Ukrainisch | starker Akzent | in der Sprache der Antwort | nein |
| Arabisch | mäßig | in der Sprache der Antwort | nein |

Die letzte Spalte ist eine Grenze der Spracherkennung, nicht der Stimme: `flux-general-multi` kennt zehn Sprachen (de, en, es, fr, hi, it, ja, nl, pt, ru). Der Nachfolger `flux-general-multi-v1.5` verstand im Test auch Türkisch, Polnisch, Rumänisch und Ukrainisch, war am 28.12.2026 aber noch nicht auf dem EU-Endpoint verfügbar.

**Zahlen in der richtigen Sprache (0.21.11).** Der Server liest „8:30“ in der Sprache vor, die ihm die Config nennt. Ohne Angabe rät er je Satz und bleibt oft beim Deutschen, mit fest eingestelltem Deutsch immer: „We're open from acht Uhr dreißig“. Die Engine nennt ihm deshalb zu jedem Text dessen Sprache ([spokenLanguage.ts](../src/native/spokenLanguage.ts)):

1. **Am Wortlaut.** Die Antwort schreibt das Sprachmodell, sie enthält also keine Hörfehler. Funktionswörter, Wochentage und Monate verraten ihre Sprache, bei Kyrillisch, Arabisch, Griechisch und anderen schon die Schrift. Das wirkt ab der ersten Antwort und auch bei Agenten, die fest auf eine Sprache gestellt sind. Eine andere als die erwartete Sprache muss zwei Wörter Vorsprung haben, und Namen zählen für sie nicht: „The Barber Shop hat von 9 bis 18 Uhr geöffnet“ bleibt deutsch.
2. **Aus dem Gespräch.** Verrät der Satz nichts („14:30.“), gilt die [Gesprächssprache](configuration.md#ansagen-lokalisierung-0626-erweitert-in-0627), sonst die zuletzt gesprochene.

Die Sprache gilt beim Server für einen ganzen Turn. Zeigt sich mitten in einer Antwort, dass sie eine andere ist, beendet der Adapter den Turn, stellt um und beginnt einen neuen. Der erste Ton kommt dadurch nicht später, und eine Lücke entsteht nicht. Gemessen an 4.545 Sätzen mit Ziffern aus erfundenen Antworten: Alle 1.573 deutschen blieben deutsch, darunter 1.087 mit fremden Firmen-, Straßen- und Personennamen. In der ersten fremdsprachigen Antwort eines deutschen Agenten stimmte die Sprache je nach Sprache in 95 bis 100 % der Sätze, danach immer. In 14 Sprachen ohne Wortliste, etwa Dänisch oder Kroatisch, setzte sich nur in einem von 725 Sätzen eine falsche durch. Abschalten lässt sich das mit `NATIVE_TTS_LANGUAGE_FOLLOW=false`.

Grenzen: Russisch und Ukrainisch beugt der Anbieter Zahlen nicht („с восемь тридцать“), verständlich ist es trotzdem. Sprachen ohne Wortliste (etwa Tschechisch oder Kroatisch) stimmen ab der zweiten Antwort, sobald der Localizer sie erkannt hat, und nur bei Agenten mit `language: "multi"`. Sprachen, die KugelAudio nicht kennt (etwa Albanisch), ändern nichts.

### Wie genau die Sprechuhr je Anbieter arbeitet

Fällt der Anrufer ins Wort, hält die Sprechuhr (`src/native/speechClock.ts`) fest, wie weit die Sprachausgabe wirklich gekommen war — der Rest wird abgeschnitten und durch eine Auslassung ersetzt. Sie sitzt in der `NativeSession`, das Verhalten ist also für alle Anbieter gleich. Verschieden ist nur, wie genau sie gefüttert werden kann:

| Anbieter | Zuleitung | Auflösung |
|---|---|---|
| **ElevenLabs** | `alignment.chars` je Wire-Nachricht → `segment(text, "")` | eine Nachricht (~0,5–1 s), darin proportional |
| **Azure · Mistral · Speechify** | `segment(text)` je Auftrag aus `ttsHttp.ts` | ein Satz, darin proportional |
| **Deepgram Aura** | keine Meldung → Schätzung über die Sprechrate; `Flushed` bestätigt den erzeugten Stand *(0.19.9)* | Wort ± 1 |
| **Deepgram Flux TTS** | `text_spoken` aus `SpeechInterrupted` | exakt (serverseitig) |
| **KugelAudio** | keine Meldung — `generation_started` trägt den normalisierten Text und überholt das Audio → Schätzung über die Sprechrate, kalibriert am `final`, das zugleich den erzeugten Stand bestätigt *(0.19.9)* | Wort ± 1 |

Zwei Punkte, die beim Nachbauen zählen:

**ElevenLabs schneidet seine Nachrichten nicht an Satzgrenzen.** Am 26.08.2026 gegen die echte API gemessen, endete die erste Nachricht mitten im Wort:

```
#1 alignment="Der Kontostand betra"        audio=14414B
#2 alignment="egt zwoelftausend Euro. "    audio=21630B
#3 alignment="Soll ich vorlesen? "         audio=19226B
```

Ohne diese Spur wäre überhaupt nicht bestimmbar, welches Audio zu welchem Text gehört. Verwendet wird `alignment`, **nicht** `normalizedAlignment` — Letzteres beschreibt den normalisierten Text (ausgeschriebene Zahlen, führendes Leerzeichen), in die Historie gehört aber der Wortlaut des Modells.

**Aura hat keinen Grenzmarker.** Der Binärstrom trägt keine Satzgrenzen, und ausser `Flushed` (einmal je Turn) meldet das Protokoll nichts. Deshalb zählt die Uhr dort über die Sprechrate — anfangs 14 Zeichen/s, skaliert mit `speak.speed`, nach dem ersten Turn ohne Barge-in an der eigenen Stimme gemessen. In der Praxis kalibriert bereits das Greeting (erst seit 0.19.9 — davor hing die Messung am Ende eines LLM-Turns, und die Begrüßung hat keins). Die gelernte Rate steht einmal je Anruf im Log (`Sprechrate gemessen`).

**Flush-Quittungen bestätigen den erzeugten Stand** *(0.19.9)*. Quittiert der Anbieter einen Flush (`flushed`: Aura `Flushed`, KugelAudio `final`, die HTTP-Basisklasse nach dem letzten Auftrag), steht fest, welcher Text bis dahin erzeugt ist und wie viel Audio dazu gehört. Ist dieses Audio abgespielt und kam kein Text mehr dazu, gilt die Einheit als vollständig gehört, gleich wie gut die Sprechrate geschätzt ist. Vorher hielt die Uhr eine schnell gesprochene Einheit für unterbrochen, sobald der Anrufer danach sprach — am 23.12.2026 auf Dev eine Begrüßung von KugelAudio mit 17,7 Zeichen/s gegen den Startwert 14. Die Session merkt sich je Flush mit Text die Zahl der eingereihten Zeichen, jede Quittung bestätigt die älteste offene Marke. Fasst ein Anbieter mehrere Flushes zu einer Quittung zusammen, bestätigt das zu wenig, nie zu viel. Eine Quittung, die mehr Text behauptet, als das Audio sprechen kann (über 30 Zeichen/s), stammt aus einem abgebrochenen Turn und wird verworfen.

Ein `Flush` nach **jedem** Satz würde die Grenze exakt machen (`Flushed` trägt eine `sequence_id`). Das ist bewusst nicht gebaut: Es wäre die einzige Änderung am Sprechfluss im ganzen Entwurf, und der Gewinn gegenüber der kalibrierten Schätzung liegt bei etwa einem Wort — nach dem Abrunden auf die Wortgrenze oft bei null. Vor einer Umsetzung gehört das an echten Anrufen gemessen.

### Abrechnungsbasis

Gezählt wird, was tatsächlich an den Anbieter **gesendet** wurde — ein per Barge-in verworfener Satz zählt nicht. Die Werte landen pro Anruf in `metrics.ttsProvider/ttsModel/ttsCharacters/ttsCredits`. Anbieter, die nach **Audiozeit** abrechnen und sie je Turn melden (heute KugelAudio), tragen zusätzlich `metrics.ttsAudioSeconds` *(0.19.5)*, die Summe der gemeldeten Sekunden; bei allen anderen fehlt das Feld.

---

## Messen

```bash
npm run tts-bench          # bzw. npx tsx src/scripts/ttsBench.ts
TTS_BENCH_PROVIDERS=mistral,deepgram npm run tts-bench
```

Das Harness schickt dieselben deutschen Sätze durch jeden konfigurierten Provider und meldet TTFA (Median, Minimum, Maximum), Audiodauer, Zeichen und Kosten. Es braucht weder Datenbank noch Asterisk, nur die API-Keys im Env. Provider ohne Key werden übersprungen statt still auf Aura zurückzufallen. Für ElevenLabs die Voice-ID über `TTS_BENCH_ELEVEN_VOICE` mitgeben.

Das Ende einer Äußerung erkennt das Harness über ein Ruhefenster, nicht über `flushed` — sonst würde es je nach Provider Verschiedenes messen (siehe oben).

Im laufenden Betrieb landen die Turn-Latenzen zusätzlich pro Anruf in der Datenbank (`metrics.turnLatencyMs`, `turnThinkMs`, `turnTtsMs`, `turns` — jeweils Median über alle Agenten-Turns). Damit lässt sich die Provider-Wahl gegen echte Gespräche prüfen statt gegen ein Skript.

---

## ENV-Referenz

| Variable | Default | Zweck |
|---|---|---|
| `DEEPGRAM_API_KEY` | *(leer)* | Aura-TTS, Flux-STT und Voice Agent |
| `ELEVENLABS_API_KEY` | *(leer)* | ElevenLabs-TTS; Voice-ID steht am Agenten |
| `MISTRAL_API_KEY` | *(leer)* | Voxtral-TTS und Voice-Cloning |
| `AZURE_SPEECH_KEY` | *(leer)* | Azure Neural TTS |
| `AZURE_SPEECH_REGION` | `westeurope` | **Bestimmt den Verarbeitungsort** — EU-Region wählen |
| `AZURE_SPEECH_ENDPOINT` | *(leer)* | Vollständige URL; nur für Private Endpoints / Custom Voice |
| `SPEECHIFY_API_KEY` | *(leer)* | Speechify Simba |
| `FISH_AUDIO_API_KEY` | *(leer)* | Fish Audio S2 |
| `FISH_AUDIO_ENABLED` | `false` | **Drittland-Freigabe** — ohne sie ist Fish gesperrt |
| `KUGELAUDIO_API_KEY` | *(leer)* | KugelAudio-TTS; Stimm-ID steht am Agenten |
| `KUGELAUDIO_BASE_URL` | `wss://api.eu.elbic.com` | KugelAudio-Basis — **EU-Host als Default**; der globale Host `wss://api.elbic.com` kann außerhalb der EU verarbeiten |
| `NATIVE_TTS_URL` | `wss://api.deepgram.com/v1/speak` | Aura-Endpoint (EU: `api.eu.deepgram.com`) |
| `ELEVENLABS_BASE_URL` | `wss://api.elevenlabs.io/v1` | ElevenLabs-Basis, **systemweit** (EU: `wss://api.eu.residency.elevenlabs.io/v1`, Enterprise) |
| `NATIVE_TTS_MISTRAL_URL` | `https://api.mistral.ai/v1` | Mistral-Basis |
| `NATIVE_HTTP_TTS_CONCURRENCY` | `1` | Parallele Synthese-Requests bei HTTP-TTS |

API-Keys bleiben immer im Server-Env. Sie landen nie in der Datenbank und nie im Frontend — der Katalog-Endpoint meldet nur, **ob** ein Key gesetzt ist.

---

## Stand der Messungen

Alle sieben Engines gemessen (`npm run tts-bench`, drei deutsche Sätze, frische Verbindung je Satz, von einem Entwicklerrechner in Deutschland, 2026-08-18):

| Provider | TTFA | $/Minute | Verarbeitung | Deutsch |
|---|---|---|---|---|
| ElevenLabs Flash v2.5 | **138 ms** | $0,115 | 🟡 US (EU nur Enterprise) | ✅ |
| Deepgram Aura-2 | 159 ms | $0,027 | 🟢 EU-Endpoint | ✅ |
| Deepgram Flux TTS | 162 ms | $0,032 | 🟢 EU-Endpoint | ❌ nur Englisch |
| **Azure Neural TTS** | **191 ms** | **$0,013** | 🟢 **EU-Region** | ✅ |
| Fish Audio S2.1 Pro | 324 ms | $0,016 (frei: $0) | 🔴 Drittland | ✅ |
| Mistral Voxtral | 461 ms | $0,016 | 🟢 EU | ⚠️ nur geklont |
| Speechify Simba 3.0 | 670 ms | **$0,010** | 🟡 US | ✅ |

**Azure gewinnt den Zielkonflikt.** Es ist der einzige Anbieter, der Latenz, Kosten, deutsche Sprachqualität und EU-Verarbeitung zugleich erfüllt — 53 ms hinter dem schnellsten Anbieter, bei einem Neuntel von dessen Kosten.

Die übrigen geben jeweils mindestens eines auf: ElevenLabs die EU-Residency (außer im Enterprise-Tarif) und den Preis, Flux TTS die deutsche Sprache, Voxtral und Speechify die Latenz, Fish den Datenschutz.

**Nachmessung mit KugelAudio (2026-12-08)**, gleiches Harness, gleiche Sätze, alle Werte vom selben Tag:

| Provider | TTFA (Median, min–max) | Preis je gesprochener Minute |
|---|---|---|
| Deepgram Aura-2 | 101 ms | $0,028 |
| **KugelAudio kugel-3.5** (Sandra Kessler) | **149 ms** (126–156) | 0,0525 € ≈ $0,061 |
| Azure Neural TTS | 176 ms | $0,013 |
| ElevenLabs Flash v2.5 | 251 ms | $0,115 |

Gegenüber August haben Aura und ElevenLabs die Plätze getauscht — einzelne Messtage taugen nur für den Vergleich untereinander, nicht als absoluter Wert. Zum Messverfahren: Die Uhr startet nach `tts.start()`. Bei den WebSocket-Adaptern (Aura, Flux, ElevenLabs, KugelAudio, Fish) ist der Verbindungsaufbau damit schon erledigt, bei den HTTP-Adaptern (Azure, Mistral, Speechify) steckt er in der TTFA. Im Anruf ist das ebenso: Den Socket öffnet die Session beim Anrufbeginn.

**KugelAudio im Anruf (2026-12-08):** vier Testanrufe über die native Kaskade (Flux, DeepSeek-Modellkette, KugelAudio `kugel-3.5`) auf der Entwicklungsinstanz, zusammen 17 Antworten des Agenten. Die Werte stammen aus den Turn-Latenzen im Log; die Antwortzeit läuft vom Satzende des Anrufers bis zum ersten Ton.

| Messwert | Median | Spanne |
|---|---:|---:|
| KugelAudio bis zum ersten Ton | **101 ms** | 88–165 ms |
| LLM bis zum ersten Token | 291 ms | 178–838 ms |
| Antwortzeit gesamt | **544 ms** | 306–1.006 ms |

14 der 17 Antworten kamen nach weniger als 0,75 s. Die drei langsameren gehen auf das LLM zurück, das länger bis zum ersten Token oder zum ersten vollständigen Satz brauchte, nicht auf die TTS. Flux hat das Turn-Ende in allen 17 Fällen richtig vorhergesagt (`eager: hit`), das LLM lief also schon vor dem endgültigen Turn-Ende an. Dass KugelAudio im Anruf schneller ist als im Bench, hat zwei Gründe: Der Socket bleibt über das ganze Gespräch offen und warm, und gemessen wird vom Server der Instanz aus statt vom Entwicklerrechner.

### Was eine Gesprächsminute wirklich kostet

Die Tabelle oben vergleicht **TTS isoliert** und stammt aus einem synthetischen Bench. Seit die Engine LLM-Tokens, STT-Sekunden und TTS-Zeichen je Anruf persistiert, lässt sich der Gesamtpreis stattdessen messen. Basis: 16 echte Anrufe über Azure Neural TTS (Seraphina), 18,75 Gesprächsminuten, Ø 70 s.

Verbrauch je Gesprächsminute: **59 s STT · 1.020 TTS-Zeichen · 7.232 Prompt-Tokens · 339 Completion-Tokens** bei 3,1 LLM-Aufrufen.

| Komponente | $/Gesprächsminute | Anteil |
|---|---:|---:|
| STT — Deepgram `flux-general-multi` | 0,0077 | 23 % |
| TTS — Azure Neural (S0, $16/1 Mio.) | 0,0163 | 48 % |
| LLM Input — `bedrock/claude-haiku-4-5@eu-central-1` | 0,0080 | 24 % |
| LLM Output | 0,0019 | 6 % |
| **Summe** | **0,0339** | |

Rund **$0,040 je Anruf** bei Ø 70 s, ohne SIP-Trunk-Minuten.

**Die frühere Schätzung lag 21 % zu niedrig, und zwar fast ausschließlich beim LLM** ($0,0060 geschätzt gegen $0,0098 gemessen). Der Grund ist der Kontextaufbau: der System-Prompt samt Tool-Definitionen geht bei jedem Agenten-Turn erneut raus, und das summiert sich schneller, als eine Rechnung auf dem Papier vermuten lässt. Wer den Minutenpreis eines Sprachagenten schätzt, unterschätzt verlässlich den LLM-Anteil.

**Prompt-Caching greift bei diesen Prompts nicht** — über alle Anrufe hinweg steht `llmCachedPromptTokens` auf 0. Mit rund 2.300 Prompt-Tokens je Aufruf liegt das Präfix unter dem Mindestwert von Haiku 4.5 (4.096 Tokens), und die API ignoriert den Breakpoint dann kostenneutral. Der Hebel entsteht erst mit größeren Wissensbasen; siehe `LLM_PROMPT_CACHE` in `docs/configuration.md`.

**Mit KugelAudio statt Azure** verschiebt sich das Bild, denn dort zählt nicht der Text, sondern die erzeugte Sprechzeit: 0,0875 ct je Sekunde. Wie viel Sprechzeit je Gesprächsminute anfällt, schätzen die gesendeten Zeichen nur nach oben ab — sie enthalten auch Sätze, die ein Barge-in abgebrochen hat, und die rechnet KugelAudio nur so weit ab, wie sie schon erzeugt waren. Auf der Live-Basis von 618–829 Zeichen je Gesprächsminute (gemessen 09/2026 mit DeepSeek als LLM) und rund 18 Zeichen je Sekunde ergibt das:

| Komponente | €-ct je Gesprächsminute |
|---|---:|
| STT — Deepgram `flux-general-multi` | 0,66 |
| LLM inkl. Zusammenfassung (DeepSeek V4 Flash) | ≈ 0,1 |
| TTS — KugelAudio, 35–47 s Sprechzeit | 3,1–4,1 |
| **Summe** | **≈ 3,9–4,9** |

Mit Azure statt KugelAudio kostet dieselbe Minute 1,6–1,9 €-ct, mit ElevenLabs Flash rund 7,9 €-ct. Die TTS macht bei KugelAudio damit über 80 % des Minutenpreises aus. Den genauen Wert liefert jeder Anruf selbst: Der Adapter schreibt die Abrechnung des Anbieters am Anrufende ins Log.

**Erste echte Anrufe (2026-12-08):** In den vier Testanrufen aus „Stand der Messungen" (3,4 Gesprächsminuten) rechnete KugelAudio 12,63 ct ab, also **3,73 ct je Gesprächsminute** (2,94–4,38 ct je Anruf). Der Agent sprach 71 % der Zeit, rund 43 s je Minute. Mit STT und LLM wie in der Tabelle ergibt das **≈ 4,5 €-ct je Gesprächsminute** und bestätigt die Schätzung. Kurze Testanrufe bestehen allerdings zu einem großen Teil aus Begrüßung und Abschied; in echten Gesprächen spricht der Anrufer mehr, und der Wert sinkt.

### Hochrechnung nach Volumen

Bei 1.020 TTS-Zeichen je Gesprächsminute:

| Zeichen/Monat | Gesprächsmin. | Azure S0 | STT | LLM | **Gesamt** |
|---:|---:|---:|---:|---:|---:|
| 100.000 | 98 | $1,60 | $0,75 | $0,96 | **$3,32** |
| 500.000 | 490 | $8,00 | $3,77 | $4,82 | **$16,59** |
| 1.000.000 | 980 | $16,00 | $7,55 | $9,64 | **$33,19** |
| 5.000.000 | 4.902 | $80,00 | $37,75 | $48,19 | **$165,93** |
| 20.000.000 | 19.608 | $320,00 | $150,98 | $192,75 | **$663,73** |

**Der kostenlose Azure-Tarif F0 deckt 500.000 Zeichen Neural TTS pro Monat** — das sind rund **490 Gesprächsminuten**. Darunter kostet die Sprachausgabe nichts, STT und LLM laufen aber weiter mit; bei 490 Minuten bleiben also $8,59 statt $16,59. Oberhalb greift S0 mit $16 je Million Zeichen.

Bemerkenswert ist das Verhältnis: **ab etwa einer Million Zeichen im Monat kosten STT und LLM zusammen mehr als die Sprachausgabe.** Die Anbieterwahl beim TTS entscheidet den Minutenpreis also nur, solange man bei ElevenLabs bleibt — mit Azure ist der Posten so weit gesunken, dass die andere Hälfte des Stacks überwiegt.

