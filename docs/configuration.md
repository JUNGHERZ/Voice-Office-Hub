# Konfiguration & Betrieb

Die gesamte Komponente wird über **ENV-Variablen** gesteuert (siehe [.env.example](../.env.example)). Dasselbe Image läuft lokal wie in Produktion — Unterschied nur über die `.env`.

## ENV-Variablen

| Variable | Default | Zweck |
|---|---|---|
| `DEEPGRAM_API_KEY` | — | API-Key für Voice Agent + Pre-recorded. |
| `LLM_PROVIDER` | `requesty` | `requesty` (BYO-Router) oder `deepgram` (managed) für den live `think`-Schritt. |
| `REQUESTY_API_KEY` | — | Auth für den Requesty-Router (Think + Summary). |
| `REQUESTY_BASE_URL` | `https://router.requesty.ai/v1` | OpenAI-kompatibler Endpunkt. |
| `LLM_MODEL` | `openai/gpt-4o` | Konversations-Modell (Requesty-ID, z. B. `vertex/gemini-3.1-flash-lite@eu`); pro Agent überschreibbar. **Seit 0.18.0 kommagetrennt als Modellkette** — erste Stufe primär, danach die Ausweichstufen: `sference/deepseek-v4.1-flash,sference/deepseek-v4-flash-0731,bedrock/claude-haiku-4-5@eu-central-1`. Siehe [Modellkette](#modellkette-ausweichstufen-bei-anbieterausfall). Seit 0.21.8 je Stufe mit [Angabe zum Nachdenken](#nachdenken-je-stufe-seit-0218), etwa `?reasoning=none`. |
| `LLM_FIRST_TOKEN_TIMEOUT_MS` *(0.18.0)* | `2000` | Zeitbudget bis zum **ersten Token** je Kettenstufe; `0` schaltet den Wächter ab. Deckt Verbindung, Header und das erste Delta ab — danach greift er nicht mehr, ein langsam weiterlaufender Stream wird nicht abgeschnitten. |
| `LLM_PROMPT_CACHE` *(0.8.9)* | `true` | Setzt einen Prompt-Caching-Breakpoint auf den System-Prompt. Greift **nur bei Claude-Modellen** — alle anderen Anbieter bekommen den Request unverändert, weil sie die Anthropic-Blockform nicht kennen. Wirkt zudem erst ab dem Mindest-Präfix des Modells (Haiku 4.5: 4096 Tokens ≈ 11.300 Zeichen deutscher Prompt); darunter ignoriert die API den Block kostenneutral und die Engine loggt das einmal je Anruf. |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/voiceagent` | Lokal **oder** externes (repliziertes) Set. |
| `USE_LOCAL_MONGO` | `true` | `false` → kein lokales `mongod` im Container. |
| `ARI_URL` / `ARI_USERNAME` / `ARI_PASSWORD` | `http://127.0.0.1:8088` / `voiceagent` / — | ARI-Zugang. |
| `ARI_APP` | `voice-office-hub` | Name der Stasis-App. |
| `EMBED_ASTERISK` | `true` | Asterisk im Container starten (Dev/Appliance) vs. externe PBX. |
| `SIP_USER_AGENT` *(0.11.3)* | `VOH Appliance <version>` | Kennung im `User-Agent` (SIP-Anfragen) und `Server` (SIP-Antworten und interner HTTP-Server). Ohne sie nennt Asterisk seine eigene Version („Asterisk PBX 20.6.0~dfsg+…") — eine PBX-Versionsnummer, die jede Gegenstelle mitliest. Der Default nennt stattdessen das Produkt samt dessen Version aus `package.json`; frei überschreibbar, wer unter eigenem Namen auftreten will. Greift nur mit `EMBED_ASTERISK=true`. |
| `DEV_SOFTPHONE_ENABLED` | `false` | Lokale SIP-Testkonten (`softphone`, `101`) erzeugen. **Sicherheit: Standard AUS; auf öffentlich erreichbaren Hosts NIEMALS aktivieren** (5060/udp wird von SIP-Scannern abgeklopft). Siehe [Sicherheit / Härtung](#sicherheit--härtung). |
| `DEV_SOFTPHONE_PASSWORD` / `DEV_SOFTPHONE_101_PASSWORD` | `softphone` / `101` | Passwörter der Dev-Konten (nur bei `DEV_SOFTPHONE_ENABLED=true`). |
| `TRUNK_ENABLED` | `false` | SIP-Trunk der Appliance aktivieren. Nur wirksam bei `EMBED_ASTERISK=true`. `false` → kein Trunk (Dev nutzt Softphone). Siehe [SIP-Trunk (Appliance)](#sip-trunk-appliance). |
| `TRUNK_SIP_ID` | — | SIP-Account-ID (Benutzername) des Trunk-Providers. |
| `TRUNK_SIP_PASSWORD` | — | SIP-Passwort des Trunk-Accounts. |
| `TRUNK_SERVER` | `sipconnect.sipgate.de` | SIP-Server/Registrar des Providers. |
| `TRUNK_CODECS` | `!all,g722,alaw,ulaw` | Erlaubte Codecs (PJSIP-`allow`-Syntax). |
| `TRUNK_AUTH_MODE` | `register` | Anbindungsmodus: `register` (SIP-Registrierung mit Login — sipgate/easybell/Placetel) oder `ip` (statische IP-Auth, keine Registrierung — Telekom CompanyFlex/Twilio). Anbieter-Übersicht: [docs/trunks.md](trunks.md). |
| `TRUNK_MATCH` | =`TRUNK_SERVER` | Provider-Hosts/IPs für die Inbound-Zuordnung (`identify`), Komma-getrennt. Im `ip`-Modus die SBC-/Gateway-IPs des Providers. |
| `TRUNK_FROM_USER` | =`TRUNK_SIP_ID` | User-Part im `From`-Header ausgehender INVITEs. Manche Provider erwarten hier die Rufnummer statt der SIP-ID. |
| `TRUNK_CLIP_HEADER` | `ppi` | SIP-Header für die Absender-Rufnummer: `ppi` (`P-Preferred-Identity`, sipgate) oder `pai` (`P-Asserted-Identity`). |
| `PUBLIC_IP` | — | Öffentliche IP/Hostname, wenn Asterisk hinter NAT läuft (Docker-Bridge/Swarm-Overlay auf Host mit öffentlicher IP). Setzt `external_media_address`/`external_signaling_address` — **ohne das kommt RTP nur einseitig an** (stummes Audio). Leer + Trunk aktiv → entrypoint versucht Auto-Erkennung (best-effort, braucht `curl`). Siehe [NAT hinter Docker](#nat-hinter-docker). |
| `LOCAL_NETS` | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` | Interne Subnetze, die vom NAT-Rewrite ausgenommen werden (`local_net`, Komma-getrennt). Nur relevant, wenn `PUBLIC_IP` gesetzt ist. |
| `TRUNK_OUTBOUND_ENDPOINT` | `trunk-endpoint` | PJSIP-Endpoint-Name für ausgehende Wahl/Transfer über den Trunk. Siehe [Ausgehende Anrufe / externer Transfer](#ausgehende-anrufe--externer-transfer). |
| `TRUNK_CLIP_NO_SCREENING` | `false` | Trunk erlaubt das Setzen einer **fremden** Absender-Rufnummer (CLIP no screening). Nur dann greift der Agent-Schalter `useTransferCallerId` (Original-Anrufernummer als Absender). |
| `OUTBOUND_CALLER_ID` | — | Eigene Default-Absendernummer (DID, E.164) als Fallback (Default-Agent / Agent ohne echte `targetNumbers`). Muss dir auf dem Trunk gehören. Seit 0.20.0 auch Absender ausgehender Anrufe, wenn der Agent keine eigene externe Nummer hat, und nie ein erlaubtes Ziel. |
| `OUTBOUND_ENABLED` *(0.20.0)* | `false` | Ausgehende Anrufe über `POST /api/calls` zulassen. Aus: Die API antwortet `403 outbound_disabled`, die Engine startet keinen Auftragstakt. Siehe [Ausgehende Anrufe beauftragen](#ausgehende-anrufe-beauftragen-api). |
| `OUTBOUND_MAX_CONCURRENT` *(0.20.0)* | `2` | Höchstzahl gleichzeitiger ausgehender Anrufe, von der Vorbereitung bis zum Auflegen. Weitere Aufträge warten. |
| `OUTBOUND_ALLOWED_PREFIXES` *(0.20.0)* | — | Erlaubte Ländervorwahlen für Ziele, kommagetrennt mit `+`, z. B. `+49,+43,+41`. **Leer heißt: nichts ist erlaubt.** Eingebaute Sperren gibt es nur für Deutschland, Österreich und die Schweiz; wer weitere Länder freigibt, verantwortet deren Mehrwertbereiche selbst. |
| `OUTBOUND_RING_TIMEOUT` *(0.20.0)* | `30` | Klingeldauer in Sekunden, zugleich Obergrenze für `ringTimeoutSec` je Auftrag (5–120). |
| `OUTBOUND_POLL_MS` *(0.20.0)* | `1000` | Takt, in dem die Engine nach neuen, verfallenen und abgebrochenen Aufträgen schaut (mindestens 200). |
| `MEDIA_TRANSPORT` | `audiosocket` | `audiosocket` (TCP, Default) oder `rtp` (UDP). |
| `AUDIO_ENCODING` / `AUDIO_SAMPLE_RATE` | `linear16` / `8000` | Audioformat Richtung Voice-Provider (kein Transcoding engine-seitig). 16-kHz-Pipeline *(0.6.24)*: `16000` + `EXTERNAL_MEDIA_FORMAT=slin16` — **erfordert Asterisk ≥ 22.7** (Multi-Format-AudioSocket; ältere Treiber, auch 20.x der Appliance, übertragen immer slin@8k → Audio liefe halb so schnell). Die Engine prüft die Asterisk-Version beim Boot und loggt einen Fehler. HD-Gewinn primär im Web-Widget; Bridge-Aufnahmen dann als `wav16`. |
| `AMBIENCE_DIR` *(0.6.8)* | *(leer)* | Optionales Verzeichnis mit eigenen Ambience-Loops (`<preset>.raw`, slin 16-bit LE mono in `AUDIO_SAMPLE_RATE`, nahtlos loopbar) — übersteuert die eingebauten prozeduralen Presets. Konvertierung z. B.: `sox in.wav -r 8000 -c 1 -b 16 -e signed-integer out.raw` (CC0-Quellen: Lizenz beachten/dokumentieren). |
| `ELEVENLABS_API_KEY` *(0.6.8)* | *(leer)* | API-Key für `speak.provider: "eleven_labs"` (Dritt-TTS über die Voice-Agent-API). Bleibt im Server-Env — Agents referenzieren nur die Voice-ID. |
| `WEBRTC_ENABLED` *(0.6.9)* | `false` | **Web-Widget**-Kill-Switch: erzeugt SIP-over-WS-Transport + Widget-Endpoint in Asterisk und schaltet die öffentlichen Widget-Endpoints frei. Alle weiteren `WIDGET_*`-/`WEBRTC_CODECS`-Variablen: siehe [docs/webrtc.md](webrtc.md). |
| `ELEVENLABS_BASE_URL` *(0.8.1)* | `wss://api.elevenlabs.io/v1` | Basis-URL bis `/v1`, gilt **systemweit** für beide Pfade. Für **EU-Data-Residency** auf `wss://api.eu.residency.elevenlabs.io/v1` setzen — erfordert einen ElevenLabs-**Enterprise**-Vertrag, ohne den die Verbindung fehlschlägt. `NATIVE_TTS_ELEVEN_URL` bleibt als Alias gültig. |
| `MISTRAL_API_KEY` *(0.8.0)* | *(leer)* | API-Key für `speak.provider: "mistral"` (Voxtral TTS, nur native Kaskade). Bleibt im Server-Env — Agents referenzieren nur die Stimm-ID. **EU-Verarbeitung** (Mistral AI SAS, Paris) — siehe [tts-provider.md](tts-provider.md). |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` / `AZURE_SPEECH_ENDPOINT` *(0.8.2)* | *(leer)* / `westeurope` / *(leer)* | Azure Neural TTS (`speak.provider: "azure"`, nur native Kaskade). Der Stimmname steht in `speak.model` — bei Azure **ist** der Name die Stimme (`de-DE-KatjaNeural`). **Die Region bestimmt den Verarbeitungsort**: `westeurope` oder `germanywestcentral` bleiben in der EU. `AZURE_SPEECH_ENDPOINT` nur für Private Endpoints oder Custom Neural Voice. |
| `SPEECHIFY_API_KEY` *(0.8.4)* | *(leer)* | Speechify Simba (`speak.provider: "speechify"`, nur native Kaskade). Stimm-ID in `speak.voice`, Modell in `speak.model` — Default `simba-3.0`, denn **nur 3.0 kann Deutsch**. 🟡 US-Verarbeitung. |
| `FISH_AUDIO_API_KEY` / `FISH_AUDIO_ENABLED` *(0.8.4)* | *(leer)* / `false` | Fish Audio S2 (`speak.provider: "fish_audio"`, nur native Kaskade). 🔴 **Drittland** (China, kein Angemessenheitsbeschluss) — ohne `FISH_AUDIO_ENABLED=true` weder im Panel noch im Anruf verfügbar. Abrechnung in UTF-8-**Bytes**. |
| `KUGELAUDIO_API_KEY` / `KUGELAUDIO_BASE_URL` *(0.18.5)* | *(leer)* / `wss://api.eu.elbic.com` | KugelAudio / elbic (`speak.provider: "kugelaudio"`, nur native Kaskade). Stimm-ID (numerisch) in `speak.voice`, Modell `kugel-3.5` (Default) oder `kugel-3`. 🟢 EU-Verarbeitung mit dem Default-Host; der globale Host `wss://api.elbic.com` kann außerhalb der EU antworten. Abgerechnet wird **Audiozeit** (0,0525 €/min), nicht Zeichen. Zahlen, Daten und Rufnummern normalisiert der Server selbst — siehe `docs/tts-provider.md`. |
| `DEEPGRAM_REGION` *(0.8.12)* | `global` | Verarbeitungsregion aller vier Deepgram-Dienste: `global` (USA) oder `eu` (`api.eu.deepgram.com`, Frankfurt) — gleicher Key, nur andere Domain. Setzt die Defaults für `NATIVE_STT_URL`, `NATIVE_TTS_URL`, `NATIVE_TTS_FLUX_URL` und `DEEPGRAM_AGENT_URL` gemeinsam; einzeln gesetzte URLs gewinnen weiterhin. **Für Installationen in Europa dringend empfohlen** — ohne sie geht das Anruferaudio zur Erkennung in die USA (Drittlandsübermittlung), und der Verbindungsaufbau kostet aus Deutschland rund 460 ms mehr pro Anruf (gemessen: 514 ms gegen 52 ms bis zur offenen Flux-Verbindung). Ein unbekannter Wert fällt auf `global` zurück und wird beim Start als Fehler protokolliert; laufen Region und einzelne URLs auseinander, warnt die Engine mit den Namen der Abweichler. Die Voice-Agent-URL ist der Sonderfall: global liegt sie auf `agent.deepgram.com`, in der EU auf `api.eu.deepgram.com` — ein `agent.eu.deepgram.com` existiert nicht. |
| `NATIVE_STT_URL` / `NATIVE_TTS_URL` / `NATIVE_TTS_ELEVEN_URL` / `NATIVE_TTS_MISTRAL_URL` *(0.6.10, Mistral 0.8.0)* | Deepgram/ElevenLabs/Mistral-Produktiv-URLs | Endpoints der **NativeSession**-Bausteine (Flux-v2-Listen, Aura-Speak-WS, ElevenLabs-`stream-input`-Basis, Mistral-`/v1`-Basis). Keys kommen aus `DEEPGRAM_API_KEY`, `ELEVENLABS_API_KEY` bzw. `MISTRAL_API_KEY`. |
| `NATIVE_HTTP_TTS_CONCURRENCY` *(0.8.0)* | `1` | Gleichzeitige Synthese-Requests bei HTTP-TTS (Voxtral). `1` ist streng seriell und erzeugt an jeder Satzgrenze eine Lücke in Höhe der Request-Latenz — läuft die Playout-Queue dabei leer, blendet die Medienstrecke aus und wieder ein (hörbare Kerbe). Bei zerhackt klingenden Antworten auf `2` erhöhen. |
| `NATIVE_MIN_SENTENCE_CHARS` / `NATIVE_CONTEXT_CHARS` *(0.6.10)* | `12` / `16000` | Satz-Chunker-Mindestlänge (LLM→TTS-Overlap), Zeichenbudget der Konversationshistorie. |
| `NATIVE_STT_LANGUAGE_LOCK` *(0.15.0, Verhalten geändert in 0.17.0)* | `true` | **Erkennungssprache nachziehen.** Sobald der Localizer die Gesprächssprache autoritativ bestimmt hat (LLM über das Gesprächsfenster), wird der Flux-Hinweis per `Configure` mitten im Strom nachgezogen — ohne Neuverbindung. Bewusst diese Richtung: Ein gesetzter Hinweis verbiegt die Erkennung selbst, ein Regelkreis auf ihr Signal bestätigt nur die eigene Vorgabe. Nur bei `flux-general-multi` wirksam. |
| `NATIVE_TTS_LANGUAGE_FOLLOW` *(0.21.11)* | `true` | **Sprache der Sprachausgabe nachführen.** Jeder Text geht mit der Sprache in die Synthese, in der er geschrieben ist; so liest der Agent Uhrzeiten, Daten und Preise in der Sprache seiner Antwort vor. Wirkt heute bei KugelAudio, siehe [tts-provider.md](tts-provider.md#kugelaudio-in-anderen-sprachen). `false` ist der Not-Aus: Dann gilt durchgehend `speak.language` oder die STT-Sprache des Agenten, und bei `multi` rät der Anbieter. |
| `NATIVE_DUPLEX_ENABLED` *(0.13.0)* | `true` | **Betriebs-Not-Aus** für den experimentellen Duplex-Pfad. Freigeschaltet wird er pro Agent über `voiceProvider: duplex`; diese Variable stellt im Störfall alle Duplex-Agenten auf einen Schlag auf die native Kaskade zurück, ohne dass Agenten bearbeitet werden müssen. Der Anruf läuft dann normal weiter, im Log steht eine Warnung. |
| `NATIVE_LOG_TURN_UPDATES` *(0.12.2)* | `false` | Reiner **Messschalter**: protokolliert Flux' `Update`-Ereignisse (etwa alle 0,25 s je Anruf) mit Turn-Ende-Konfidenz, Zeichenzahl und den letzten 48 Zeichen des kumulativen Transkripts. Bewusst auf `info`-Pegel, damit eine Live-Instanz für die Messung nicht auf `debug` gehoben werden muss. Der native Pfad wertet die Ereignisse nicht aus — sie sind die Auslegungsgrundlage für eine Gesprächssteuerung, die entscheidet, bevor der Turn zu Ende ist. Für den Normalbetrieb ausgeschaltet lassen. |
| `NATIVE_EAGER_EOT` / `NATIVE_EAGER_EOT_THRESHOLD` *(0.6.17)* | `false` / `0.5` | Spekulativer LLM-Start auf das vorläufige Flux-Turn-Ende (EagerEndOfTurn): spart typ. 200–500 ms Antwortzeit; Audio/Historie/Tool-Calls warten hinter einem Gate bis zum bestätigten EndOfTurn — Fehlspekulationen (TurnResumed/abweichendes Transkript) sind unhörbar und kosten nur LLM-Input-Tokens — eine abgebrochene zählt in `metrics.llmAbortedRequests` (0.18.2). Die Schwelle (0.3–0.9) wird bei aktivem Flag immer mitgesendet — ohne sie deaktiviert Flux den Eager-Modus komplett; niedriger = früher spekulieren, höher = konservativer. |
| `NATIVE_FILLER_DELAY_MS` *(0.6.26)* | `2000` | Default-Verzögerung (ms) für den **Timer-Filler** bei Tool-Wartezeiten (nur native), falls `agent.fillers.delayMs` fehlt. Aktivierung/Phrasen pro Agent (`agents.fillers`). |
| `LOCALIZE_MODEL` *(0.6.26, Default geändert 0.10.0)* | `bedrock/claude-haiku-4-5@eu-central-1` | Modell für die **Ansagen-Lokalisierung** (Requesty-One-Shot: Sprach-/Registererkennung + Übersetzung des Ansagen-Katalogs) **und für den Begrüßungs-Prompt**, unabhängig vom Konversations-LLM. Der Default ist bewusst regionsgebunden: Dieser Aufruf sieht den kompletten Ansagen-Katalog und die Begrüßung mitsamt Firmennamen. Bis 0.9.x stand hier `openai/gpt-4.1-mini` — wer die Variable nie gesetzt hat, wechselt mit dem Update das Modell. Kommagetrennte [Modellkette](#modellkette-ausweichstufen-bei-anbieterausfall) erlaubt (0.18.0). |
| `TRANSFER_FAILED_ANNOUNCEMENT` *(0.6.26)* | „Ich konnte leider niemanden erreichen. …" | Standardtext der Ansage bei fehlgeschlagener Weiterleitung (pro Agent via `agents.transferFailedAnnouncement` überschreibbar; wird bei mehrsprachigen Agenten lokalisiert). |
| `IDLE_PROMPT_TIMEOUT_MS` *(0.6.27)* | `8000` | Default-Stille (ms) bis zur ersten **Nachfass-Ansage**, falls `agent.idlePrompts.timeoutMs` fehlt. Aktivierung/Phrasen pro Agent (`agents.idlePrompts`). |
| `IDLE_HANGUP_ANNOUNCEMENT` *(0.6.27)* | „Ich melde mich dann ab. …" | Standard-Abschied, bevor wegen Stille aufgelegt wird (nur bei `idlePrompts.hangupAfter`; pro Agent überschreibbar, wird lokalisiert). |
| `DEFAULT_CONTENT_LANGUAGE` *(0.7.0)* | `de` | Ausgangssprache der Ansagen, wenn `agent.contentLanguage` leer ist **und** die automatische Erkennung aus Begrüßung/Prompt kein eindeutiges Ergebnis liefert. **Nicht** zu verwechseln mit `DEFAULT_LANGUAGE` (das ist die STT-Sprache). |
| `CALLER_PROFILE_SECRET` *(0.7.0)* | — | HMAC-Schlüssel für die Pseudonymisierung der Rufnummer im **Anrufer-Gedächtnis**. **Ohne diesen Wert bleibt das Gedächtnis komplett aus** — bewusst kein Fallback auf `ADMIN_SESSION_SECRET` (anderer Zweck, andere Rotationsfrequenz). Eine Rotation entwertet alle Profile; sie bauen sich im Betrieb neu auf. |
| `CALLER_PROFILE_TTL_DAYS` *(0.7.0)* | `180` | Verfallsfrist eines Anrufer-Profils ohne erneuten Kontakt (Mongo-TTL-Index). |
| `EXTERNAL_MEDIA_FORMAT` | `slin` | Asterisk-Format des externalMedia-Kanals (`slin`=8 kHz, `slin16`=16 kHz signed linear) — muss zu `AUDIO_SAMPLE_RATE` passen. |
| `EXTERNAL_MEDIA_HOST` / `EXTERNAL_MEDIA_PORT` | `127.0.0.1` / `8090` | Adresse, zu der sich Asterisks AudioSocket verbindet (extern: erreichbare Host-Adresse). |
| `UNKNOWN_NUMBER_BEHAVIOR` | `reject` | Verhalten bei Anruf an eine DDI **ohne** zugeordneten Agent: `reject` (vor Answer mit 404 ablehnen → Netz-Standardansage, 0 Kosten, kein Logeintrag), `announce` (Ansage abspielen + auflegen, kein LLM) oder `agent` (Default-Agent beantwortet — nur Dev). Siehe [Unbekannte Rufnummer](#unbekannte-rufnummer-kein-agent). |
| `UNKNOWN_NUMBER_ANNOUNCEMENT` | `sound:custom/kein-anschluss` | ARI-Media-ID der Ansage für `announce` (eigene WAV in Asterisks `sounds/custom/` ablegen). |
| `DEFAULT_MODE` | `agent` | Modus des Default-Agenten: `agent` (KI) oder `passthrough` (Durchleitung an `PASSTHROUGH_TARGET` + Aufnahme/Batch-Transkription). |
| `DEFAULT_LANGUAGE` | `multi` | STT-Sprache im listen-Provider (`multi`, `de`, `en` …; **nicht** das deprecatete `agent.language`). Wird auch der Batch-Transkription (Passthrough) als feste Sprache vorgegeben. |
| `DEFAULT_AGENT_PROMPT` / `DEFAULT_AGENT_GREETING` | s. Beispiel | Fallback-Agent: System-Prompt + Begrüßung. |
| `DEFAULT_LISTEN_MODEL` / `DEFAULT_SPEAK_MODEL` | `nova-3` / `aura-2-thalia-en` | STT-/TTS-Modell des Default-Agenten (für DE z. B. `aura-2-viktoria-de`). |
| `PASSTHROUGH_TARGET` | — | Standard-Durchwahl für `transfer_call` (ohne `target`) bzw. Passthrough-Ziel. Nur setzen, wenn es sie auf dieser Installation gibt; sonst muss das Modell es ein zweites Mal versuchen ([Details](tools.md#wenn-es-das-ziel-nicht-gibt)). |
| `TRANSFER_TIMEOUT` | `30` | Sekunden bis zur Auto-Rückkehr bei Weiterleitung. |
| `CALL_DEDUP_WINDOW_MS` | `4000` | Zeitfenster gegen Doppel-INVITEs mancher Trunks (z. B. sipgate stellt einen Anruf als zwei parallele Dialoge zu). Zweiter Anruf gleicher Anrufer→Ziel-Kombination innerhalb des Fensters wird verworfen. `0` = aus. |
| `RECORDING_TTL_DAYS` *(0.10.0)* | `0` | Aufbewahrungs- **und Abholfrist** für Aufnahmen in Tagen; `0` = aus (unbefristet, Verhalten bis 0.9.x). Siehe [Aufbewahrung von Aufnahmen](#aufbewahrung-von-aufnahmen-0100). |
| `REQUEST_TTL_DAYS` *(0.21.6)* | `0` | Aufbewahrungsfrist für Gesprächsinhalte in Tagen; `0` = aus (unbefristet, Verhalten bis 0.21.5). Danach gehen Transkript, Zusammenfassung, Begrüßungstext, Rufnummern, Werkzeugdaten und eine noch vorhandene Aufnahme; Kennungen, Zeiten, Dauer, Endgrund und Verbrauch bleiben. Siehe [Aufbewahrung von Gesprächsinhalten](#aufbewahrung-von-gesprächsinhalten-0216). |
| `FUNCTION_CALL_TTL_DAYS` *(0.21.6)* | `0` | Eigene, kürzere Frist nur für Argumente und Ergebnisse der Werkzeugaufrufe; `0` = aus. Wirkt nur, wenn sie kürzer ist als `REQUEST_TTL_DAYS` oder diese aus ist. |
| `RECORDING_PATH` | `/data/recordings` | (Reserviert) Staging-Pfad; ARI schreibt Aufnahmen aktuell nach `/var/spool/asterisk/recording`. |
| `SUMMARY_ENABLED` | `false` | Post-Call-Summary aktiv. |
| `SUMMARY_MODEL` *(Default geändert 0.10.0)* | `bedrock/claude-haiku-4-5@eu-central-1` | Eigenes Summary-Modell (Requesty), unabhängig vom Konversations-LLM. Regionsgebundener Default aus demselben Grund wie bei `LOCALIZE_MODEL`: Die Zusammenfassung sieht das **ganze Transkript**. Kommagetrennte [Modellkette](#modellkette-ausweichstufen-bei-anbieterausfall) erlaubt (0.18.0) — hier ohne jeden Latenznachteil, der Aufruf läuft nach dem Gespräch. |
| `SUMMARY_PROMPT` | … | Default-Summary-Prompt (pro Agent via `agents.summary.prompt` überschreibbar). |
| `ECHO_TEST` / `ECHO_MODE` | `false` / `packet` | Diagnose: Anrufer-Audio zurückspielen (ohne Deepgram). |
| `ADMIN_PASSWORD` | — | Admin-UI/API-Login. **Leer → Admin-Server startet nicht.** |
| `UI_PORT` | `8080` | Port der Admin-UI + Management-API (Node/Fastify). |
| `ADMIN_API_KEY` | — | Optionaler API-Key für externen `/api`-Zugriff (Header `x-api-key`). Leer = nur UI-Session. |
| `ADMIN_SESSION_SECRET` | =`ADMIN_PASSWORD` | Secret zum Signieren des Session-Cookies (in Prod eigenes setzen). |
| `RESOLVER_URL` *(0.9.0)* | — | Endpunkt für das **Konfigurations-Overlay pro Anruf**. Leer = aus (Default), dann verhält sich der Klingelpfad wie bisher. Siehe [Externe Anbindung](#externe-anbindung-overlay--ereignisse). |
| `RESOLVER_SECRET` *(0.9.0)* | — | HMAC-Schlüssel für `X-VOH-Signature` des Overlay-Aufrufs. Leer = unsigniert. |
| `RESOLVER_TIMEOUT_MS` *(0.9.0)* | `2500` | Hartes Zeitbudget. Der Hook liegt auf dem Klingelpfad; läuft er ab, gilt der gespeicherte Agent (Fail-open). |
| `WEBHOOK_URL` *(0.9.0)* | — | Endpunkt für die **Ereignis-Zustellung**. Leer = aus (Default), dann entsteht kein ausgehender Verkehr. |
| `WEBHOOK_SECRET` *(0.9.0)* | — | HMAC-Schlüssel für `X-VOH-Signature` der Ereignisse (darf identisch zu `RESOLVER_SECRET` sein). |
| `WEBHOOK_TIMEOUT_MS` *(0.9.0, Default geändert 0.10.0)* | `15000` | Zeitbudget je Zustellversuch. Empfänger, die `call.ended` **synchron** verarbeiten (Zusammenfassung, Abrechnung, Benachrichtigungen), brauchen regelmäßig länger als 5 s; die Folge waren Wiederholungen und — ohne Idempotenz beim Empfänger — doppelt verbuchte Gespräche. |
| `WEBHOOK_MAX_RETRIES` *(0.9.0)* | `5` | Wiederholungen bei Timeout, 5xx und 429 (exponentieller Backoff). Bei 4xx außer 429 wird **nicht** wiederholt. |
| `WEBHOOK_QUEUE_LIMIT` *(0.9.0)* | `500` | Obergrenze der Warteschlange. Darüber wird das älteste Ereignis verworfen und laut protokolliert. |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error`. |

## Betriebsmodi & Agent-Routing

- **agent** (Default): KI beantwortet den Anruf.
- **passthrough**: Weiterleitung an feste Nummer (`PASSTHROUGH_TARGET`), beide Beine in einer Mixing-Bridge, gemeinsame Aufnahme; nach Auflegen Batch-Transkription (Diarization) und optionale Summary. Legt eine Seite auf, endet der ganze Anruf (durchgeschaltete Beendigung).

Der Modus und alle Parameter kommen aus dem **aufgelösten Agent**:

1. Bei `StasisStart` wird die gewählte **DDI** (`${EXTEN}`) in der `agents`-Collection gesucht.
2. Treffer → dieser Agent (Modus, Prompt, listen/think/speak, Tools, Summary …).
3. Kein Treffer → Verhalten gemäß `UNKNOWN_NUMBER_BEHAVIOR` (Default **`reject`**: ablehnen). Nur mit `UNKNOWN_NUMBER_BEHAVIOR=agent` greift der **Default-Agent** aus den `DEFAULT_AGENT_*`/`DEFAULT_MODE`-ENV-Variablen (Dev). Siehe [Unbekannte Rufnummer](#unbekannte-rufnummer-kein-agent).

> Ohne DB-Agents (Admin-UI noch offen) lässt sich der Passthrough-Modus über `DEFAULT_MODE=passthrough`
> + `PASSTHROUGH_TARGET=<Durchwahl>` für den Default-Agenten aktivieren (z. B. zum Testen).

### DDI-Routing einrichten (Test & Produktion)

Die Zuordnung **Rufnummer → Agent** lebt allein in `agents.targetNumbers`; der Dialplan reicht die echte gewählte Nummer als `${EXTEN}` an Stasis durch (Pattern `_X.` in [extensions.conf](../docker/asterisk/extensions.conf)). Es ist **dieselbe Mechanik** in beiden Umgebungen, nur der Wert der DDI unterscheidet sich:

- **Test (Dev):** gewählte **Durchwahlen** (z. B. `120`, `121`, `122`). Das anrufende Softphone wählt die Nummer; `_X.` routet sie nach Stasis. Diese „Service-Nummern" brauchen **keine** eigenen PJSIP-Endpoints — nur der Agent in der DB.
- **Produktion (Trunk):** der Provider (z. B. sipgate) liefert die **volle öffentliche Rufnummer (E.164)** in der Request-URI → `${EXTEN}` = `+4930…`. Der Agent trägt dann genau diese E.164-Nummer in `targetNumbers`. → Künftige Admin-UI: beim Anbinden des Trunks die zugeteilten öffentlichen Nummern hinterlegen und je Nummer einen Agent zuordnen (feste DDI↔Agent-Bindung).

> **E.164-Normalisierung:** Das DDI-Routing ([phone.ts](../src/util/phone.ts) + agentResolver) ist gegenüber Schreibvarianten tolerant. Zuerst wird **exakt** verglichen; greift das nicht, werden eingehende DDI **und** `agents.targetNumbers` für einen **normalisierten Fallback-Vergleich** vereinheitlicht (Trennzeichen entfernt, führendes `00` → `+`). So matchen `+49…`, `0049…` und andere Schreibweisen derselben Nummer. Dev-Durchwahlen wie `120` bleiben unverändert und matchen weiter exakt. Ein konsistentes Format (E.164 mit `+`) in `targetNumbers` bleibt empfohlen, ist aber nicht mehr zwingend für ein Match.

**Demo-Agents anlegen** (idempotent, ohne Admin-UI) über das Seed-Skript ([src/scripts/seedAgents.ts](../src/scripts/seedAgents.ts)) — legt `120` (Vertrieb/KI), `121` (Support/KI), `122` (Passthrough→101) an:

```bash
# im laufenden Container:
docker exec voh-appliance node /app/dist/scripts/seedAgents.js
# oder lokal mit gesetztem MONGO_URI (Dev-Port 27100):
MONGO_URI=mongodb://127.0.0.1:27100/voiceagent npm run seed
```

So überschreiben DB-Agents das ENV-Default pro Nummer. Das `agents`-Schema ([Agent.ts](../src/db/models/Agent.ts)) mappt 1:1 auf die Provider-Settings (heute Deepgram).

### Agent-Felder (Referenz)

Alle Felder sind über Admin-UI **und** API (`PATCH /api/agents/:id`) pflegbar; Validierung macht Mongoose (Fehler → HTTP 400). Die wichtigsten Felder:

| Feld | Zweck |
|---|---|
| `name` / `enabled` | Anzeigename; `enabled:false` nimmt den Agent aus dem DDI-Routing. |
| `externalRef` *(0.10.0)* | Freie Kennung des anlegenden Systems. VOH wertet sie nie aus, führt sie aber überall mit: in `GET /api/agents/:id`, in der Agentenliste der Oberfläche und in **jedem** Ereignis zu diesem Agenten. Abgrenzung zu `agentRef` am Gespräch: das stammt aus einer Resolver-Antwort und existiert nur, wenn ein Anruf über den Hook lief — `externalRef` gilt immer. |
| `managedBy` *(0.20.4)* | Name des Systems, das den Agenten verwaltet und bei jedem Abgleich neu schreibt, höchstens 64 Zeichen. Gesetzt wird es nur über die API (`POST /api/agents`, `PATCH /api/agents/:id`); `null` oder ein leerer Text entfernt es. Die Oberfläche zeigt es in der Agentenliste und als Hinweis im Formular, dass der nächste Abgleich dort gespeicherte Änderungen überschreibt. Einen Schreibschutz gibt es bewusst nicht, damit man im Notfall eingreifen kann. Das Formular schickt das Feld beim Speichern nicht mit, es bleibt also stehen; eine Kopie über „Klonen“ ist nicht verwaltet. Kein Overlay-Feld: `agent.resolve` meldet es als ignoriert, ein Anrufauftrag mit `overlay.managedBy` wird abgelehnt. Ein künftiger MCP-Zugang je Agent bleibt einem verwalteten Agenten verschlossen, auch nach Zustimmung. |
| `greetingPrompt` *(0.10.0)* | **Anweisung**, aus der die Begrüßung je Anruf entsteht, statt eines festen Texts. Siehe [Begrüßungs-Prompt](#begrüßungs-prompt). |
| `maxDurationSec` *(0.10.0)* | Harte Obergrenze der Gesprächsdauer in Sekunden (min. 5). Danach legt die Engine auf — der laufende Satz wird noch ausgespielt, `durationSec` liegt deshalb knapp darüber, und `endedReason` ist `maxDuration`. Fehlt = unbegrenzt. |
| `recording.enabled` *(0.10.0)* | Default **`true`**. `false` = kein Mitschnitt: kein GridFS-Objekt, kein `recording`-Block am Gespräch, kein `recording.ready`-Ereignis. **Im Passthrough-Modus entfällt damit auch das Transkript** — es entsteht dort aus der Aufnahme. Ein fehlendes Feld gilt als `true`, bestehende Agenten nehmen also unverändert auf. |
| `targetNumbers[]` | Rufnummern (DDIs) des Agenten — der Routing-Schlüssel (E.164 empfohlen). |
| `mode` | `agent` (KI) oder `passthrough` (+ `passthroughTarget`). |
| `voiceProvider` *(0.6.0, erweitert 0.6.10)* | Voice-Plattform des Anrufs: `deepgram` (Voice-Agent-API, Default) oder `native` (eigene STT→LLM→TTS-Kaskade, s. u.). Weitere S2S-Provider (elevenlabs, openai-realtime, grok) docken über die Factory ([voice/factory.ts](../src/voice/factory.ts)) an. |
| `language` | STT-Sprache (`multi`, `de`, `en` …; wirkt bei nova-3). |
| `greeting` / `prompt` | Begrüßungssatz + System-Prompt. |
| `listen.model` *(0.6.0)* | `nova-3` (Default) oder **Flux** (`flux-general-multi` / `flux-general-en`) mit modellintegrierter Turn-Detection. Bei Flux blendet die UI `listen.eot_threshold` / `listen.eot_timeout_ms` ein (End-of-Turn-Feintuning; leer = Deepgram-Default). |
| `listen.keyterms[]` / `smart_format` | STT-Feintuning. `smart_format` gilt nur für nova-3 — der Settings-Builder sendet je Modell nur Gültiges. |
| *(abgeleitet)* `language_hints` *(0.14.0)* | **Kein Feld mehr.** Der Sprach-Hinweis für `flux-general-multi` wird aus `contentLanguage` abgeleitet (der Sprache von Begrüßung und Prompt): genau ein Hinweis, oder gar keiner, wenn die Sprache das Modell nicht kennt. Bis 0.13.x stand hier `["de", "en"]` als unsichtbare Vorgabe — damit war Flux gesagt, auch Englisch zu erwarten, und kurze deutsche Äußerungen kamen als englische Phantasiesätze zurück. |
| `think.source` / `model` / `temperature` | Konversations-LLM: `requesty` (BYO-Router) oder `deepgram` (managed). |
| `speak.provider` / `model` / `voice` … *(erweitert 0.6.8, 0.8.0)* | TTS. Die Auswahl samt Modell-/Stimmlisten, Kosten und DSGVO-Einstufung steht im Manifest `src/tts/catalog.ts` und liegt als `GET /api/tts/providers` unter dem Agenten-Panel. `deepgram` (Default, Modell z. B. `aura-2-viktoria-de`) oder `eleven_labs`: dann trägt `voice` die **ElevenLabs-Voice-ID** und `model` optional die Modell-ID (Default `eleven_turbo_v2_5`); der API-Key kommt aus `ELEVENLABS_API_KEY` (Server-Env, nie in der DB). Fehlt Key/Voice-ID → Warn-Log + Deepgram-Fallback. **Der Voice-Agent-Pfad reicht nur diese beiden durch** — ein nativ-only-Provider (z. B. `mistral`) fällt hier mit Warnung auf die Deepgram-Stimme zurück. |
| `ambience.enabled` / `preset` / `volume` *(0.6.8)* | **Hintergrundatmosphäre**: leise Dauerschleife im Anruf (auch in Sprechpausen). Presets eingebaut & lizenzfrei (prozedural): `office` / `room` / `rain`; `volume` 0..1 (UI: 0–100 %). Nur `MEDIA_TRANSPORT=audiosocket`; landet mit in der Aufnahme; pausiert bei Übergabe an einen Menschen. Eigene Loops: `AMBIENCE_DIR`. |
| `widget.enabled` / `exten` / `allowedOrigins` / `showTranscript` *(0.6.9, exten auto seit 0.6.12)* | **Web-Widget** (einbettbares Browser-Softphone): `exten` = 3-stellige Pseudo-Durchwahl — wird beim Aktivieren **server-seitig automatisch vergeben** und in `targetNumbers` ergänzt (API-Clients dürfen sie weiterhin explizit setzen). `allowedOrigins` = Websites, die einbetten **und** eine Session holen dürfen (CSP frame-ancestors + Origin-Prüfung von `POST /api/widget/session`, seit 0.10.2; leer = nur die Appliance selbst), `showTranscript` = Live-Transkript im Widget. Der Embed-`key` ist server-verwaltet (rotierbar). Setzt `WEBRTC_ENABLED=true` voraus — Details in [docs/webrtc.md](webrtc.md). |
| `tools[]` | Aktivierte **eingebaute** Tools (UI: Toggle-Liste, Quelle `GET /api/tools`). |
| `customTools[]` *(0.6.1)* | **Eigene HTTP-Tools** (Name, Beschreibung, JSON-Schema, Endpoint mit Methode/Headern/Timeout, `${ENV:}`-Secrets; optional `fillerPhrase` = eigene Warte-Ansage, nur native — s. `fillers`) — Kontrakt in [docs/tools.md](tools.md). |
| `mcpServers[]` *(0.6.5)* | **MCP-Server** als Tool-Quellen (Streamable HTTP; Tools präfixiert `<server>_<tool>`, optional `toolFilter`) — siehe [docs/tools.md](tools.md). |
| `useTransferCallerId` | Original-Anrufernummer als Absender bei externem Transfer (setzt `TRUNK_CLIP_NO_SCREENING=true` voraus). |
| `transferTargets[]` *(0.19.7)* | **Erlaubte Weiterleitungsziele** `{ number, label?, when? }`. Fehlt = `transfer_call` wählt jedes Ziel wie bisher; gesetzt = nur Ziele aus der Liste (Vergleich unabhängig von der Schreibweise), leer = keine Weiterleitung. Höchstens 20 Ziele. `when` *(0.21.12)* nennt den Anlass, bei dem verbunden wird, z. B. `"jemand gerade auf dem Weg in die Praxis ist"`, höchstens 200 Zeichen: Hat ein Ziel einen, ersetzen die Anlässe die festen Gründe in der Beschreibung von `transfer_call`. UI: „Nur an hinterlegte Ziele weiterleiten“. Details in [docs/tools.md](tools.md#transfer_call-erlaubte-ziele). |
| `summary.enabled` / `prompt` / `model` | Post-Call-Summary pro Agent (Override der `SUMMARY_*`-ENV). |
| `transferFailedAnnouncement` *(0.6.26)* | Ansage bei fehlgeschlagener Weiterleitung (leer = `TRANSFER_FAILED_ANNOUNCEMENT`). Beide Provider; bei mehrsprachigen Agenten in die Anrufersprache übersetzt. |
| `fillers.enabled` / `delayMs` / `phrases[]` *(0.6.26)* | **Timer-Filler** bei Tool-Wartezeiten (**nur native**): kurze Ansage aus `phrases` (rotierend) nach `delayMs` ms, wenn ein langsames customTool/MCP sonst zu Stille führt. NICHT bei `end_call`/`transfer_call`. Spricht der Anrufer in die Wartezeit, zählt die Verzögerung ab seinem Turn-Ende neu, und die Ansage kommt nie in seine Worte hinein (seit 0.21.3). Phrasen nur in der Standardsprache pflegen — die Übersetzung in die Anrufersprache passiert zur Laufzeit. Per-Tool-Override: `customTools[].fillerPhrase`. |
| `idlePrompts.enabled` / `timeoutMs` / `maxPrompts` / `phrases[]` / `hangupAfter` / `hangupAnnouncement` *(0.6.27)* | **Nachfassen bei Stille** (beide Provider): Schweigt der Anrufer `timeoutMs` (3000–60000), spricht der Agent eine Ansage aus `phrases` — **die Zeilenreihenfolge ist die Eskalationsstufe**, nicht eine Rotation. Nach `maxPrompts` (1–5) Ansagen endet die Leiter, mit `hangupAfter` im Auflegen (Abschied `hangupAnnouncement` wird vorher zu Ende gesprochen). Die Abstände wachsen je Stufe (1× / 1,5× / 2× `timeoutMs`) plus 0–20 % Jitter — nach oben, nie darunter. Zählt **nicht** während Tool-Wartezeiten, Weiterleitung/Klingelphase oder solange der Agent noch hörbar ist; jede Anrufer-Äußerung setzt die Leiter zurück. Phrasen nur in der Standardsprache pflegen. Metriken: `metrics.idlePrompts` / `metrics.idleHangup`. |
| `contentLanguage` *(0.7.0)* | Sprache, in der Begrüßung und Ansagen **verfasst** sind — die Ausgangssprache jeder Übersetzung. **Nicht** `language` (das ist die STT-Sprache und bei `"multi"` ohne Aussage über den Katalog). Leer = wird beim Speichern aus Begrüßung + System-Prompt erkannt und eingetragen; ein gesetzter Wert wird nie überschrieben. |
| `callerMemory.language` *(0.7.0)* | **Anrufer-Gedächtnis** (Default aus): merkt sich nach dem Gespräch die bestätigte Sprache je Rufnummer und begrüßt beim nächsten Anruf direkt in dieser Sprache. Braucht zusätzlich `CALLER_PROFILE_SECRET`. Details unten. |
| `tags[]` / `mip_opt_out` | Deepgram-Request-Tags / Model-Improvement-Opt-out. |

#### NativeSession (`voiceProvider: "native"`, 0.6.10)

Die eigene Kaskade **Flux-STT → Requesty-LLM → Streaming-TTS** nutzt dieselben Agent-Felder, teils mit eigener Semantik:

| Feld | Wirkung im native-Modus |
| --- | --- |
| `listen.model` | Muss ein `flux-*`-Modell sein (modellintegriertes Turn-Taking); steht `nova-3`, fällt die Engine mit Warnung auf `flux-general-multi` zurück. `eot_threshold`/`eot_timeout_ms`/`keyterms` gehen 1:1 an Flux, der Sprach-Hinweis wird abgeleitet (s. o.); `smart_format` ist wirkungslos. |
| `think.model` / `temperature` / `context_length` | Requesty-Modell (SSE-Streaming mit Tool-Calling), Temperatur (GPT-5/o1/o3-Guard), Zeichenbudget der Historie (`"max"`/leer = `NATIVE_CONTEXT_CHARS`). `think.source` wird ignoriert — native ist immer BYO-Requesty. `model` darf eine kommagetrennte [Modellkette](#modellkette-ausweichstufen-bei-anbieterausfall) sein (0.18.0), je Stufe mit [Angabe zum Nachdenken](#nachdenken-je-stufe-seit-0218) (0.21.8). |
| `speak.provider` / `model` / `voice` *(erweitert 0.8.0)* | TTS-Matrix (`src/native/ttsFactory.ts`): `deepgram` → Aura-2-Streaming (`Clear` für Barge-in); `eleven_labs` → ElevenLabs-`stream-input` (`pcm_8000`, Voice-ID in `voice`, Modell-Default `eleven_flash_v2_5`; Barge-in trennt die Verbindung hart, der nächste Satz verbindet lazy neu); `mistral` → Voxtral über HTTP/SSE (`POST /v1/audio/speech`, ein Request je Satz, Stimm-ID in `voice`, Modell-Default `voxtral-mini-tts-latest`); `azure` → Azure Neural TTS über REST (`POST /cognitiveservices/v1`, SSML-Body, ein Request je Satz, Stimmname in `model`, nativ 8/16 kHz). Unvollständige Konfiguration → Warnung + Aura-Fallback; **ein Anruf scheitert nie an der TTS-Auswahl**. |
| Sample-Rate bei Voxtral | Voxtral gibt **fest 24 kHz** aus und wird serverseitig auf `AUDIO_SAMPLE_RATE` heruntergerechnet (`src/audio/resample.ts`: Polyphase-FIR, Cutoff 3600 Hz). Nackte Dezimation wäre als metallisches Sirren im Sprachband hörbar. Nicht unterstütztes Ratenpaar → Aura-Fallback. |
| `speak.stability` / `similarityBoost` / `speed` *(0.6.13, `speed` für Azure 0.8.10)* | ElevenLabs-`voice_settings` (nur native Kaskade; im Deepgram-Agent-Modus gelten die Voice-Defaults aus dem ElevenLabs-Dashboard): `stability`/`similarityBoost` 0–1, `speed` 0.7–1.2 (außerhalb wird geklemmt). Unset = Voice-Default. **`speed` gilt auch für Azure** — dort als `<prosody rate>` im SSML, Multiplikator 0,5–2,0 (außerhalb geklemmt, mit Warn-Log); unset lässt das `prosody`-Tag ganz weg. Gemessen an Seraphina, gleicher Satz: Standard 8,35 s, 1.1 → 7,64 s, 1.2 → 6,94 s, 1.3 → 6,21 s. Welche Provider den Regler anbieten, steht als `knobs` im Katalog `src/tts/catalog.ts`. UI: Modal „Erweiterte Stimm-Einstellungen" im Agent-Formular. |
| `speak.sanitize` *(0.11.2)* | Formatierung vor der Synthese entfernen. **Default an** (`SPEECH_SANITIZE`). Sprachmodelle schreiben, als säßen sie in einem Chatfenster — `**fett**`, Aufzählungsstriche, gelegentlich ein Emoji —, und eine Synthese liest das wörtlich vor („Sternchen Sternchen", „winkende Hand"). Entfernt werden Markdown-Auszeichnung, Überschriften, Listenmarker, Code-Zäune, Links (der Text bleibt, das Ziel geht) und Piktogramme; Zeilenumbrüche werden zu Sprechpausen. **Nur der Weg zur Synthese** ist betroffen: Ins Transkript geht weiterhin der Rohtext des Modells, damit Auswertungen und Zusammenfassungen darauf laufen können. Ein Hinweis im Prompt ersetzt das nicht — er ist eine Bitte, keine Zusicherung. |
| `tools` / `customTools` / `mcpServers` / `summary` / `ambience` | Unverändert — Toolset-Dispatch, Transkript, Summary, Metriken und Ambience laufen identisch (der callHandler sieht keinen Unterschied). |

Grenze der Textaufbereitung: Sie greift auf dem **nativen** Pfad, weil dort die Engine den Text an die Synthese gibt. Beim gebündelten Voice-Agent formuliert und spricht der Anbieter selbst — dort erreicht die Säuberung nur die Begrüßung (auch die erzeugte) und eingespielte Ansagen, nicht die Antworten des Anbieters. Ein Agent, dessen Modell zu Auszeichnung neigt, gehört deshalb auf den nativen Pfad.

Latenz-Transparenz: Jeder Assistant-Turn loggt `Turn-Latenz` (`total` = Sprechende→erstes Audio, `ttt` = LLM-First-Token, `tts` = TTS-Anlauf) — der größte Hebel ist ein schnelles `think.model`.

### Ansagen-Lokalisierung (0.6.26, erweitert in 0.6.27)

Fest hinterlegte Ansagen (die **Filler-Phrasen**, die **Stille-Ansagen** samt Abschied und die **Transfer-Fehlschlag-Ansage**) pflegt der Betreiber nur **einmal** in seiner Standardsprache. Fährt der Agent mehrsprachige STT (`language: "multi"`) und der Anrufer spricht eine andere Sprache, übersetzt ein LLM-One-Shot ([localize.ts](../src/llm/localize.ts), Modell `LOCALIZE_MODEL`) den kompletten Ansagen-Katalog in die Anrufersprache — inklusive der im Gespräch verwendeten Anrede-/Höflichkeitsform (Sie/du …). Die Erkennung läuft eager im Hintergrund nach dem ersten inhaltlichen Anrufer-Turn und passt sich einem Sprachwechsel mitten im Gespräch an (Ergebnis pro Sprache gecacht). Gilt für **beide** Provider (Transfer- und Stille-Ansagen über den callHandler; der Filler nur native). Fällt die Erkennung aus oder ist noch nicht fertig, gilt die Standardsprache — eine Ansage beschädigt nie ein Gespräch. Die erkannte Sprache landet in `request.language` (Badge in der Anrufliste).

**Gesprächssprache bei jedem Anruf (0.18.3).** `request.language` wird seither auch bei einsprachigen Agenten und bei Gesprächen gesetzt, die für die Erkennung zu kurz waren: Am Gesprächsende schätzt der Stopwort-Scorer die Sprache aus allem, was der Anrufer gesagt hat — synchron, ohne LLM-Aufruf. `metrics.languageSource` sagt, woher der Wert stammt (`localizer` = im Gespräch per LLM bestätigt, `scorer` = Schätzung; im Anruf-Detail mit `≈` markiert). Eine Schätzung steuert nichts: Anrufer-Profil und Vorübersetzung lernen weiterhin nur aus bestätigten Sprachen. Sie liefert die Datenbasis für die Frage, ob eine Vorbelegung auch bei einsprachigen Agenten tragen würde. Da sie vor dem Finalisieren geschrieben wird, steht sie auch im Ereignis `call.ended`. Seit 0.21.11 zählt zuerst, worin Anrufer und Assistent übereinstimmten (nächster Absatz), und die Schätzung erkennt auch Rumänisch und Sprachen mit eigener Schrift (Russisch, Ukrainisch, Arabisch, Griechisch …).

**Eine Gesprächssprache für alles (0.21.11).** Was der Localizer feststellt, steht am Gespräch (`request.language`, während des Anrufs lesbar), bestimmt die Ansagen, stellt den Hinweis der Spracherkennung nach und gilt für die [Sprachausgabe](tts-provider.md#kugelaudio-in-anderen-sprachen). Der LLM-One-Shot sieht nur wenige, oft verhörte Zeilen; in Testanrufen hielt er Portugiesisch für Spanisch und blieb bei Deutsch, wenn jemand erst „Sprechen Sie Russisch?“ fragte und dann wechselte. Sprechen Anrufer und Assistent erkennbar dieselbe Sprache, gilt sie deshalb sofort, auch gegen sein Urteil. Einer allein genügt nicht: Ein Hörfehler steht nur beim Anrufer, und ein Sprachlehrer-Agent spricht die fremde Sprache nur selbst.

Grenzen (bewusst): Die übersetzte Ansage spricht die **Stimme des Anrufs** — eine rein deutsche Aura-Stimme klingt bei „One moment, please" akzentbehaftet (wie schon bei fremdsprachigen LLM-Antworten); akzentfrei wird es mit einer mehrsprachigen Stimme (`speak.provider`).

### Begrüßung in der Sprache des Anrufers (0.7.0)

Die Begrüßung geht raus, **bevor** der Anrufer ein Wort gesagt hat — die Laufzeit-Lokalisierung oben kommt dafür grundsätzlich zu spät, egal wie schnell sie ist. Es braucht also Wissen von vorher und einen Text, der ohne LLM-Wartezeit bereitsteht. Beides zusammen ergibt: Beim ersten Anruf begrüßt der Agent in der Standardsprache, **ab dem zweiten** in der Sprache des Anrufers.

**Was nach dem Gespräch passiert** (beides im Hintergrund, keins verzögert einen Anruf):

1. Die bestätigte Sprache wird zur Rufnummer hinterlegt (`callerProfiles`, Opt-in `callerMemory.language` + `CALLER_PROFILE_SECRET`). Gespeichert wird ein **HMAC der normalisierten Nummer**, nie die Nummer selbst; ein TTL-Index lässt Profile verfallen.
2. Fehlt die Vorübersetzung dieser Sprache, entsteht sie jetzt (`agentTranslations`) — mit `contentLanguage` als Ausgangssprache und der Anredeform des Originals.

**Was beim nächsten Anruf passiert:** Profil-Lookup und Übersetzung werden vor dem Session-Aufbau geladen (Timeout 200 ms — eine hängende Datenbank darf den Anrufaufbau nie verzögern). Gibt es beides, wird die Begrüßung getauscht und der Localizer vorgewärmt, sodass auch die ersten Ansagen sitzen. Ohne Treffer verhält sich alles exakt wie bisher.

**Geänderte Ansagen entwerten ihre Übersetzung automatisch.** Jeder übersetzte Eintrag trägt den Hash seines Quelltextes; passt der nicht mehr, gilt er als veraltet und wird nicht ausgespielt — unabhängig davon, ob über Admin-UI, API, Seed-Script oder direkt in der Datenbank geändert wurde. Es gibt bewusst keinen Lösch-Hook, der das vergessen könnte. Nach dem Speichern eines Agenten werden alle vorhandenen Sprachen neu übersetzt; in dem Fenster dazwischen spricht der Agent die Standardsprache — lieber deutsch als veraltet-englisch. Im Admin zeigt „Übersetzte Ansagen ansehen…" Original und Übersetzung nebeneinander samt Markierung veralteter und fehlender Einträge.

**Korrigieren und vorab anlegen (0.18.3).** Jede Übersetzung lässt sich im Modal direkt überschreiben; gespeichert wird beim Verlassen des Feldes (`PUT /api/agents/:id/translations/:lang`). Eine Korrektur gilt als aktuell, bis jemand das Original ändert — „Neu erzeugen" füllt nur fehlende und veraltete Einträge und lässt sie stehen. Ein geleertes Feld löscht den Eintrag, das nächste Neu-Erzeugen füllt die Lücke wieder. „Sprache anlegen" übersetzt den Katalog vorab in eine weitere Sprache (`POST /api/agents/:id/translations/:lang/regenerate`), sodass schon der **erste** Anruf in ihr passend begrüßt werden kann, statt erst nach einem solchen Anruf.

**Web-Anrufe: die Browsersprache (0.18.3).** Ein Web-Anruf hat kein Anrufer-Profil — sein Identifikator wiederholt sich nie. Stattdessen sendet das Widget beim Holen der Sitzung `navigator.language` mit (ersatzweise gilt der `Accept-Language`-Header desselben Aufrufs); die Sprache reist mit dem Anruf-Token und greift wie ein Profil: Begrüßung und Ansagen in dieser Sprache, sofern ihre Übersetzung existiert (`metrics.priorSource: "browser"`). Ein vorhandenes Profil hätte Vorrang — gemessen schlägt vermutet. Nur bei Agenten mit `language: "multi"`: Ein einsprachig eingestellter Agent würde sonst englisch begrüßen und danach einer auf Deutsch gestellten Erkennung zuhören.

**Korrektur bei falscher Zuordnung:** Wer auf Englisch begrüßt wird, antwortet eher auf Englisch — auch wenn ihm Deutsch lieber wäre. Deshalb zählt eine Bestätigung des Priors nur hoch, während ein Widerspruch das Profil **sofort** überschreibt. Aus einer Fehlzuordnung kommt man mit einem einzigen Anruf wieder heraus; dasselbe entschärft geteilte Anschlüsse (Firmenzentrale, Familienanschluss). Innerhalb des Gesprächs genügt bei vorbelegter Sprache ein einzelner Scorer-Widerspruch zum Umschalten, ohne auf das LLM zu warten.

Grenzen (bewusst): Der **erste** telefonische Kontakt bleibt in der Standardsprache. Web-Anrufe, interne Durchwahlen und unterdrückte Nummern bekommen kein Profil (ihr Identifikator wiederholt sich nie); Web-Anrufe nutzen dafür die Browsersprache (oben). Gespeichert wird ausschließlich die Sprache — eine Rufnummer ist keine Person, und was bei der Sprache ein Schönheitsfehler ist, wäre bei inhaltlichen Erinnerungen eine Datenpanne. Metriken je Anruf: `metrics.greetingLanguage`, `metrics.priorSource` (`profile` oder `browser`), `metrics.priorConfirmed`.

Bewusst **nicht** umgesetzt (Stand 0.18.3, an den Daten einer produktiven Installation geprüft): eine Vorbelegung aus der Ländervorwahl und aus SIP-`Accept-Language`. Von 990 Anrufen kamen 5 aus dem Ausland (Format `00`+Ländervorwahl), keiner davon war ein fremdsprachiges Gespräch — die fremdsprachigen kamen von deutschen Nummern, wo nur das Profil hilft. Ebenso keine eigene Stimme je Sprache: Mehrsprachige Stimmen (Azure *Multilingual*, ElevenLabs) decken das ab.

### Begrüßungs-Prompt (0.10.0)

Bei manchen Assistenten ist die Eröffnung **nicht konstant**: „Guten Morgen / Guten Tag / Guten Abend" je nach Uhrzeit, dazu wechselnde Angaben. Ein fester `greeting`-Text kann das nicht. Ist `agent.greetingPrompt` gesetzt, wird der Satz je Anruf **erzeugt** statt nachgeschlagen:

```jsonc
{ "greeting": "Guten Tag, hier ist die Musterfirma.",          // Rückfall, bleibt Pflicht
  "greetingPrompt": "Begrüße kurz und höflich für Musterfirma, es ist Vormittag." }
```

**Arbeitsteilung.** Der Inhalt kommt von außen (am Agenten oder per Overlay), die **Sprache** bestimmt die Engine: `prior?.lang ?? contentLanguage`. Bis der Anrufer spricht, ist der Anrufer-Prior die einzige Quelle dafür — und der bleibt pseudonymisiert in der Appliance. Es wandert also der Prompt herein, nicht die Sprache hinaus. Platzhalter sind gefüllt, wenn der Prompt ankommt; VOH braucht kein Variablen-Feature.

**Wann er läuft.** **Vor** dem `Answer()`. Der Dialplan ruft `Stasis()` bewusst ohne vorheriges `Answer()` auf — dieses Fenster ist **Rufton**. Dieselbe Wartezeit hinter dem Answer wäre Stille nach dem Abheben, und die ist ungleich unangenehmer als ein Klingelton, der einen Moment länger läuft. Auf der Appliance gemessen: ~1,2 s Erzeugung, danach hört der Anrufer 298 ms nach dem Abheben die Begrüßung (`metrics.timeToFirstAudioMs`). Legt er noch im Rufton auf, wird der Modellaufruf **abgebrochen**; ein Klingelabbrecher kostet damit nichts.

**Wenn es schiefgeht**, gilt der statische `greeting`-Text und der Anruf läuft normal weiter — Fehler, Zeitüberschreitung (4 s) oder leere Antwort. Genau dafür bleibt das Feld nötig: Es ist nicht mehr der Normalfall, sondern das Sicherheitsnetz.

**Kein Cache, und das ist Absicht.** Ein pro Anruf wechselnder Text träfe den Übersetzungs-Cache (Schlüssel `(agentId, lang)` samt Quelltext-Hash) ohnehin nie. Deshalb gibt es keine Varianten-Schlüssel wie `greeting.morning`. Der **statische** Text wird weiterhin vorübersetzt — das Sicherheitsnetz soll auch in der Anrufersprache greifen.

**Nachvollziehbar:** Der tatsächlich gesprochene Satz steht als `greetingText` am Gespräch (und im `call.ended`-Ereignis) — immer, auch wenn er unverändert vom Agenten stammt. Ein später geänderter `greeting`-Text würde sonst rückwirkend etwas belegen, das nie gesagt wurde.

Modell: `LOCALIZE_MODEL` (günstiger One-Shot, `temperature 0`). Siehe dort zur Regionsbindung des Defaults.

### Aufbewahrung von Aufnahmen (0.10.0)

`RECORDING_TTL_DAYS` (Default `0` = aus) lässt Aufnahmen nach der Frist verfallen — **samt GridFS-Chunks**. Ein Aufräumjob läuft beim Start und danach stündlich; er schneidet über das Upload-Datum, räumt damit zugleich Waisen ab und leert anschließend den `recording`-Block am Gespräch. **Transkript und Gesprächsdatensatz bleiben erhalten** (eine Frist dafür setzt `REQUEST_TTL_DAYS`, siehe [unten](#aufbewahrung-von-gesprächsinhalten-0216)), nur `GET /api/requests/:id/recording` liefert danach 404.

Bewusst **kein** TTL-Index: Ein Mongo-TTL-Index löscht nur Dokumente der indizierten Collection — auf `recordings.files` angewandt bliebe für jede Aufnahme der Chunk-Eintrag liegen, also praktisch das gesamte Datenvolumen.

> **Die Frist ist zugleich eine Abholfrist.** Ein Empfänger holt die Aufnahme typischerweise sofort nach `call.ended` — dieser erste Versuch kann aber scheitern (Netz, falscher Auth-Header, Fehlkonfiguration), und der nächste kommt oft erst, wenn jemand das Gespräch anhören will. Eine sehr kurze Frist verliert deshalb nicht nur alte Aufnahmen, sondern auch die, deren erster Abholversuch fehlschlug — und zwar ohne Fehlermeldung, weil danach nur noch ein 404 zurückkommt.

Einen Löschendpunkt für Gespräche gibt es bewusst **nicht**: Mit einem globalen API-Key ohne Rollenmodell wäre das eine Angriffsfläche ohne Anwendungsfall. Für eine befristete Aufbewahrung gibt es seit 0.21.6 `REQUEST_TTL_DAYS`.

### Aufbewahrung von Gesprächsinhalten (0.21.6)

`REQUEST_TTL_DAYS` (Default `0` = aus) befristet den Datensatz des Gesprächs, so wie `RECORDING_TTL_DAYS` die Aufnahmen. Gedacht für Installationen, bei denen ein anderes System die Gespräche per Ereignis abholt und dort nach eigener Frist löscht: Ohne Frist bliebe die Kopie hier unbefristet liegen.

Nach Ablauf wird das Gespräch **geleert, nicht gelöscht**:

| Geht | Bleibt |
|---|---|
| Transkript (leere Liste), Zusammenfassung (`summary.text`), Begrüßungstext (`greetingText`) | Kennungen: `_id`, `agentId`, `agentRef`, `externalRef`, `outbound.idempotencyKey`, `dgRequestId` |
| Rufnummern: `callerNumber`, `targetNumber`, `remoteNumber`, `forwardedTo`, `transfer.target` | Zeiten, `durationSec`, `ringSec`, `status`, `endedReason`, `direction`, `mode`, `language`, `test` |
| Argumente und Ergebnisse der Werkzeugaufrufe (`functionCalls[].arguments`, `functionCalls[].result`) | je Werkzeugaufruf Name, Status und Zeiten, der Verbrauch in `metrics` |
| eine noch vorhandene Aufnahme samt GridFS-Chunks, Overlay und Mailbox-Nachricht eines Auftrags | Modell und Status der Zusammenfassung, `transfer.attempted`, `transfer.connected` und `transfer.failure`, `fieldErrors` |

So stimmen Abrechnung und Auswertung weiter. `contentExpiredAt` sagt, seit wann der Inhalt gelöscht ist. `GET /api/requests/:id` liefert den Rest wie gewohnt, `GET /api/calls/:id` ohne `to` und `callerId`, dafür mit `contentExpiredAt`. Ein neuer Auftrag mit dem `idempotencyKey` eines geleerten Auftrags bekommt weiter `409 idempotency_conflict`: Das Ziel ist nicht mehr vergleichbar, ein zweiter Anruf unter dem Schlüssel bleibt ausgeschlossen. Die Verwaltung zeigt bei einem geleerten Gespräch „Frist abgelaufen“ und „Nummer gelöscht“ statt leerer Felder.

**Werkzeugdaten kürzer:** `FUNCTION_CALL_TTL_DAYS` löscht nur Argumente und Ergebnisse der Werkzeugaufrufe früher, etwa wenn dort Angaben aus fremden Programmen stehen, das Transkript aber länger gebraucht wird. Gesetzt wird dann `functionCallsExpiredAt`, auch beim Leeren des ganzen Inhalts, wenn es Werkzeugaufrufe gab. Die eigene Frist wirkt nur, wenn sie kürzer ist als `REQUEST_TTL_DAYS` oder diese aus ist; sonst gehen die Werkzeugdaten mit dem Inhalt, und die Engine sagt das beim Start im Log.

**Was wartet:**

- Bezugszeit ist das Ende des Gesprächs (`endedAt`), ohne Ende die Anlage des Dokuments, etwa bei einem Gespräch, das ein Neustart abgebrochen hat.
- Geleert werden nur beendete Gespräche (`completed`, `failed`, `abandoned`). Ein laufendes Gespräch und ein geplanter Auftrag (`queued`, `preparing`) bleiben unberührt.
- Ein Gespräch, dessen Ereignis noch zugestellt wird (Warteschlange, laufender Versuch, Wartezeit bis zur Wiederholung), wartet bis danach, denn der Empfänger liest nach `call.ended` oft noch nach. Die Warteschlange liegt im Speicher ([Ereignis-Zustellung](#ereignis-zustellung)): Gibt die Zustellung auf oder startet die Anlage neu, wartet nichts mehr.
- Testsitzungen zählen mit.
- Lässt sich die Aufnahme nicht löschen, bleibt das ganze Gespräch bis zum nächsten Lauf stehen. Ein geleertes Gespräch neben einer Aufnahme gibt es nicht.

Der Lauf ist derselbe Takt wie bei den Aufnahmen: beim Start und danach stündlich, im Engine-Prozess, höchstens 2000 Gespräche je Lauf und Art. Ein Rückstand, etwa beim ersten Einschalten, folgt in den nächsten Stunden. Zwei Indexe auf `requests` halten ihn schnell, sie entstehen beim ersten Start mit 0.21.6. Ein schon zugestelltes Ereignis ändert die Frist nicht: Es ist eine Momentaufnahme beim Auflegen, und für seine Kopie ist der Empfänger zuständig. Anrufer-Profile (nur ein HMAC der Nummer und die Sprache) haben ihre eigene Frist, `CALLER_PROFILE_TTL_DAYS`.

### Unbekannte Rufnummer (kein Agent)

Wird eine DDI angerufen, die **keinem** Agent zugeordnet ist, bestimmt `UNKNOWN_NUMBER_BEHAVIOR` das Verhalten — wichtig, damit Fehl-/Scanner-Anrufe **keine** kostenpflichtige KI-Session und keinen Log-Spam erzeugen:

| Wert | Verhalten |
|---|---|
| `reject` *(Default)* | Anruf **vor** dem Answer mit `404 unallocated` ablehnen → das Netz des Anrufers spielt die Standardansage („kein Anschluss unter dieser Nummer"). Keine Deepgram-/LLM-Kosten, **kein** `requests`-Eintrag. |
| `announce` | Kurz annehmen, die Ansage `UNKNOWN_NUMBER_ANNOUNCEMENT` abspielen, dann auflegen. Kein LLM. Eigene WAV in Asterisks `sounds/custom/` ablegen (z. B. `kein-anschluss.wav` → `sound:custom/kein-anschluss`). |
| `agent` | Der **Default-Agent** (KI, `DEFAULT_AGENT_*`) beantwortet jeden nicht zugeordneten Anruf. Nur für **Dev/Tests** sinnvoll. |

> Der Default-Agent ist damit **kein** stiller Catch-all mehr. Für Produktion `reject` (oder `announce`) verwenden und echte Nummern als Agents in der DB anlegen.

## Externe Anbindung (Overlay & Ereignisse)

Zwei voneinander unabhängige Erweiterungen (0.9.0), mit denen eine übergeordnete Verwaltung mit der Engine zusammenarbeiten kann. **Beide sind ohne gesetzte URL aus** — ohne `RESOLVER_URL`/`WEBHOOK_URL` verhält sich die Engine exakt wie vorher: kein ausgehender Verkehr, keine zusätzlichen Felder, keine geänderte Entscheidungslogik.

Beide signieren ihren Body mit HMAC-SHA256 im Header `X-VOH-Signature: sha256=<hex>`. Signiert wird der **rohe** Body — der Empfänger muss also über die empfangenen Bytes prüfen, nicht über ein neu serialisiertes JSON.

### Konfigurations-Overlay pro Anruf (`agent.resolve`)

Nach dem DDI-Treffer, aber **vor** dem Answer, fragt die Engine den unter `RESOLVER_URL` konfigurierten Endpunkt:

```http
POST <RESOLVER_URL>
Content-Type: application/json
X-VOH-Signature: sha256=<hex>

{ "event": "agent.resolve",
  "channel": "phone",                       // "web" = Anruf aus dem eingebetteten Widget
  "agentId": "6a411b273d84ad5c5d4d28ef",
  "to": "+4923629838194123",
  "from": "+491711234567",
  "channelId": "1755769964.42",
  "callId": "1755769964.42",                // veraltet, s. u.
  "widgetToken": "a1b2c3d4e5f60718",        // nur bei "channel": "web"
  "test": true,                             // seit 0.21.0: nur in einer Testsitzung
  "direction": "outbound",                  // seit 0.21.0: nur bei nachgestelltem ausgehendem Anruf
  "receivedAt": "2026-08-21T09:12:44.120Z" }
```

> **`widgetToken` ist der Griff für Per-Call-Kontext bei Web-Anrufen** (0.10.3). Bei einem Agenten, der pro Besucher mit anderen Werten sprechen soll, hilft weder `agentId` (bei jedem Besucher derselbe) noch `from`/`channelId` (entstehen erst im Moment des Anrufs). Das Token dagegen steht fest, bevor der Anruf beginnt: Der Client setzt es je Anruf als SIP-Header `X-Widget-Token`, der Dialplan reicht es durch. Wer es kennt, bevor gewählt wird, kann sich `Token → Kontext` merken und daraus hier das Overlay bauen. Dasselbe Token bedient anschließend `GET /api/widget/call/<token>` (Live-Transkript). Bei Telefonaten fehlt der Schlüssel im Umschlag.

> **`channelId` statt `callId` lesen.** Zum Zeitpunkt des Aufrufs gibt es noch kein `requests`-Dokument, `callId` trägt hier deshalb die **Kanal**-Kennung — im Custom-Tool-Envelope (siehe [tools.md](tools.md)) ist `callId` dagegen die Request-ID. `channelId` ist eindeutig und taucht in jedem Ereignis als `call.channelId` wieder auf.

Antworten (immer HTTP 200):

```jsonc
{ "verdict": "allow",
  "agentRef": "<opake Kennung des Aufrufers>",
  "overlay": { "prompt": "…" } }

{ "verdict": "announce",          // kurze Ansage, danach auflegen
  "agentRef": "…",
  "report": false,                // kein Gespräch anlegen, keine Ereignisse
  "overlay": { "greeting": "…", "prompt": "…", "tools": [] } }

{ "verdict": "reject" }           // vor dem Answer ablehnen
```

- **Overlay-Felder (Whitelist):** `prompt`, `greeting`, `greetingPrompt`, `maxDurationSec`, `tools`, `language`, `speak`, `think`, `listen` und seit 0.19.7 `transferTargets`. Ersetzt wird flach je Feld: ein gesetztes Feld gilt vollständig, ein nicht gesetztes bleibt aus dem gespeicherten Agenten. Alles andere — insbesondere `id`/`_id`, `name` und die Rufnummern — wird verworfen und einmal pro Anruf als `warn` protokolliert; ein unbekannter Schlüssel bricht **nie** einen Anruf ab. Der Agent bleibt damit der gespeicherte Agent: Anrufliste, Übersetzungen und Anrufer-Gedächtnis hängen weiter an seiner `id`.

  **Eigene Werkzeuge abschalten (seit 0.21.4).** `customTools: []` und `mcpServers: []` nimmt jedes Overlay an, aber nur als leere Liste. Das Modell bekommt dann nur die eingebauten Werkzeuge aus `tools`, und zu den MCP-Servern des Agenten wird keine Verbindung aufgebaut. So lässt sich ein Anruf auf eine reine Ansage oder eine Rückfrage beschränken, ohne den gespeicherten Agenten zu ändern. Jede Liste wirkt für sich: Wer nur `mcpServers: []` setzt, behält die eigenen HTTP-Werkzeuge. Eine Liste mit Inhalt brächte fremde Werkzeuge in den Anruf und bleibt Testsitzungen vorbehalten. Hier wird sie verworfen und protokolliert wie jedes unbekannte Feld, es gelten die gespeicherten Werkzeuge.

  **Feldprüfung (seit 0.19.8).** Jeder Overlay-Wert wird gegen das Agent-Schema geprüft, dieselben Regeln wie beim Speichern eines Agenten: Typ, erlaubte Werte (etwa `speak.provider`, `think.reasoning_mode`), Grenzen (etwa `maxDurationSec` mindestens 5). Ein ungültiger Wert verwirft **nur sein Feld**, es gilt der gespeicherte Wert, die übrigen Overlay-Felder wirken, der Anruf läuft. Die Engine protokolliert das einmal pro Anruf als `warn` (`Overlay-Werte ungültig — verworfen`) mit Feldnamen wie `speak.provider` oder `tools[1]` und einem Grund je Feld (`type`, `enum`, `min`, `max`, `maxlength` …), nie mit dem Wert selbst. Gültige Werte kommen umgewandelt an, so wie sie geprüft wurden: `"20"` als `maxDurationSec` wird die Zahl 20, `"end_call"` als `tools` die Liste `["end_call"]`, `speak.stability: "0.5"` die Zahl 0.5. Bei `speak`, `listen` und `think` gilt das nur für die gesetzten Schlüssel; Vorgaben des Schemas werden nicht ergänzt. `null` bleibt erlaubt und setzt ein Feld auf den Standard zurück. Abgebrochen wird nur bei Aufträgen für ausgehende Anrufe (der Auftrag wird mit dem Feldnamen abgelehnt) und seit 0.21.0 bei Testsitzungen (siehe unten).

  `transferTargets` wird strenger geprüft als die übrigen Felder, weil ein Fehler hier keine Tür öffnen darf: Ist der Wert kein Array, auch `null`, gilt eine leere Liste und es wird an niemanden weitergeleitet. Einzelne ungültige Einträge entfallen, die gültigen bleiben. Ein ungültiger Anlass (`when`, seit 0.21.12) entfällt allein, sein Ziel bleibt erlaubt. All das protokolliert die Engine einmal pro Anruf als `warn` (`Overlay-Werte ungültig`, mit Feldnamen wie `transferTargets[2]` oder `transferTargets[0].when`), der Anruf läuft weiter. Details in [tools.md](tools.md#transfer_call-erlaubte-ziele).

  „Flach" heißt wörtlich: ein Overlay `speak: {provider:"azure"}` ersetzt das **ganze** `speak`-Objekt, das Modell des gespeicherten Agenten ist damit weg und es greift der anbieter-**unabhängige** Default aus `DEFAULT_SPEAK_MODEL` — bei Azure ist der Modellname aber die Stimme. Zusammengesetzte Felder (`speak`, `listen`, `think`) also immer vollständig senden. Wechselt ein Overlay `speak.provider` ohne `speak.model`, protokolliert die Engine das als `warn` und führt den Anruf weiter (die TTS-Auswahl fällt im Zweifel auf Aura zurück).
- **`agentRef`** wird am `requests`-Dokument vermerkt und unverändert in allen Ereignissen gespiegelt — der Aufrufer erkennt seine eigene Kennung wieder.
- **`verdict: "reject"`** lehnt **vor** dem Answer mit `unallocated` ab und übergeht `UNKNOWN_NUMBER_BEHAVIOR` ausdrücklich: es entsteht weder ein Anruf noch ein Eintrag.
- **`verdict: "announce"`** spricht die Begrüßung aus dem Overlay und legt danach auf. Der Satz wird vollständig ausgespielt (dieselbe Drain-Logik wie bei `end_call`). Mit `tools: []` hört der Agent gar nicht zu — die Ansage kann nicht in ein Gespräch kippen. Anders als `UNKNOWN_NUMBER_BEHAVIOR=announce` (feste WAV-Datei) ist der Text frei wählbar; gesprochen wird er über den Assistenten, es entsteht also eine kurze Provider-Session.
- **Fail-open.** Timeout, Verbindungsfehler, Nicht-200, unlesbare Antwort oder ein unbekanntes `verdict` → der gespeicherte Agent gilt unverändert, der Anruf läuft. Am Request steht dann `resolverStatus: "unavailable"` (sonst `"ok"`), damit der Aufrufer erkennt, dass sein Overlay nicht griff. Begründung: Der Hook liegt auf dem Klingelpfad; ein Ausfall der Gegenstelle darf nicht alle Anschlüsse stumm schalten.
- **Testsitzungen** *(seit 0.21.0)* drehen das um: fail-closed. Ein Vermittler mit `x-api-key` holt über `POST /api/widget/session` mit `"test": true` eine Sitzung, um einen Entwurf im Browser zu sprechen; der Umschlag trägt dann `"test": true`. Der gespeicherte Agent spricht dabei nie. Ist der Hook nicht erreichbar, lehnt er ab oder ist ein Overlay-Feld unbekannt oder ungültig, endet der Anruf vor dem Abheben mit `endedReason` `resolver_unavailable`, `resolver_rejected` oder `invalid_overlay`, die betroffenen Feldnamen stehen am Gespräch. Zusätzlich zur Whitelist oben darf das Overlay dort `customTools`, `mcpServers`, `idlePrompts`, `ambience`, `summary` und `recording` setzen; Werkzeuge daraus laufen mit strengeren Regeln (keine `${ENV:…}`-Platzhalter, nur öffentliche Ziele, siehe [tools.md](tools.md#werkzeuge-aus-einer-testsitzung)). Ablauf, Antworten und Grenzen in [webrtc.md](webrtc.md#entwurf-testen-testsitzung-0210).

**Einschränkung:** Ein überlagerter `greeting`-Text ist nicht vorübersetzt und wird deshalb in `contentLanguage` gesprochen, auch wenn für die Rufnummer eine andere Sprache bekannt ist. Die gespeicherten Ansagen des Agenten sind davon nicht betroffen.

### Ereignis-Zustellung

Ist `WEBHOOK_URL` gesetzt, stellt die Engine Gesprächsereignisse zu, statt dass der Empfänger `/api/requests` pollen muss.

| Ereignis | ausgelöst durch |
|---|---|
| `call.started` | Anruf wird angelegt; ausgehend: es wird gewählt |
| `call.ringing` *(0.20.0)* | ausgehend: es klingelt beim Ziel (fehlt, wenn der Trunk es nicht meldet) |
| `call.answered` *(0.20.0)* | ausgehend: die angerufene Person hat abgehoben |
| `call.ended` | Anruf regulär beendet; ausgehend nur nach der Annahme |
| `call.failed` | Anruf fehlgeschlagen; ausgehend auch: nicht angenommen, besetzt, abgelehnt, nie gewählt |
| `recording.ready` | Aufnahme liegt in GridFS |
| `tool.called` | ein Tool wurde ausgeführt |

Kein Ereignis für einzelne Transkript-Turns — die kommen gesammelt in `call.ended`. Kein Ereignis, wenn der Overlay-Hook `report: false` geliefert hat (dann entsteht auch kein `requests`-Dokument, keine Aufnahme und keine Nacharbeit). Ausnahme: Agents im **Passthrough-Modus** werten `report: false` nicht aus — eine reine Durchleitung ist genau der Mitschnitt, den das Kennzeichen unterdrücken würde. Overlay-Felder und `announce` bleiben dort ebenfalls wirkungslos; `reject` und `agentRef` wirken.

```http
POST <WEBHOOK_URL>
X-VOH-Signature: sha256=<hex>
X-VOH-Event: call.ended
X-VOH-Delivery: <uuid, bei Wiederholung identisch>

{ "event": "call.ended",
  "seq": 3,
  "sentAt": "2026-08-21T09:18:02.400Z",
  "agentId": "…", "agentRef": "…", "externalRef": "…",
  "call": {
    "id": "<requests-_id>", "channelId": "…",
    "mode": "agent", "direction": "inbound",
    "from": "+49…", "to": "+49…", "remoteNumber": "+49…",
    "createdAt": "…", "startedAt": "…", "endedAt": "…", "durationSec": 213,
    "language": "en", "resolverStatus": "ok", "endedReason": "transfer"
  },
  "greetingText": "Guten Morgen bei Musterfirma.",
  "transcript": [ { "t": 0.0, "end": 2.4, "speaker": "agent", "text": "…" } ],
  "functionCalls": [ … ],
  "transfer": { "attempted": true, "target": "+49…", "connected": true },
  "recording": { "available": true, "durationSec": 213 },
  "metrics": { … } }
```

`call.id` ist die `_id` des `requests`-Dokuments und steht in **jedem** Ereignis — daraus baut der Empfänger z. B. `<base>/api/requests/<id>/recording`.

Drei Felder kamen mit 0.10.0 dazu:

- **`externalRef`** — die Kennung des anlegenden Systems vom Agenten, in **jedem** Ereignis. Anders als `agentRef` gilt sie auch für Gespräche ohne Overlay-Hook.
- **`call.endedReason`** — warum das Gespräch endete. Bekannte Werte: `caller` (Anrufer hat aufgelegt), `agent` (`end_call`), `transfer` (an einen Menschen übergeben — beide Auflegerichtungen), `idle` (Stille-Leiter), `announce` (reine Ansage), `maxDuration`, `abandoned` (aufgelegt, bevor das Gespräch zustande kam — siehe unten), `failed`. **Die Liste ist offen**: Das Feld ist ein freier String und wird nicht validiert; ein künftig ergänzter Grund darf einen Empfänger nicht in einen Fehler laufen lassen. Behandle Unbekanntes wie „sonstiges", nicht wie einen Fehler.
- **`greetingText`** — der tatsächlich gesprochene Eröffnungssatz (nur in `call.ended`/`call.failed`).

Mit 0.20.0 kamen die Richtung und die Gegenseite dazu:

- **`call.direction`** — `inbound` oder `outbound`, in **jedem** Ereignis.
- **`call.remoteNumber`** — der Mensch am anderen Ende, in beiden Richtungen. `from` bleibt „wer anruft“ und `to` „wer angerufen wird“: Ausgehend steht in `from` die eigene Nummer.
- **Zeitpunkte im Abschluss-Ereignis** — `createdAt` immer, `startedAt` falls gewählt, `answeredAt` falls angenommen, dazu `idempotencyKey` bei Aufträgen mit Schlüssel. Ein verspätetes oder verlorenes `call.started` schadet damit nicht. Ausgehend zählt `durationSec` ab der Annahme, die Klingelzeit steht in `ringSec`.
- **Neue Werte für `endedReason`** — `callee` (die angerufene Person hat aufgelegt), `no_answer`, `busy`, `rejected`, `unreachable`, `cancelled` (Abbruch über die API oder die Verwaltung), `expired` (`notAfter` verstrichen, nie gewählt), `preparation_failed` (nie gewählt) und `engine_restart` (Gespräch lief beim Neustart der Engine, in beiden Richtungen).

Mit 0.21.0 kamen Testsitzungen dazu:

- **`call.test`** — `true` in **jedem** Ereignis einer Testsitzung, sonst fehlt das Feld. Der Empfänger sollte daraus nichts Echtes ableiten (keine Rechnung, keine Nachricht an Kunden).
- **`call.errors`** — im Abschluss-Ereignis einer abgebrochenen Testsitzung die betroffenen Felder als `[{field, reason}]`, nur Namen, nie Werte.
- **Neue Werte für `endedReason`** — `resolver_unavailable`, `resolver_rejected` und `invalid_overlay`, alle nur in Testsitzungen und immer als `call.failed`.

Mit 0.21.9 kam **`transfer.failure`** dazu: `invalid_target` heißt, dass es das Weiterleitungsziel nicht gibt und nirgends etwas geklingelt hat ([Details](tools.md#wenn-es-das-ziel-nicht-gibt)). Nahm nur niemand ab, fehlt das Feld. Auch diese Liste ist offen.

Mit 0.21.2 kam `endedReason: "voicemail"` dazu: Ein ausgehender Auftrag mit `voicemail` hat eine Mailbox erreicht und die Nachricht hinterlassen oder ohne Nachricht aufgelegt, immer als `call.ended` ([Mailbox](#mailbox-seit-0212)).

**Vor der Annahme aufgelegte Anrufe** (0.10.1) melden sich als `call.ended` mit `endedReason: "abandoned"` — nicht als `call.failed`. Der Anrufer war zwischen `call.started` und dem Abheben wieder weg; das ist ein regulärer Ausgang und keine Störung. Erkennbar ist er zusätzlich am leeren Transkript und an `durationSec` im Sekundenbereich. Ein Empfänger, der daraus kein Gespräch anlegen will, filtert auf diesen Grund. Ganz ohne Ereignis bliebe das bereits gesendete `call.started` unbeantwortet, deshalb entfällt es nicht.

**Zustellung:**

- Asynchron; ein Anruf wartet nie auf den Empfänger.
- `seq` zählt je Anruf aufwärts, die **Reihenfolge ist nicht zugesichert** (mehrere parallele Zustellungen, Wiederholungen). Der Empfänger dedupliziert über (`call.id`, `event`, `seq`) und sollte `call.ended` vor `call.started` vertragen.
- Wiederholung bei Timeout, 5xx und 429 mit exponentiellem Backoff bis `WEBHOOK_MAX_RETRIES`; `X-VOH-Delivery` bleibt dabei konstant. Bei 4xx außer 429 wird **nicht** wiederholt — das ist ein Vertragsfehler und wird einmal als `error` protokolliert.
- Die Warteschlange liegt **im Speicher** und ist auf `WEBHOOK_QUEUE_LIMIT` begrenzt; darüber wird das älteste Ereignis verworfen und laut protokolliert. Ein Redeploy mitten in einem Backoff verliert offene Zustellungen (beim Shutdown werden sie bis zu 5 s ausgeliefert). Wer Lückenlosigkeit braucht, gleicht periodisch gegen `/api/requests` ab.

**Datenschutz:** Die Ereignisse enthalten Rufnummern und das vollständige Transkript. Der Empfänger ist damit Teil der Verarbeitung — Endpunkt und Aufbewahrung entsprechend wählen. Die Kopie in der Anlage befristet `REQUEST_TTL_DAYS` ([Aufbewahrung von Gesprächsinhalten](#aufbewahrung-von-gesprächsinhalten-0216)).

## SIP-Trunk (Appliance)

Für die Produktiv-Appliance wird der SIP-Trunk **vollständig über ENV-Variablen** gesteuert — kein manuelles Editieren der Asterisk-Config nötig. Gilt nur bei `EMBED_ASTERISK=true` (eingebetteter Asterisk). **Ein Trunk pro Appliance, aber freie Provider-Wahl** über `TRUNK_AUTH_MODE` (`register` | `ip`) — eine Übersicht der Anbieter (sipgate, easybell, Placetel, Telekom, Twilio …) samt der jeweils nötigen ENV-Optionen steht in **[docs/trunks.md](trunks.md)**.

**Funktionsweise (ENV → entrypoint → `#include`):**

1. Beim Container-Start liest [docker/entrypoint.sh](../docker/entrypoint.sh) die `TRUNK_*`-Variablen.
2. Bei `TRUNK_ENABLED=true` generiert der entrypoint daraus `/etc/asterisk/pjsip_trunk.conf` (Registration/Auth/Endpoint/AOR/Identify aus `TRUNK_SIP_ID`, `TRUNK_SIP_PASSWORD`, `TRUNK_SERVER`, `TRUNK_CODECS`). Bei `TRUNK_ENABLED!=true` wird eine **leere** Datei geschrieben (kein Trunk — Dev nutzt das lokale Softphone).
3. [pjsip.conf](../docker/asterisk/pjsip.conf) bindet diese Datei per `#include pjsip_trunk.conf` ein.
4. Der generierte Trunk-Endpoint nutzt `context = inbound` → eingehende Anrufe laufen in den Dialplan ([extensions.conf](../docker/asterisk/extensions.conf)) und damit in die Stasis-App / das DDI-Agent-Routing.

**Minimale `.env` für einen aktiven Trunk:**

```bash
EMBED_ASTERISK=true
TRUNK_ENABLED=true
TRUNK_SIP_ID=<SIP-ID des Providers>
TRUNK_SIP_PASSWORD=<SIP-Passwort>
TRUNK_SERVER=sipconnect.sipgate.de      # Default
TRUNK_CODECS=!all,g722,alaw,ulaw        # Default
```

> **Strategie (phasiert):** Aktuell **ein Trunk pro Appliance** über ENV — das deckt Single-Tenant- Deployments (MonaHilft, Kunden-Self-Host/RZ) ab. Eine **Verwaltung mehrerer Trunks über die Admin-UI** (Trunks in der DB → pjsip generieren + `pjsip reload`, verschlüsselte SIP-Credentials) und **Multi-Trunk** (Failover/Multi-Provider) sind als spätere Ausbaustufen vorgesehen; das Datenmodell ist bereits N-Trunk-fähig gedacht. Siehe [backlog.md](backlog.md#admin-ui-erweiterungen-zukunft).

Manuelle PJSIP-Trunk-Vorlagen (Fallback/Referenz, z. B. für externe PBX) stehen in [docs/asterisk-sipgate.md](asterisk-sipgate.md).

## NAT hinter Docker

Läuft der eingebettete Asterisk hinter NAT — also praktisch **immer**, wenn der Container über Docker-Bridge/Swarm-Overlay auf einem Host mit öffentlicher IP betrieben wird (z. B. EasyPanel) —, muss Asterisk seine **öffentliche IP** in SDP und Contact-Header annoncieren. Sonst trägt es seine container-interne IP ein, der Provider schickt RTP dorthin, und das Ergebnis ist **einseitiges/ stummes Audio**, obwohl Signalisierung und Registrierung funktionieren.

1. **`PUBLIC_IP`** in der `.env` setzen (öffentliche IP/Hostname der Appliance). Ist sie leer und ein Trunk aktiv, versucht der entrypoint eine Auto-Erkennung (best-effort via `curl`) — explizit setzen ist robuster. `LOCAL_NETS` hält interne Subnetze vom Rewrite aus (Default deckt Docker ab).
2. Der entrypoint injiziert daraus `external_media_address`/`external_signaling_address` + `local_net` in den `transport-udp` und setzt am Trunk-Endpoint `rtp_symmetric`/`force_rport`/`rewrite_contact`.
3. Bei externer PBX (`EMBED_ASTERISK=false`) ist das irrelevant.

**Port-Veröffentlichung bei Orchestratoren (Swarm/EasyPanel):** `5060/udp` **und** die gesamte RTP-Range müssen im **Host-Modus** publiziert werden (nicht über das Swarm-Ingress-Mesh — das macht Source-NAT und bricht RTP). EasyPanel bildet weder Port-Ranges noch den Host-Modus in der UI ab; auf solchen Systemen die Ports per `docker service update --publish-add … ,mode=host` setzen (ein Helper-Skript pro Range genügt) und **nach jedem Redeploy erneut anwenden**, da der Orchestrator manuelle Service-Änderungen beim Deploy überschreibt.

**Doppel-INVITE mancher Trunks:** sipgate (und andere) stellen einen eingehenden Anruf teils als **zwei parallele INVITEs** (zwei SIP-Dialoge, Call-IDs nur minimal verschieden) zu — ohne Gegenmaßnahme entstünden zwei Sessions/Requests/Summaries. `CALL_DEDUP_WINDOW_MS` (Default 4000) verwirft den zweiten Anruf gleicher Anrufer→Ziel-Kombination innerhalb des Fensters.

## Ausgehende Anrufe beauftragen (API)

Seit 0.20.0 ruft ein Agent auf Auftrag selbst an. Eingeschaltet wird das mit `OUTBOUND_ENABLED=true` und mindestens einer freigegebenen Vorwahl in `OUTBOUND_ALLOWED_PREFIXES`. Gewählt wird über den Trunk (`TRUNK_OUTBOUND_ENDPOINT`), wie beim externen Transfer.

```http
POST /api/calls
x-api-key: <ADMIN_API_KEY>
Content-Type: application/json

{ "agentId": "<Agent-ObjectId>",
  "to": "+4915112345678",
  "idempotencyKey": "termin-4711",
  "overlay": { "greeting": "Guten Tag, hier ist die Praxis Muster wegen Ihres Termins." },
  "firstSpeaker": "callee" }
```

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `agentId` | ja | Agent im Modus `agent`, eingeschaltet. |
| `to` | ja | Ziel in E.164 mit `+`. |
| `callerId` | — | Absender. Nur eine eigene externe Nummer des Agenten oder `OUTBOUND_CALLER_ID`; ohne Angabe die erste davon. Gibt es keine, wird abgelehnt. |
| `overlay` | — | Dieselben Felder wie beim [Overlay pro Anruf](#konfigurations-overlay-pro-anruf-agentresolve), einschließlich `transferTargets` und seit 0.21.4 `customTools: []` und `mcpServers: []` (nur leer: schaltet die eigenen Werkzeuge und MCP-Server des Agenten für diesen Anruf ab; mit Inhalt `unknown`). Anders als dort lehnt hier jeder ungültige Wert den Auftrag ab. |
| `agentRef` | — | Kennung des Auftraggebers, steht in jedem Ereignis. |
| `idempotencyKey` | — | Gleicher Schlüssel, gleicher Anruf (siehe unten). |
| `ringTimeoutSec` | — | Klingeldauer, 5 bis `OUTBOUND_RING_TIMEOUT` (Standard: dieser Wert). |
| `notAfter` | — | ISO-Zeitpunkt, bis zu dem gewählt werden darf. Standard jetzt + 15 Minuten, höchstens 24 Stunden voraus. |
| `firstSpeaker` | — | `agent` (Standard) oder `callee`: Der Agent hört erst zu und begrüßt nach dem ersten Satz der Gegenseite, bei Stille nach `firstSpeakerWaitMs`. Nur mit der nativen Kaskade (`native`, `duplex`). |
| `firstSpeakerWaitMs` | — | *(seit 0.21.7)* So lange wartet der Agent bei Stille auf das erste Wort, in Millisekunden: 1000 bis 5000, Standard 3000. Nur mit `firstSpeaker: "callee"` oder `voicemail`, sonst `conflict`. Siehe [Wartezeit auf das erste Wort](#wartezeit-auf-das-erste-wort-seit-0217). |
| `recording` | — | Aufnahme, Standard `false`. Nur, wenn der Agent Aufnahmen erlaubt — die Vorgabe am Agenten gilt für ausgehende Anrufe ausdrücklich nicht. |
| `voicemail` | — | *(seit 0.21.2)* `{ "message": "…" }` oder `{ "message": null }`: Was bei einer Mailbox geschieht, siehe [Mailbox](#mailbox-seit-0212). Der Schlüssel `message` ist Pflicht, die Nachricht höchstens 1000 Zeichen. Setzt `firstSpeaker` auf `callee`; ein ausdrückliches `firstSpeaker: "agent"` dazu wird abgelehnt (`conflict`). Nur mit der nativen Kaskade (`native`, `duplex`). |

**Antworten:**

- `202 { id, status: "queued" }` — angelegt. `id` ist zugleich die Request-ID (`/api/requests/<id>`, `call.id` in den Ereignissen).
- `200 { id, status }` — derselbe `idempotencyKey` mit demselben Agenten und Ziel: der bestehende Auftrag, kein zweiter Anruf. Mit anderem Agenten oder Ziel `409 idempotency_conflict`.
- `400 { error: "invalid_order", message, fields: [{ field, reason }] }` — abgelehnt, mit **allen** Fehlern auf einmal. **Unbekannte Felder werden abgelehnt**, oben (`priority`) wie im Overlay (`overlay.greating`): Ein Tippfehler soll nicht mit dem gespeicherten Text anrufen. Werte werden nicht umgewandelt (`"20"` ist keine Zahl). Gründe sind Kennungen wie `unknown`, `required`, `type`, `enum`, `range`, `length`, `format`, `prefix_not_allowed`, `blocked_range`, `own_number`, `not_allowed`, `unavailable`, `not_found`, `disabled`, `passthrough`, `unsupported`, `disabled_for_agent`, `conflict`, `past` und `too_far`, im Overlay dieselben wie bei der Feldprüfung des Overlay-Hooks — nie der Wert selbst.
- `403 outbound_disabled` — `OUTBOUND_ENABLED` ist aus.

**Status und Abbruch:** `GET /api/calls/:id` liefert Status, Zeitpunkte (`createdAt`, `startedAt`, `ringingAt`, `answeredAt`, `endedAt`), `durationSec`, `ringSec` und `endedReason`. `POST /api/calls/:id/cancel` bricht ab: Wartend wird nicht gewählt, klingelnd endet das Klingeln, im Gespräch legt die Engine auf (`endedReason: "cancelled"`). Ein beendeter Auftrag liefert `409 already_ended`, eine unbekannte ID `404 not_found`. Der Abbruch braucht keinen Body. Seit 0.20.1 ist auch ein leerer Body mit `Content-Type: application/json` erlaubt, das gilt für die ganze API.

**Nachfragen ohne Nebenwirkung** *(seit 0.21.1)*:

- `GET /api/calls?idempotencyKey=<Schlüssel>` liefert den Auftrag wie `GET /api/calls/:id` oder `404 not_found`. Ging die Antwort auf `POST /api/calls` verloren, ist das der sichere Weg nachzufragen: Ein zweiter `POST` mit anderem Inhalt könnte selbst einen Anruf auslösen, diese Abfrage legt nie etwas an. Gesucht wird der Schlüssel genau so, wie er beim Anlegen kam. Ohne Schlüssel `400 invalid_query`.
- `GET /api/calls/limits` nennt die Grenzen, gegen die ein Auftrag geprüft wird, damit ein Auftraggeber sie schon beim Anlegen kennt und nicht erst aus einer Ablehnung zur Uhrzeit des Anrufs:

```json
{ "enabled": true,
  "allowedPrefixes": ["+49"],
  "maxConcurrent": 2,
  "minRingTimeoutSec": 5, "maxRingTimeoutSec": 30,
  "minFirstSpeakerWaitMs": 1000, "maxFirstSpeakerWaitMs": 5000, "defaultFirstSpeakerWaitMs": 3000,
  "defaultNotAfterSec": 900, "maxNotAfterSec": 86400 }
```

`enabled` ist `OUTBOUND_ENABLED`, `maxConcurrent` ist `OUTBOUND_MAX_CONCURRENT`, die Spanne für `ringTimeoutSec` endet bei `OUTBOUND_RING_TIMEOUT` (ohne Angabe gilt das Maximum). Spanne und Vorgabe für `firstSpeakerWaitMs` (seit 0.21.7) sind fest. Die Frist für `notAfter` zählt ab dem Anlegen. Beide Abfragen funktionieren auch bei ausgeschalteten ausgehenden Anrufen.

**Ablauf:** `queued` → `preparing` → `in_progress` → `completed` oder `failed`.

1. Die Engine schaut im Takt (`OUTBOUND_POLL_MS`) nach Aufträgen und nimmt höchstens `OUTBOUND_MAX_CONCURRENT` gleichzeitig. Verfallene Aufträge enden mit `expired`, abgebrochene mit `cancelled` — ohne zu wählen.
2. **Vorbereitung vor dem Klingeln:** Der Auftrag wird noch einmal geprüft (der Agent kann inzwischen geändert sein), dann entstehen Begrüßung und Werkzeuge. Nach dem Abheben wäre jede Wartezeit Stille. Scheitert etwas, wird nicht gewählt (`preparation_failed`). Ein nicht erreichbarer MCP-Server zählt dazu. Einzige Ausnahme: Misslingt nur die erzeugte Begrüßung (`greetingPrompt`) und das Overlay setzt `greeting`, gilt dieser Text. Der gespeicherte Text des Agenten ist dafür kein Ersatz, er kann für eingehende Anrufe geschrieben sein.
3. **Wählen:** `in_progress` und `startedAt` stehen in der Datenbank, bevor es klingelt — ein Absturz danach endet als `engine_restart`, nie als zweites Klingeln. Nicht angenommen endet mit `no_answer`, `busy`, `rejected` oder `unreachable` (aus dem Q.850-Code des Trunks).
4. **Gespräch:** wie eingehend, mit drei Unterschieden: kein Rufton und kein Abheben durch die Engine, die Gesprächsdauer zählt ab der Annahme, und legt die Gegenseite auf, ist der Grund `callee`.

**Das Gespräch kennt seine Richtung (seit 0.20.1):**

- **Lagehinweis im Prompt:** Für ausgehende Gespräche hängt die Engine einen festen Absatz an den Prompt des Agenten. Er beginnt mit der Lage: „Lage: Dies ist ein ausgehender Anruf. Du hast angerufen, die Person hat abgehoben. Nicht sie hat dich angerufen: Wer anruft und worum es geht, erfährt sie von dir.“ Ohne diesen Satz antwortete ein für eingehende Anrufe geschriebener Agent auf die Meldung der Gegenseite mit „Wie kann ich Ihnen helfen?“. Der Hinweis gilt für alle Provider ([outbound/promptHint.ts](../src/outbound/promptHint.ts)).
- **Eigene Vorstellung und Grenzen (seit 0.20.2):** Der Absatz nennt außerdem die Begrüßung, die tatsächlich gesprochen wird, als Vorstellung des Agenten, also nach Overlay, Übersetzung oder Erzeugung. Er erklärt dem Modell die Auslassung „…“, mit der die Engine einen unterbrochenen Beitrag kürzt: Weiß die Person deshalb noch nicht, wer anruft, stellt sich der Agent zuerst vor. Dazu kommen zwei Grenzen. Der Agent übernimmt nie Namen, Rolle oder Auftraggeber der Gegenseite, und er nennt als Anlass nur, was in seinen Anweisungen steht. Der Grund: Im Test nahm ein KI-Assistent ab und würgte die Begrüßung zweimal ab. Danach stellte sich das Modell mit dessen Namen vor und behauptete, in dessen Auftrag anzurufen. **Der Anlass eines Anrufs gehört deshalb in Prompt, Begrüßung oder Overlay.** Fehlt er, erfindet der Agent keinen.
- **Die Begrüßung muss ankommen:** Fällt die Gegenseite der Begrüßung ins Wort, bevor 60 % davon erklungen sind, spricht der Agent sie nach ihrem Satz einmal ganz, statt frei zu antworten. Das deckt auch den Fall ab, dass die Frist bei `firstSpeaker: "callee"` genau mit dem ersten Wort der Gegenseite abläuft. Was die Gegenseite sagte, steht in Verlauf und Transkript. Höchstens einmal je Anruf, nur mit der nativen Kaskade (`native`, `duplex`). Der gebündelte Provider führt seine Begrüßung selbst.
- **Anrufbeantworter und Mailboxen** erkennt die Engine nur bei Aufträgen mit `voicemail` (seit 0.21.2, siehe unten). Ohne das Feld spricht der Agent mit ihnen wie mit einer Person, auch mit einem KI-Assistenten, der stellvertretend abhebt.
- **Kollisionsbremse (seit 0.20.3, beide Richtungen, native Kaskade):** Fallen sich Agent und Gegenseite zweimal in Folge gleich zu Beginn eines Beitrags ins Wort, wartet der Agent nach dem nächsten Satzende der Gegenseite eine Zufallspause von 300 bis 800 ms und spekuliert nicht. Spricht die Gegenseite in diese Pause, lässt er ihr den Vortritt. Typisch ist das bei einem KI-Assistenten am anderen Ende, der wie der Agent sofort verstummt, sobald jemand spricht. Ein Beitrag, der ankommt, löst die Bremse wieder. Details: [architecture.md](architecture.md).

### Wartezeit auf das erste Wort *(seit 0.21.7)*

Mit `firstSpeaker: "callee"` oder `voicemail` hört der Agent nach dem Abheben zuerst zu. Sagt die Gegenseite nichts, begrüßt er nach `firstSpeakerWaitMs`, ohne Angabe nach 3 Sekunden. Die Frist zählt, sobald die Spracherkennung verbunden ist. Mit Verbindungsaufbau und Sprachausgabe kommt der erste Ton etwa 0,4 s später, zu sehen an `metrics.timeToFirstAudioMs`.

**Eine kürzere Frist als 3 Sekunden gilt bei Stille.** War in der letzten Sekunde vor dem Ablauf etwas zu hören, wartet der Agent weiter auf die Spracherkennung, insgesamt höchstens 3 Sekunden, also so lange wie ohne die Angabe. Denn sie meldet Gesprochenes mit Verzögerung: 0,3 bis 0,7 s nach dem Beginn eines Satzes, bei einem einzelnen „Müller?“ 1,0 bis 1,2 s. Ohne diese Rücksicht spräche der Agent bei 2 Sekunden in jedes „Müller?“ hinein, das später als eine Sekunde nach dem Abheben kommt. Ist die Leitung durchgehend laut, bringt eine kürzere Frist deshalb nichts.

**Mailbox-Erkennung bei 2 Sekunden.** Gemessen am 28.12.2026: 14 Ansagen und drei menschliche Meldungen, vertont, je dreimal durch die echte Spracherkennung geschickt (Flux, auf Deutsch eingestellt) und dann mit jedem Beginn zwischen 0,1 und 4 s nach dem Abheben durchgespielt. Die Begrüßung dauert dabei knapp 6 s.

| | Frist 3000 (Standard) | Frist 2000 |
|---|---|---|
| Deutsche Ansage ohne lange Pause: Der Agent spricht nicht hinein, wenn sie beginnt bis | 2,5 s | 2,2 s |
| Dieselbe Ansage beginnt später | Sie fällt in die Begrüßung und wird dort erkannt. Auf dem Band ist nur die Nachricht. | ebenso |
| Ansage mit Pausen, deren erste Sätze nichts verraten („Hallo, hier ist Jonas. … Ich bin gerade nicht erreichbar. …“): erkannt, wenn sie beginnt bis | 2,7 s | 2,1 s |
| Meldung eines Menschen: keine Überschneidung mit der Begrüßung, wenn sie beginnt bis | 2,0 s („Müller?“) bis 2,6 s | 2,0 s („Müller?“) bis 2,2 s |

Zwei Grenzen gelten bei jeder Frist. Eine Ansage, die erst nach dem Ende der Begrüßung beginnt, hält der Agent für die Antwort eines Menschen; eine sehr kurze Begrüßung lässt ihr also weniger Zeit. Und englische Ansagen meldet eine auf Deutsch eingestellte Spracherkennung erst nach 3 bis 4 s: Die Begrüßung fällt dann immer hinein, erkannt werden sie trotzdem. Wann Ansagen auf echten Leitungen beginnen, ist nicht gemessen. Zum Vergleichen an echten Anrufen eignen sich `metrics.timeToFirstAudioMs` und `metrics.bargeIns`.

### Mailbox *(seit 0.21.2)*

Ohne `voicemail` im Auftrag ändert sich nichts. Mit dem Feld hört der Agent nach dem Abheben zuerst zu und entscheidet an dem, was die Gegenseite sagt, ob eine Mailbox abgehoben hat:

- **Mailbox:** Er wartet das Ende der Ansage ab, spricht statt der Begrüßung die Nachricht und legt auf, sobald sie ausgespielt ist. Mit `message: null` legt er ohne ein Wort auf. Das Gespräch endet als `call.ended` mit `endedReason: "voicemail"`. Den Grund behält es auch dann, wenn die Mailbox auflegt, bevor die Nachricht lief. Im Transkript stehen die Ansage und die Nachricht.
- **Mensch:** Alles wie mit `firstSpeaker: "callee"`. Nach der Meldung wartet der Agent höchstens 0,8 s, ob die Gegenseite weiterspricht, und begrüßt dann. Schweigt die Gegenseite nach dem Abheben, begrüßt er nach 3 Sekunden oder nach der [Wartezeit des Auftrags](#wartezeit-auf-das-erste-wort-seit-0217).
- **Ansage mit langer Pause:** Hält der Agent den ersten Satz einer Ansage für eine Meldung und begrüßt, läuft die Ansage danach über die Begrüßung weiter. Dann zählt das Gesagte zusammen: Klingt es nach einer Mailbox, wiederholt der Agent die Begrüßung nicht, sondern wartet den Ton ab und spricht die Nachricht. Verrät der Satz noch nichts („Ich bin gerade nicht erreichbar.“), wiederholt er sie und prüft auch den nächsten Satz, der in sie hineinfällt (seit 0.21.7). Was er in die Ansage sprach, landet nicht auf dem Band, aufgenommen wird erst nach dem Ton. Geprüft wird nur ein Satz, der in die laufende Begrüßung fällt. Wer erst danach spricht, antwortet auf sie.

**Erkannt** wird nur an eindeutigen Wendungen: das Wort Mailbox, Mobilbox, Sprachbox, Anrufbeantworter, Combox oder Voicemail; „nach dem (Signal-)Ton“ oder „Piep“; die Aufforderung, eine Nachricht zu hinterlassen; „sprechen Sie jetzt“; die Ansage des Netzes „Der Teilnehmer ist nicht erreichbar“. Dazu die englischen Gegenstücke. **Im Zweifel ist es ein Mensch:** „nicht erreichbar“ allein zählt nicht, so meldet sich auch ein KI-Assistent, der danach ein Gespräch führt. Ebenso wenig zählt die Frage „Möchten Sie eine Nachricht hinterlassen?“, sie ist ein Angebot an den Anrufer und keine Ansage. Eine nicht erkannte Mailbox bekommt die Begrüßung aufs Band, wie ohne das Feld.

**Ende der Ansage:** Die Nachricht beginnt nach einer Pause von 1,2 s, wenn die Ansage mit der Aufforderung endete („… nach dem Signalton“), sonst nach 3 s, denn die Ansage kann nach einer Pause weitergehen. Als Ton der Gegenseite zählt auch der Piepton der Mailbox, den die Spracherkennung nicht meldet: Die Pause zählt ab seinem Ende. Spätestens 20 s nach der Erkennung beginnt die Nachricht trotzdem. Während der Nachricht unterbricht nichts sie, auch kein Geräusch auf der Leitung. Gesprochen wird sie wörtlich, ohne Übersetzung und ohne Modell. Wie das Overlay steht sie nur bis zum Ende des Gesprächs in der Datenbank und nicht in `GET /api/calls/:id`.

**Zielnummern** müssen vier Schranken passieren, in dieser Reihenfolge:

1. **Format:** E.164 mit `+` und 8 bis 15 Ziffern. Kurz- und Notrufnummern fallen damit heraus.
2. **Freigabe:** Die Nummer beginnt mit einer Vorwahl aus `OUTBOUND_ALLOWED_PREFIXES`.
3. **Feste Sperren:** Deutschland nur Nummern, die mit 2 bis 9 weitergehen (ohne 700 und 900), dazu Mobilfunk mit 15, 16 und 17 — Call-by-Call, Auskunft, Mehrwert und Dienste in 10 bis 13, 18 und 19 fallen heraus. Österreich ohne 900, 901, 930, 931 und 939, die Schweiz ohne 900, 901 und 906. Für andere Länder gibt es keine eingebaute Sperre.
4. **Eigene Nummern:** keine Nummer eines Agenten und nicht `OUTBOUND_CALLER_ID` — sonst telefonieren zwei Agenten miteinander.

**Neustart der Engine:** Gespräche, die schon gewählt waren, enden mit `engine_restart` und einem `call.failed`. Aufträge in Vorbereitung gehen zurück in die Warteschlange; ihre Frist (`notAfter`) gilt weiter.

**Scheitert das Schreiben des Endes** *(seit 0.20.5)*, etwa weil die Datenbank kurz weg ist, wird der Platz trotzdem sofort frei. Das Ende holt die Engine im Hintergrund nach, mit der echten Endezeit: nach 1 s, 5 s, 15 s, 1 min, 5 min und 15 min. Bis dahin steht das Gespräch noch auf `in_progress`, das Ende-Ereignis kommt mit dem Nachholen. Gelingt es auch nach gut 20 Minuten nicht, schließt der nächste Neustart das Gespräch als `engine_restart`. Das gilt für eingehende Gespräche genauso. Scheitert nur der Vermerk der Annahme, läuft das Gespräch trotzdem.

**Werkzeuge** bekommen `direction: "outbound"` und die Gegenseite in `remoteNumber` (siehe [docs/tools.md](tools.md)). `callerNumber` bleibt „wer anruft“, ausgehend also die eigene Nummer. Das Anrufer-Gedächtnis (Sprache) hängt an der Gegenseite, in beiden Richtungen.

**Kennzahlen und Verwaltung:** Ausgehende Anrufe zählen in `/api/stats/overview` eigens (`outbound`), die übrigen Kennzahlen nur eingehende. Die Anrufliste zeigt nur Aufträge, die gewählt wurden; Filter `direction=inbound|outbound`, die Suche findet auch die Gegenseite.

## Ausgehende Anrufe / externer Transfer

`transfer_call` leitet je nach Ziel unterschiedlich weiter ([transfer.ts](../src/ari/transfer.ts)):

- **Internes Ziel** (kurze Durchwahl, z. B. `101`) → `PJSIP/<ziel>` wie bisher (registriertes Softphone).
- **Externes Ziel** (PSTN/Mobil, ≥ 7 Ziffern bzw. `+`) → `PJSIP/<e164>@TRUNK_OUTBOUND_ENDPOINT`, also **raus über den Trunk**. Die Schreibweise `+49 (0)221 …` wird seit 0.19.7 richtig gewählt, vorher blieb die eingeklammerte Null stehen. Die angezeigte **Absender-Rufnummer** wird über den SIP-Header `P-Preferred-Identity: <sip:49…@TRUNK_SERVER>` gesetzt (sipgate-Format `49…`, kein `+`/keine `0`).

**Welche Absendernummer?** Zwei Stufen:

1. **Installation** — `TRUNK_CLIP_NO_SCREENING`: Erlaubt der Trunk überhaupt eine **fremde** Nummer? (Bei sipgate im Trunk freischalten.) `false` ⇒ es geht **immer** die eigene Nummer.
2. **Agent** — Feld `useTransferCallerId` (Admin-UI-Toggle „Anrufer-Nr. bei externem Transfer"):
   - **an** *und* `TRUNK_CLIP_NO_SCREENING=true` ⇒ **Original-Anrufernummer** (transparente Weiterleitung).
   - **aus** (Default) oder Trunk verbietet es ⇒ **eigene Agent-Nummer** (`targetNumbers[0]`), ersatzweise `OUTBOUND_CALLER_ID`.

> Hinweis: Wir leiten **per ARI** weiter (kein SIP-REFER) — der Outbound-Kanal wird direkt mit Endpoint
> + Header originiert. Die CLI muss eine dir gehörende Trunk-Rufnummer sein (außer bei CLIP no screening).

## Volumes / Persistenz

Persistiert werden muss **genau ein** Verzeichnis:

- **`/data/db`** — MongoDB-Datenverzeichnis. Enthält **alles Dauerhafte**: die `requests` (Metadaten, Transkripte, Summaries, functionCalls) **und** die Aufnahmen als **GridFS-Blobs**. Nur dieses Volume braucht Persistenz/Backup — ein DB-Backup deckt Anrufe inkl. Audio vollständig ab.

Nicht persistieren:

- **Aufnahme-Staging** (`/var/spool/asterisk/recording`): Asterisk schreibt die WAV nur kurz dorthin; nach dem Anruf wird sie nach GridFS hochgeladen und die Temp-Datei **gelöscht**. Rein flüchtig — kein Volume, kein Backup (das Verzeichnis legt das Image an, es muss nur existieren).
- **`/data/recordings`** (`RECORDING_PATH`): aktuell **ungenutzt** (Altlast — der Code nutzt den Spool-Pfad oben). Als Volume entbehrlich.

## Sicherheit / Härtung

Leitlinien für den Produktivbetrieb der Appliance:

- **Netzwerk / Ports (extern minimal):** Nach außen werden **nur** `5060/udp` (SIP) und die **RTP-Portrange** (Default 10000–10100/udp) benötigt. **Intern bleiben:** ARI (`8088`) und der Media-/AudioSocket-Port (`8090`) — diese sind in der Standard-Containerkonfiguration **nicht** nach außen gemappt. Auch das Mongo-Mapping in [run.sh](../run.sh) (`127.0.0.1:27100:27017`) ist nur an `localhost` gebunden = **Dev-Komfort**; für eine Prod-Appliance dieses Port-Mapping **entfernen**.
- **SIP-Zutritt (kein anonymer Zugang):** Eingehende Anrufe werden **nur** vom konfigurierten Trunk (IP-gebunden über `identify`) bzw. von angemeldeten Endpoints angenommen. Unidentifizierte INVITEs (SIP-Scanner wie *sipvicious*, die `5060/udp` im Minutentakt abklopfen) weist PJSIP mit `401` ab — es gibt **keinen** `anonymous`-Endpoint. **Lokale Dev-Softphones (`softphone`/`101`) sind per Default AUS** und werden nur bei `DEV_SOFTPHONE_ENABLED=true` erzeugt — auf einer öffentlich erreichbaren Appliance **niemals** aktivieren, da ihre (schwachen) Logins sonst brute-force-bar wären und Anrufe in die Stasis-App einschleusen könnten.
- **Unbekannte Rufnummern werden nicht beantwortet:** Eine DDI ohne zugeordneten Agent löst per Default (`UNKNOWN_NUMBER_BEHAVIOR=reject`) **keine** KI-Session aus — der Anruf wird vor dem Answer abgelehnt (keine Deepgram-/LLM-Kosten, kein Logeintrag). Der frühere „Default-Agent als Catch-all" ist nur noch über `=agent` (Dev) aktiv. Siehe [Unbekannte Rufnummer](#unbekannte-rufnummer-kein-agent).
- **ARI-Passwort:** `ARI_PASSWORD` setzen — der entrypoint **warnt** bei leerem oder Default-Wert (`changeme`). ARI niemals nach außen exponieren.
- **Admin-UI/-API:** läuft nur bei gesetztem `ADMIN_PASSWORD` (leer → Admin-Server startet nicht). In Produktion zusätzlich ein eigenes `ADMIN_SESSION_SECRET` setzen. **Achtung:** Manche ENV-Editoren (u. a. EasyPanel) schneiden ein `#` im Wert als Kommentar ab — Passwörter/Secrets ohne `#` wählen oder korrekt quoten, sonst schlägt der Login mit gekürztem Passwort fehl.
- **Externer API-Zugriff (Drittsysteme):** Über `ADMIN_API_KEY` (ENV) lässt sich die JSON-Management-API per Header `x-api-key: <ADMIN_API_KEY>` ohne UI-Session nutzen (z. B. für Mona11/Kunden-Systeme). Leerer Key = **nur** UI-Session, kein Header-Zugriff. Den Key wie ein Secret behandeln (nur über TLS/internes Netz übertragen).
- **DSGVO / Aufnahmen:** Gesprächsaufzeichnung erfordert i. d. R. eine Ansage/Einwilligung — siehe [Aufnahme & Transkription](#aufnahme--transkription-gridfs).

## LLM-Umschalter (Requesty ↔ Deepgram-managed)

Im Agent (`think.source`) bzw. global (`LLM_PROVIDER`):

- `requesty` → `think.provider.type: "open_ai"` + `think.endpoint` (Requesty-Router). Standard. Modell-IDs im Requesty-Format, z. B. `openai/gpt-4o-mini`, `vertex/gemini-3.1-flash-lite@eu`.
- `deepgram` → von Deepgram integriert gehostetes Modell (z.B. `claude-…`/`gpt-…`/`gemini-…`) ohne Endpoint.

> **Hinweis:** GPT-5-/o1-/o3-Modelle akzeptieren nur die Default-`temperature`; der Settings-Builder lässt `temperature` für diese Modelle daher weg (sonst „Failed to think"). Deepgrams managed-Google kann projektseitig gesperrt sein — dann Gemini über **Requesty** nutzen (eigene Google-Anbindung).

Die **Post-Call-Summary** nutzt immer die Requesty-Request-API ([summarize.ts](../src/llm/summarize.ts)) mit **eigenem Modell** (`SUMMARY_MODEL`) und eigenem Prompt (`SUMMARY_PROMPT`), beides pro Agent überschreibbar.

### Modellkette: Ausweichstufen bei Anbieterausfall

`LLM_MODEL`, `SUMMARY_MODEL`, `LOCALIZE_MODEL` und `agent.think.model` dürfen seit 0.18.0 **kommagetrennt mehrere Modelle** tragen. Die Reihenfolge ist die Prioritätsreihenfolge: erste Stufe primär, danach die Ausweichstufen. Fällt eine Stufe aus (HTTP-Fehler, Zeitüberschreitung, Netzabbruch), übernimmt die nächste und das Gespräch läuft weiter. Eine Angabe ohne Komma verhält sich exakt wie vorher.

```
LLM_MODEL=sference/deepseek-v4.1-flash,sference/deepseek-v4-flash-0731,bedrock/claude-haiku-4-5@eu-central-1
```

Sinnvoll sind **verschiedene Anbieter** — zwei Stufen beim selben nützen bei dessen Ausfall nichts. Dubletten und Leereinträge werden verworfen.

**Vier Dinge, die man vorher wissen sollte:**

- **Ohne Zeitbudget deckt die Kette nur die Hälfte ab.** Ein Anbieter, der die Verbindung annimmt und dann hängt, wirft nie einen Fehler — und ohne Fehler weicht niemand aus. Dafür gibt es `LLM_FIRST_TOKEN_TIMEOUT_MS` (Default 2000). Der Wächter greift nur bis zum ersten Token; ein danach langsam weiterlaufender Stream wird nicht abgeschnitten.
- **Nach gesprochenem Text wird nicht mehr gewechselt.** Hat die Sprachausgabe schon einen Halbsatz bekommen, würde eine zweite Stufe den Anrufer mitten im Satz überschreiben. Der Turn scheitert dann wie bisher und die Engine geht zurück ins Zuhören.
- **Der Deepgram-Pfad kann keine Kette.** Dort ruft Deepgram den Endpunkt selbst und nimmt genau ein Modell entgegen; es gilt nur die erste Stufe, und die Engine warnt beim Verbindungsaufbau. Wer auch diesen Pfad absichern will, hinterlegt eine Requesty-Routing-Policy und trägt sie als `policy/<name>` ein — die wirkt router-seitig.
- **Alle Stufen laufen über denselben Router.** Fällt Requesty selbst aus, hilft die Kette nicht; dagegen bräuchte es einen zweiten Router.

**Sichtbarkeit.** Ein Ausweichen bleibt nicht im Log verborgen: `metrics.llmModel` trägt das Modell, das *tatsächlich* geantwortet hat, `metrics.llmFallbacks` zählt die Runden, die eine Ausweichstufe beantwortet hat, und `metrics.llmErrors` alle gescheiterten Versuche — auch dann, wenn **alle** Stufen scheitern und es gar keinen erfolgreichen Aufruf gab. Steht in einem Anruf `llmFallbacks` auf einer Zahl, hatte das Primärmodell in diesem Gespräch ein Problem. Zusätzlich schreibt die Engine je Wechsel eine Warnung mit Stufe, Modell und Grund.

#### Nachdenken je Stufe *(seit 0.21.8)*

Neuere Modelle denken von sich aus nach, bevor sie antworten. Am Telefon ist das Stille, und für `LLM_FIRST_TOKEN_TIMEOUT_MS` zählt es nicht als erstes Token: Der Wächter läuft weiter, und die nächste Stufe springt ein, obwohl das Modell gesund ist. Hinter jedem Modellnamen darf deshalb stehen, wie viel es nachdenken soll:

```
LLM_MODEL=azure/gpt-6.1-terra@germanywestcentral?reasoning=none,bedrock/claude-haiku-4-5@eu-central-1
```

Erlaubt sind `none`, `low`, `medium` und `high`. Der Wert geht unverändert als `reasoning_effort` an den Router, und nur bei dieser Stufe. Ohne Angabe wird nichts geschickt, dann entscheidet das Modell selbst. Die Schreibweise gilt überall, wo eine Kette stehen darf: in `LLM_MODEL`, `SUMMARY_MODEL`, `LOCALIZE_MODEL`, `agent.think.model` (auch im Overlay) und `agent.summary.model`. Überall sonst zählt der reine Name: bei Dubletten, bei der Temperatur, beim Prompt-Cache und in `metrics.llmModel`.

- **Bei Claude nie `none`.** Der Router macht daraus ein Denkbudget von 1024 Token ([Doku des Routers](https://docs.requesty.ai/features/reasoning)). Was andere Modelle schnell macht, schaltet bei Claude das Nachdenken also erst ein. Gemessen am 28.12.2026 mit Haiku 4.5: ohne Angabe keine Denk-Token, mit `none` im Schnitt 192 je Antwort. Eine Stufe mit Haiku 4.5 bleibt deshalb ohne Angabe.
- **Wer eine Stufe nachdenken lässt, prüft `LLM_FIRST_TOKEN_TIMEOUT_MS`.** Dauert das Nachdenken länger als das Zeitbudget, antwortet jedes Mal die nächste Stufe. Zu sehen ist es an `metrics.llmFallbacks`, das Nachdenken selbst an `metrics.llmReasoningTokens`.
- **Ein Tippfehler kostet kein Gespräch.** Versteht die Engine einen Anhang nicht, steht eine Warnung im Log, bei den ENV-Variablen schon beim Start, und die Stufe läuft ohne ihn.
- **`LOCALIZE_MODEL`:** Bei einer Stufe mit Angabe entfällt die feste Grenze von 1000 Ausgabe-Token. Denk-Token zählten darin mit, und Claude-Modelle lehnten die Anfrage ganz ab.
- **Der Deepgram-Pfad** baut die Anfrage selbst. Dort bleibt die Angabe ohne Wirkung, und die Engine warnt beim Verbindungsaufbau. `think.reasoning_mode` gilt weiterhin nur für von Deepgram gehostete Modelle.

Ob ein Modell ohne Nachdenken noch richtig antwortet, gehört am eigenen Prompt geprüft. Mit einem kurzen Prompt denkt kaum eines nach, der Unterschied zeigt sich erst mit dem echten.

### LLM-Verbrauch je Anruf

Auf dem `native`- und dem `duplex`-Pfad meldet die Engine je Anruf **Mengen, keine Beträge** (`metrics` am Request und im Ereignis `call.ended`) — den Preis rechnet der Betreiber mit seinen eigenen Konditionen. Beim gebündelten Deepgram-Voice-Agent bleiben die Felder leer: Dort denkt der Anbieter selbst und meldet keine Token. Erfasst sind die Gesprächsrunden der Session; Begrüßungs-Prompt, Laufzeit-Übersetzung und Summary laufen über eigene Aufrufe und stecken nicht darin.

| Feld | Inhalt |
|---|---|
| `llmModel` | Das Modell, das tatsächlich geantwortet hat — bei einer Kette die tragende Stufe. |
| `llmPromptTokens` | Eingabe aller fertigen Aufrufe, Turns und Tool-Runden. |
| `llmCachedPromptTokens` | Davon Cache-Treffer (bei Claude rund 10 % des Eingabepreises). |
| `llmCacheWriteTokens` *(0.18.2)* | Davon neu in den Cache geschrieben (bei Claude rund 125 %). Fällt mit `LLM_PROMPT_CACHE` und einem Präfix über der Mindestlänge in der Regel einmal je Anruf an, im ersten Turn. |
| `llmCompletionTokens` | Ausgabe aller fertigen Aufrufe. |
| `llmReasoningTokens` *(0.21.8)* | Davon zum Nachdenken gebraucht, bevor die Antwort begann. Fehlt das Feld, hat kein Modell nachgedacht oder der Anbieter meldet es nicht. Siehe [Nachdenken je Stufe](#nachdenken-je-stufe-seit-0218). |
| `llmRequests` | Anzahl fertiger Aufrufe. |
| `llmAbortedRequests` *(0.18.2)* | Streams, die vor ihrem Ergebnis endeten: verworfene Spekulation (`NATIVE_EAGER_EOT`), Barge-in, eine eingeschobene Ansage oder Auflegen während der Antwort. |
| `llmErrors` / `llmFallbacks` | Ausfallbild der Modellkette, siehe oben. |

Den TTS-Verbrauch beschreibt [docs/tts-provider.md](tts-provider.md#abrechnungsbasis): gesendete Zeichen (`ttsCharacters`), bei ElevenLabs Credits (`ttsCredits`), bei Anbietern mit Abrechnung nach Zeit die gemeldete Audiozeit (`ttsAudioSeconds`, 0.19.5).

Treffer und Schreibvorgänge sind **Teilmengen** von `llmPromptTokens`, nicht zusätzlich: Zum Normalpreis zählen `llmPromptTokens − llmCachedPromptTokens − llmCacheWriteTokens`. Ebenso steckt `llmReasoningTokens` schon in `llmCompletionTokens` und kostet dasselbe wie jede andere Ausgabe. Für abgebrochene Streams meldet der Anbieter keine Mengen, berechnet die Eingabe aber trotzdem; eine brauchbare Schätzung ist `llmAbortedRequests × llmPromptTokens / llmRequests`. `llmCacheWriteTokens`, `llmReasoningTokens`, `llmAbortedRequests`, `llmErrors` und `llmFallbacks` stehen nur dort, wo der Wert größer null ist — ein Anruf ohne solche Ereignisse trägt keine Nullen.

## Tools (Function Calling)

Pro Anruf wird **ein Toolset** aus drei Quellen zusammengeführt ([tools/toolset.ts](../src/tools/toolset.ts)); Details + Endpoint-Kontrakt: **[docs/tools.md](tools.md)**.

1. **Eingebaute Tools** (`agent.tools`, im UI Toggle-Liste; [src/tools/handlers/](../src/tools/handlers/)):
   - `transfer_call` — Weiterleitung mit Auto-Rückkehr (Vorstufe Warm Transfer). Parameter `target` = Ziel-Durchwahl (nur bekannte verwenden; ohne Angabe `PASSTHROUGH_TARGET`). Mit `transferTargets` (0.19.7) wählt es nur Ziele aus dieser Liste, mit `when` (0.21.12) nur bei dem Anlass, der am Ziel steht. Während des Klingelns läuft die Ansage weiter, der Agent hört nicht mehr zu; nach Connect ist er stumm.
   - `end_call` — Gespräch beenden/auflegen (nach dem gesprochenen Abschied).
   - `get_weather` — Demo. Neue eingebaute Tools: Handler unter `handlers/` anlegen, in [tools/index.ts](../src/tools/index.ts) registrieren und den Namen in [tools/names.ts](../src/tools/names.ts) ergänzen.
2. **Eigene HTTP-Tools** (`agent.customTools[]`, UI-Editor im Agent-Formular): Fachlogik als externer Endpoint. Die Engine ruft selbst auf (POST-Envelope `{arguments, call}` bzw. GET-Query; `call` trägt seit 0.19.6 auch `agentRef`, `externalRef`, `direction`, `channel` und in Testsitzungen `test`), `${ENV:NAME}`-Platzhalter halten Secrets aus der DB, hartes Timeout; Fehler werden zum sprechbaren `{error}`-Ergebnis (`functionCalls[].status: "error"`) — der Anruf hängt nie.
3. **MCP-Server** (`agent.mcpServers[]`, UI-Editor): Tools eines MCP-Servers (Streamable HTTP) erscheinen präfixiert als `<server>_<tool>`; Tool-Listen-Cache ~5 min je URL und Kopfzeilen, Verbindung lazy pro Call, optionaler `toolFilter`, Anrufkontext in `_meta` je Server einschaltbar (`callContext`, 0.19.6, Details in [tools.md](tools.md#mcp-server-als-tool-quelle)).

> **Engine-Abgrenzung:** Die Engine deckt **Kern-Telefonie** ab. Fachliche Tools kommen pro Agent dazu und leben in **externen APIs/MCP-Servern** — sie gehören nicht in die Engine. Das frühere Demo-Tool `lookup_customer` (+ `customers`-Collection) wurde entfernt.

## Aufnahme & Transkription (GridFS)

Beide Modi nehmen das Gespräch auf (ARI `bridge.record` → WAV im temp-Pfad → Streaming-Upload in **GridFS**); das `requests`-Dokument referenziert nur `recording.gridFsId`. Transkript:

- agent-Modus: **live** aus `ConversationText` (`speaker` = `agent`/`caller`).
- passthrough: **Batch** via Deepgram Pre-recorded + Diarization (`speaker` = `caller`/`callee`), Sprache fest aus `agent.language` (statt `detect_language` — robuster bei leisem Audio).

Die **Post-Call-Summary** läuft in **beiden** Modi (sofern `summary.enabled`): im agent-Modus über das Live-Transkript, im passthrough-Modus über das Batch-Transkript.

> **DSGVO:** Gesprächsaufzeichnung erfordert i.d.R. eine Ansage/Einwilligung — vor Produktivbetrieb rechtlich absichern.

## Admin-UI & Management-API

Eigener **Node/Fastify**-Prozess (kein Python), startet nur bei gesetztem `ADMIN_PASSWORD`, auf `UI_PORT` (Default 8080). API-First: das Frontend (Hybrids-SPA im GlassKit-Look, `webui/`, ohne Build) ist nur ein Client der **JSON-API**. Details: [architecture.md](architecture.md#admin-ui--management-api).

- **API:** `/api/login` · `/api/logout` · `/api/me`; `/api/agents` (GET/POST/PATCH/DELETE); `/api/requests` (GET Liste/Detail, Filter `status=in_progress` für Live) + `/api/requests/:id/recording` (WAV-Stream aus GridFS); `/api/tools` (GET, eingebaute Tools).
- **Auth:** UI-Login → signiertes Session-Cookie; extern alternativ `x-api-key: <ADMIN_API_KEY>`.
- **OpenAPI/Doku:** Spec `/openapi.json`, Swagger-UI `/docs` (Version aus package.json).
- **Agents pflegen:** über die UI **oder** das Seed-Skript ([seedAgents.ts](../src/scripts/seedAgents.ts), `npm run seed`) **oder** direkt per API. Im Agent-Formular: Built-in-Tools als Toggles, Editoren für Custom-HTTP-Tools und MCP-Server, STT-Modellwahl nova-3/Flux (mit eot-Feldern).
- **Tab „Live":** laufende Anrufe mit tickender Dauer (3-s-Polling); das Anruf-Detail aktualisiert sich bei laufendem Anruf und offener Summary/Transkription selbst (2-s-Takt).
- **Metriken im Anruf-Detail:** Badges „Erste Antwort x,x s" (`metrics.timeToFirstAudioMs`), Barge-ins, Tool-Aufrufe (inkl. Fehler) — nützlich für A/B nova-3 vs. Flux. Dazu der TTS-Verbrauch in Zeichen, bei Anbietern mit Abrechnung nach Zeit mit der gemeldeten Audiozeit („TTS 230 Zeichen · 0:16 Audio", `metrics.ttsAudioSeconds`, 0.19.5).

## Betrieb / Troubleshooting

- **Start lokal:** `cp .env.example .env` → ausfüllen → `./run.sh build && ./run.sh up && ./run.sh logs`.
- **Logs:** strukturierte JSON-Zeilen auf stdout/stderr (`LOG_LEVEL=debug` für mehr Detail).
- **Latenz:** `AgentStartedSpeaking` liefert `total_latency`/`tts_latency`/`ttt_latency` (Ziel < ~1 s); zusätzlich steht pro Anruf `metrics.timeToFirstAudioMs` (Answer → Begrüßungs-Audio) am Request und als Badge im Anruf-Detail.
- **Keine Audio-Rückkehr:** `EXTERNAL_MEDIA_HOST/PORT` prüfen (Asterisk verbindet sich dorthin), `direct_media=no` am Endpoint; bei `MEDIA_TRANSPORT=rtp` zusätzlich die RTP-Portrange.
- **„Failed to think":** managed-LLM-Problem (z. B. GPT-5 + `temperature`, oder managed-Google gesperrt) → Modell/Provider wechseln (Requesty) — siehe LLM-Umschalter.
- **Aufnahme schlägt fehl (ARI 500):** Verzeichnis `/var/spool/asterisk/recording` muss existieren und dem `asterisk`-User gehören (wird im Image angelegt).
- **MongoDB von außen (Dev):** in [run.sh](../run.sh) ist `-p 127.0.0.1:27100:27017` gemappt → GUI-Client (z. B. NoSQL Booster) auf `127.0.0.1:27100`, DB `voiceagent`.
- **Kein Agent gefunden:** DDI-Format (E.164) in `agents.targetNumbers` prüfen; sonst Default-Agent.
- **Externe DB:** `MONGO_URI` setzen + `USE_LOCAL_MONGO=false` → kein lokales `mongod`.
