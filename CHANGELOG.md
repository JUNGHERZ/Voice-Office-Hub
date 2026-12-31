# Changelog

Alle nennenswerten Änderungen an diesem Projekt werden hier dokumentiert. Das Format orientiert sich an [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), die Versionierung folgt [Semantic Versioning](https://semver.org/lang/de/).

## [Unreleased]

## [0.21.12] – 2026-12-31

### Added

- **Anlass je Weiterleitungsziel: `transferTargets[].when`.** Die Beschreibung von `transfer_call` nannte jedem Modell dieselben drei Gründe zum Verbinden, darunter „verärgert ist“, auch wenn der Prompt des Agenten es anders regelt. Welche Seite gewann, hing vom Modell ab: GPT-6.1 Terra verband verärgerte Anrufer, obwohl der Prompt es nicht vorsah. Jetzt kann der Anlass am Ziel stehen, z. B. `{ "label": "Empfang", "number": "101", "when": "jemand gerade auf dem Weg in die Praxis ist" }`. Hat mindestens ein Ziel einen, ersetzen die Anlässe die festen Gründe. Trifft einer zu, kündigt der Agent das Verbinden an und verbindet. Trifft keiner zu, verbindet er nicht, auch wenn der Anrufer darauf besteht. Ziele ohne Anlass bleiben erlaubt, für sie gilt der Prompt. Das Feld gibt es am Agenten, im Overlay pro Anruf, bei `POST /api/calls` und in der Oberfläche. Gemessen mit drei Modellen in sieben Lagen: 630 von 630 Antworten richtig. Ohne `when` ist die Beschreibung Zeichen für Zeichen dieselbe wie vorher. Details in [docs/tools.md](docs/tools.md#anlass-je-ziel-when).
- Ein ungültiger Anlass (kein Text oder über 200 Zeichen) wird beim Speichern und bei `POST /api/calls` abgelehnt. Im Overlay eines eingehenden Anrufs entfällt nur er, das Ziel und die Beschränkung auf die Liste bleiben.

## [0.21.11] – 2026-12-28

### Fixed

- **KugelAudio las Uhrzeiten, Daten und Preise in fremdsprachigen Antworten auf Deutsch vor.** Aus „We're open from 8:30“ wurde „We're open from acht Uhr dreißig“. Der Anbieter liest Zahlen in der Sprache vor, die man ihm nennt, und die Engine nannte ihm immer die des Agenten oder bei `language: "multi"` gar keine. Jetzt geht jeder Text mit seiner eigenen Sprache in die Synthese, schon in der ersten Antwort und auch bei Agenten, die fest auf eine Sprache gestellt sind. Erkannt wird sie am Wortlaut, sonst gilt die Gesprächssprache. Geprüft in 13 Fremdsprachen am echten Dienst und in ganzen Anrufen auf Englisch, Französisch, Spanisch, Italienisch, Niederländisch, Portugiesisch und Russisch. Der erste Ton kommt nicht später. Deutsche Gespräche ändern sich nicht: Alle 1.573 deutschen Testsätze mit Ziffern blieben deutsch, auch die mit fremden Firmen- und Straßennamen.
- **Bei mehrsprachigen Agenten stand manchmal die falsche Sprache am Gespräch.** Portugiesisch wurde als `es` gespeichert, und wer erst auf Deutsch nach einer anderen Sprache fragte und dann wechselte, blieb `de`. Dieselbe Angabe steuert die Ansagen und den Hinweis der Spracherkennung, die den Anrufer dadurch auch schlechter verstand. Sprechen Anrufer und Assistent erkennbar dieselbe Sprache, gilt sie jetzt sofort: für `language` am Gespräch und in `call.ended`, für Ansagen, Erkennung und Sprachausgabe.
- **`language` fehlte bei einsprachigen Agenten, wenn der Anrufer Russisch, Ukrainisch, Arabisch, Griechisch oder Rumänisch sprach.** Die Schätzung am Gesprächsende kannte diese Sprachen nicht. `unknown` steht dort nicht mehr.
- **Fiel der Anrufer bei KugelAudio einer Warteansage ins Wort, hinter der schon die Antwort wartete, konnte die alte Antwort danach trotzdem noch zu hören sein.** Ein Abbruch trifft beim Anbieter nur den laufenden Teil. Jetzt liegt dort nie mehr als einer, was wartet, entfällt mit dem Abbruch.

### Added

- **`NATIVE_TTS_LANGUAGE_FOLLOW`** (Default `true`) als Not-Aus für die Sprachausgabe.

### Changed

- `speak.language` ist bei KugelAudio nur noch die Sprache zu Beginn, danach entscheidet der Text. Einen Code, den der Anbieter nicht kennt, übersetzt die Engine (`en-US` → `en`, `nb` → `no`) oder lässt ihn weg, statt damit einen Fehler auszulösen.
- Die KugelAudio-Stimmen heißen im Katalog (`GET /api/tts/providers`) jetzt „mehrsprachig“: Jede spricht die 39 Sprachen des Modells. Welche davon ein Anrufer heute nutzen kann, steht mit Messwerten in [docs/tts-provider.md](docs/tts-provider.md#kugelaudio-in-anderen-sprachen).
- Die Hörprobe im Agent-Formular liest Zahlen in der Sprache des Probetextes vor.

## [0.21.10] – 2026-12-28

### Fixed

- **Ein Anruf konnte gleich nach dem Abheben abbrechen, obwohl der Anrufer in der Leitung war.** Asterisk legt den Medienkanal der Engine asynchron an. Hängte die Engine ihn in die Bridge, bevor er in Stasis angekommen war, antwortete Asterisk mit „Channel not in Stasis application“, demselben Text wie bei einem aufgelegten Anrufer. Die Engine legte daraufhin auf und verbuchte das Gespräch als `abandoned`. Jetzt wartet sie auf den Kanal, üblich ist ein zweiter Anlauf nach 5 ms. Gemessen mit je 450 Anrufaufbauten unter Last: vorher 14 abgebrochen, jetzt keiner. Kommt der Medienkanal gar nicht zustande, endet der Anruf als `failed` mit einer Fehlermeldung im Log statt als aufgelegt. Gilt eingehend wie ausgehend.
- **Legte der Anrufer nach dem Abheben auf, während der Anruf noch aufgebaut wurde, konnte das Gespräch ohne ihn starten.** Möglich war das vor allem bei Agenten mit MCP-Servern, deren Verbindung einen Moment dauert. Die Engine prüft es jetzt, bevor sie die Spracherkennung verbindet.

## [0.21.9] – 2026-12-28

### Fixed

- **Eine Weiterleitung an ein Ziel, das es nicht gibt, sah aus wie „Niemand erreichbar“.** Nannte das Modell bei `transfer_call` keine Nummer, wählte die Engine die Standard-Durchwahl `PASSTHROUGH_TARGET`. War sie auf der Installation nicht eingerichtet, klingelte nirgends etwas. Der Anrufer hörte trotzdem „Ich konnte leider niemanden erreichen“, und so stand es auch am Gespräch, obwohl die richtige Nummer im Prompt stehen konnte. Jetzt erkennt die Engine das an einer Durchwahl, die Asterisk nicht kennt, oder an einer Rufnummer, die der Trunk als nicht vergeben oder ungültig zurückweist. Das Modell erfährt den Grund und nennt einmal je Anruf die passende Nummer aus seinem Prompt oder ein anderes freigegebenes Ziel, der Anrufer merkt davon nichts. Gibt es auch dieses Ziel nicht, kommt die Ansage wie bisher. Ein Telefon, das nur gerade nicht angemeldet ist, gilt weiter als nicht erreichbar.

### Added

- **`transfer.failure: "invalid_target"`** am Gespräch und im Ereignis `call.ended`. Die Verwaltung zeigt damit „→ 101 gibt es nicht“ statt „nicht erreicht“, und der Eintrag unter den Funktionsaufrufen beginnt mit „Ziel gibt es nicht“.

## [0.21.8] – 2026-12-28

### Added

- **Nachdenken je Stufe der Modellkette: `?reasoning=none|low|medium|high` hinter dem Modellnamen.** Neuere Modelle denken von sich aus nach, bevor sie antworten. Am Telefon ist das Stille, und der Wächter für das erste Token ließ die nächste Stufe einspringen, obwohl das Modell gesund war. Jetzt geht der Wert als `reasoning_effort` an den Router, nur bei der Stufe, an der er steht: `azure/gpt-6.1-terra@germanywestcentral?reasoning=none,bedrock/claude-haiku-4-5@eu-central-1`. Das gilt für `LLM_MODEL`, `SUMMARY_MODEL`, `LOCALIZE_MODEL`, `agent.think.model` (auch im Overlay) und `agent.summary.model`. Überall sonst zählt der reine Modellname, auch in `metrics.llmModel`. Ohne Angabe ist jede Anfrage dieselbe wie vorher. Einen Anhang, den sie nicht versteht, meldet die Engine im Log, bei den ENV-Variablen schon beim Start, und die Stufe läuft ohne ihn. Bei Claude gehört `none` nicht hin: Der Router macht daraus ein Denkbudget und schaltet das Nachdenken damit erst ein. Der Deepgram-Pfad kann die Angabe nicht nutzen und warnt.
- **`metrics.llmReasoningTokens`**: Token, die das Modell zum Nachdenken brauchte, am Request und im Ereignis `call.ended`. Sie sind in `llmCompletionTokens` schon enthalten. Ohne diese Zahl war ein nachdenkendes Modell in den Messwerten nur ein langsames. Das Feld steht nur dort, wo der Wert größer null ist.

### Changed

- Hat eine Stufe in `LOCALIZE_MODEL` eine Angabe zum Nachdenken, entfällt für sie die feste Grenze von 1000 Ausgabe-Token. Denk-Token zählten darin mit, und Claude-Modelle lehnten die Anfrage mit HTTP 400 ab.

## [0.21.7] – 2026-12-28

### Added

- **Wartezeit auf das erste Wort je Auftrag: `firstSpeakerWaitMs`.** Hört der Agent nach dem Abheben zuerst zu (`firstSpeaker: "callee"` oder `voicemail`) und schweigt die Gegenseite, begrüßte er bisher immer nach 3 Sekunden. So viel Stille klingt nach einer toten Leitung. Jetzt nennt der Auftrag die Frist selbst, 1000 bis 5000 Millisekunden. `GET /api/calls/limits` liefert Spanne und Vorgabe (`minFirstSpeakerWaitMs`, `maxFirstSpeakerWaitMs`, `defaultFirstSpeakerWaitMs`), `GET /api/calls/:id` den gesetzten Wert. Außerhalb der Spanne wird der Auftrag mit `range` abgelehnt, ohne `firstSpeaker: "callee"` und ohne `voicemail` mit `conflict`. Eine kürzere Frist als 3 Sekunden gilt bei Stille: War kurz vor dem Ablauf etwas zu hören, wartet der Agent höchstens bis 3 Sekunden auf die Spracherkennung, denn sie meldet ein einzelnes „Müller?“ erst gut eine Sekunde nach seinem Beginn. Ohne Angabe bleibt alles, wie es ist. Wie gut die Mailbox-Erkennung bei 2 Sekunden arbeitet, steht mit Messwerten in `docs/configuration.md`.

### Fixed

- **Private Mailbox-Ansagen mit Pausen von etwa einer Sekunde wurden nicht erkannt.** Bei „Hallo, hier ist Jonas. … Ich bin gerade nicht erreichbar. … Bitte hinterlassen Sie eine Nachricht …“ fiel die Begrüßung in die erste Pause, der zweite Satz verriet noch nichts, und danach prüfte der Agent nicht weiter: Auf die Aufforderung antwortete das Modell. Jetzt bleibt der Verdacht bestehen, solange die Begrüßung wiederholt wird, und nach dem Ton kommt nur die Nachricht.
- **Die englische Netzansage „The person you are calling is not available“ blieb unerkannt**, wenn die Spracherkennung auf Deutsch eingestellt ist. Sie schreibt dann „Die Person you are calling …“.

## [0.21.6] – 2026-12-24

### Added

- **Aufbewahrungsfrist für Gesprächsinhalte: `REQUEST_TTL_DAYS`.** Für Aufnahmen gab es seit 0.10.0 eine Frist, der Datensatz des Gesprächs blieb unbefristet. Holt ein anderes System die Gespräche per Ereignis ab und löscht sie dort nach eigener Frist, blieb die Kopie hier trotzdem liegen. Jetzt leert ein stündlicher Lauf jedes Gespräch, dessen Ende länger als die Frist zurückliegt: Transkript, Zusammenfassung, Begrüßungstext, Rufnummern, Argumente und Ergebnisse der Werkzeugaufrufe und eine noch vorhandene Aufnahme gehen. Kennungen, Zeiten, Dauer, Endgrund, Verbrauch und je Werkzeugaufruf Name, Status und Zeiten bleiben, so stimmen Abrechnung und Auswertung weiter. `contentExpiredAt` sagt, seit wann. Geleert werden nur beendete Gespräche: Ein laufendes Gespräch und ein geplanter Auftrag bleiben unberührt, und ein Gespräch, dessen Ereignis noch zugestellt wird, wartet bis danach. Testsitzungen zählen mit. `GET /api/requests/:id` liefert den Rest wie bisher, `GET /api/calls/:id` ohne Ziel und Absender, dafür mit `contentExpiredAt`. Ein Auftrag mit dem Schlüssel eines geleerten Auftrags bekommt weiter `409`, nie einen zweiten Anruf. Die Verwaltung zeigt bei einem geleerten Gespräch „Frist abgelaufen“ und „Nummer gelöscht“ statt leerer Felder. Beim ersten Start legt die Engine zwei Indexe auf `requests` an. Standard `0` = aus, dann ändert sich nichts.
- **Kürzere Frist nur für Werkzeugdaten: `FUNCTION_CALL_TTL_DAYS`.** Sie löscht Argumente und Ergebnisse der Werkzeugaufrufe früher als den Rest, etwa wenn dort Angaben aus fremden Programmen stehen und das Transkript länger gebraucht wird; gesetzt wird dann `functionCallsExpiredAt`. Sie wirkt nur, wenn sie kürzer ist als `REQUEST_TTL_DAYS` oder diese aus ist.

## [0.21.5] – 2026-12-24

### Fixed

- **Auf iPhone und iPad spielte die Oberfläche keine Aufnahme ab, der Player meldete einen Fehler.** Safari spielt Audio nur, wenn der Server Teilabrufe beantwortet, und fragt zuerst zwei Bytes an. `GET /api/requests/:id/recording` schickte immer die ganze Datei, ohne Längenangabe. Jetzt beantwortet der Endpunkt `Range` mit `206` und `Content-Range`, nennt die Länge und meldet `Accept-Ranges: bytes`. Ein Bereich hinter dem Dateiende ergibt `416`. Auch auf anderen Geräten springt der Player damit direkt an eine Stelle, statt die Aufnahme von vorn zu laden. Ohne `Range` kommt die Datei wie bisher am Stück, jetzt mit Länge.

## [0.21.4] – 2026-12-24

### Added

- **Eigene Werkzeuge und MCP-Server für einen Anruf abschalten: `customTools: []` und `mcpServers: []` im Overlay.** Ein Auftrag (`POST /api/calls`) oder der Overlay-Hook konnte bisher nur die eingebauten Werkzeuge über `tools` einschränken. Die eigenen HTTP-Werkzeuge und MCP-Server des Agenten blieben immer dabei: Das Modell konnte sie anbieten, auch wo sie nicht hingehörten, und ausgehend verhinderte ein nicht erreichbarer MCP-Server den Anruf, auch wenn das Gespräch ihn nicht brauchte. Jetzt nimmt jedes Overlay beide Felder an, aber nur als leere Liste. Das Modell bekommt dann nur die eingebauten Werkzeuge aus `tools`, und zu den MCP-Servern des Agenten wird keine Verbindung aufgebaut. Jede Liste wirkt für sich. Eine Liste mit Inhalt brächte fremde Werkzeuge in den Anruf und bleibt Testsitzungen vorbehalten: Ein Auftrag damit wird wie bisher abgelehnt (`overlay.customTools`, `unknown`), im Overlay-Hook wird sie verworfen und protokolliert, und es gelten die gespeicherten Werkzeuge. Ohne die Felder ändert sich nichts.

## [0.21.3] – 2026-12-24

### Fixed

- **Sprach der Anrufer, während ein Werkzeug lief, lehnten Claude-Modelle den Rest des Gesprächs ab.** Der Einwurf brach die Werkzeugrunde ab, und seine Worte gingen sofort ans Modell, obwohl der Aufruf noch kein Ergebnis hatte. Das Ergebnis kam danach ans Ende des Verlaufs, hinter die Worte des Anrufers, und so blieb es bis zum Auflegen. Claude-Modelle verlangen das Ergebnis direkt nach dem Aufruf und antworteten auf jede weitere Anfrage mit HTTP 400. Andere Modelle antworteten, ohne das Ergebnis zu kennen, und meldeten etwa einen Termin als eingetragen, bevor das Werkzeug geantwortet hatte. Jetzt geht keine Anfrage an das Modell, solange ein Aufruf offen ist, auch keine spekulative. Das Ergebnis steht immer direkt hinter seinem Aufruf, die Worte des Anrufers danach, und der Agent antwortet auf beides in einem Turn, sobald jedes Ergebnis da ist und der Anrufer ausgeredet hat. Länger als die Frist des Werkzeugs dauert das nicht, eine abgelaufene Frist steht als Fehler an der Stelle des Ergebnisses. Dauert es nach seinen Worten noch, kommt die Warteansage wie sonst, aber nie in seine Worte hinein. Betrifft die native Kaskade und `duplex`.
- **Ein Einwurf ohne Text ließ die Antwort auf ein Werkzeugergebnis ausfallen.** Ergab die Unterbrechung keinen Text (Rauschen, „ähm“), beantwortete niemand das Ergebnis, und der Agent schwieg, bis der Anrufer wieder sprach. Jetzt antwortet er, sobald das Ergebnis da ist.
- **In den Abschied nach `end_call` hinein ging noch eine Anfrage hinaus.** Sie enthielt den unbeantworteten Aufruf und scheiterte bei Claude-Modellen. Jetzt geht keine mehr hinaus, aufgelegt wird wie bisher.
- **Eine unterbrochene Warteansage landete im Verlauf, zwischen Aufruf und Ergebnis**, wenn das Modell selbst nichts angekündigt hatte. Sie gehört nicht hinein und bleibt jetzt draußen.
- Nach einer erfolglosen Weiterleitung steht das Ergebnis jetzt vor der Ansage „niemand erreichbar“ statt dahinter. Der Anrufer hört dasselbe wie bisher.
- Vergibt ein Anbieter die Kennungen der Aufrufe in jeder Antwort neu (etwa `call_0`), trifft ein Ergebnis den jüngsten Aufruf. Ein Ergebnis, dessen Aufruf schon aus dem Verlauf gekürzt ist, entfällt, statt allein stehen zu bleiben.

## [0.21.2] – 2026-12-23

### Added

- **Mailbox erkennen und eine Nachricht hinterlassen: `voicemail: { message }` im Auftrag.** Bisher sprach der Agent nach der Ansage einer Mailbox seine Begrüßung. Machte die Ansage eine Pause und lief dann weiter, wiederholte er sie, und auf dem Band endete die Nachricht mit einer Frage. Mit dem neuen Feld hört der Agent zuerst zu. Klingt das Gesagte eindeutig nach einer Mailbox („… nach dem Signalton“, „Mailbox“, „hinterlassen Sie eine Nachricht“, die Ansage des Netzes), wartet er das Ende der Ansage samt Piepton ab, spricht statt der Begrüßung die Nachricht und legt auf, sobald sie ausgespielt ist. Mit `message: null` legt er ohne Nachricht auf. Das Gespräch endet mit `endedReason: "voicemail"` als `call.ended`. Im Zweifel ist es ein Mensch: „nicht erreichbar“ allein und das Angebot „Möchten Sie eine Nachricht hinterlassen?“ zählen nicht, so melden sich auch Assistenten, die ein Gespräch führen. Ein Mensch bekommt nach seiner Meldung höchstens 0,8 s später die Begrüßung, wie mit `firstSpeaker: "callee"`. Macht eine Ansage nach dem ersten Satz eine lange Pause, begrüßt der Agent zwar in diese Pause, doch spricht die Ansage dann in die Begrüßung hinein und klingt nach einer Mailbox, folgt keine Wiederholung, sondern nach dem Ton die Nachricht. Fehlt das Feld, bleibt alles wie bisher. Nur mit der nativen Kaskade, beim gebündelten Provider wird der Auftrag mit `voicemail` als `unsupported` abgelehnt.


## [0.21.1] – 2026-12-23

### Added

- **Auftrag über seinen Schlüssel finden: `GET /api/calls?idempotencyKey=…`.** Ging die Antwort auf `POST /api/calls` verloren, konnte ein Auftraggeber bisher nur mit einem zweiten `POST` nachfragen, und der konnte selbst einen Anruf auslösen. Die neue Abfrage liefert den Auftrag wie `GET /api/calls/:id` oder 404 und legt nie etwas an.
- **Grenzen vorab abfragen: `GET /api/calls/limits`.** Ob ausgehende Anrufe eingeschaltet sind, welche Vorwahlen freigegeben sind, wie viele Anrufe gleichzeitig laufen dürfen, die Spanne der Klingeldauer und die Frist für `notAfter`. Bisher erfuhr ein Auftraggeber das erst aus einer Ablehnung, also zur Uhrzeit des Anrufs.

## [0.21.0] – 2026-12-23

### Added

- **Testsitzungen: einen Agenten-Entwurf im Browser sprechen, bevor er gespeichert ist.** Ein angebundenes System konnte einen Entwurf bisher nur ausprobieren, indem es ihn speicherte. Jetzt holt ein Aufrufer mit `x-api-key` über `POST /api/widget/session` mit `"test": true` eine Testsitzung. Der Anruf läuft über das Widget, der Entwurf kommt aus dem Overlay-Hook. Dort darf das Overlay zusätzlich `customTools`, `mcpServers`, `idlePrompts`, `ambience`, `summary` und `recording` setzen. Mit `direction: "outbound"` und `firstSpeaker: "callee"` lässt sich ein ausgehender Anruf nachstellen: Lagehinweis, Begrüßung, die ankommen muss, und der Browser spricht zuerst. Ohne `x-api-key` wird `test` ignoriert, normale Web-Anrufe bleiben unverändert.
- **Fail-closed statt fail-open.** In einer Testsitzung spricht der gespeicherte Agent nie. Ist der Hook nicht erreichbar, lehnt er ab, ist ein Overlay-Feld unbekannt oder ungültig oder ein MCP-Server beim Aufbau nicht erreichbar, endet der Anruf vor dem Abheben mit `endedReason` `resolver_unavailable`, `resolver_rejected`, `invalid_overlay` oder `preparation_failed`. Fehlt der Hook ganz oder ist `WIDGET_REQUIRE_SESSION` aus, lehnt schon der Session-Endpunkt mit 409 ab.
- **Der Grund kommt im Browser an.** Abfrage und Strom des Widgets liefern bei Testsitzungen `test`, `endedReason` und die betroffenen Feldnamen (`errors`, nie Werte), auch ohne freigegebenes Transkript und auch, wenn kein Gespräch zustande kam.
- **Werkzeuge aus einem Entwurf laufen abgesichert.** `${ENV:…}`-Platzhalter werden für sie nicht aufgelöst. Sie erreichen nur öffentliche Adressen: Geprüft wird nach der Namensauflösung und bei jeder Verbindung, also auch nach Umleitungen. URL und Kopfzeilen stehen nicht im Log, nicht am Gespräch und nicht in Ereignissen, protokolliert wird nur der Host.
- **Testsitzungen hinterlassen nichts.** Sie tragen `test: true` am Gespräch, in jedem Ereignis (`call.failed` dazu `call.errors`) und im Umschlag jedes Werkzeugs, zählen in keiner Statistik, schreiben keine Übersetzungen und kein Anrufer-Gedächtnis und werden nur aufgenommen, wenn das Overlay es verlangt. Die Anrufliste markiert sie mit „Test“ und nennt bei einem Abbruch Grund und Felder.

## [0.20.5] – 2026-12-23

### Fixed

- **Ein ausgehender Anruf belegte seinen Platz bis zum Neustart, wenn am Ende das Schreiben scheiterte.** Der Abschluss eines Gesprächs wartete auf den letzten Schreibvorgang, und erst danach meldete er der Engine das Ende. Warf dieser Vorgang, etwa weil die Datenbank kurz weg war, kam die Meldung nie an. Bei `OUTBOUND_MAX_CONCURRENT=2` wählte die Engine nach zwei solchen Fällen nicht mehr, der Auftrag blieb auf `in_progress` und ein Ende-Ereignis kam nicht. Jetzt wird der Platz in jedem Fall frei, und das Ende wird im Hintergrund nachgeholt, mit der echten Endezeit (Abstände 1 s bis 15 min, gut 20 Minuten lang). Danach schließt der nächste Neustart das Gespräch wie bisher als `engine_restart`. Die Zusammenfassung startet erst, wenn das Ende steht. Das gilt auch für eingehende und durchgestellte Gespräche, die bisher bis zum Neustart als laufend dastanden. Nebenbei läuft ein angenommenes Gespräch auch dann, wenn nur der Vermerk der Annahme scheitert; bisher hörte die Gegenseite Stille. Scheitert der Vermerk des Wählbeginns, wird die Vorbereitung wieder abgebaut.

## [0.20.4] – 2026-12-23

### Added

- **`managedBy`: Ein anbindendes System kann am Agenten vermerken, dass es ihn verwaltet.** Pflegt ein System einen Agenten selbst und schreibt ihn bei jedem Abgleich neu, gingen Änderungen in der Verwaltung bisher ohne Hinweis verloren. Jetzt setzt das System seinen Namen über `POST /api/agents` oder `PATCH /api/agents/:id`, höchstens 64 Zeichen; `null` oder ein leerer Text entfernt ihn. Die Agentenliste zeigt „Verwaltet von …“, das Formular einen Hinweis, dass der nächste Abgleich dort gespeicherte Änderungen überschreibt. Einen Schreibschutz gibt es bewusst nicht, im Notfall lässt sich der Agent weiter bearbeiten. Speichern in der Verwaltung lässt die Angabe stehen. Ein Overlay kann sie nicht setzen: `agent.resolve` meldet das Feld als ignoriert, ein Anrufauftrag mit `overlay.managedBy` wird abgelehnt.

## [0.20.3] – 2026-12-23

### Fixed

- **Agent und Gegenseite fielen sich immer wieder gegenseitig ins Wort, wenn am anderen Ende ein Sprachassistent sprach.** Im Testanruf nahm ein KI-Assistent ab. Beide verstummten, sobald der andere sprach, und setzten fast gleichzeitig wieder an. Der Assistent tat das 0,6 bis 0,9 s nach seinem Satzende, der Agent nach 0,13 bis 0,5 s, und keiner kam durch. Sieben Kollisionen in vierzehn Sekunden, bis die Begrüßung zufällig ankam. Jetzt gilt als Kollision, wenn die Gegenseite einem Beitrag ins Wort fällt, bevor eine Sekunde davon erklungen ist. Nach zwei Kollisionen in Folge spekuliert der Agent nicht mehr auf das vorläufige Turn-Ende. Nach dem endgültigen wartet er eine Zufallspause von 300 bis 800 ms, bevor er das Modell fragt, und lässt der Gegenseite den Vortritt, wenn sie in diese Pause spricht. Ein Beitrag, der ankommt, löst die Bremse. Eine einzelne Kollision, etwa ein gleichzeitiges „Hallo?“, ändert nichts. Gilt in beiden Richtungen, nur mit der nativen Kaskade (`native`, `duplex`).

## [0.20.2] – 2026-12-23

### Fixed

- **Ausgehend: Kam die Begrüßung nicht an, stellte sich das Modell mit dem Namen der Gegenseite vor.** Im Testanruf nahm ein KI-Assistent ab und fiel der Begrüßung zweimal ins Wort, auch ihrer Wiederholung. Der Name des Agenten stand nur in seiner Begrüßung, im Verlauf blieb davon „Hey…“. Der Lagehinweis verlangt zu sagen, wer anruft, und das Modell nahm die einzige Identität, die im Gespräch vorkam: Namen und Auftraggeber des Assistenten. Der Lagehinweis nennt jetzt die Begrüßung, die tatsächlich gesprochen wird, als eigene Vorstellung. Er erklärt die Auslassung „…“, mit der die Engine unterbrochene Beiträge kürzt, und zieht zwei Grenzen: keine fremde Identität und kein Anlass, den die Anweisungen nicht nennen. Gemessen am Verlauf dieses Anrufs gegen DeepSeek V4.1 Flash, DeepSeek V4 Flash und Claude Haiku 4.5: vorher bis zu 9 von 10 Antworten mit der fremden Identität, nachher keine von 30. Ein Auftrag mit eigenem Anlass nennt ihn unverändert.

## [0.20.1] – 2026-12-23

### Fixed

- **Ausgehend: Eine unterbrochene Begrüßung kam nicht an, und das Modell antwortete, als hätte die Gegenseite angerufen.** Zwei Fälle aus Testanrufen. Bei `firstSpeaker: "callee"` lief die Frist von 3 Sekunden Zehntelsekunden vor dem ersten Wort der Gegenseite ab, und die Begrüßung wurde verworfen, bevor ein Ton lief. Im zweiten Fall fiel ein KI-Assistent am anderen Ende der Begrüßung nach dem ersten Wort ins Wort. Beide Male antwortete danach ein freier LLM-Turn mit „Wie kann ich Ihnen helfen?“. Jetzt gilt eine Begrüßung, von der weniger als 60 % erklungen sind, als nicht angekommen: Der Agent spricht sie nach dem nächsten Turn-Ende der Gegenseite einmal ganz, ohne LLM-Turn und ohne Spekulation. Was die Gegenseite sagte, steht in Verlauf und Transkript. Höchstens eine Wiederholung je Anruf, nur mit der nativen Kaskade (`native`, `duplex`). Eingehend bleibt alles wie bisher.
- **Ausgehend: Das Modell wusste nicht, dass es selbst angerufen hat.** Der Prompt eines Agenten ist meist für eingehende Anrufe geschrieben. Für ausgehende Gespräche hängt die Engine jetzt einen festen Lagehinweis an, für alle Provider.
- **`POST /api/calls/:id/cancel` mit `Content-Type: application/json` und leerem Body ergab 400.** Viele Clients setzen den Header bei jeder Anfrage. Ein leerer Body gilt in der ganzen API jetzt als fehlender Body. Alles andere liest weiter Fastifys Standardparser, einschließlich des Schutzes vor `__proto__` und `constructor`. Der `/ws`-Proxy des Web-Widgets trägt nur WebSocket-Upgrades und legt keine eigenen JSON-Parser mehr an.

## [0.20.0] – 2026-12-23

### Added

- **Ausgehende Anrufe per API.** `POST /api/calls` beauftragt einen Anruf: `agentId` und `to` (E.164) sind Pflicht, dazu optional `callerId`, `overlay` (dieselben Felder wie bei `agent.resolve`, einschließlich `transferTargets`), `agentRef`, `idempotencyKey`, `ringTimeoutSec`, `notAfter`, `firstSpeaker` und `recording`. Antwort `202 { id, status: "queued" }`. `GET /api/calls/:id` liefert Status, Zeitpunkte und `endedReason`, `POST /api/calls/:id/cancel` bricht ab, ob der Auftrag noch wartet, es klingelt oder schon gesprochen wird. Auftrag und Gespräch haben eine ID, dieselbe wie `call.id` in den Ereignissen und unter `/api/requests`.
- **Jeder Auftrag wird streng geprüft, auch auf unbekannte Felder.** Ein Fehler lehnt den ganzen Auftrag ab, die Antwort nennt alle Felder mit Grund: `400 { error: "invalid_order", fields: [{ field, reason }] }`. Unbekannte Felder gehören dazu, oben wie im Overlay (`overlay.greating`), damit ein Tippfehler nicht mit dem gespeicherten Text anruft. Werte werden nicht umgewandelt, `"20"` ist keine Klingeldauer.
- **Schranken für Zielnummern.** Nur E.164 mit `+`, damit fallen Kurz- und Notrufnummern heraus. Nur Vorwahlen aus `OUTBOUND_ALLOWED_PREFIXES`, leer heißt nichts. Feste Sperren unabhängig davon: in Deutschland nur Nummern, die mit 2 bis 9 weitergehen (ohne 700 und 900), dazu der Mobilfunk mit 15, 16 und 17; in Österreich und der Schweiz die Mehrwertbereiche. Keine Nummer der Appliance selbst. Als Absender nur eine eigene Nummer des Agenten oder `OUTBOUND_CALLER_ID`. Die Engine prüft vor dem Wählen noch einmal, falls der Agent inzwischen geändert wurde.
- **Vorbereitet wird vor dem Klingeln.** Begrüßung und Werkzeuge stehen, bevor gewählt wird: Nach dem Abheben wäre jede Wartezeit Stille. Scheitert die Vorbereitung, wird nicht gewählt (`preparation_failed`). Ein nicht erreichbarer MCP-Server zählt dazu, eingehend bleibt er wie bisher ohne Folgen. Einzige Ausnahme: Misslingt nur die erzeugte Begrüßung und das Overlay hat einen festen Text, gilt dieser Text. Der Begrüßungs-Prompt kennt die Lage: Der Assistent ruft selbst an, die Person am anderen Ende weiß noch nicht, wer dran ist.
- **Die angerufene Person kann zuerst sprechen.** Mit `firstSpeaker: "callee"` hört der Agent erst zu und begrüßt nach dem ersten Satz der Gegenseite, bei Stille nach 3 Sekunden. Was sie gesagt hat, steht im Verlauf des Modells. Das geht nur mit der nativen Kaskade, mit dem gebündelten Provider wird der Auftrag abgelehnt.
- **Idempotenz und Frist.** Derselbe `idempotencyKey` liefert den bestehenden Auftrag (200), mit anderem Agenten oder Ziel kommt 409. `notAfter` begrenzt, bis wann gewählt werden darf: Standard 15 Minuten, höchstens 24 Stunden. Die Frist gilt auch für Aufträge, die nach einem Neustart wieder frei werden.
- **Neue Ereignisse und Felder.** `call.ringing` und `call.answered` kommen hinzu, `direction` und `remoteNumber` stehen in jedem Ereignis. Ausgehend kommt `call.started` beim Wählen, `call.ended` nur nach der Annahme, sonst `call.failed` mit Grund. Ein Auftrag, der nie gewählt wurde, meldet nur `call.failed`. Jedes Abschluss-Ereignis trägt `createdAt`, `startedAt` (falls gewählt), `answeredAt` (falls angenommen) und `idempotencyKey`. Neue Werte für `endedReason`: `callee`, `no_answer`, `busy`, `rejected`, `unreachable`, `cancelled`, `expired`, `preparation_failed` und `engine_restart`.
- **Werkzeuge kennen die Gegenseite.** `remoteNumber` im Umschlag, bei GET `call_remote_number`, dazu `direction: "outbound"`. `callerNumber` bleibt „wer anruft“, ausgehend also die eigene Nummer.
- **Neue Umgebungsvariablen:** `OUTBOUND_ENABLED` (Standard aus), `OUTBOUND_MAX_CONCURRENT` (2), `OUTBOUND_ALLOWED_PREFIXES` (leer), `OUTBOUND_RING_TIMEOUT` (30 Sekunden, zugleich Obergrenze je Auftrag) und `OUTBOUND_POLL_MS` (1000).
- **Verwaltung:** Die Anrufliste zeigt ausgehende Anrufe mit Pfeil und angerufener Nummer, filtert nach `direction` und findet die Gegenseite über die Suche. Das Dashboard hat eine Kachel „Ausgehend“, sobald es welche gibt. „Anruf beenden“ bricht einen ausgehenden Anruf über die Engine ab.

### Changed

- **Die Kennzahlen zählen nur eingehende Anrufe**, ausgehende stehen eigens unter `outbound: { total, ended, answered, pct }` in `/api/stats/overview`. Ein nicht angenommener ausgehender Anruf ist kein verpasster Anrufer, und die Erste Antwort enthält dort das Warten auf die Gegenseite.
- **Neustart:** Gespräche, die beim Absturz liefen, enden mit `endedReason: "engine_restart"` und je einem `call.failed`. Bisher blieb ein `call.started` beim Empfänger für immer offen.
- **`startedAt` setzt die Datenbank nicht mehr von selbst.** Ausgehend steht es erst beim Wählen. Die Anrufliste blendet Aufträge aus, die nie gewählt wurden.

### Fixed

- **Durchleitung (Passthrough) an externe Nummern lief nicht über den Trunk.** Das Ziel wurde als `PJSIP/<Nummer>` gewählt. Jetzt geht es wie bei `transfer_call` über `TRUNK_OUTBOUND_ENDPOINT` mit eigener Absendernummer. Ein ausgeschriebener Endpunkt (`…@trunk`) bleibt, wie er ist.

## [0.19.9] – 2026-12-23

### Fixed

- **Eine vollständig gehörte Ansage galt als unterbrochen, wenn die Stimme schneller sprach als geschätzt.** Bei Stimmen ohne Satzmeldungen (KugelAudio, Deepgram Aura) rechnet die Sprechuhr über die Sprechrate. Sprach der Anrufer erst, als die Ansage längst verklungen war, schnitt sie den Text trotzdem ab, sobald die Stimme schneller war als die angenommene Rate. Transkript und Gesprächsverlauf des Modells zeigten dann etwa eine Begrüßung, die mit „Wie kann ich…“ abbricht, und das Modell konnte sie wiederholen. Jetzt bestätigt jede Flush-Quittung des Anbieters den bis dahin erzeugten Stand: Ist dieses Audio abgespielt und kam kein Text mehr dazu, bleibt die Ansage ungekürzt, gleich wie genau die Rate geschätzt ist. Eine verspätete Quittung, die mehr Text behauptet, als das Audio sprechen kann, wird verworfen.
- **Die Begrüßung misst die Sprechrate.** Bisher kalibrierte erst die erste Antwort, obwohl die Dokumentation die Begrüßung nannte: Die Messung hing am Ende eines LLM-Turns, und Begrüßung wie eingespielte Ansagen haben keins. Ein Barge-in in der ersten Antwort wird damit über die Rate der eigenen Stimme geschätzt statt über den Startwert von 14 Zeichen pro Sekunde.

## [0.19.8] – 2026-12-23

### Changed

- **Overlay-Werte werden je Feld gegen das Agent-Schema geprüft.** Es gelten dieselben Regeln wie beim Speichern eines Agenten: Typ, erlaubte Werte, Grenzen. Ein ungültiger Wert verwirft nur sein Feld, es gilt der gespeicherte Wert, die übrigen Overlay-Felder wirken und der Anruf läuft. Die Warnung im Protokoll nennt die Felder, etwa `speak.provider` oder `tools[1]`, und je Feld einen Grund, nie den Wert. Bisher kam jeder Wert ungeprüft im Anruf an.
- **Geprüfte Werte kommen umgewandelt an.** `"20"` als `maxDurationSec` wird die Zahl 20, `speak.stability: "0.5"` die Zahl 0.5. Bei `speak`, `listen` und `think` gilt das nur für die gesetzten Schlüssel, Vorgaben des Schemas kommen nicht hinzu.

### Fixed

- **`tools` als einzelner Text im Overlay gab dem Agenten die Standard-Werkzeuge.** `"end_call"` statt `["end_call"]` ergab bisher `transfer_call` und `end_call`. Jetzt wird daraus die Liste `["end_call"]`.
- **`maxDurationSec` aus einem Overlay kannte keine Untergrenze.** Ein Wert wie 2 legte nach zwei Sekunden auf, meist noch während der Begrüßung. Es gilt jetzt dieselbe Untergrenze von 5 Sekunden wie am Agenten, ein kleinerer Wert wird verworfen.

## [0.19.7] – 2026-12-23

### Added

- **Erlaubte Weiterleitungsziele je Agent.** Neues Feld `transferTargets: [{ number, label }]`. Ist es gesetzt, wählt `transfer_call` nur Ziele aus dieser Liste, nach Bezeichnung oder nach Nummer, unabhängig von der Schreibweise (`0171 …` = `+49 171 …`). Gewählt wird immer die Nummer aus der Liste, nie die Zeichenkette des Modells. Ein Ziel außerhalb der Liste liefert `connected: false` mit Grund, und das Gespräch geht weiter. Bisher war die Beschränkung auf bekannte Durchwahlen nur eine Bitte im Prompt. Fehlt das Feld, bleibt alles wie bisher.
- **Im Zweifel öffnet die Liste nichts.** Eine leere Liste sperrt die Weiterleitung, `transfer_call` wird dem Modell dann gar nicht angeboten. Ohne `target` fällt `transfer_call` auf `PASSTHROUGH_TARGET` nur zurück, wenn es in der Liste steht.
- **Das Modell sieht die Ziele.** Bei gesetzter Liste nennt die Beschreibung von `transfer_call` die Bezeichnungen, und das `enum` von `target` enthält Bezeichnungen und Nummern, damit auch ältere Prompts mit Nummer weiter passen.
- **`transferTargets` im Overlay von `agent.resolve`.** Das Overlay ersetzt die Liste des Agenten ganz. Ein ungültiger Wert, auch `null`, zählt dort als leere Liste, einzelne ungültige Einträge entfallen. Beides steht als Warnung im Protokoll, der Anruf läuft weiter.
- **Eingabe im Agent-Formular** unter „Weiterleitung & Tools“: „Nur an hinterlegte Ziele weiterleiten“ mit Bezeichnung und Nummer je Ziel.

### Fixed

- **`+49 (0)221 …` wurde mit der eingeklammerten Null gewählt.** Die Normalisierung von Rufnummern entfernt die Schreibweise `(0)` jetzt, bevor sie Trennzeichen streicht. Das betrifft eingetragene Nummern: Weiterleitungsziele und die eigenen Rufnummern eines Agenten, also die Zuordnung eingehender Anrufe und die Absendernummer. Nummern aus dem Telefonnetz enthalten diese Schreibweise nie, gespeicherte Anrufer-Profile bleiben deshalb gültig.

## [0.19.6] – 2026-12-23

### Added

- **Werkzeuge erfahren, zu welchem Gespräch und welcher Fassung des Agenten ein Aufruf gehört.** Der `call`-Block der HTTP-Werkzeuge trägt jetzt zusätzlich `agentRef` (Kennung aus der Antwort des Overlay-Hooks), `externalRef` (Feld am Agenten), `direction` und `channel` (`phone` oder `web`). `callId` ist dieselbe ID wie `call.id` in den Ereignissen. Bestehende Empfänger sehen nur zusätzliche Felder, optionale Felder fehlen statt leer zu sein.
- **Kennzeichen für Testsitzungen im Werkzeug-Umschlag.** `test: true` steht im `call`-Block, als `call_test=true` bei GET und in `_meta` der MCP-Aufrufe, sobald ein Gespräch als Testsitzung läuft; sonst fehlt es. Gesetzt wird es mit den Testsitzungen eines späteren Releases, der Umschlag ist schon vorbereitet.
- **GET-Werkzeuge bekommen die neuen Angaben als Parameter** `call_agent_ref`, `call_external_ref`, `call_direction`, `call_channel` und `call_test`. Das Präfix verhindert Zusammenstöße mit eigenen Argumenten wie `direction` oder `channel`; schickt das Modell selbst einen dieser Parameter mit, wird er verworfen.
- **Anrufkontext für MCP-Server, je Server einschaltbar.** Neues Feld `callContext` am MCP-Server: `none` (Vorgabe) schickt nichts, `ids` die Kennungen samt Richtung und Kanal, `full` dazu die Rufnummern. Der Kontext steht in `_meta` jedes Tool-Aufrufs unter `com.jungherz.voice-office-hub/call`, einem Schlüssel nach der Regel der MCP-Spezifikation. Das Kennzeichen einer Testsitzung geht in jeder Stufe mit. Im Agent-Formular steht die Auswahl im Dialog des MCP-Servers („Anrufkontext an den Server senden“).

### Fixed

- **Zwei Agenten mit derselben MCP-URL, aber verschiedenen Kopfzeilen teilten sich die Werkzeugliste.** Der Zwischenspeicher der Liste hatte nur die URL als Schlüssel, ein Agent sah damit bis zu fünf Minuten lang die Werkzeuge eines anderen Schlüssels oder Mandanten. Jetzt gehören die aufgelösten Kopfzeilen als Hash zum Schlüssel; im Speicher liegt dabei kein Geheimnis im Klartext.

## [0.19.5] – 2026-12-23

### Added

- **Abgerechnete Audiozeit je Gespräch (`metrics.ttsAudioSeconds`).** Anbieter, die nach Audiozeit abrechnen und sie je Turn melden, liefern die Sekunden jetzt in den Metriken des Anrufs und damit auch im Ereignis `call.ended`, nicht mehr nur im Log. Heute betrifft das KugelAudio: Der Wert ist die Summe der gemeldeten Sekunden, auf zwei Stellen gerundet, und gleich der Zahl in der Protokollzeile „KugelAudio-Verbrauch laut Anbieter“. Wer nach Zeit abrechnet, muss die Kosten damit nicht mehr aus der Zeichenzahl schätzen. Bei allen anderen Anbietern fehlt das Feld.
- **Grenze:** Einen abgebrochenen Turn (Barge-in, Auflegen mitten in einer Antwort) meldet der Anbieter nicht. Mit solchen Ereignissen ist der Wert eine Untergrenze; ein Gespräch mit `ttsAudioSeconds: 0` bei `ttsCharacters` über null hatte keinen einzigen vollständig gesprochenen Turn.
- **Anruf-Detail:** Das TTS-Badge zeigt die Audiozeit mit an, etwa „TTS 230 Zeichen · 0:16 Audio“.

## [0.19.4] – 2026-12-23

### Changed

- **GlassKit 1.44.5 → 1.46.1: Was schwebt, ist jetzt dunkleres Glas.** Die Leiste am Telefon und am Tablet, Toasts und das seitliche Anruf-Detail an Tablet und Desktop dimmen den Inhalt darunter ab, im hellen Theme hellen sie ihn auf, statt ihn hell durchscheinen zu lassen. Am deutlichsten wird das beim Anruf-Detail im dunklen Theme: Bisher lag die Schrift auf milchig hellem Glas, jetzt auf dunklem, mit viel mehr Kontrast. Die Beschriftungen der Leisten sind kräftiger, unter dem aktiven Eintrag liegt eine eigene Scheibe. Im dunklen Theme liegt die gewählte Zeile der Seitenleiste und der Abschnittsliste im Agent-Formular auf Rauchglas mit Rand.
- **Weniger Transparenz, wenn das System es verlangt.** Ist in macOS „Transparenz reduzieren“ eingeschaltet oder sind in Windows die Transparenzeffekte aus, erscheint die Oberfläche deckend.
- Eine eigene Regel entfällt, weil GlassKit Icons in Primärknöpfen jetzt selbst als Linien zeichnet. Das seitliche Sheet blendet wie in GlassKit beim Erscheinen selbst ein, nicht sein Overlay.
- Im Vergleich vorher/nachher an Telefon, Tablet und Desktop in beiden Themes, mit fünf Ansichten, Kalender, Anruf-Detail und Toast, blieben alle Positionen und Größen gleich. Geändert hat sich nur das Aussehen der genannten Teile, das Anruf-Detail am Telefon ist pixelgleich. Der Stand der Oberfläche ist neu, nach dem Update erscheint einmal „Neu laden“.

### Fixed

- **Zwei Tests hingen von ihrer Umgebung ab.** Der Test, ob eine hängende Abfrage der Anrufersprache den Anrufaufbau aufhält, verließ sich darauf, dass etwas anderes die Ereignisschleife wach hält. Die Frist von 200 ms läuft absichtlich auf einem Timer, der den Prozess nicht festhält. Fehlte dieser Halt, brach der Test-Runner die übrigen 38 Tests der Datei ab, auch auf dem unveränderten Stand 0.19.3. Jetzt hält der Test die Schleife selbst. Der Test zum Overlay-Hook lief unter starker Last in seine eigene Frist von 500 ms und sah deshalb den gespeicherten Agenten. Seine Frist beträgt jetzt 2 s, den Timeout-Pfad prüft weiterhin ein eigener Test mit 60 ms. Am Code der Engine ändert sich nichts.

## [0.19.3] – 2026-12-22

### Changed

- **Oberfläche, Web-Widget und API-Doku kommen komprimiert.** CSS, JavaScript und Seiten gehen mit Brotli oder gzip hinaus, je nachdem, was der Browser anbietet. Bisher kamen sie unkomprimiert, und ob ein Proxy davor packt, entscheidet bei einer Appliance der Betreiber. Der Stand der Oberfläche, den der Service Worker beim ersten Besuch und bei jeder neuen Version komplett lädt, schrumpft von 603 auf 147 KB. Am meisten bringt es beim Web-Widget auf fremden Websites, denn dort hilft kein Service Worker: Beim ersten Öffnen lädt es 207 statt 901 KB, weil sip.js aus 191 Modulen besteht. Die API-Doku unter `/docs` lädt 473 statt 2.090 KB.
- Jede Datei wird je Verfahren einmal gepackt und kommt danach aus dem Speicher; alle 101 Dateien ab 1 KB brauchten im Test zusammen gut 100 ms. Das geschieht im Admin-Prozess, nicht in der Telefonie. Eine neue Abhängigkeit gibt es nicht (`src/admin/compress.ts` mit `node:zlib`).
- **Nie komprimiert** werden `/api/**`, denn aus der komprimierten Größe einer Antwort mit Geheimnis und Eingaben von außen ließe sich das Geheimnis erschließen (BREACH), ebenso der Transkript-Strom, `/ws`, Teilabrufe wie die Aufnahmen, 304, Fehlerseiten, Bilder und Dateien unter 1 KB. Die Liste nennt, was gepackt wird, nicht was ausgenommen ist: Eine neue Route bleibt unkomprimiert, bis sie dort eingetragen ist.
- Der Stand der Oberfläche bleibt derselbe, denn keine ihrer Dateien hat sich geändert: Nach dem Update erscheint kein Hinweis „Neu laden“.

## [0.19.2] – 2026-12-21

### Changed

- **Kein Vergrößern mehr auf Telefon und Tablet.** Die Oberfläche lässt sich weder mit zwei Fingern noch per Doppeltippen vergrößern, und beim Tippen in ein Feld zoomt Safari nicht mehr hinein. Der Viewport sagt `maximum-scale=1, user-scalable=no`. Safari auf iPhone und iPad hält sich beim Vergrößern mit zwei Fingern nicht daran, dort fängt `webui/js/no-zoom.js` die Gesten ab, und zwar nur auf Geräten mit Touchscreen: Am Mac bleibt das Vergrößern per Trackpad. Der Zoom der Bedienungshilfen des Systems wirkt weiter.
- **Dieselbe Schriftgröße im Hoch- und Querformat.** Safari auf dem iPhone rechnete die Schrift nach dem Drehen ins Querformat hoch, `text-size-adjust: 100%` hält sie jetzt fest.
- **GlassKit 1.44.0 → 1.44.5.** Sichtbar wird davon nur die dunklere Schrift auf den hellen Zweitknöpfen im dunklen Theme, mit einem Kontrast von mindestens 4,5:1. Zwei eigene Regeln entfallen, weil GlassKit das jetzt selbst erledigt: dass `hidden` den Live-Punkt der Navigation ausblendet und dass die schwebende Leiste am Telefon ohne `transform` zentriert ist. Der Hintergrund `.glass-bg` scrollt nicht mehr für sich (`overflow: clip`). Im Vergleich vorher/nachher an Telefon, Tablet und Desktop blieben alle Ansichten sonst pixelgleich.

### Fixed

- **Am Tablet ließ sich die Seite um 32 px verschieben.** Der Innenabstand der Schale kam zur Fensterhöhe hinzu, die Navigationsleiste und der Inhalt endeten unter dem Fensterrand, der Knopf zum Abmelden war angeschnitten. Jetzt passt die Schale ins Fenster.

### Gemessen

**KugelAudio nach dem Update des Anbieters.** Dieselben Sätze wie am 2026-12-08, dazu weitere Abkürzungen: „z. B.", „Min." und „seit 1998" spricht KugelAudio jetzt richtig, Termine, Beträge und Rufnummern weiterhin. Offen bleiben Wochentage und Monate als Abkürzung („Mo.", „Jan."), „bzw.", das wie „bezüglich" klingt, und ein Jahr ohne „im Jahr" oder „seit" davor. Die Einzelheiten stehen in `docs/tts-provider.md` im Abschnitt „Zahlen, Daten, Abkürzungen".

## [0.19.1] – 2026-12-08

### Added

**Hinweis auf neue Versionen der Oberfläche.** Liegt auf dem Server ein neuer Stand der Oberfläche, lädt ihn der Service Worker im Hintergrund vollständig, und oben erscheint „Neue Version von Voice-Office-Hub“ mit dem Knopf „Neu laden“. Ein Klick lässt den neuen Stand übernehmen und lädt die Seite neu; „Später“ verwirft den Hinweis, den neuen Stand gibt es dann, sobald alle Fenster der Oberfläche geschlossen sind. Nachgesehen wird beim Laden, wenn die Oberfläche wieder in den Vordergrund kommt, und stündlich, solange sie sichtbar ist: Die Live-Ansicht bleibt mitunter tagelang auf einem Bildschirm offen.

### Changed

- **Die Oberfläche startet aus einem geschlossenen Stand (Cache-first).** Seite, Code, Stile und die Dateien von Hybrids und GlassKit kommen aus dem Cache, ohne jede Datei einzeln beim Server nachzufragen. Der Worker lädt beim Installieren alle Dateien eines Stands oder keine und liefert nur aus diesem Stand; ein Mischstand aus neuem und altem Code entsteht nicht mehr. Ohne Verbindung zum Server startet die Oberfläche trotzdem, nur die Daten fehlen dann. `/api/**`, die API-Doku unter `/docs` und das Web-Widget laufen weiter am Cache vorbei.
- **Version und Dateiliste setzt der Server ein.** `GET /sw.js` liefert die Vorlage `webui/sw.js` mit einer Version aus der Prüfsumme über Pfad und Inhalt aller Dateien des Stands (`src/admin/serviceWorker.ts`). Den Cache-Namen von Hand hochzuzählen entfällt: Jede Änderung an einer Datei der Oberfläche und jedes Update von GlassKit oder Hybrids ergibt einen neuen Stand, Änderungen am Web-Widget oder am Entwurf nicht. Im Container wird der Stand einmal gebildet, lokal bei jedem Abruf.
- Beim ersten Aufruf nach dem Update übernimmt der neue Worker einmalig sofort und löscht `vh-shell-v28`, denn die Seiten des alten Workers kennen den Hinweis noch nicht. Ab dann wartet jeder neue Stand auf „Neu laden“.
- Bestätigungen und der Hinweis teilen sich einen Toast. Er liegt im Top Layer und damit auch über offenen Dialogen; eine Bestätigung ersetzt den Hinweis kurz, danach kommt er wieder.

### Gemessen

**KugelAudio in echten Anrufen.** Vier Testanrufe über die native Kaskade mit KugelAudio `kugel-3.5`, zusammen 17 Antworten des Agenten: erster Ton nach 101 ms im Median (88–165 ms), Antwortzeit vom Satzende des Anrufers bis zum ersten Ton 544 ms im Median, 14 von 17 Antworten unter 0,75 s. Laut Abrechnung des Anbieters kostete die Sprachausgabe 3,73 ct je Gesprächsminute, mit STT und LLM rund 4,5 €-ct, und lag damit innerhalb der bisherigen Schätzung von 3,9–4,9 €-ct. Die Werte stehen in `docs/tts-provider.md`; die READMEs nennen KugelAudio jetzt ausdrücklich als EU-Option.

## [0.19.0] – 2026-12-08

### Changed

**Neue Admin-Oberfläche.** Alle Ansichten sind nach einem neuen Gestaltungsentwurf neu aufgebaut und richten sich nach vier Geräteklassen. Am Telefon (unter 768 px) liegt die Navigation als schwebende Leiste unten, am Tablet (unter 1200 px) als beschriftete Leiste links, Details öffnen dort als Sheet. Am Desktop steht eine feste Seitenleiste; ist die Arbeitsfläche breit genug, bekommt die Agentenliste im Formular eine eigene Spalte. Maßgeblich ist die Breite der Arbeitsfläche, nicht die des Fensters.

- **Dashboard:** Kacheln, Anrufe pro Tag, Verteilungen nach Status und Agent, am Desktop eine Spalte mit laufenden und letzten Anrufen. Zeitraum 7 oder 30 Tage.
- **Live:** laufende Anrufe als Karten mit der letzten Äußerung, sekündlich tickender Dauer und den Knöpfen „Details“ und „Beenden“ (mit Rückfrage). Die Liste lädt alle drei Sekunden nach; ein roter Punkt am Menüpunkt „Live“ zeigt in jeder Ansicht, dass gerade Anrufe laufen.
- **Agents:** Karten mit Rufnummern, Stimme, Sprache und den Anrufen der letzten sieben Tage, am Telefon eine Liste. Suche über Name und Nummer, Filter nach Status.
- **Agent-Formular:** acht Blöcke (Identität & Nummern, Begrüßung & Sprache, System-Prompt, Stimme, Ansagen, Weiterleitung & Tools, Web-Widget, Gedächtnis & Aufnahme), am Desktop mit Blocknavigation, sonst als Akkordeon. Daneben steht ein Überblick mit den Kennzahlen der letzten sieben Tage und den letzten Anrufen. Neu sind die Hörprobe der eingestellten Stimme, Speichern mit Cmd/Strg+S und eine Rückfrage, bevor ungespeicherte Änderungen verloren gehen: beim Wechsel der Ansicht, beim Abmelden, bei Zurück im Browser und beim Schließen des Tabs. Klonen, übersetzte Ansagen, Testanruf im Browser und Löschen liegen im Menü „Weitere Aktionen“; ein Klon startet inaktiv, ohne Rufnummern und ohne Web-Widget.
- **Anrufe:** Tabelle (am Telefon eine Liste) mit Filter nach Modus, Zeitraum im Kalender (Tage mit Anrufen sind markiert), Suche nach Rufnummer, „web“ oder Agent-Name, sortierbaren Spalten und Seiten zu je zehn Anrufen. Das Anrufdetail öffnet als Sheet über der Liste, Zurück im Browser schließt es.

Wo der Entwurf Kosten zeigt (vierte Dashboard-Kachel, letzte Spalte der Anrufe), steht die Antwortzeit. Pro Anruf liegen nur Mengen vor (Zeichen, Tokens, Sekunden), keine Preise; eine Kostenzahl aus geschätzten Tarifen sähe genauer aus, als sie ist.

- **GlassKit Elements entfällt.** Die Ansichten rendern ins Light DOM und nutzen die CSS-Klassen von GlassKit direkt. Die Abhängigkeit `@jungherz-de/glasskit-elements` und ihre Auslieferung unter `/vendor` sind entfernt, ebenso die alten Module für Tab-Bar, Formatierung, Symbole und das Anrufdetail als eigene Seite. Der Shell-Cache des Service Workers steht auf `vh-shell-v28`.
- Die Screenshots im README zeigen die neue Oberfläche im Desktop-Layout, aufgenommen mit Testdaten.

### Added

- `GET /api/stats/overview` und `GET /api/stats/agents` liefern die Kennzahlen eines Zeitraums (`from`/`to` oder `days`, Tagesgrenzen in der Zeitzone `tz`) für Dashboard, Agentenkarten und den Überblick im Formular.
- `GET /api/requests` filtert zusätzlich nach Zeitraum (`from`, `to`), Agent (`agentId`) und Suchbegriff (`q`), sortiert nach `sort`/`dir` und liefert mit `withLast=true` die letzte Äußerung je Anruf. `status=ended` fasst alle beendeten Anrufe zusammen. `GET /api/requests/days` nennt die Tage mit Anrufen in einem Zeitraum.
- `POST /api/requests/:id/hangup` beendet einen laufenden Anruf, indem es den Kanal des Anrufers über ARI auflegt. Die Engine verbucht das wie ein Auflegen des Anrufers; Transkript und Abschluss laufen regulär.
- `POST /api/tts/preview` liefert eine Hörprobe als WAV: die Begrüßung (höchstens 300 Zeichen) mit genau der eingestellten Stimme, gebaut wie im Anruf und in der Abtastrate der Telefonie. Fiele der Bau mangels Schlüssel oder Stimme auf Aura zurück, kommt ein Fehler statt der Ersatzstimme. Ein leeres Modell ersetzt der Server wie im Anruf durch den Default.

### Fixed

- **KugelAudio ohne Stimm-ID fiel still auf Aura zurück.** Das Formular belegte beim Wechsel auf KugelAudio keine Stimme vor, der Anruf klang dann nach Aura. Jetzt spricht ohne ID die erste kuratierte Stimme des Katalogs, und das Formular belegt beim Anbieterwechsel die erste Stimme in der Sprache des Agenten vor.
- **Legt der Anrufer auf, während ein Weiterleitungsziel klingelt, hört das Klingeln sofort auf.** Bisher klingelte das Ziel bis zum Timeout weiter, und wer abnahm, landete in einem Gespräch, das es nicht mehr gab. Die Ansage „Weiterleitung fehlgeschlagen“ geht in diesem Fall nicht mehr an die schon geschlossene Session.
- Die Logzeile „Sprechrate gemessen“ nennt den Anbieter, der tatsächlich spricht. Nach einem Rückfall stand dort der eingestellte Anbieter, obwohl die Rate von Aura stammte.

## [0.18.6] – 2026-12-08

### Changed

- **GlassKit 1.22.2 → 1.44.0 und GlassKit Elements 1.22.3 → 1.44.0**, ohne Umbau der Oberfläche. Sichtbar ändern sich nur Details: Fokusringe an allen Bedienelementen, Badges und Knöpfe ohne Zeilenumbruch, kräftigere Bedienelemente auf Karten, Statusmeldungen ohne Lücke vor dem Text.
- **Kleine Knöpfe in einer Zeile tragen jetzt `auto`.** In GlassKit 1.44 hat jeder Knopf seitlichen Innenabstand, in 1.22 nur einer mit `auto`. Ohne Anpassung wurde etwa „← Zurück" im Kopf des Agenten-Formulars breiter, sein Text brach auf zwei Zeilen um und drückte den Titel zusammen. Reine Symbolknöpfe (Duplizieren, Header entfernen) sind quadratisch (`size="sm icon"`) und haben einen zugänglichen Namen. Die drei Knöpfe des Web-Widgets umbrechen auf schmalen Bildschirmen als Zeile.
- **Die Screenshots im README zeigen die aktuelle Oberfläche** (Dashboard, Agents, Agent bearbeiten, Anruf-Detail), aufgenommen mit Testdaten.

### Fixed

- **Die Tab-Bar flackert beim Ansichtswechsel nicht mehr** ([#4](https://github.com/JUNGHERZ/Voice-Office-Hub/issues/4)). Der Wechsel lief über eine View Transition; währenddessen zeigt der Browser nur Abbilder, und die Inhaltsspalte lag als benannte Gruppe über der schwebenden Leiste, deren `backdrop-filter` nichts mehr hinter sich hatte. Jetzt blendet nur die neue Ansicht per CSS in 220 ms ein, die Leiste bleibt echte Oberfläche. Unter „Bewegung reduzieren" wechselt die Ansicht ohne Einblenden. Der Shell-Cache des Service Workers steht auf `vh-shell-v27`.

## [0.18.5] – 2026-12-08

### Added

**KugelAudio (elbic) als TTS-Anbieter.** Im Agenten-Panel wählbar wie die übrigen Stimmen (`speak.provider: "kugelaudio"`, nur native Kaskade), mit zehn kuratierten deutschen Stimmen, Modell `kugel-3.5` (Default) oder `kugel-3` und dem Regler für das Sprechtempo. Jede weitere Stimme lässt sich über ihre ID im Freitextfeld eintragen; die vollständige Liste liefert `GET /api/tts/voices?provider=kugelaudio` live vom Anbieter, optional gefiltert mit `&language=de`. Im Bench kam der erste Ton nach 149 ms (am selben Tag: Azure 176 ms, ElevenLabs Flash 251 ms). Der Betreiber sitzt in Berlin; die Engine spricht standardmäßig den EU-Host `wss://api.eu.elbic.com` an, `KUGELAUDIO_BASE_URL` schaltet bei Bedarf auf den globalen Host um.

Der Adapter nutzt den nativen Streaming-Endpoint statt der angebotenen ElevenLabs-kompatiblen Schicht. Nur dort bleibt die Verbindung über den ganzen Anruf offen, nur dort gibt es ein verlässliches Turn-Ende, und ein Barge-in bricht die Synthese serverseitig ab, ohne neu zu verbinden. Audio-Frames, die nach dem Abbruch noch eintreffen, verwirft er, bis der Server den Abbruch bestätigt.

Abgerechnet wird bei KugelAudio erzeugte Audiozeit (0,0525 € je Minute), nicht Zeichen. Der Adapter schreibt deshalb am Anrufende die Abrechnung des Anbieters ins Log (Audiosekunden, Cent); `metrics.ttsCharacters` zählt wie bisher die gesendeten Zeichen.

**Zahlen, Daten und Rufnummern im Vergleich.** `docs/tts-provider.md` hat einen neuen Abschnitt mit einer Messung über zehn typische Sätze. KugelAudio und Azure lesen Termine, Uhrzeiten, Beträge und Telefonnummern richtig. ElevenLabs Flash und Turbo verzählen sich dabei; dort bleibt die Prompt-Regel nötig, Zahlen ausgeschrieben zu formulieren. KugelAudio löst Abkürzungen wie „z. B." nicht auf, die Regel „keine Abkürzungen" gehört bei diesem Anbieter in den Prompt.

### Changed

- Das TTS-Bench (`npm run tts-bench`) misst KugelAudio mit und beschreibt jetzt, was seine TTFA enthält: Bei WebSocket-Adaptern ist der Verbindungsaufbau beim Start der Uhr schon erledigt, bei HTTP-Adaptern nicht.

## [0.18.4] – 2026-12-08

### Security

- **Abhängigkeiten aktualisiert.** `npm audit` meldet für die Produktionsabhängigkeiten statt 28 Funden (5 kritisch, 11 hoch) noch 9, alle im Unterbau von `ari-client` (siehe Grenzen).
- `@fastify/static` 9 → 11: schließt einen Path-Traversal-Bypass von Routen-Guards und einen Authorization-Bypass über nicht-kanonische URL-Pfade. Dateien und Verzeichnisse mit führendem Punkt liefert die Admin-UI nicht mehr aus (`404`).
- `@modelcontextprotocol/sdk` 1.29 → 1.32.2, weiterhin exakt gepinnt: u. a. begrenzte HTTP-Bodies, an die Sitzung gebundene Tasks, keine Credentials an fremde Autorisierungsserver. Verhaltensänderung: Der MCP-Client folgt Weiterleitungen nur noch innerhalb desselben Ursprungs — ein MCP-Server, dessen Endpoint auf einen anderen Host umleitet, wird mit seiner finalen URL eingetragen.
- Innerhalb der bestehenden Versionsbereiche: `fastify` 5.12.8 (Validierungs- und Auth-Bypässe), `mongoose` 8.24.12 (`sanitizeFilter`-Bypässe, Prototype Pollution), `ws` 8.23.1 (Pong-DoS), dazu `undici`, `proxy-addr`, `fast-uri`, `find-my-way`, `body-parser`, `hono` und `zod`. Die Mindestversionen in `package.json` sind entsprechend angehoben.
- **Docker-Image auf Node 22 LTS.** Node 20 erhält seit dem 30.04.2026 keine Sicherheitsupdates mehr. Build- und Laufzeit-Stage nutzen Node 22, `engines.node` ist `>=22`.

### Grenzen (bewusst)

- **`ari-client` bleibt vorerst.** Die übrigen neun Funde (`request` ohne verfügbaren Fix, `form-data`, `qs`, `tough-cookie`, `uuid`, `cookiejar`) stecken in seinem veralteten HTTP-Unterbau. Er spricht ausschließlich mit dem Asterisk im selben Container (`ARI_URL`, Standard `http://127.0.0.1:8088`); die betroffenen Pfade — Weiterleitungen, Multipart, Cookies — wären nur über Antworten dieses Asterisk erreichbar. Ersetzt wird er durch einen schlanken eigenen ARI-Client in einem eigenen Release mit Testanruf.

## [0.18.3] – 2026-10-10

### Added

**Web-Anrufe begrüßen in der Browsersprache des Besuchers.** Ein Web-Anruf hat kein Anrufer-Profil, weil sich sein Identifikator nie wiederholt — die Begrüßung lief deshalb immer in der Standardsprache. Jetzt sendet das Widget beim Holen der Sitzung `navigator.language` mit (ersatzweise gilt der `Accept-Language`-Header desselben Aufrufs), die Sprache reist mit dem Anruf-Token, und die Engine nutzt sie wie ein Profil: Begrüßung und Ansagen in dieser Sprache, sofern ihre Übersetzung existiert (`metrics.priorSource: "browser"`). Ein Profil hätte Vorrang, und es gilt nur für Agenten mit `language: "multi"` — ein einsprachig eingestellter Agent würde sonst englisch begrüßen und danach einer auf Deutsch gestellten Erkennung zuhören. Ein Vermittler-Backend kann die Sprache seines Besuchers als `lang` an `POST /api/widget/session` übergeben.

**Die Gesprächssprache wird bei jedem Anruf erfasst.** Bisher schrieb nur der Localizer `request.language`, und der ruht bei einsprachigen Agenten und kommt bei kurzen Gesprächen nicht zum Zug. In einer produktiven Installation trug deshalb nur gut ein Viertel der Gespräche eine Sprache (125 von 458; 22 von 33 Agenten stehen auf `language: "de"`). Jetzt schätzt der Stopwort-Scorer am Gesprächsende über den gesamten Anrufertext, synchron und ohne LLM-Aufruf. `metrics.languageSource` nennt die Herkunft (`localizer` oder `scorer`), im Anruf-Detail steht eine Schätzung als `≈ de`. Eine Schätzung steuert nichts — Profil und Vorübersetzung lernen weiterhin nur aus bestätigten Sprachen —, sie liefert die Datenbasis für die Frage, ob eine Vorbelegung auch dort tragen würde.

**Übersetzte Ansagen lassen sich im Admin korrigieren und vorab anlegen.** Jede Übersetzung ist im Modal direkt editierbar und wird beim Verlassen des Feldes gespeichert (`PUT /api/agents/:id/translations/:lang`). Eine Korrektur gilt als aktuell, bis jemand das Original ändert; „Neu erzeugen" füllt nur fehlende und veraltete Einträge und lässt sie stehen. „Sprache anlegen" übersetzt den Katalog vorab in eine weitere Sprache — vorher entstand eine Übersetzung erst nach dem ersten Anruf in ihr, sodass genau dieser Anrufer nie passend begrüßt wurde.

### Changed

- `POST /api/agents/:id/translations/:lang/regenerate` legt eine noch unbekannte Sprache an und prüft das Kürzel: kein Sprachkürzel oder die Ausgangssprache selbst ergeben `400` statt eines stillen „ok".
- Im Übersetzungs-Modal unterscheidet das Badge „fehlt" von „veraltet"; Fehler und Rückmeldungen erscheinen im Modal statt verdeckt hinter ihm.
- Service-Worker-Cache auf `vh-shell-v26`.

### Grenzen (bewusst)

Aus dem Folge-Issue zur Begrüßung in der Anrufersprache bleiben zwei Punkte offen, beide an den Daten einer produktiven Installation geprüft (990 Anrufe in sieben Wochen):

- **Keine Vorbelegung aus Ländervorwahl oder SIP-`Accept-Language`.** Fünf Anrufe kamen aus dem Ausland (Format `00`+Ländervorwahl), keiner davon war ein fremdsprachiges Gespräch; die beiden fremdsprachigen kamen von deutschen Nummern, wo nur das Anrufer-Profil hilft.
- **Keine eigene Stimme je Sprache.** Alle Agenten dort sprechen mit mehrsprachigen Stimmen (Azure *Multilingual*); ElevenLabs deckt dasselbe ab.

## [0.18.2] – 2026-10-10

### Added

**Die LLM-Mengen je Anruf waren eine Untergrenze — zwei Posten, die beim Anbieter anfallen, fehlten in `metrics`.** Wer mit `llmPromptTokens` und Co. die Rechnung nachbaute, kam zu niedrig heraus.

- **`metrics.llmCacheWriteTokens`**: Token, die beim Anbieter neu in den Prompt-Cache geschrieben wurden. Der Stream lieferte den Wert längst (`prompt_tokens_details.caching_tokens`), er landete aber nur im Debug-Log. Wie die Cache-Treffer ist er eine **Teilmenge** von `llmPromptTokens`. Bei Claude kostet das Anlegen rund 125 % des Eingabepreises; ohne das Feld rechnet man diese Token zum Normalpreis. Mit `LLM_PROMPT_CACHE` und einem Präfix über der Mindestlänge fällt das in der Regel in jedem Anruf an, im ersten Turn. Gegen den echten Router geprüft (Bedrock Haiku 4.5, EU): Der erste von zwei gleichen Aufrufen meldete 13.813 geschriebene Token, der zweite 13.813 Treffer, beide Male bei 13.825 Prompt-Token.
- **`metrics.llmAbortedRequests`**: Streams, die vor ihrem Ergebnis endeten — verworfene Spekulation (`NATIVE_EAGER_EOT`), Barge-in mitten in der Generierung, eine eingeschobene Ansage, und ein Stream, der beim Auflegen noch lief. Für den letzten Fall zählt ein laufender Stream schon beim Abgreifen: Der Teardown liest den Verbrauch unmittelbar vor `close()`, und erst `close()` bricht ihn ab. Der Anbieter berechnet die Eingabe und die bis dahin erzeugte Ausgabe, meldet für einen abgebrochenen Stream aber keine Mengen; bisher gab es nicht einmal eine Anzahl. Schätzung der Eingabe: `llmAbortedRequests × llmPromptTokens / llmRequests`.

Beide Felder stehen nur dort, wo der Wert größer null ist, wie `llmErrors` und `llmFallbacks`. Alle Verbrauchsfelder sind jetzt in `docs/configuration.md` unter „LLM-Verbrauch je Anruf" beschrieben, samt der Formel für den Anteil zum Normalpreis.

### Changed

- **Jeder LLM-Versuch wird an einer Stelle verbucht** — geglückt, abgebrochen oder gescheitert —, in `streamOverChain` und im selben Schritt, in dem der Stream die Laufend-Zählung verlässt. Geglückte Runden verbuchte bisher der Aufrufer erst nach dem `await`; ein Abgreifen genau dazwischen hätte den Stream in keiner Zahl gesehen.

### Grenzen (bewusst)

- **Keine Aufschlüsselung nach Ursache.** Getrennte Zähler für Spekulation und Barge-in lägen nahe, um die Trefferquote der Spekulation je Anruf auszuwerten. Die liefert eine Abbruchzahl aber nicht: Eine Spekulation, die vor ihrer Verwerfung schon fertig war, ist ein gewöhnlicher Aufruf mit Mengen und kein Abbruch. Für die Trefferquote bräuchte es eigene Zähler für Treffer und Fehlschläge.
- **Nur die Gesprächsrunden.** Begrüßungs-Prompt, Laufzeit-Übersetzung und Summary laufen über eigene Aufrufe und melden weiterhin keine Mengen.

## [0.18.1] – 2026-10-10

**GlassKit auf 1.22.2 und GlassKit Elements auf 1.22.3 angehoben** (von 1.11.0 / 1.12.0). Dazwischen liegen elf Minor-Versionen; für die Admin-UI tragen vor allem der native Dialog, der sichtbare Disabled-Zustand und die Wertübernahme von `<glk-select>`. Vieles Weitere (Rechts-nach-links, Druckansicht, Dichte-Preset, Kalender, Bottom-Sheet, Empty-States) bleibt hier vorerst ungenutzt.

### Fixed

- **Offene Modals lagen unter der Tab-Bar, und ihr Glas blurrte den Hintergrund nicht.** Der Formulartext hinter dem Dialog schien durch und überlagerte dessen eigenen Text — am deutlichsten im Tool-Editor. Das Overlay lag in der Inhaltsspalte, die wegen ihres `view-transition-name` einen eigenen Stapelkontext bildet; gegen die Tab-Bar (`z-index: 50`) kam es von dort nicht an. Seit Elements 1.20.0 ist `<glk-modal>` ein nativer `<dialog>` (`showModal()`) im Top-Layer: außerhalb jedes Stapelkontexts, damit über der Tab-Bar und mit wirksamem Blur. Dazu kommen Fokusführung in den Dialog und zurück, Escape und eine inerte Seite dahinter. Geprüft per Headless-Chrome: An der Position der Tab-Bar liegt bei offenem Dialog jetzt das Overlay, vorher lag dort der Reiter.
- **Deaktivierte Buttons sahen aus wie aktive.** GlassKit 1.21.2 dimmt sie; damit trägt auch der Pager der Anrufliste seinen Zustand: „Zurück" auf der ersten und „Weiter" auf der letzten Seite sind deaktiviert statt wirkungslos klickbar.
- **Die Filter-Chips der Anrufliste waren nur per Maus bedienbar.** Es waren Badges mit angeschraubtem `onclick` und `cursor: pointer`, den aktiven Filter markierte `variant="primary"`. Jetzt `interactive` und `selected` (Elements 1.13.0): echte Buttons mit Fokusring und Tastaturbedienung, der aktive Filter wird als `aria-pressed` angesagt.
- **Das Feld „Widget-Key (server-verwaltet)" ließ sich bearbeiten.** `readonly` erreichte das innere Eingabefeld erst mit Elements 1.22.0; gespeichert wurde eine Änderung zwar nie, sie sah aber so aus.

### Changed

- **Selects binden ihren Wert direkt im Template.** Der `observe`-Block im Agent-Formular, der nach jedem Render die `value`-Attribute aller Selects über eine ID-Liste nachzog, ist entfallen: Seit Elements 1.22.0 bleibt ein als Property gesetzter Wert erhalten, auch solange `<glk-select>` seine Optionen noch nicht übernommen hat. Ein neuer Select braucht damit keinen Eintrag in einer separaten Liste mehr, und die Sonderfälle für leere Werte („Automatisch erkennen", „eigene Stimm-ID") fallen weg.
- **Die Editor-Modals sind breiter** (Stimm-Einstellungen, übersetzte Ansagen, HTTP-Tool, MCP-Server): 560 px statt GlassKits Dialog-Default von 340 px, über das neue Token `--gl-modal-max-width`. Bei 340 px waren die Header-Zeilen des Tool-Editors auf „authorizat" und „Bearer ${ENV:C" abgeschnitten. Die Formulare darin stehen linksbündig wie das Hauptformular; der Lösch-Dialog bleibt schmal.
- **Veraltete Übersetzungen tragen ein Warning-Badge** (neu in GlassKit 1.18.0) statt „⚠ veraltet" als Text.
- Nebenwirkungen des Upgrades ohne eigenen Code: Toggles stehen etwas enger (der Platz für Unterlängen entfällt), Listenzeilen ohne Icon sind 56 statt 60 px hoch, und der Pfeil der Selects ist im hellen Theme sichtbar.
- Service-Worker-Cache auf `vh-shell-v25`, damit installierte Apps die neuen Vendor-Dateien laden.

Geprüft mit einem Vorher/Nachher-Vergleich in Headless-Chrome (Telefon hell und dunkel, Desktop): Dashboard, Listen, Agent-Formular und Anruf-Detail rendern pixelgleich zum reinen Paket-Upgrade, die Abweichungen liegen nur in den Editor-Modals, am Pager und an den Chips. Ein Interaktionstest deckt die Select-Werte ab (Laden, Provider-Wechsel samt erzwungenem Rückfall auf Deepgram, gemerkte Stimme, Tool-Methode über Übernehmen und erneutes Öffnen, Sprachwahl im Übersetzungs-Modal), dazu die Chips per Maus und Tastatur und die Grenzen des Pagers.

## [0.18.0] – 2026-09-13

### Added

**Modellketten: `LLM_MODEL`, `SUMMARY_MODEL`, `LOCALIZE_MODEL` und `agent.think.model` dürfen kommagetrennt mehrere Modelle tragen** — erste Stufe primär, danach die Ausweichstufen in dieser Reihenfolge. Fällt eine Stufe aus (HTTP-Fehler, Zeitüberschreitung, Netzabbruch), übernimmt die nächste und das Gespräch läuft weiter. Eine Angabe ohne Komma verhält sich exakt wie vorher.

```
LLM_MODEL=sference/deepseek-v4.1-flash,sference/deepseek-v4-flash-0731,bedrock/claude-haiku-4-5@eu-central-1
```

**`LLM_FIRST_TOKEN_TIMEOUT_MS` (Default 2000) — ohne ihn wäre die Kette halb wirkungslos.** Der gefährlichste Ausfall ist nicht der Fehler, sondern der Anbieter, der die Verbindung annimmt und dann hängt: Er wirft nie etwas, und ohne Fehler weicht niemand aus — der Anrufer hört unbegrenzt Stille. Der Wächter deckt Verbindung, Header und das erste Delta ab und wird beim ersten Token entschärft; ein danach langsam weiterlaufender Stream wird nicht abgeschnitten. `0` schaltet ihn ab.

**Zwei neue Metriken machen einen Anbieterausfall im Anrufprotokoll sichtbar** (`metrics.llmErrors`, `metrics.llmFallbacks`). Bisher endete ein Anruf mit ausgefallenem LLM als regulärer `call.ended`, und nur eine Logzeile hätte davon gewusst. `metrics.llmModel` trug schon immer das *tatsächlich* benutzte Modell — bei einem Wechsel steht dort jetzt die tragende Stufe.

### Changed

- `getUsage()` liefert den Verbrauch jetzt auch dann, wenn **kein** LLM-Aufruf glückte. Vorher fiel der Datensatz genau in dem Fall unter den Tisch, in dem er gebraucht wird: wenn alle Stufen scheitern.
- Der Settings-Builder des Deepgram-Pfads reduziert eine Kette auf ihre erste Stufe und **warnt dabei**. Deepgram ruft den Endpunkt selbst und nimmt genau ein Modell entgegen; eine stillschweigende Reduktion würde eine Absicherung vortäuschen, die dort nicht existiert. Wer auch diesen Pfad absichern will, hinterlegt eine Requesty-Routing-Policy (`policy/<name>`).
- Die Modell-Eigenheiten (`temperature`-Guard, Prompt-Caching-Breakpoint, Cache-Mindestlänge) werten jetzt das **Modell der jeweiligen Stufe** aus, nicht mehr den Rohwert der Variablen. Ohne diese Trennung hätte eine Kette mit Claude als dritter Stufe für ein DeepSeek-Primärmodell fälschlich die Anthropic-Blockform aktiviert — ein 400 mitten im Anruf.

### Grenzen (bewusst)

- **Nach gesprochenem Text wird nicht mehr gewechselt.** Hat die Sprachausgabe bereits einen Halbsatz bekommen, würde eine zweite Stufe den Anrufer mitten im Satz überschreiben; der Turn scheitert dann wie bisher.
- **Ein Abbruch ist kein Ausfall.** Barge-in und Teardown beenden die Kette sofort, statt beim nächsten Anbieter eine Antwort zu bestellen, die niemand mehr hören will.
- **Alle Stufen laufen über denselben Router.** Fällt Requesty selbst aus, hilft die Kette nicht.


## [0.17.0] – 2026-08-26

### Fixed

**Die Sprachnachführung aus 0.15.0 lief in die falsche Richtung — sie hörte auf ihre eigene Ausgabe.** Ein Testanruf mit dem Demo-Agenten „Englischlehrerin" (auf Deutsch begonnen, dann auf Englisch gewechselt) hat es gezeigt: `TurnInfo.languages` meldete **43-mal `de` und kein einziges Mal `en`** — auch nicht für „und I have very, very enjoying my freetime at the evening" (58 Zeichen, überwiegend Englisch).

Der Grund ist der Hinweis selbst: Ein auf `["de"]` gestelltes Modell meldet `de`. Eine Nachführung, die auf dieses Signal hört, kann sich aus einem falschen Hinweis nie befreien.

**Die Richtung ist jetzt umgekehrt.** Autorität ist der Localizer: Er urteilt per LLM über das ganze Gesprächsfenster und ist vom Hinweis unbeeinflusst. Steht sein Befund, zieht der callHandler den Flux-Hinweis über `VoiceAgentSession.setRecognitionLanguage()` nach. Damit entfällt auch die 25-Zeichen-/Zwei-Turn-Regel aus 0.15.0 — sie war ein Ersatz für Autorität, die wir längst haben. `src/native/languageLock.ts` samt Tests ist entfallen.

**Das Veto aus 0.16.0 war zu scharf und hat vermutlich genau den richtigen Wechsel blockiert.** Es liess eine Textabweichung nicht mehr durch, wenn die Erkennung widersprach — nur war deren `de` an dieser Stelle kein Beleg, sondern das Echo des Hinweises. Die Zweitmeinung wird jetzt nur noch weitergereicht, **wenn sie dem eigenen Hinweis widerspricht**: Nur dann hat das Modell seine Vorgabe überstimmt, und nur dann ist es ein unabhängiges Zeugnis.

Offen eingeräumt: Ob das Veto den ursprünglichen Fehler überhaupt verhindert hätte, ist **unbelegt** — als „Yep. Yep." entstand, wurde `languages` noch nicht protokolliert. Die Ursache ist mit 0.14.0 ohnehin an der Wurzel behoben; das Veto bleibt als schmale Absicherung.

### Changed

- Die Veto-Diagnose steht auf `info` statt `debug`. Dieselbe Lehre wie in 0.13.1 — sie ist mir hier ein zweites Mal durchgerutscht, und wieder liess sich am laufenden System nicht ablesen, ob der Mechanismus gegriffen hat.


## [0.16.0] – 2026-08-26

### Fixed

**Eine Fehlerkennung konnte die Gesprächssprache umstellen — und blieb über den Anruf hinaus stehen.** Die Sprachwahl für Filler, Ansagen und das Anrufer-Profil lief vollständig über eine Stopwort-Heuristik auf dem **Transkript-Text**: `observeTurn(text)` → `scoreLanguage(text)` → `switchTo()` → `setLanguage(request)` → nach dem Gespräch `rememberLanguage(profil)`.

Genau dieser Text war die unzuverlässige Grösse. Mit dem alten Hinweis `["de", "en"]` wurden kurze deutsche Äusserungen zu englischen Phantasiesätzen — aus „Ja, ja" wurde „Yep. Yep.". Der Scorer sah darin folgerichtig Englisch, und bei vorbelegter Sprache genügt **ein** klarer Widerspruch zum Umschalten. Ergebnis: Ansagen auf Englisch, „en" am Request — und im Anrufer-Profil, das auf **7 von 15 Agenten** aktiv ist. Der nächste Anruf derselben Nummer wäre englisch begrüsst worden.

Der Anrufer-Turn trägt jetzt die von der Erkennung ermittelte Sprache als Zweitmeinung mit (`conversationText.sttLanguage`). Widerspricht sie dem Text, bewegt eine Textabweichung die Gesprächssprache **nicht** — weder auf dem schnellen Pfad der Vorbelegung noch über die Re-Detection-Hysterese, deren Serie dabei abbricht statt weiterzuzählen.

**Bewusst ein Veto und keine Übersteuerung.** Belegt ist, dass ein Widerspruch zwischen Erkennung und Text ein Warnzeichen ist — nicht, dass die Erkennung im Streitfall recht hat. Das autoritative Urteil bleibt beim LLM-Detect. Ohne Signal (gebündelter `deepgram`-Pfad, ältere Adapter) verhält sich alles unverändert; ein Regressionstest hält das fest.

### Gemessen

Gegenprobe zur Ursache aus 0.14.0, gleicher Agent, gleiche Gesprächsführung:

| | Anrufer-Turns | davon englisch halluziniert |
|---|---|---|
| v0.13.2 mit `["de", "en"]` | 14 | **6** |
| v0.15.1 mit abgeleitetem `["de"]` | 9 | **0** |

Auch die kurzen Beiträge kamen sauber an („Ja.", „Ja, gute Frage."). Zusätzlich bestätigt: Flux befüllt `TurnInfo.languages` bei echter Sprache verlässlich — 70 von 70 Updates mit Text meldeten `de`. Damit steht das Fundament der Sprachnachführung aus 0.15.0.

Nebenbefund: Alle 9 Turn-Entscheidungen des Duplex-Pfads lauteten `terminal-punctuation`. **Die Sprachkorrektur verbessert also auch die Gesprächsführung**, deren Regel auf Satzzeichen beruht — verlässliche Erkennung liefert verlässliche Satzenden.


## [0.15.1] – 2026-08-26

### Changed

Der Messschalter `NATIVE_LOG_TURN_UPDATES` protokolliert zusätzlich die von Flux **erkannte** Sprache (`langs`). Sie trägt die Sprachnachführung aus 0.15.0, war bis hierher aber unbelegt: Im Protokollversuch gegen die echte API stand dort `[]`, weil nur Stille gesendet wurde. Ohne diese Spalte liesse sich am echten Anruf nicht unterscheiden, ob die Nachführung korrekt schweigt oder ob das Feld schlicht leer bleibt.


## [0.15.0] – 2026-08-26

### Added

**Sprachnachführung: der Sprach-Hinweis folgt dem Anrufer.** 0.14.0 leitet den Hinweis aus der Textsprache des Agenten ab — für einsprachige Agenten richtig, für einen bewusst mehrsprachigen aber zu starr. Der Demo-Agent „Englischlehrerin" begrüßt auf Deutsch und wechselt dann absichtlich ins Englische; ein fester Hinweis machte die Erkennung genau dann schlechter, wenn die Übung anfängt.

Meldet Flux über **zwei aufeinanderfolgende lange Turns** eine andere Sprache, wird der Hinweis nachgezogen. Deepgram nennt das „Detect-then-Lock".

**Gegen die echte API verifiziert** statt aus der Doku übernommen (26.08.2026): `{"type":"Configure","language_hints":["en"]}` wird mit `ConfigureSuccess` quittiert, und das nächste `TurnInfo` trägt bereits `languages_hinted: ["en"]` — **kein Neuaufbau, kein taubes Fenster**. Dabei kam auch heraus, dass `TurnInfo` ein `languages`-Feld mitführt: **Flux liefert die erkannte Sprache selbst.** Eine eigene Heuristik wäre schlechter und überflüssig.

Zwei Regeln stammen direkt aus dem Fehler, den die Funktion beheben soll:

- **Kurze Turns zählen nicht** (< 25 Zeichen). Genau dort verhaspelt sich die Erkennung — aus „Ja, ja" wurde „Yep. Yep.". Dürfte so ein Turn umschalten, verstärkte sich der Erkennungsfehler selbst.
- **Einmal reicht nicht.** Erst zwei aufeinanderfolgende Turns derselben fremden Sprache schalten um; ein zwischengeschobener Turn in der alten Sprache bricht die Serie.

### Fixed

- **Ein Protokollfehler von Flux blieb unsichtbar.** Der Server beantwortet eine unverständliche Nachricht mit `Error` und **trennt die Verbindung** (verifiziert: fehlendes `type` → `UNPARSABLE_CLIENT_MESSAGE`, danach Close 1005). Bisher lief das durch den `default`-Zweig; jetzt steht es auf `error`-Pegel im Log, sonst sucht man den Abbruch an der falschen Stelle. Die `Configure`-Nutzlast wird deshalb im Client gebaut und nie durchgereicht — ein Anruf darf nicht an einer Feinjustierung sterben.

### Changed

- `NATIVE_STT_LANGUAGE_LOCK` (Default **an**) als Not-Aus, falls die Umschaltung im Feld flattert.


## [0.14.0] – 2026-08-26

### Fixed

**Kurze deutsche Äußerungen kamen als englische Phantasiesätze zurück — verursacht durch unsere eigene Vorgabe.** Jeder Agent trug `language_hints: ["de", "en"]`, und zwar ohne Feld im Admin-Panel: von niemandem gewählt, nur geerbt. Damit war Flux ausdrücklich gesagt, dass es auch Englisch erwarten soll.

Gemessen am 26.08.2026 (Anruf `1787759851.0`): **6 von 14 Anrufer-Beiträgen kamen als reines Englisch zurück, einer gemischt** — ausschliesslich bei kurzen Äußerungen. Lange deutsche Sätze wurden sauber erkannt, kurze wurden zu `"Yep. Yep."`, `"Nine nine is my discounts."`, `"because..."`. Der Schaden war nicht kosmetisch: Auf `"You all good customer?"` antwortete der Agent mit *„Ja, mir geht's gut"* — die Fehlerkennung hat den Gesprächsverlauf umgelenkt. Nebenbei verfälschte sie die Gesprächsführung des Duplex-Pfads, weil `"Yep. Yep."` ein Satzendzeichen trägt und damit als vollständiger Beitrag gilt.

Der Hinweis wird jetzt **abgeleitet statt gespeichert**: aus `contentLanguage`, also der Sprache von Begrüßung und System-Prompt. Genau ein Hinweis — oder gar keiner, wenn das Modell die Sprache nicht kennt, denn ein falscher Hinweis ist schlechter als keiner. Deepgram beschreibt das Verhalten passend dazu: Ein einzelner Hinweis „biases strongly toward one language" und erreicht die Genauigkeit eines einsprachigen Modells, mehrere sind für Mehrsprach-Hotlines gedacht. Ein einsprachiges deutsches Flux-Modell gibt es nicht.

Wichtig für Bestandsanlagen: `language: "multi"` am Agenten ändert daran nichts. Es beschreibt, in welchen Sprachen der Agent **antwortet** — welche Sprache hereinkommt, sagt die Textsprache. Wer auf Deutsch begrüßt, bekommt überwiegend deutschsprachige Anrufer.

### Removed

- `listen.language_hints` als Feld im Agenten-Schema. Es hatte kein Bedienelement, keine Dokumentation und keinen Nutzer — nur eine falsche Vorgabe, die still weiterwirkte. Gespeicherte Altwerte werden ignoriert; ein Regressionstest hält das fest, damit der Fehler nicht über die Bestandsdaten zurückkehrt.


## [0.13.2] – 2026-08-26

### Fixed

**Bei aktivem Eager-Modus lief die Gesprächsführung nie — der Duplex-Pfad war im Betrieb wirkungslos.** Der Testanruf zeigte `voiceProvider: duplex`, Version 0.13.1, 426 Update-Zeilen im Log — und **null** Entscheidungen. Die Ursache steht in der Turn-Latenz-Zeile: **10 von 10 Turns meldeten `eager: hit`.**

Der bestätigte Eager-Zweig kehrt zurück, bevor die Gesprächsführung an der Reihe war. Und er trifft praktisch immer: 10 von 10 in diesem Anruf, 29 von 29 in der Messreihe vom 22.07.2026.

Dahinter steckt kein Flüchtigkeitsfehler, sondern ein **Zielkonflikt**: EagerEndOfTurn startet den LLM-Turn auf das *vorläufige* Turn-Ende — also genau auf das Ereignis, das `holdOff` zurückhalten soll. Die Führung entscheidet deshalb jetzt **vor** der Spekulationsprüfung. Hält sie zurück, wird eine laufende Spekulation verworfen: Sie hängt an einem Satzfetzen, wurde nie gehört, und der Abbruch kostet nur Eingabe-Token. Winkt sie durch, bleibt der Eager-Treffer erhalten — Duplex kostet also keine Antwortzeit.

Zwei Regressionstests decken beide Richtungen ab; der erste schlägt gegen den Stand von 0.13.1 nachweislich fehl.

### Was daran zu lernen war

Dreimal in Folge war eine Funktion im Betrieb wirkungslos, obwohl Tests und Typprüfung grün waren — und jedes Mal aus einem Grund, den die Unit-Tests bauartbedingt nicht sehen konnten:

1. **0.12.0 → 0.12.1**: Der Wächter fragte „Text geschrieben?" statt „Text gesprochen?" (in einer streamenden Kaskade zwei sehr verschiedene Zeitpunkte), und die Abspielposition wurde nach dem synchronen Media-Flush gelesen.
2. **0.13.1**: Die Entscheidungszeile stand auf `debug`, während die Instanz auf `info` läuft — die Frage „hat es gehalten?" musste aus Zeitstempeln geraten werden.
3. **0.13.2**: Die Testsuite läuft mit `NATIVE_EAGER_EOT=false`, die Instanz mit `true`. Damit lief in den Tests ein anderer Codepfad als im Betrieb.

Gemeinsamer Nenner: Nicht die Logik war falsch, sondern die **Annahme über die Umgebung**. Neue Verhaltensänderungen im Anrufpfad brauchen deshalb (a) eine Logzeile auf dem Pegel, den die Zielinstanz tatsächlich fährt, und (b) mindestens einen Test unter der Konfiguration, die dort wirklich gesetzt ist.


## [0.13.1] – 2026-08-26

### Fixed

**Die Entscheidung der Gesprächsführung stand auf `debug` und war damit im Betrieb unsichtbar.** Auf einer Instanz mit `LOG_LEVEL=info` liess sich nach dem ersten Duplex-Testanruf nicht ablesen, ob überhaupt gehalten wurde — die Frage musste aus Zeitstempeln rekonstruiert werden und blieb dabei unentschieden. Genau der Fehler, der beim `Flux-Update` eine Datei weiter bewusst vermieden worden war.

Die Zeile steht jetzt auf `info`. Sie fällt nur bei Duplex-Agenten an, einmal je Turn, und nennt Aktion, Grund, Konfidenz und ob zusammengeführt wurde.

### Gemessen

Erster Duplex-Anruf (13 Turns, 4 Barge-ins): **12 von 13 Turns endeten mit Satzzeichen** — die Gesprächsführung hatte fast nichts zu tun. Der einzige Haltekandidat („…zwei Minuten oder", Konfidenz 0,115) zeigte 0,55 s Verzug gegenüber 0,14 s im Median der übrigen Turns; ein echter Halt müsste rund 0,84 s ergeben. **Ein Datenpunkt, nicht eindeutig** — die Differenz erklärt sich genauso gut durch ein späteres Zuschlagen von Flux' Stille-Timeout.

Daraus folgt für die Erwartung: Die Wirkung von `holdOff` hängt am Sprechstil. Im Messanruf vom Vormittag endeten 2 von 9 Turns ohne Satzzeichen, hier 1 von 13. Der Effekt ist real, aber selten — und deshalb nur an gezielt unfertigen Sätzen zu beobachten, nicht am Gesamteindruck eines Gesprächs.


## [0.13.0] – 2026-08-26

### Added

**Ein dritter Sprachpfad `duplex` — experimentell.** Er nutzt dieselbe Kaskade wie `native` und schaltet ihr eine Gesprächsführung vor: Meldet Flux ein Turn-Ende, obwohl der Satz unfertig klingt, wartet der Agent kurz, statt auf einen Fetzen zu antworten. Spricht der Anrufer weiter, werden beide Teile zu **einem** Nutzerturn zusammengeführt — „Genau, sonst" und die Fortsetzung gehören zu einem Gedanken, nicht zu zweien.

**Die Regel stammt aus einer Messung, nicht aus einer Vermutung.** Der Messanruf vom 26.08. (458 Update-Ereignisse, 9 Anrufer-Turns) hat zwei Annahmen widerlegt:

- `end_of_turn_confidence` ist **keine steigende Kurve, sondern spitzenförmig**. Sie misst „wäre HIER ein plausibler Schlusspunkt", ausgewertet je Token, und fällt mitten im Wort auf nahe null zurück: `0.553 „Yeah." → 0.008 → 0.648 „…geholfen" → 0.008 → 0.761 „…Vielen Dank."`
- Flux beendet den Turn **überwiegend über den Stille-Timeout**, nicht über die Konfidenzschwelle. Zwei Turns endeten bei 0.048 und 0.159, also weit unter dem Vorgabewert 0.7. Der Agent antwortet also, weil der Anrufer pausiert hat — nicht, weil er fertig war.

Deshalb ist das **Satzendzeichen das primäre Signal** und die Konfidenz nur der Stichentscheid. Umgekehrt trennt es nicht: Bei Schwelle 0,5 würde eine reine Konfidenzregel eine vollständige Frage („Wie kann ich bei Wörtern Update machen?", 0.048) fälschlich zurückhalten. Ein Test hält genau das fest — er schlägt fehl, sobald jemand die Reihenfolge umdreht.

Die Aufzeichnung liegt als Fixture bei (`test/fixtures/fluxTurnTrace.json`), damit ein zweiter Messanruf die Regel widerlegen kann, ohne dass Code umgebaut wird.

### Changed

- `voiceProvider` kennt `duplex`; das Agenten-Panel bietet ihn als „experimentell" an.
- `NATIVE_DUPLEX_ENABLED` (Default **an**) ist der Betriebs-Not-Aus: Er stellt alle Duplex-Agenten auf die native Kaskade zurück, ohne dass Agenten bearbeitet werden müssen. Freigeschaltet wird der Pfad pro Agent, nicht über diese Variable.

### Fixed

- **Das Agenten-Panel bot Duplex-Agenten die falsche TTS-Liste an.** `providersForPath()` mappte alles außer `native` auf den Voice-Agent-Pfad; ein Duplex-Agent fährt aber die native Kaskade und muss deren volle Anbieterauswahl bekommen.

### Bewusst nicht gebaut

Der Plan sah für diesen Schritt einen **eigenen Orchestrator** vor. Beim Bauen trug die Begründung nicht: `holdOff` verzögert nur den Start und passt damit in die bestehende Turn-Maschine — ein zweiter 880-Zeilen-Orchestrator wäre Duplikat ohne Gegenwert gewesen. Die Naht ist stattdessen ein injizierter Rückruf (`turnGate`), das Muster von `FillerLocalizer` und `pendingPlayoutMs`. Fehlt er, verhält sich die Session unverändert — ein eigener Test hält fest, dass ohne Gesprächsführung sofort geantwortet wird. Ein echter zweiter Orchestrator wird erst nötig, wenn der Agent WÄHREND des Zuhörens sprechen soll; dort kehrt sich die Invariante um.

`maxWaitMs` steht auf 700 ms und ist **geschätzt, nicht gemessen**: Der Agent hat im Messanruf nie gewartet, es gibt also keine Zahl dafür, wie schnell ein Anrufer weiterspricht. Gehört nachgemessen, sobald das Warten läuft.


## [0.12.2] – 2026-08-26

### Added

**Flux' `Update`-Ereignisse werden nicht mehr verworfen.** Deepgram Flux sendet standardmäßig alle rund 0,25 Sekunden ein `Update` mit dem **kumulativen** Transkript des laufenden Turns und `end_of_turn_confidence` (0–1). Der Client hat sie bis hierher kommentarlos weggeworfen („für uns ohne Belang"). Damit lag der einzige Kanal, über den sich erfahren lässt, was der Anrufer sagt, *während* er spricht, die ganze Zeit ungenutzt auf der Leitung — dieselbe Sorte Fund wie die Zeichenspur von ElevenLabs in 0.12.0.

`FluxSttStream` meldet sie jetzt als `update`-Ereignis. Der native Pfad **wertet sie nicht aus**; er ist und bleibt streng abwechselnd.

Neu ist ein Messschalter `NATIVE_LOG_TURN_UPDATES` (Default aus), der die Ereignisse mit Konfidenz, Zeichenzahl und den letzten 48 Zeichen protokolliert — bewusst auf `info`-Pegel, weil eine Live-Instanz für eine Messung sonst auf `debug` gehoben werden müsste und das Log dann mit mongod-Zeilen volläuft.

**Wozu:** Auslegungsgrundlage für einen dritten Sprachpfad (`duplex`), in dem eine schnelle Gesprächsführung mehrmals pro Sekunde entscheidet — hören, abwarten, antworten, einwerfen — während eine Denkeinheit asynchron dazu läuft. Die Schwellwerte dieser Steuerung hängen daran, wie die Turn-Ende-Konfidenz über ein echtes deutsches Telefonat verläuft, und dazu gibt es bislang keine Daten. Gemessen wird deshalb im bestehenden Pfad, bevor der neue gebaut wird.


## [0.12.1] – 2026-08-26

### Fixed

**Die Sprechuhr war in 0.12.0 am echten Telefon wirkungslos — aus zwei unabhängigen Gründen, die sich gegenseitig gedeckt haben.** Aufgefallen beim ersten Testanruf auf Live-Dev: zwei Barge-ins mitten in der Rede (4,4 s in eine 8,5-s-Antwort, 7,5 s in eine 10,8-s-Antwort), im Protokoll stand trotzdem beide Male der volle Text.

**1. Der Wächter fragte das Falsche.** `recordSpokenSoFar` stieg aus, sobald der Assistententext schon in der Historie stand. Gedacht war das gegen Doppeleinträge — nur ist „Text geschrieben" in einer streamenden Kaskade nicht „Text gesprochen": Der LLM-Stream ist nach rund einer Sekunde durch und schreibt, die Sprachausgabe braucht für dieselbe Antwort acht bis zehn. **Ein Barge-in fällt fast immer in genau dieses Fenster** — der Normalfall lief also in den Ausstieg, der für die Ausnahme gedacht war.

Entschieden wird jetzt an der Uhr (`slice.complete`), nicht am Schreibzustand. Existiert bereits ein Eintrag, wird er **korrigiert** statt übersprungen: `ConversationHistory.replaceLastAssistant()` für den Modellkontext, `repo.truncateLastAgentTranscript()` für das Protokoll (das `conversationText`-Ereignis trägt dafür `replacesPrevious`). Reine Assistententurns nur — steht am Ende eine Tool-Runde, bleibt sie unangetastet.

**2. Die Abspielposition wurde zu spät gelesen.** `speechStarted` emittierte `userStartedSpeaking` VOR `cancelActiveTurn()`. EventEmitter ist synchron, der callHandler leert in diesem Handler die Media-Queue — `pendingMs()` meldete danach null, und die Uhr hielt jeden Turn für vollständig gehört. Die Position wird jetzt zu Beginn des Handlers festgehalten und durchgereicht; an der Reihenfolge des Flushs ändert sich nichts.

Beide Fehler sind durch Regressionstests abgedeckt, die ohne den jeweiligen Fix nachweislich fehlschlagen. Die Unit-Tests konnten sie vorher nicht sehen, weil das Testgeschirr `pendingPlayoutMs` direkt einspeist — den synchronen Flush des callHandlers bildet erst der neue Test nach.

### Changed

- Greeting und `injectMessage` werden beim Barge-in jetzt ebenfalls gekürzt. Das stand in 0.12.0 noch unter „Bekannte Grenzen" — der Korrektur-Pfad löst es mit.

### Gemessen

Erster Anruf mit 0.12.0 auf Live-Dev: `Sprechrate gemessen` meldete **20,8 Zeichen/s** für Azure — deutlich über dem Startwert von 14. Für Azure ist die Zahl nur Diagnose (dort liefert die HTTP-Basisklasse exakte Satzgrenzen), für Aura ist sie die Genauigkeit der Uhr. Die Selbstkalibrierung trägt.


## [0.12.0] – 2026-08-26

### Added

**Die Sprechuhr — festhalten, was der Anrufer wirklich gehört hat.** Fiel ein Anrufer dem Agenten ins Wort, verschwand der angefangene Satz bisher spurlos: `runAssistantTurn` schreibt den Assistententurn erst nach vollständigem LLM-Stream in die Historie, und bei einem Barge-in kehrt der `catch` vorher zurück. Nicht ein gekürzter Satz landete dort, sondern **gar nichts** — weder im Modellkontext noch im Transkript in der Datenbank noch im Live-Transkript des Widgets. Das Modell wusste danach nicht einmal, dass es gesprochen hatte, und fing im nächsten Turn gern von vorne an.

`src/native/speechClock.ts` rechnet die Abspielposition auf eine Textposition um, schneidet dort ab und hängt eine Auslassung an: `„Der Kontostand beträgt zwölftausend Euro. Soll ich…"`.

**Sie sitzt in der NativeSession, nicht in einem Adapter** — nur dort ist die Turn-Grenze bekannt, und nur so ist das Verhalten von der Wahl der Sprachausgabe unabhängig. Die Anbieter liefern lediglich unterschiedlich genaue Zuleitungen:

| Zuleitung | Anbieter | Genauigkeit |
|---|---|---|
| `alignment` je Wire-Nachricht | ElevenLabs | Nachricht (~0,5–1 s) |
| `segment`-Ereignis je Auftrag | Azure · Mistral · Speechify (`ttsHttp.ts`) | Satz, darin proportional |
| keine Meldung → Sprechrate | Deepgram Aura | Wort ± 1 |
| meldet selbst (`text_spoken`) | Deepgram Flux TTS | exakt |

**ElevenLabs schneidet nicht an Satzgrenzen** — am 26.08.2026 gegen die echte API gemessen endete die erste Nachricht mitten im Wort (`"Der Kontostand betra"` | `"egt zwoelftausend Euro. "`). Die Zeichenspur lag die ganze Zeit auf der Leitung, unser Parser hat sie nur nie gelesen. Verwendet wird `alignment`, nicht `normalizedAlignment` (dort stünden ausgeschriebene Zahlen statt des Wortlauts).

Die Rate für den geschätzten Fall ist kein fester Wert: Nach dem ersten Turn ohne Barge-in misst die Uhr sie an der eigenen Stimme — in der Praxis schon am Greeting. `speak.speed` skaliert den Startwert.

**Die Regel, die den Entwurf sicher macht: immer abrunden, immer auf die vorige Wortgrenze schnappen.** Zu wenig zu behaupten kostet höchstens eine kleine Wiederholung; zu viel zu behaupten hieße, die Historie führt Sätze, die nie jemand gehört hat — und das wäre schlechter als das bisherige Loch.

Nebenwirkung, die über das Modellverhalten hinausgeht: Gesprächsprotokoll und Live-Widget zeigen ab jetzt das **Gehörte** statt der Modellausgabe.

### Changed

- `TtsStreamEvents` kennt `segment(text)`; `TtsStreamLike` trägt das optionale Fähigkeitsflag `reportsSpokenText` (Flux setzt es — sonst stünde der gekürzte Turn zweimal in der Historie).
- `HttpTtsStream` meldet die Segmentgrenze im **Head-of-Line-Emitter**, nicht beim Einreihen: Die Sprechuhr braucht sie in Ausgabereihenfolge, sonst verrutscht die Zuordnung bei `NATIVE_HTTP_TTS_CONCURRENCY=2`.
- `segment(text, glue?)` trägt ein Trennzeichen: Ganze Sätze hängen mit Leerzeichen aneinander (Vorgabe), ElevenLabs-Nachrichten fugenlos.
- Neue Logzeile `Sprechrate gemessen`, einmal je Anruf. Ohne Segmentgrenzen (Aura) IST diese Zahl die Genauigkeit der Sprechuhr — sie gehört sichtbar ins Log.

### Bewusst nicht gebaut

Ein `Flush` nach **jedem** Satz würde die Grenze auch bei Aura exakt machen (`Flushed` trägt eine `sequence_id`). Es bliebe die einzige Änderung am Sprechfluss im ganzen Entwurf, und der Gewinn gegenüber der kalibrierten Schätzung liegt bei etwa einem Wort — nach dem Abrunden auf die Wortgrenze oft bei null. Gehört an echten Anrufen gemessen, bevor jemand es einschaltet.

### Bekannte Grenzen

- **Der Widget-Pfad schätzt.** Nur der AudioSocket führt einen Playout-Puffer; die RTP-Brücke schiebt alles sofort raus und puffert im Browser. Dort meldet `pendingMs()` null, und es bleibt beim Schätzwert über die Sprechrate.
- **Greeting und `injectMessage`** tragen ihren Text vor dem Sprechen in die Historie ein. Ein Barge-in währenddessen kürzt ihn nicht nach — dazu müsste der letzte Eintrag ersetzt statt ergänzt werden.


## [0.11.4] – 2026-08-25

### Gemessen

**Der Minutenpreis steht erstmals aus echten Tokens statt aus einer Schätzung.** Seit die Engine LLM-Tokens, STT-Sekunden und TTS-Zeichen je Anruf persistiert, ist er messbar. Basis: 16 Anrufe über Azure Neural TTS, 18,75 Gesprächsminuten.

| Komponente | $/Gesprächsminute | Anteil |
|---|---:|---:|
| STT — `flux-general-multi` | 0,0077 | 23 % |
| TTS — Azure Neural (S0) | 0,0163 | 48 % |
| LLM — `bedrock/claude-haiku-4-5@eu-central-1` | 0,0098 | 29 % |
| **Summe** | **0,0339** | |

**Die frühere Schätzung lag 21 % zu niedrig, fast ausschließlich beim LLM** ($0,0060 geschätzt gegen $0,0098 gemessen): der System-Prompt samt Tool-Definitionen geht bei jedem Agenten-Turn erneut raus, und das summiert sich schneller als eine Papierrechnung vermuten lässt.

`llmCachedPromptTokens` steht über alle Anrufe auf 0 — mit rund 2.300 Prompt-Tokens je Aufruf liegt das Präfix unter Haikus Mindestwert von 4.096, und die API ignoriert den Breakpoint kostenneutral. Genau das dokumentierte Verhalten.

Ab etwa einer Million Zeichen im Monat kosten **STT und LLM zusammen mehr als die Sprachausgabe** — mit Azure ist der TTS-Posten so weit gesunken, dass die andere Hälfte des Stacks überwiegt. Hochrechnung nach Volumen in `docs/tts-provider.md`.

### Fixed

- **`de-DE-Seraphina:DragonHDLatestNeural` ist regionsabhängig.** Die Region `germanywestcentral` (Frankfurt) führt **keine einzige** DragonHD-Stimme — 556 Stimmen gegen 774 in `westeurope`, 21 deutsche gegen 27. Steht der Name im Modellfeld und die Region kennt ihn nicht, quittiert Azure jeden Satz mit einem Fehler. Der Katalogeintrag trägt den Hinweis jetzt im Label, wo er bei der Auswahl sichtbar ist. Die übrigen neun Katalogstimmen — beide mehrsprachigen eingeschlossen — sind in Frankfurt verfügbar.


## [0.11.3] – 2026-08-23

### Changed

- **Der eingebettete Asterisk stellt sich als Appliance vor, nicht als Asterisk.** Bisher stand in jedem `User-Agent`- und `Server`-Header „Asterisk PBX 20.6.0~dfsg+…" — eine PBX-Versionsnummer, die jede Gegenstelle mitlas und die niemanden außerhalb etwas angeht. Jetzt steht dort `VOH Appliance <version>`, also das Produkt samt **seiner** Version; sie kommt aus `package.json` und veraltet damit nicht mit dem nächsten Release. `SIP_USER_AGENT` überschreibt den Wert frei (für Betreiber, die unter eigenem Namen auftreten). Gilt für PJSIP und den internen HTTP-Server, dessen `Server`-Header über den `/ws`-Proxy auch beim Browser ankommt.

## [0.11.2] – 2026-08-23

### Added

- **Text wird vor der Sprachausgabe geputzt** (`speak.sanitize`, Default **an**, appliance-weit über `SPEECH_SANITIZE`). Sprachmodelle formatieren, als schrieben sie in ein Chatfenster: `**fett**`, Aufzählungsstriche, gelegentlich ein Emoji. Die Synthese las das wörtlich vor — „Sternchen Sternchen", und jedes Piktogramm als seine Beschreibung. Entfernt werden jetzt Markdown-Auszeichnung, Überschriften, Zitatpfeile, Listen- und Nummernmarker, Code-Zäune, Bild-Marker und Piktogramme; aus Links bleibt der Text, das Ziel entfällt; Zeilenumbrüche werden zu Sprechpausen. Ein Hinweis im Prompt ersetzt das nicht — er ist eine Bitte an ein Modell, keine Zusicherung.

  **Nur der Weg zur Synthese ist betroffen.** Ins Transkript geht weiterhin, was das Modell geschrieben hat; Auswertungen und Zusammenfassungen laufen unverändert auf dem Rohtext.

  Zwei Stellen, zwei Gründe: Zeilenumbrüche werden schon **vor** dem Satz-Zerleger zu Satzgrenzen — eine Aufzählung ohne Satzzeichen hätte sonst keine, der Zerleger hielte sie bis zum Ende der Antwort zurück und der Sprechbeginn verschöbe sich um genau diese Zeit. Alles Übrige läuft an der einen Stelle, an der Text in die Synthese geht, wo der Satz vollständig vorliegt. Was von einer Auszeichnung über die Satzgrenze hinausragt, fängt eine Schlussregel ab; ein Unterstrich mitten im Wort („snake_case") und ein freistehendes Sternchen („2 * 3") bleiben dagegen stehen.

  Die Säuberung greift auf dem nativen Pfad. Beim gebündelten Voice-Agent formuliert und spricht der Anbieter selbst — dort erreicht sie die Begrüßung (auch die erzeugte) und eingespielte Ansagen, nicht die Antworten des Anbieters.

## [0.11.1] – 2026-08-22

### Added

- **Live-Transkript als Strom.** `GET /api/widget/call/<token>/stream` liefert dieselben Turns als Server-Sent-Events, sobald sie entstehen. Bisher holte das Widget alle 2 s das **vollständige** Transkript ab; bei 60 Abrufen pro Minute und IP genügten zwei Tabs hinter derselben Adresse, um stumme 404 zu erzeugen, und der Untertitel sprang im Zwei-Sekunden-Raster. Jedes Ereignis trägt den Turn-Index als `id:`, sodass ein Reconnect über `Last-Event-ID` lückenlos fortsetzt; nach dem Gespräch kommt ein `status`-Ereignis und der Strom schließt. Der Polling-Endpunkt bleibt unverändert und ist der Rückfall.

  SSE statt WebSocket, weil es eine Einbahnstraße ist und gewöhnliches HTTP bleibt — derselbe Port, derselbe TLS-Proxy, keine neue Route-Klasse. Nachgelesen wird serverseitig mit **einer** Abfrage je Takt für alle offenen Ströme zusammen (`WIDGET_STREAM_INTERVAL_MS`, Default 250 ms); ein Fan-out an der Schreibstelle scheidet aus, weil die Turns in einem anderen Prozess entstehen als der Endpunkt lebt.

  Was der Strom **nicht** ändert: Gespeichert werden fertige Turns, nicht Zwischenergebnisse — der Untertitel erscheint satzweise, beim Agenten kurz vor dem Ton. Ein schnellerer Takt ändert daran nichts.

- **CORS für die Widget-Endpunkte.** Session, Transkript-Abruf und Strom antworten mit `Access-Control-Allow-Origin` und `Vary: Origin`, wenn der Origin in `widget.allowedOrigins` des zugehörigen Agenten steht; der Session-Endpunkt beantwortet zusätzlich den Preflight. Ohne diese Kopfzeilen hält der Browser die Antwort zurück, gleich was serverseitig erlaubt ist — die Origin-Freigabe aus 0.10.2 war aus einer eingebetteten Seite heraus also nicht nutzbar. Dem mitgelieferten Widget fiel das nicht auf, weil es same-origin im iframe der Appliance läuft. Ohne passenden Origin bleibt es beim bisherigen Verhalten.

## [0.11.0] – 2026-08-22

Eine Widget-Sitzung war bisher kein Sicherheitsmerkmal, sondern nur eine Auskunft. Das ändert sich.

### Changed

- **Ein Web-Anruf braucht eine eingelöste Sitzung.** `POST /api/widget/session` prägt jetzt je Anruf ein Token (`callToken` in der Antwort), merkt sich `Token → Agent` mit kurzer Frist und gibt es zurück; der Client setzt es wie bisher als SIP-Header `X-Widget-Token`. Beim `StasisStart` löst die Engine es ein — unbekannt, abgelaufen, schon verbraucht oder für einen **anderen** Agenten ausgestellt, und der Anruf endet vor dem Answer, ohne Gesprächsdatensatz und ohne Kosten.

  Das schließt zwei Lücken auf einmal. Erstens war das SIP-Passwort ein Deployment-Secret: Wer es hatte, brauchte den Session-Endpunkt nie wieder, und damit griffen weder Origin-Prüfung noch Rate-Limits noch der Deckel für gleichzeitige Anrufe. Zweitens waren mit denselben Zugangsdaten **alle** dreistelligen Durchwahlen im `[webrtc-inbound]`-Kontext wählbar, also auch die eines fremden Agenten — wo je Agent abgerechnet wird, war das eine Kostenverschiebung zwischen Mandanten. Ein Token gilt jetzt für genau einen Agenten und genau ein INVITE; das Live-Transkript bleibt davon unberührt und funktioniert mit demselben Token weiter, auch im Nachlauf.

  Echte ephemere SIP-Zugangsdaten wären der direktere Weg, setzen aber dynamische PJSIP-Konfiguration voraus (Realtime oder ein Reload je Sitzung) — die Appliance schreibt ihre Konfiguration einmal beim Containerstart. Das Token erreicht dasselbe Schutzziel ohne dieses Gerüst.

  **Für Bestandsbetriebe:** Das mitgelieferte Widget zieht automatisch mit. Ein eigener Client, der sein Token bisher selbst erzeugt, muss es aus der Session-Antwort übernehmen — oder übergangsweise `WIDGET_REQUIRE_SESSION=false` setzen. Abgewiesene Anrufe stehen als `info`-Zeile mit Grund im Log; ohne sie sähe ein falsch konfiguriertes Widget aus wie „Anrufer legen sofort auf".

### Added

- **`x-api-key` am Session-Endpunkt hebt den IP-Deckel auf.** Wer die Sitzung serverseitig holt, damit der Widget-Schlüssel den Browser nie erreicht, wurde von `WIDGET_SESSION_RATE_IP` falsch gezählt: Der Deckel traf nicht mehr einzelne Besucher, sondern die ganze Appliance. Ein authentifizierter Aufrufer ist ein Vermittler und kein Besucher — er bringt sein eigenes Gate mit. Alles andere bleibt: Key-Deckel je Agent, Concurrent-Deckel, Kill-Switch, Origin-Prüfung, Sitzungsbindung. Ohne den Header ändert sich nichts, ein falscher Header steht wie gar keiner.

## [0.10.3] – 2026-08-22

### Added

- **`widgetToken` im `agent.resolve`-Umschlag.** Ein Web-Anruf war für den Overlay-Hook bisher nicht wiedererkennbar: `agentId` ist bei jedem Besucher derselbe, `from` und `channelId` entstehen erst im Moment des Anrufs. Wer pro Anruf anderen Kontext einsetzen will, hatte damit keinen Anker — und ihn kurz vorher in den Agenten zu schreiben scheidet aus, weil zwei gleichzeitige Besucher sich gegenseitig überschrieben. Das Widget-Token, das der Dialplan schon als drittes Stasis-Argument durchreicht und die Engine am Gespräch speichert, steht jetzt zusätzlich im Auflöser-Aufruf und ist von der Signatur gedeckt. Bei Telefonaten fehlt der Schlüssel — der Umschlag ist dort unverändert.

## [0.10.2] – 2026-08-22

### Added

- **Widget-Session auch für fremde Origins.** `POST /api/widget/session` akzeptierte bisher nur Anfragen von der Appliance selbst — das Widget ließ sich damit nirgendwo sonst betreiben, denn der Fetch aus dem eingebetteten iframe trägt die Origin der **einbettenden** Seite. Erlaubt sind jetzt zusätzlich die Origins aus `widget.allowedOrigins` des Agenten. Dasselbe Feld steuerte bereits die Einbettung (CSP `frame-ancestors`); es gilt nun für beides, mit derselben Semantik: `https://*.kunde.de` deckt Unterdomänen ab, nicht die Domäne selbst, Schema und Port müssen übereinstimmen. **Leere Liste = unverändertes Verhalten** (nur die Appliance selbst); eine nicht gelistete Origin bleibt bei 403. Kein neuer Mechanismus: kein Ticket, kein Exten-Pool, `findByWidgetKey` unverändert.

### Changed

- **Doku ohne harte Zeilenumbrüche.** Die Dateien unter `docs/` waren auf ~100 Zeichen umbrochen. Ein Absatz ist jetzt eine Zeile — inhaltlich unverändert (geprüft: identische Wortfolge, Code-Blöcke und Tabellen unangetastet), aber Diffs bleiben künftig auf die tatsächlich geänderten Stellen beschränkt. Nebenbei repariert: zwölf deutsche Komposita, die der alte Umbruch mitten im Wort getrennt hatte.

## [0.10.1] – 2026-08-22

Ein aufgelegter Klingelversuch ist kein Systemfehler mehr — und er klingelt jetzt auch. Beides sind Folgen davon, dass die Begrüßung seit 0.10.0 **vor** dem Answer entsteht: Zwischen `StasisStart` und dem Abheben lagen bis dahin ~1 ms, seitdem sind es 1,2–1,6 s. In diesem Fenster wurde ein Auflegen erstmals wahrscheinlich, und die Engine war darauf nicht vorbereitet.

### Added

- **Rufton während des Aufbaus.** Der Dialplan schickt vor `Stasis()` bewusst keine Antwort, damit unbekannte Rufnummern noch mit 404 abgelehnt werden können. Bis 0.10.0 folgte 1 ms später das 200 OK, seitdem hörte der Anrufer in der gesamten Erzeugungszeit **nichts** — keinen Rufton, kein Freizeichen, eine tote Leitung, die zum Auflegen einlädt. Die Engine setzt jetzt vor der Begrüßung ein 180 Ringing (`channel.ring()`, best effort). Die Ablehnung unbekannter Nummern bleibt unverändert; sie greift vor diesem Punkt.
- **Anrufstatus `abandoned`.** Weder `completed` noch `failed` beschreibt einen Anrufer, der vor dem Zustandekommen auflegt: Das eine erfindet ein Gespräch und verfälscht jede Auswertung über `status`, das andere meldet dem Betreiber eine Störung. Die Admin-UI zeigt „Nicht angenommen" in neutralem Badge; der Filter `GET /api/requests?status=abandoned` kennt den Wert.

### Fixed

- **Aufgelegter Anrufer beendet den Anrufaufbau, statt in einen ARI-Fehler zu laufen.** Zwischen `StasisStart` und der fertigen Verdrahtung hing bisher **kein** Hangup-Handler — `StasisEnd` brach nur die Begrüßungserzeugung ab. Der Aufbau lief danach weiter, hob ab, baute Bridge und Medienkanal und scheiterte am nächsten ARI-Aufruf mit „Channel not in Stasis application": ein `error` im Log, `status: "failed"` und ein `call.failed` beim Empfänger — für einen Anruf, bei dem nur jemand aufgelegt hatte. Jetzt steigt der Aufbau nach dem Verschwinden des Kanals aus, und ein Kanal-weg-Fehler aus einem der fünf ARI-Aufrufe wird als das gedeutet, was er ist (`info`, `abandoned`, `call.ended`). Ein echter Aufbaufehler bleibt `failed`. Gilt gleichermaßen für den Passthrough-Modus, wo der Anrufer während der Wählzeit zum Ziel auflegen kann.
- **Instanz-Listener werden wieder abgemeldet.** Pro Anruf registrierte der callHandler zwei `ChannelDestroyed`-Listener am Kanal und entfernte keinen davon. `ari-client` hält solche Listener in einer Liste je Ereignistyp, kürzt sie von sich aus nie und läuft sie bei **jedem** `ChannelDestroyed` komplett durch — auf einer Appliance, die wochenlang läuft, wuchs damit Speicher und Aufwand mit jedem Anruf.

### Notes

- Der `AbortController` aus 0.10.0 funktioniert wie vorgesehen; der beobachtete Fehlschlag lag nicht an ihm. Ungetestet war, was **nach** dem Abbruch geschieht — der Fake-Kanal ließ `answer()` immer gelingen und bildete damit den entscheidenden Teil des echten ARI nicht ab. Die Fakes modellieren einen verschwundenen Kanal jetzt.

## [0.10.0] – 2026-08-22

Vier Ergänzungen am Agenten, eine Aufbewahrungsgrenze für Aufnahmen und ein Begrüßungs-Prompt. Additiv: Ohne gesetzte Felder verhält sich die Engine wie in 0.9.x. **Zwei Ausnahmen** stehen unter „Changed" — sie wirken dort, wo nie eine Variable gesetzt wurde.

### Added

- **`recording.enabled` (Default `true`).** Bis hierher nahm die Appliance bedingungslos auf. Wer dem widerspricht, bekommt jetzt keinen Mitschnitt: kein GridFS-Objekt, kein `recording`-Block am Gespräch, kein `recording.ready`.

  Der Default ist der eigentliche Punkt. Ein **fehlendes** Feld gilt als `true` — würde es als „aus" gelesen, hörte jede bestehende Installation nach dem Update stillschweigend auf aufzunehmen. Deshalb `??` und ausdrücklich kein `||`, ein Test hält es fest, und es gibt keine Migration: Der Default entsteht beim Auflösen, nicht in der Datenbank.

  Die Abwahl greift in **beiden** Aufnahmepfaden, auch im Passthrough. Dort wiegt sie schwerer, als es zunächst aussieht: Das Transkript entsteht dort AUS der Aufnahme (Batch-Transkription), ohne sie gibt es also weder Transkript noch Zusammenfassung. Das steht so an der Oberfläche und in der Doku — eine Zusage, die nur im Agent-Modus gilt, wäre keine.

- **Begrüßungs-Prompt (`greetingPrompt`).** Statt eines festen Eröffnungssatzes kann eine ANWEISUNG hinterlegt werden, aus der der Satz je Anruf entsteht — „Guten Morgen / Guten Tag / Guten Abend" je nach Uhrzeit, mit wechselnden Angaben. Der Inhalt kommt von außen, die **Sprache** bestimmt die Engine (`prior?.lang ?? contentLanguage`): Bis der Anrufer spricht, ist der pseudonymisierte Anrufer-Prior die einzige Quelle dafür, und der soll die Appliance nicht verlassen. Es wandert also der Prompt herein, nicht die Sprache hinaus.

  Zwei Dinge tragen die Umsetzung. Erstens der **Zeitpunkt**: Der Aufruf wird vor dem `Answer()` angestoßen und erst kurz vor dem Session-Aufbau abgewartet. Der Dialplan ruft `Stasis()` bewusst ohne vorheriges `Answer()` — dieses Fenster ist Rufton, keine Stille nach dem Abheben —, und der Anrufaufbau läuft gegen die Wartezeit. Zweitens der **Abbruch**: Legt der Anrufer noch im Rufton auf, wird der Modellaufruf abgebrochen. Ohne das zahlte jeder Klingelabbrecher ein Modell, und ein Anschluss mit vielen Auflegern erzeugte eine laufende Rechnung für Gespräche, die nie stattgefunden haben.

  Scheitert die Erzeugung — Fehler, Zeitüberschreitung, leere Antwort —, gilt der statische Text und der Anruf läuft weiter. `greeting` bleibt deshalb nötig: Es ist nicht mehr der Normalfall, sondern das Sicherheitsnetz. Einen Cache gibt es bewusst nicht; ein pro Anruf wechselnder Text träfe den Übersetzungs-Cache (Schlüssel samt Quelltext-Hash) ohnehin nie.

  Neu am Gespräch: **`greetingText`**, der tatsächlich gesprochene Satz — immer, auch wenn er unverändert vom Agenten stammt. Ein später geänderter `greeting`-Text würde sonst rückwirkend etwas belegen, das nie gesagt wurde.

- **Admin-UI:** Schalter „Gespräch aufzeichnen" im Agenten-Formular (mit dem Passthrough-Hinweis), Feld „Begrüßungs-Prompt" direkt unter der Begrüßung — die dann als „Begrüßung (Rückfall)" beschriftet wird, sobald ein Prompt gesetzt ist, weil sie sonst etwas anzeigt, das im Anruf gar nicht gesprochen wird. In der Agentenliste erscheint `externalRef` als Kennzeichen (nur Anzeige: Das Feld gehört dem anlegenden System, ein editierbares Duplikat lädt zu Abweichungen ein). `maxDurationSec` bleibt bewusst API-seitig.

- **`externalRef` am Agenten.** Freie Kennung des anlegenden Systems; VOH wertet sie nie aus, führt sie aber überall mit — im Agent-Dokument, in der Agentenliste der Oberfläche und in **jedem** Ereignis zu diesem Agenten. Bis hierher verwarf Mongoose ein unbekanntes Feld im PATCH stillschweigend, womit ein Änderungsvergleich auf der Gegenseite ewig einen Unterschied fand. Abgrenzung zu `agentRef` am Gespräch: das stammt aus einer Resolver-Antwort und existiert nur, wenn ein Anruf über den Hook lief.

- **`maxDurationSec` und `endedReason`.** Eine harte Obergrenze der Gesprächsdauer (Kostendeckel) legt über dieselbe Drain-Logik auf wie `end_call`, der laufende Satz wird also nicht mitten im Wort abgeschnitten.

  `endedReason` beantwortet dauerhaft, warum ein Gespräch endete: `caller`, `agent`, `transfer`, `idle`, `announce`, `maxDuration`, `failed`. Der `transfer`-Fall ist der Grund, warum es kein Nebenprodukt ist: Eine Übergabe an einen Menschen läuft **nicht** über den Auflege-Pfad — beide Beine legen einfach auf — und sähe sonst aus wie ein Anrufer, der frühzeitig aufgelegt hat. Für die Auswertung ist das der wichtigste Unterschied überhaupt: Weiterleitung ist ein Erfolg, frühes Auflegen ein Verdacht. Das Feld ist ein **freier String** ohne Aufzählung — ein künftig ergänzter Grund darf weder ein Bestandsdokument noch einen älteren Empfänger in einen Fehler laufen lassen.

- **Verbrauchsmengen je Anruf** (`metrics.llmModel`, `llmPromptTokens`, `llmCachedPromptTokens`, `llmCompletionTokens`, `llmRequests`, `sttSeconds`). Die Token-Zahlen lagen im LLM-Stream längst an und landeten nur im Debug-Log; jetzt werden sie über Turns **und** Tool-Runden summiert. Mengen, keine Beträge: Preise sind vertragsabhängig und gehören nicht in eine Appliance.

  `llmModel` trägt das **tatsächlich benutzte** Modell, nicht das Feld am Agenten. Wer die Modellwahl bewusst der Engine überlässt und `think.model` leer lässt, hätte sonst dauerhaft ein leeres Feld — und damit keine Kostenrechnung, für die die Felder überhaupt existieren. `sttSeconds` zählt die an den Provider gestreamte Audiodauer und läuft während eines durchgestellten Gesprächs ausdrücklich nicht weiter. Auf dem gebündelten Voice-Agent-Pfad bleiben die LLM-Felder leer — dort denkt der Anbieter selbst und meldet keine Token; die Abrechnungsbasis ist dort die Gesprächsdauer.

- **`RECORDING_TTL_DAYS`** (Default `0` = aus): Aufnahmen verfallen nach der Frist, **samt GridFS-Chunks**. Gespräch und Transkript bleiben vollständig erhalten, nur `GET /api/requests/:id/recording` liefert danach 404.

  Bewusst **kein** TTL-Index, obwohl es das Muster von `CallerProfile` wäre: Ein Mongo-TTL-Index löscht ausschließlich Dokumente der indizierten Collection. Auf `recordings.files` angewandt bliebe für jede Aufnahme der Chunk-Eintrag liegen — also praktisch das gesamte Datenvolumen, dauerhaft und ohne Referenz, das genaue Gegenteil des Zwecks. Stattdessen ein Aufräumjob (Start + stündlich), der über das Upload-Datum schneidet und damit zugleich Waisen abräumt.

  Die Frist ist zugleich eine **Abholfrist**: Der erste Abholversuch eines Empfängers kann scheitern, und der nächste kommt oft erst, wenn jemand das Gespräch anhören will. Sehr kurz gesetzt verliert man deshalb nicht nur alte Aufnahmen, sondern auch die — ohne Fehlermeldung, weil danach nur noch ein 404 kommt. Steht so in der Doku.

  Einen Löschendpunkt für Gespräche gibt es weiterhin nicht: mit einem globalen API-Key ohne Rollenmodell eine Angriffsfläche ohne Anwendungsfall.

### Changed

- **`metrics.timeToFirstAudioMs` misst jetzt wirklich ab dem Answer.** Bis 0.9.x lief die Uhr ab dem Eintritt in die Stasis-App; weil der Answer damals unmittelbar folgte, war der Unterschied unter einer Millisekunde. Mit der vor dem Answer erzeugten Begrüßung wäre er es nicht mehr geblieben: Gemessen wurde auf der Appliance **1382 ms**, obwohl der Anrufer nach dem Abheben nur **292 ms** Stille erlebte — der Rest war Rufton. Der Wert beantwortet die Frage „wie lange ist es nach dem Abheben still", und genau das misst er jetzt. Wer historische Werte vergleicht, sieht an dieser Stelle einen Sprung nach unten.

- **`WEBHOOK_TIMEOUT_MS` von 5000 auf 15000.** Empfänger, die `call.ended` synchron verarbeiten (Zusammenfassung, Abrechnung, Benachrichtigungen), brauchen regelmäßig länger; die Folge waren Wiederholungen und — ohne Idempotenz beim Empfänger — doppelt verbuchte Gespräche.

- **`LOCALIZE_MODEL` und `SUMMARY_MODEL` haben regionsgebundene Defaults** (`bedrock/claude-haiku-4-5@eu-central-1` statt `openai/gpt-4.1-mini`). Diese beiden Nebenaufgaben sehen den kompletten Ansagen-Katalog, das ganze Transkript und künftig die Begrüßung samt Firmennamen. Für eine Appliance, deren Existenzgrund die Datenhaltung in der EU ist, darf der **voreingestellte** Endpunkt dafür kein ungebundener sein — beim Konversationsmodell wird die Region längst festgenagelt, bei den Nebenaufgaben blieb es bisher aus.

  Wer die Variablen nie gesetzt hat, wechselt mit dem Update das Modell. Die Umstellung wirkt aber **nicht rückwirkend**: `AgentTranslation` ist über den Quelltext-Hash abgesichert, unveränderte Ansagen werden nicht neu übersetzt. Die bestehenden Einträge bleiben also so, wie das alte Modell sie erzeugt hat — richtig so, eine Neuübersetzung würde nichts heilen, aber es soll niemanden überraschen, der nach dem Update in die Sammlung schaut.


## [0.9.0] – 2026-08-21

Zwei neue Nähte nach außen, mit denen eine übergeordnete Verwaltung mit der Engine zusammenarbeiten kann. **Beide sind ohne gesetzte URL aus** — ohne `RESOLVER_URL`/`WEBHOOK_URL` verhält sich die Engine exakt wie in 0.8.13: kein ausgehender Verkehr, kein zusätzliches Feld, keine geänderte Entscheidungslogik. Die bestehende Testsuite lief unverändert durch; das war die Bedingung.

### Added

- **Konfigurations-Overlay pro Anruf** (`RESOLVER_URL`, `RESOLVER_SECRET`, `RESOLVER_TIMEOUT_MS`). Nach dem DDI-Treffer, aber **vor** dem Answer, darf ein externer Endpunkt mitentscheiden: den Anruf freigeben (`allow`), auf eine kurze Ansage umleiten (`announce`) oder ablehnen (`reject`) — und dabei einzelne Felder des Agenten für genau diesen Anruf ersetzen, typischerweise den Systemprompt mit eingesetzten Laufzeitwerten.

  Zwei Entscheidungen tragen den Rest:

  **Das Overlay legt sich auf das gespeicherte Dokument, nicht auf den fertig aufgelösten Agenten.** Dadurch greifen für überlagerte Felder exakt dieselben Normalisierungen und Defaults wie für gespeicherte (ein Overlay `listen: {model:"flux-general-multi"}` bekommt so die üblichen Sprachhinweise und `smart_format`), und die `id` kann gar nicht erst überschrieben werden — sie entsteht ausschließlich aus `_id`. Der Agent bleibt damit ein normales Dokument: Anrufliste, Übersetzungen, Anrufer-Gedächtnis und der `agentId`-Eintrag im Tool-Envelope hängen weiter an derselben Kennung.

  Eine Ausnahme ist ausdrücklich verdrahtet: ein übergebenes `tools: []` bleibt leer, weil die Auflösung bei leerer Liste sonst `transfer_call`/`end_call` nachsetzt — und damit eine reine Ansage aushebeln würde.

  Ersetzt wird flach je Feld, und das gilt wörtlich: Zusammengesetzte Felder (`speak`, `listen`, `think`) gehören vollständig in ein Overlay. Wechselt eines nur `speak.provider` ohne `speak.model`, greift der anbieter-unabhängige Default aus `DEFAULT_SPEAK_MODEL` — bei Azure ist der Modellname aber die Stimme. Die Engine protokolliert diesen Fall als `warn` und führt den Anruf weiter, statt ihn fallen zu lassen.

  **Fail-open.** Timeout, Verbindungsfehler, Nicht-200, unlesbare Antwort oder ein unbekanntes `verdict` → der gespeicherte Agent gilt unverändert und der Anruf läuft; am Request steht `resolverStatus: "unavailable"` statt `"ok"`. Der Hook liegt auf dem Klingelpfad, und ein Ausfall der Gegenstelle darf nicht alle Anschlüsse stumm schalten. Nur `reject` ist eine eigene Entscheidungsform — „abgelehnt" und „keine DDI-Zuordnung" dürfen sich nicht verwechseln lassen, sonst würde `UNKNOWN_NUMBER_BEHAVIOR=agent` einen abgelehnten Anruf doch noch beantworten.

  `announce` spricht die überlagerte Begrüßung und legt danach auf — über dieselbe Drain-Logik wie `end_call`, damit die Schlusssilbe nicht abgeschnitten wird. Mit `tools: []` hört der Agent gar nicht erst zu (die native Kaskade öffnet dann keinen STT-Strom), eine Ansage kann also nicht in ein Gespräch kippen. Anders als `UNKNOWN_NUMBER_BEHAVIOR=announce` (feste WAV) ist der Text frei wählbar; er wird gesprochen, kostet also eine kurze Provider-Session.

  Mit `report: false` hinterlässt ein Anruf **keine** Spur: kein `requests`-Dokument, keine Aufnahme, keine Ereignisse, keine Nacharbeit. Statt den Anrufpfad mit Bedingungen zu durchziehen, bekommt er ein Repository, das nichts schreibt.

- **Ereignis-Zustellung** (`WEBHOOK_URL`, `WEBHOOK_SECRET`, `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_MAX_RETRIES`, `WEBHOOK_QUEUE_LIMIT`): `call.started`, `call.ended`, `call.failed`, `recording.ready` und `tool.called` gehen an einen externen Empfänger, statt dass der `/api/requests` pollen muss. Kein Ereignis je Transkript-Turn — die kommen gesammelt in `call.ended`.

  Die Ereignisse hängen **nicht** im callHandler, sondern als Dekorator um das Repository. Dort liegen alle Schreibpfade an einer Stelle, kein Aufrufer muss daran denken, und der `passthrough`-Modus ist ohne Sonderfall mit abgedeckt — sonst wäre ausgerechnet der durchgestellte Anruf der eine, den der Empfänger nie zu sehen bekommt.

  Zugestellt wird asynchron; ein Anruf wartet nie auf einen fremden Endpunkt. Wiederholt wird bei Timeout, 5xx und 429 mit exponentiellem Backoff, wobei `X-VOH-Delivery` konstant bleibt; bei 4xx außer 429 **nicht** — das ist ein Vertragsfehler und wird einmal laut protokolliert statt endlos wiederholt. Die Warteschlange ist gedeckelt und verwirft hörbar: ein endliches Limit ohne Verwerfen erzeugt genau die Hänger, die es verhindern soll. Sie liegt im Speicher — ein Redeploy mitten im Backoff verliert offene Zustellungen (beim Shutdown werden sie bis zu 5 s ausgeliefert), wer Lückenlosigkeit braucht, gleicht periodisch gegen `/api/requests` ab.

- **`requests.agentRef` und `requests.resolverStatus`.** `agentRef` ist die opake Kennung, die der externe Endpunkt beim Auflösen mitgibt; sie wird gespiegelt, nicht interpretiert. `resolverStatus` macht sichtbar, ob ein Overlay überhaupt griff — ohne das Feld wäre ein stiller Fail-open von einem angewendeten Overlay nicht zu unterscheiden. Beide Felder sind sparse und entstehen nur bei konfiguriertem Hook; Bestandsdokumente bleiben unberührt.

### Notes

- Im Umschlag des Overlay-Aufrufs steht die Kanal-Kennung neu als `channelId`; das gleichnamige `callId` bleibt aus Kompatibilität gesetzt, gilt aber als veraltet. Hintergrund: Zum Zeitpunkt des Aufrufs gibt es noch kein `requests`-Dokument, während `callId` im Custom-Tool-Envelope seit jeher die Request-ID meint. Dieselbe Kanal-Kennung taucht in jedem Ereignis als `call.channelId` wieder auf, `call.id` ist die Request-ID.
- Ein überlagerter `greeting`-Text ist nicht vorübersetzt und wird deshalb in `contentLanguage` gesprochen, auch wenn für die Rufnummer eine andere Sprache bekannt ist. Die gespeicherten Ansagen des Agenten sind davon nicht betroffen; das Vorübersetzen läuft unverändert weiter.


## [0.8.13] – 2026-08-20

### Fixed

- **Die Regionsdiagnose aus 0.8.12 schlug auf der häufigsten legitimen Konfiguration falsch an.** Wer die vier URL-Variablen geschlossen auf die EU-Domain gesetzt hatte — also genau so, wie es vor 0.8.12 gehen musste — bekam beim Start die Warnung „ein Teil des Verkehrs läuft woanders", obwohl ausnahmslos aller Verkehr korrekt nach Frankfurt lief. Beim ersten Redeploy auf dem Live-Dev war das prompt zu sehen.

  Der Fehler lag in der Fragestellung: geprüft wurde nur „weicht eine URL von der Region ab", nicht „weichen die URLs **voneinander** ab". Die Prüfung unterscheidet jetzt drei Fälle, weil sie unterschiedlich gefährlich sind:

  | Lage | Einstufung | |---|---| | Region und URLs decken sich | still | | alle URLs zeigen geschlossen auf eine andere Region | Hinweis, welche Region effektiv gilt | | URLs sind **untereinander** uneinheitlich | Warnung mit den Namen der Abweichler |

  Im mittleren Fall gewinnt die URL, der Verkehr ist konsistent, und `DEEPGRAM_REGION` ist bloß dekorativ — das ist ein Hinweis wert, keine Warnung. Eine Ausnahme bleibt laut: zeigen die URLs geschlossen auf `global`, während die Region `eu` sagt, wollte jemand Europa und bekommt die USA.

- **`transfer_call` leitete mitten in einer laufenden Hilfestellung weiter.** Live beobachtet: Der Agent führte den Anrufer Schritt für Schritt durch `msconfig`, hörte dann „Trojaner a" und „Trojaner b" in der Autostart-Liste, sagte „Lass mich dich mit einem Spezialisten verbinden" — und rief das Tool im selben Zug auf, ohne die Antwort abzuwarten.

  Die Werkzeugbeschreibung beschrieb bis dahin nur, WAS das Tool tut, nie WANN es aufzurufen ist. Damit lag die Auslösung vollständig beim Modell. Sie nennt jetzt die Auslöser (Anrufer verlangt einen Menschen, ist verärgert, oder es ist nachweislich nicht zu helfen), die Gegenanzeige (nicht mitten in einer Schrittfolge; ein schwieriger Befund allein ist kein Grund), und den entscheidenden Unterschied: **Schlägt der Agent die Weiterleitung selbst vor, ist das ein Vorschlag** — er wartet die Antwort ab. Hat der Anrufer darum gebeten, verbindet er direkt.

  Betrifft alle Agenten, weil `transfer_call` ein eingebautes Tool ist.

### Gemessen

**Der EU-Endpunkt wirkt.** Erster Anruf über `api.eu.deepgram.com`: `timeToFirstAudioMs` **514 ms** — der niedrigste Wert aller neun Azure-Anrufe, vorher 629–1381 ms bei einem Median von 811. Das sind rund 300 ms am Median und 115 ms gegenüber dem bisherigen Bestwert. Die erwarteten 462 ms wurden nicht ganz erreicht: der Verbindungsaufbau ist nur ein Teil von `timeToFirstAudioMs`, daneben stehen ARI-/AudioSocket-Aufbau und die Synthese der Begrüßung.

Bei `turnLatencyMs` (1323 ms gegen zuletzt 1369/1377/1392) ist die erwartete Verbesserung um ~136 ms von der Streuung eines Einzelanrufs nicht zu trennen — dafür braucht es mehr Anrufe.


## [0.8.12] – 2026-08-20

### Gemessen

**Das Anruferaudio lief in die USA.** Die Defaults der vier Deepgram-URLs zeigen auf `api.deepgram.com`, und auf dem Live-Dev war keine davon überschrieben — obwohl `docs/tts-provider.md` den EU-Block seit 0.8.x empfiehlt. Von Nürnberg aus gemessen, echter Flux-WebSocket auf `flux-general-multi`:

| Endpunkt | Verbindung offen | TCP-RTT |
|---|---:|---:|
| `api.deepgram.com` (USA) | **514 ms** | 143 ms |
| `api.eu.deepgram.com` (Frankfurt) | **52 ms** | 7 ms |

Die 462 ms schlagen voll auf `timeToFirstAudioMs` durch, weil `start()` die Begrüßung erst nach `Promise.all([stt.start(), tts.start()])` spricht — bei einem HTTP-TTS wie Azure, das gar keine Verbindung aufbaut, war die STT-Strecke der alleinige Flaschenhals. Die laufende Round-Trip-Zeit verzögert zusätzlich jedes EndOfTurn um rund 136 ms, auf jedem Turn.

Nebenbei geprüft: **`westeurope` ist Amsterdam, nicht Deutschland.** Azure bietet Frankfurt als `germanywestcentral` an, von der Dev-Instanz aus 8 ms TCP gegen 15 ms. Der Gewinn ist real, aber klein gegen eine Synthese-TTFA von 61–132 ms, und **Azure-Speech-Keys sind regionsgebunden** (200 gegen `westeurope`, 401 gegen `germanywestcentral`) — ein Wechsel braucht eine neue Ressource. DSGVO-seitig ändert er nichts: Amsterdam ist EU, Frankfurt ist EU. Anders als bei Deepgram war hier also nichts zu reparieren.

### Added

- **`DEEPGRAM_REGION`** (`global` | `eu`, Default `global`) schaltet STT, Aura-TTS, Flux-TTS und die Voice-Agent-API gemeinsam um — gleicher Key, nur andere Domain. Die vier Einzel-URLs bleiben als Escape-Hatch und gewinnen weiterhin.

  Der Grund für einen Schalter statt vier Variablen ist genau der Befund oben: eine vergessene Zeile fällt bei vier Variablen niemandem auf, ein Schalter kann nicht halb greifen. Für den Rest gibt es Diagnose statt Vertrauen — das Startlog nennt jetzt `deepgramRegion` und den **tatsächlich verwendeten** STT-Host, ein unbekannter Regionswert wird als Fehler protokolliert (statt still in den USA zu landen), und laufen Region und einzelne URLs auseinander, warnt die Engine mit den Namen der Abweichler.

  Ein Sonderfall steckt in der Hostwahl: Die Voice-Agent-URL liegt global auf einer **eigenen** Domain (`agent.deepgram.com`), in der EU dagegen auf derselben `api.eu`-Domain wie alles andere. Ein `agent.eu.deepgram.com` existiert nicht — wer beim manuellen Umstellen stumpf ein `eu.` einsetzt, baut eine tote URL. Der Test hält das ausdrücklich fest.


## [0.8.11] – 2026-08-19

### Added

- **Stimmauswahl für Azure.** Der Katalog führte genau eine Stimme (`de-DE-KatjaNeural`) — jede andere musste als ID abgetippt werden, obwohl der Endpoint `GET /api/tts/voices?provider=azure` die Live-Liste längst kennt. Jetzt stehen zehn kuratierte Stimmen im Dropdown: acht deutschsprachige (inkl. je einer österreichischen und schweizerischen) plus zwei englische. Das Freitextfeld bleibt — `westeurope` bietet 774 Stimmen, davon 27 deutsche, und eine gepflegte Vollkopie würde nur veralten.

  Gemessen (Median aus drei Läufen, warme Verbindung, derselbe Satz):

  | Stimme | TTFA | Audiodauer | |---|---:|---:| | `de-DE-ConradNeural` | 61 ms | 8,20 s | | `de-DE-KatjaNeural` | 93 ms | 8,80 s | | `de-DE-FlorianMultilingualNeural` | 97 ms | 7,14 s | | `de-DE-SeraphinaMultilingualNeural` | 132 ms | 8,35 s | | `de-DE-AmalaNeural` | 211 ms | 9,12 s | | `de-DE-Seraphina:DragonHDLatestNeural` | 299 ms | 7,45 s | | `de-DE-Mia:MAI-Voice-2-Flash` | 503 ms | 6,80 s |

### Changed

- **Azure-Default ist jetzt `de-DE-SeraphinaMultilingualNeural`** statt Katja — obwohl Conrad doppelt so schnell antwortet. Grund ist die Laufzeit-Übersetzung: der `callLocalizer` wechselt die Sprache mitten im Gespräch, und die mehrsprachigen Stimmen decken laut Azure über 90 weitere Locales mit derselben Klangfarbe ab. Eine einsprachige Stimme wechselte dabei hörbar die Identität. Für rein deutsche Agenten ohne Übersetzung bleibt Conrad die schnellere Wahl. Betrifft nur neu angelegte Agenten; bestehende behalten ihre Stimme.

### Notes

**Die neuen `MAI-Voice-2`-Stimmen sind trotz des Zusatzes „Flash" nichts für die Telefonie.** 503 ms bis zur ersten Silbe sind das Vier- bis Achtfache der klassischen Neural-Stimmen; ihre 18 Sprechstile zielen auf Vorproduktion, nicht auf ein Gespräch, das auf die erste Silbe wartet. Aufgenommen wurden sie deshalb nicht.

Zur Einordnung der Zahlen: mit **kalter** Verbindung liegen dieselben Stimmen bei 233–254 ms statt 61–132 ms — der TLS-Handshake dominiert. Innerhalb eines Anrufs mit dicht aufeinanderfolgenden Sätzen ist die Verbindung warm, nach einer längeren Hörpause nicht mehr.

Der Katalogtest prüft neu auf doppelte Modell- und Stimm-IDs. Bei wachsenden Listen ist das Copy-Paste-Duplikat der wahrscheinlichste Fehler, und im Dropdown stünde derselbe Eintrag dann zweimal.


## [0.8.10] – 2026-08-19

### Untersucht

**„Rauschen und Klacken" auf den Azure-Testanrufen: Es ist die Ambience, und sie arbeitet korrekt.** Fünf Anrufe auf die Azure-DDI zeigten durchgehend einen Grundpegel von 112–132 RMS. Die pur erzeugte `office`-Ambience bei `volume: 0.25` liegt bei **124,8 RMS (−48,4 dBFS)** — die Aufnahmen treffen die Referenz auf die Nachkommastelle. Ein Kontrollanruf ohne Ambience liegt bei 7 RMS (−73,4 dBFS), also 25 dB darunter; das ist das Komfortrauschen.

Das Klacken ist das Tippen des Presets („Büroatmosphäre (Raumklang + Tippen)"): im Hochtonband gemessen 15 Schübe je Minute, einer alle 4,0 s, je 3–4 Anschläge im Abstand von 180 ms — exakt das dokumentierte Raster. Verstärkt wird beides dadurch, dass `AmbienceMixer.mix()` mit **konstantem Gain** auch auf die Sprachframes addiert: bei 0.25 sind das −38,9 dBFS, praktisch der Pegel des Median-Sprachsignals. Auf einer Freisprecheinrichtung hebt die automatische Verstärkungsregelung das Bett in Sprechpausen zusätzlich an.

**Die naheliegende Vermutung war falsch und ist widerlegt.** Ein HTTP-Provider wie Azure erzwingt an jeder Satzgrenze einen möglichen Queue-Underrun, und `MediaSession.tick()` blendet bei Underrun aus und beim nächsten Frame wieder ein — das war der erwartete Klick-Mechanismus. Gemessen zeigt Azure jedoch **49 Amplitudeneinbrüche je Sprechminute gegen 58 bei Aura**, ist also eher ruhiger, und das Modulationsspektrum der Hüllkurve hat bei 50 Hz keinen Ausschlag, es gibt also kein Artefakt im 20-ms-Rahmenraster. Der Head-of-Line-Emitter aus 0.8.0 hält die Queue gefüllt.

**Der Abschaltversuch hat keinen der Anrufe erreicht.** Der Agent wurde zuletzt um 14:08 gespeichert, alle fünf Anrufe liefen danach, `updatedAt` bewegte sich nicht mehr. Der Code-Pfad ist in Ordnung: `agentResolver` liest pro Anruf frisch ohne Cache, der Mixer entsteht pro Anruf, und das Agentenformular schreibt `ambience.enabled` korrekt in den Body.

### Added

- **Sprechtempo für Azure** (`speak.speed`). Der Adapter baute sein SSML bisher ohne `<prosody>`, das Feld lief also ins Leere — im Katalog stand Azure konsequenterweise mit leeren `knobs`, die UI bot gar keinen Regler an. Jetzt wird der Multiplikator als `<prosody rate>` gesetzt (1.2 → `+20%`), auf 0,5–2,0 geklemmt und beim Klemmen einmal je Anruf gewarnt. Gemessen an Seraphina, gleicher Satz: 8,35 s ohne Angabe, 7,64 s bei 1.1, 6,94 s bei 1.2, 6,21 s bei 1.3. Ohne gesetztes Tempo bleibt das SSML unverändert schlank — ein wirkungsloses `rate='+0%'` wäre nur zusätzliche Angriffsfläche im XML.

### Notes

Als Rückstand notiert: **Ambience-Ducking** (`docs/backlog.md`, 2e). Dass das Bett unter der Sprache in voller Lautstärke weiterläuft, ist der eigentliche Grund, warum 0.25 zu viel ist — mit Ducking wäre derselbe Wert als *Pausenpegel* unproblematisch. Das Steuersignal liegt in `MediaSession.tick()` bereits vor (TTS-Frame oder nicht), die Hüllkurve gehört in den `AmbienceMixer`. Bis dahin hilft `volume` auf 0.10–0.12 oder das Preset `room` (gleiches Bett ohne Tippen).


## [0.8.9] – 2026-08-18

### Gemessen

**Der Einkaufspreis pro Gesprächsminute steht — auf 46 echten Live-Dev-Gesprächen (77,3 Gesprächsminuten, Ø 101 s, Ø 6,8 LLM-Turns).**

| Komponente | Modell | $/Gesprächsmin | Anteil |
|---|---|---:|---:|
| STT | Deepgram `flux-general-multi` | 0,0078 | 28 % |
| LLM | `bedrock/claude-haiku-4-5@eu-central-1` | 0,0060 | 22 % |
| TTS | Azure `de-DE-SeraphinaMultilingualNeural` | 0,0141 | 50 % |
| **Summe** | | **0,0279** | |

Rund **$0,047 pro Anruf** bei Ø 101 s, ohne SIP-Trunk-Minuten. Mit ElevenLabs statt Azure wären es $0,115/min — Faktor 4,1 auf die Gesamtrechnung, Faktor 7,2 auf den TTS-Anteil allein.

Zwei Werte, die nicht geschätzt sind: **2,75 Zeichen/Token für Deutsch** (gegen die Bedrock-Abrechnung gemessen; Englisch liegt bei ~4 — dieselbe Zeichenzahl kostet auf Deutsch also ein Drittel mehr Tokens), und der Requesty-Realpreis **$1,10/$5,50 pro 1M** statt der Anthropic-Liste $1,00/$5,00: `eu-central-1` kostet 10 % Regionsaufschlag, den die EU-Residency wert ist.

### Added

- **Prompt-Caching für Claude-Modelle** (`LLM_PROMPT_CACHE`, Default `true`). Der System-Prompt geht pro Anruf rund sieben Mal erneut raus — einmal je Agenten-Antwort. Ein `cache_control`-Breakpoint auf der System-Message macht daraus einen einmaligen Schreibvorgang und danach Cache-Treffer zu ~10 % des Inputpreises. Live gegen Bedrock gemessen, 23.508 Zeichen System-Prompt: $0,011669 ohne Caching, $0,014299 beim Anlegen, **$0,002296 bei jedem weiteren Aufruf** — Faktor 5,1, amortisiert ab dem zweiten Aufruf.

  Der Breakpoint sitzt bewusst auf der System-Message: Anthropic rendert `tools` → `system` → `messages`, damit sind Tool-Definitionen und System-Prompt in einem Zug gecacht. Die wachsende Historie danach bleibt ungecacht — sie ändert sich pro Turn ohnehin und ist mit ~550 Tokens klein gegen einen großen System-Prompt.

- **LLM-Nutzung aus dem Stream** (`LlmStreamResult.usage`): Prompt-, Completion-, Cache-Treffer- und Cache-Schreib-Tokens. Requesty sendet sie im letzten SSE-Event ohne `stream_options` mit — der Request-Shape bleibt unverändert. Ohne diese Zahlen wäre das Caching in Produktion nicht überprüfbar.

### Notes

**Prompt-Caching wirkt erst ab einer Mindestlänge, und das ist kein Fehler.** Claude cacht ein Präfix erst ab einer modellabhängigen Grenze — Haiku 4.5 braucht 4096 Tokens, das sind rund 11.300 Zeichen deutscher Prompt. Darunter ignoriert die API den Block **stillschweigend**: kein Fehler, kein Schreibaufschlag, aber auch keine Ersparnis. Live gegengeprüft mit 4003 Tokens (knapp darunter) — Kosten mit und ohne `cache_control` identisch.

Weil ein zu früh gesetzter Breakpoint also nichts kostet, ist die Mindestlänge bewusst **kein Gate**, sondern speist nur die Diagnose: liegt der Prompt darunter, sagt die Engine das einmal je Anruf im Log, statt den ausbleibenden Effekt zum Rätsel zu machen. Mit den heutigen Agenten-Prompts (1.036 Zeichen) ist das der Normalfall — der Hebel entsteht erst mit größeren Wissensbasen.

Die **harte** Grenze ist stattdessen das Modell: `cache_control` ist eine Anthropic-Eigenheit, und einem OpenAI- oder Gemini-Modell statt eines Strings ein Content-Block-Array zu schicken, riskiert einen 400 mitten im Anruf. Nicht-Claude-Modelle bekommen den Request deshalb unverändert — im Test und live gegen `openai/gpt-4.1-mini` gegengeprüft.

Ohne Caching überholt der LLM ab etwa 12.000 Zeichen System-Prompt den TTS-Anteil als teuerster Posten (bei 60.000 Zeichen: $0,101/min allein für den LLM). Mit Caching bleibt er auch dort unter dem TTS-Anteil ($0,030/min).


## [0.8.8] – 2026-08-18

### Gemessen

**Alle sieben Engines stehen jetzt mit Zahlen da — der Block ist damit vollständig.**

| Provider | TTFA | $/Minute | Verarbeitung | Deutsch |
|---|---|---|---|---|
| ElevenLabs Flash v2.5 | 138 ms | $0,115 | 🟡 US | ✅ |
| Deepgram Aura-2 | 159 ms | $0,027 | 🟢 EU-Endpoint | ✅ |
| Deepgram Flux TTS | 162 ms | $0,032 | 🟢 EU-Endpoint | ❌ nur Englisch |
| **Azure Neural TTS** | **191 ms** | **$0,013** | 🟢 **EU-Region** | ✅ |
| Fish Audio S2.1 Pro | 324 ms | $0,016 | 🔴 Drittland | ✅ |
| Mistral Voxtral | 461 ms | $0,016 | 🟢 EU | ⚠️ nur geklont |
| Speechify Simba 3.0 | 670 ms | $0,010 | 🟡 US | ✅ |

**Der `sample_rate`-Spike aus dem Plan ist beantwortet: Fish akzeptiert 8000 Hz.** Gegengeprüft mit demselben Satz bei 8000, 16000 und 44100 Hz — die Bytezahlen skalieren mit der Rate (1,76 s / 2,09 s / 1,95 s Sprache). Bei einem ignorierten Parameter wäre dreimal dieselbe Datenmenge gekommen. Es wird also nicht resampelt, und Fish war mit 324 ms schneller als erwartet.

### Added

- **`s2.1-pro-free` im Katalog.** Fish stellt dasselbe S2.1-Pro-Modell kostenfrei bereit — verifiziert, das API-Guthaben bleibt nach einem Aufruf unverändert. Es unterliegt allerdings einer Fair-Use-Policy und gibt laut Fish **keine Zusage zu Uptime oder TTFA**; für einen Telefonagenten ist das die falsche Grundlage, deshalb bleibt `s2.1-pro` der Default.


## [0.8.7] – 2026-08-18

### Fixed

**Ein gescheiterter WebSocket-Handshake nennt jetzt seine Ursache.** Scheitert schon der Verbindungsaufbau, meldet die `ws`-Bibliothek nur `Unexpected server response: 402` — die Erklärung steht im Antwort-Body und blieb bisher verborgen. Der Fish-Adapter liest ihn aus, sodass im Log die Meldung des Dienstes selbst erscheint.

Konkret bei Fish Audio: *„Insufficient API credit. API credit is managed independently from platform credit."* Genau das war der Stolperstein — Fish führt **zwei getrennte Guthabentöpfe**. Die Credits des Weboberflächen-Plans (im Konto sichtbar) gelten nicht für die API; deren Guthaben wird unter fish.audio/app/developers separat aufgeladen. Die Konto-Endpunkte zeigen es unmissverständlich: `/wallet/self/package` meldet 8000 Credits, `/wallet/self/api-credit` meldet `0.000000` bei `cumulative_top_up: 0`.

Der `sample_rate: 8000`-Spike bleibt damit offen — der Adapter kommt ohne API-Guthaben nicht bis zur Synthese.


## [0.8.6] – 2026-08-18

### Gemessen

**Azure Neural TTS löst den Zielkonflikt, an dem alle anderen scheitern: 199 ms Time-to-First-Audio bei $0,013 je gesprochener Minute, deutsche Stimmen und Verarbeitung in `westeurope`.**

Das war die offene Frage seit 0.8.2, und sie fällt deutlicher aus als erwartet. Azure liegt nur 60 ms hinter ElevenLabs — dem schnellsten Anbieter im Feld — und kostet dabei rund ein Zehntel. Die Sorge vor hohem TTFB, die den Adapter überhaupt erst als Wagnis erscheinen ließ, bestätigt sich nicht; die Forenberichte dazu betrafen offenbar andere Regionen oder Aufrufmuster.

Vollständiger Stand (`npm run tts-bench`, drei deutsche Sätze, frische Verbindung je Satz, von Deutschland aus):

| Provider | TTFA | $/Minute | Verarbeitung |
|---|---|---|---|
| ElevenLabs Flash v2.5 | 139 ms | $0,123 | 🟡 US (EU nur Enterprise) |
| **Azure Neural TTS** | **199 ms** | **$0,013** | 🟢 **EU-Region** |
| Deepgram Aura-2 | 213 ms | $0,026 | 🟢 EU-Endpoint |
| Deepgram Flux TTS | 214 ms | $0,034 | 🟢 EU-Endpoint, nur Englisch |
| Mistral Voxtral | 482 ms | $0,017 | 🟢 EU |
| Speechify Simba 3.0 | 667 ms | $0,009 | 🟡 US |

Audio gegengeprüft: `de-DE-KatjaNeural` liefert sauberes 8-kHz-PCM (RMS 2745, Peak 18173, kein Clipping, kein Container-Header).

Damit ist die Ausgangsfrage dieses Blocks beantwortet — ein DSGVO-konformer Ersatz für ElevenLabs mit brauchbarer Latenz und deutschen Stimmen existiert, er heißt Azure und nicht Voxtral.


## [0.8.5] – 2026-08-18

### Added

- **Deutsche Speechify-Stimmen im Katalog**, live abgerufen statt geraten: der Anbieter führt 983 Stimmen, davon 44 mit `de-DE` für simba-3.0. Im Manifest steht eine Auswahl inklusive der `-agent`-Varianten, die ausdrücklich für Sprachassistenten gebaut sind. Die vollständige Liste holt `GET /api/tts/voices?provider=speechify&model=simba-3.0` über den Cursor.

### Gemessen

**Speechify ist der günstigste und zugleich mit Abstand der langsamste Anbieter:** 709 ms bis zum ersten Ton, mit Ausreißern bis 2,1 s — rund das Fünffache von ElevenLabs. Bei $0,010 je gesprochener Minute gegenüber $0,116 ist das ein Kompromiss, aber für einen Telefonagenten auf der falschen Seite.

Der Adapter selbst arbeitet: deutsche Stimme, sauberes 8-kHz-PCM, kein Container-Header.

**Fish Audio antwortet mit HTTP 402** (Payment Required) — das Konto hat kein Guthaben. Damit bleibt die offene Frage aus 0.8.4 offen: ob `sample_rate: 8000` bei `format: "pcm"` akzeptiert wird. Der Adapter steht, der Beweis fehlt.


## [0.8.4] – 2026-08-18

### Added

**Speechify Simba und Fish Audio S2 — damit sind alle sieben Engines aus dem Manifest gebaut.**

**Speechify** sitzt auf der HTTP-Basisklasse: ein `POST /v1/audio/stream` je Satz, `pcm_8000` nativ, also kein Resampling. Default ist `simba-3.0` und nicht das neuere `simba-3.2` — **nur 3.0 spricht Deutsch**. Die dokumentierten `*_32`-Stimmen gehören zu 3.2 und damit zu Englisch; für 3.0 gibt es keine öffentliche Liste, deshalb steht im Katalog bewusst **keine** deutsche Stimme und das Freitextfeld trägt, bis jemand mit Schlüssel `GET /v1/voices` abruft. Erfundene Stimmnamen hatten wir schon.

Falls Speechify statt rohem PCM doch einen WAV-Container liefert, schneidet der Adapter den RIFF-Header ab. Die Prüfung kostet nichts und entfällt still, wenn kein Header kommt — mit Header wären es 44 Byte Kopfdaten im Sprachkanal, am Satzanfang als Knacks hörbar.

**Fish Audio** fällt zweimal aus der Reihe: Es serialisiert mit **MessagePack** statt JSON (`@msgpack/msgpack`, die einzige neue Laufzeitabhängigkeit des ganzen Blocks) und rechnet in **UTF-8-Bytes** statt Zeichen ab — deutsche Umlaute und ß kosten doppelt. `metrics.ttsCharacters` trägt dort deshalb Bytes; eine zeichengenaue Zahl wäre für die Kostenrechnung schlicht falsch. Wie ElevenLabs kennt Fish kein serverseitiges Clear, also trennt `clear()` hart und der nächste Satz verbindet lazy neu — samt erneutem `start`-Event, sonst wüsste der Server weder Stimme noch Format.

**Fish ist doppelt gesperrt.** Der Anbieter wird aus China betrieben, ohne Angemessenheitsbeschluss, und Anrufaudio ist personenbezogen. Ohne `FISH_AUDIO_ENABLED=true` erscheint er weder im Panel noch baut ihn der Anruf. Der Katalog-Endpoint prüft die Freigabe mit — ein Provider, den man wählen kann, der aber still auf Aura zurückfiele, wäre schlimmer als gar keiner.

### Changed

- `speak` kennt drei neue Felder für den Fish-Feinschliff: `temperature`, `topP` (je 0–1 mit Validator) und `latencyMode` (`low`/`balanced`/`normal`, Default `low` — für Telefonie ist der Qualitätsgewinn der übrigen Stufen die Zusatzlatenz nicht wert). Sie kamen bewusst erst jetzt und nicht auf Vorrat in 0.8.0: Felder, die kein Adapter liest, sind totes Gewicht.

### Ungeprüft

Für Speechify und Fish lag kein Schlüssel vor — beide Adapter sind gegen die dokumentierten Wire-Formate gebaut, nicht gegen die laufende API. Nach den Erfahrungen dieses Blocks (erfundene Voxtral-Stimmen, falsch verstandenes `Flushed` bei Flux) ist das ausdrücklich ein Vorbehalt und kein Nebensatz. Der konkreteste offene Punkt: ob Fish `sample_rate: 8000` bei `format: "pcm"` akzeptiert. Die Doku nennt 44100 als Default und listet keine erlaubten Werte; wird der Wert ignoriert, käme Audio in falscher Rate an — hörbar als zu schnelle oder zu langsame Sprache.


## [0.8.3] – 2026-08-18

### Added

**Deepgram Flux TTS — und damit endlich ein ehrliches Barge-in.** Der eigentliche Gewinn ist nicht die Latenz (gemessen 201 ms, zwischen Aura und ElevenLabs), sondern eine Lücke, die seit jeher offenstand: `runAssistantTurn` schreibt den Assistententurn erst nach vollständigem LLM-Stream in die Historie, und bei Barge-in kehrt der `catch` vorher zurück — **der halbe Satz, den der Anrufer tatsächlich gehört hat, fehlte danach komplett**. Das Modell wusste nicht, was es gesagt hatte, als es unterbrochen wurde, und wiederholte es gern.

Flux ersetzt Auras `Clear` durch `Interrupt` und meldet mit `SpeechInterrupted` zurück, was wirklich gesprochen wurde. Das neue `interrupted`-Event trägt den Text in die Historie und ins DB-Transkript — bewusst ohne Generations-Gate, denn gesprochen ist gesprochen, unabhängig vom Abbruch.

Damit die Meldung stimmt, reicht der callHandler jetzt `pendingPlayoutMs` bis in `cancelActiveTurn()` durch (`VoiceSessionOptions`, ein Callback statt einer Referenz — die Session bekommt eine Zahl, keinen Zugriff auf die Medienstrecke). Ohne diese Korrektur meldete der Server ein zu langes `text_spoken`: Zwischen gesendetem und gehörtem Audio liegt der Playout-Puffer, bei langen Sätzen mehrere Sekunden. Die Historie behauptete dann Sätze, die nie zu hören waren — schlechter als gar keine Kürzung. Live geprüft: mit korrigiertem Offset liefert der Server genau den gehörten Ausschnitt.

Im Voice-Agent-Pfad ist Flux ein einzelnes Feld — `version: "v2"` neben dem `flux-*`-Modellnamen.

### Fixed

Zwei Abweichungen zur Dokumentation, die erst gegen die echte API auffielen:

- **`Flushed` ist NICHT das Turn-Ende.** Anders als bei Aura bestätigt es nur den Eingang der Flush-Anforderung — das Audio beginnt danach (gemessen: `Flushed` bei +1229 ms, erstes Audio bei +1306 ms). Wer darauf `flushed` emittiert, meldet das Turn-Ende, bevor der erste Ton läuft. Das Event hängt jetzt an `SpeechMetadata`, das laut Doku *und* Messung nach dem letzten Audioframe kommt.
- **Flux spricht erst nach `Flush`.** Ein `Speak` allein erzeugt nur `SpeechStarted` und wartet — anders als Aura, das sofort losläuft.

### Changed

- **Flux TTS steht auf 🟢 statt 🟡.** In 0.8.0 hatte ich es als vermutlich US-only eingestuft, weil Deepgram `/v2/speak` in seiner Regionsliste nicht aufführt. Live geprüft bedient `api.eu.deepgram.com` den Pfad aber sehr wohl — von Deutschland aus sogar schneller als global (113 ms gegenüber 159 ms). Für eine belastbare Zusage sollte man sich das von Deepgram bestätigen lassen, solange die Doku schweigt.
- Die Event-Map `TtsStreamEvents` liegt jetzt in `native/types.ts` bei der Naht statt in `ttsStream.ts`: `interrupted` kommt von Aura gar nicht, die Map gehört also nicht zu einer Implementierung. `ttsStream.ts` re-exportiert sie.
- `TtsStreamLike.clear()` nimmt optional `unplayedMs` entgegen. Optional, damit Aura, ElevenLabs, die HTTP-Basisklasse und die Test-Fakes zuweisbar bleiben.

**Einschränkung, die bleibt:** Flux TTS gibt es nur auf Englisch (sieben Stimmen). Für die deutschen Bestandsagenten ist es damit nicht einsetzbar — der Wert liegt vorerst in der Barge-in-Mechanik und in englischsprachigen Agenten.


## [0.8.2] – 2026-08-18

### Added

**Azure Neural TTS als vierte Engine.** Anlass war eine unbequeme Lücke: Von den bisherigen Engines verarbeitet nur Voxtral in der EU — und dort gibt es keine deutschen Preset-Stimmen, Deutsch geht nur über eine geklonte oder cross-lingual gesprochene englische Stimme. Azure schließt genau das: gewachsener deutscher Stimmkatalog **und** Verarbeitung in einer EU-Region (`westeurope`, `germanywestcentral`), preislich gleichauf mit Voxtral und mit Commitment-Tarif halb so teuer.

Der Adapter (`src/native/ttsAzure.ts`) sitzt auf der HTTP-Basisklasse aus 0.8.0 — ein `POST /cognitiveservices/v1` je Satz mit SSML im Body. `raw-8khz-16bit-mono-pcm` und `raw-16khz-16bit-mono-pcm` sind native Ausgabeformate, es wird also **nicht** resampelt.

Zwei Dinge, die beim Bauen Aufmerksamkeit brauchten. Erstens das **XML-Escaping**: Der Body ist SSML, und ein kaufmännisches Und aus der LLM-Antwort („Meyer & Sohn") zerreißt das Dokument — Azure antwortet mit 400, der Satz fällt stumm aus. Zweitens der **Stimmkatalog**: Azure führt über 600 Stimmen, und nach den erfundenen Voxtral-Presets steht im Manifest nur ein einziger, belegter Einstiegswert. Die vollständige, regionsaktuelle Liste holt `GET /api/tts/voices?provider=azure` live bei Azure ab; das Freitextfeld nimmt jeden Namen entgegen, auch Custom Neural Voices.

Wie bei Aura **ist** der Stimmname das Modell (`de-DE-KatjaNeural`) — er steht deshalb in `speak.model`, nicht in `speak.voice`.

### Bewusst nicht gebaut

**Kein WebSocket-v2-Pfad.** Nur der kann Text streamen (Tokens direkt in den Socket statt auf Satzgrenzen zu warten), aber Microsoft unterstützt ihn ausschließlich in den SDKs für C#, C++ und Python; für Node gibt es weder Feature noch öffentlich dokumentiertes Wire-Format. Ein Nachbau wäre geraten statt spezifiziert — alle bisherigen Integrationen hatten dokumentierte Protokolle. Erst messen, dann entscheiden, ob der Aufwand sich lohnt.

**Die Latenz ist noch ungemessen**, weil hier kein Azure-Schlüssel vorlag. Der Provider steht im Messharness (`npm run tts-bench`) bereits mit drin — sobald `AZURE_SPEECH_KEY` gesetzt ist, steht die Zahl neben den anderen dreien. Fremdmessungen sehen Azure bei 150–250 ms; Microsoft selbst nennt in der eigenen Doku keine Zahl, sondern nur die Mess-API dafür.


## [0.8.1] – 2026-08-18

### Changed

**Die ElevenLabs-Basis-URL gilt jetzt systemweit — `ELEVENLABS_BASE_URL`.** Bis 0.8.0 war sie halb konfigurierbar: die native Kaskade las `NATIVE_TTS_ELEVEN_URL`, die Dritt-TTS-Durchreiche der Voice-Agent-API hatte `wss://api.elevenlabs.io/v1` hartkodiert. Wer den einen Pfad umstellte, änderte am anderen nichts — und merkte es nicht, weil beide Pfade dieselbe Stimme sprechen.

Anlass ist die **EU-Data-Residency von ElevenLabs**: Unter `wss://api.eu.residency.elevenlabs.io/v1` liegt die Speicherung in der EU, zusammen mit Zero Retention Mode auch die Verarbeitung. Damit lässt sich die Engine mit der besten gemessenen Latenz (146 ms) DSGVO-konform betreiben, ohne sie zu ersetzen. Ein Schalter, beide Pfade.

Der Default bleibt bewusst der globale Endpoint: Data Residency ist ein Enterprise-Feature, ein normaler Account bekommt auf dem Residency-Host keine Verbindung. Als Default würde die Variable jede Installation ohne Enterprise-Vertrag beim ersten ElevenLabs-Anruf brechen. `NATIVE_TTS_ELEVEN_URL` bleibt als Alias gültig.

Die DSGVO-Einstufung für ElevenLabs steht damit im Panel und in der Doku auf 🟢 *mit* EU-Residency (ohne sie unverändert 🟡) — dieselbe Logik wie bei Deepgram.


## [0.8.0] – 2026-08-18

### Added

**Mistral Voxtral als dritte TTS-Engine — und ein Provider-Katalog, aus dem sich alles Weitere speist.** Bis 0.7.x kannte das Projekt genau zwei Stimmen-Anbieter, und Modell wie Stimme waren im Agenten-Panel reine Freitextfelder: keine Auswahl, keine Validierung, keine Aussage darüber, wo Anrufaudio eigentlich verarbeitet wird. Neu ist das Manifest `src/tts/catalog.ts` als einzige Quelle der Wahrheit — daraus stammen das Mongoose-Enum, die Auswahlfelder im Panel, die DSGVO-Badges und die Doku-Tabellen. Ein siebter Provider ist damit ein Katalogeintrag, kein neuer Zweig in vier Dateien. Der Katalog liegt als `GET /api/tts/providers` unter dem Formular; er meldet nur, **ob** ein API-Key gesetzt ist, nie seinen Wert.

Voxtral selbst spricht neun Sprachen inklusive Deutsch, kostet $0,016 je 1000 Zeichen (rund ein Siebtel von ElevenLabs Flash/Turbo) und verarbeitet als einzige Engine im Feld standardmäßig in der EU. Anders als Aura und ElevenLabs hält es keinen Socket offen, sondern fährt einen HTTP-Request je Satz — die neue Basisklasse `native/ttsHttp.ts` stellt dahinter dieselben Zusagen her, auf die der Orchestrator baut: Audio in Auftragsreihenfolge (Head-of-Line-Emitter, damit ein vorgeholter Satz das Audio nicht verschränkt), `flushed` erst wenn wirklich alles übergeben ist, und ein Barge-in, das laufende Requests abbricht **und** Nachzügler stummschaltet, die schon im Reader lagen.

**Resampler (`src/audio/resample.ts`).** Voxtral gibt fest 24 kHz aus, die Telefonstrecke fährt 8 kHz — und nacktes Dezimieren wäre keine Option gewesen: alles zwischen 4 und 12 kHz, also Zischlaute und Plosive, faltete sich zurück ins Sprachband und wäre als metallisches Sirren hörbar. Die vorhandenen Filter im Medienpfad helfen dagegen nicht, der DC-Blocker ist ein 6-Hz-*Hoch*pass. Jetzt läuft ein Polyphase-FIR mit Fenster-Sinc-Prototyp (Cutoff 3600 Hz, ~96 Taps) davor; gemessen ist die Kurve bis 3 kHz flach und bei 4 kHz bereits 48,7 dB unten. Der Filterzustand überlebt Chunk-Grenzen inklusive eines halben Samples — ein Netzwerk-Chunk darf mitten in ein 16-Bit-Wort fallen.

**Voice-Cloning-API** (`/api/tts/voices`): auflisten, aus Referenzaudio klonen, löschen. Voxtral klont zero-shot ab etwa drei Sekunden. Wichtig und in `docs/tts-provider.md` ausführlich begründet: Das Referenzmaterial darf **nicht** aus ElevenLabs-Ausgaben stammen — deren Nutzungsbedingungen untersagen, erzeugtes Audio als Eingabe für Modelltraining oder konkurrierende Dienste zu verwenden. Sauber ist, aus derselben Originalaufnahme neu zu klonen. Beim Anlegen wird immer eine Löschfrist mitgegeben (`retention_notice`, Standard 30 Tage), denn die geklonte Stimme einer identifizierbaren Person ist ein personenbezogenes Datum.

**Messharness (`npm run tts-bench`).** Die Herstellerangaben zur Latenz gehen weit auseinander — Mistral nennt 70–90 ms, das ist aber reine Modellzeit; die API liefert laut eigener Doku rund 0,8 s bis zum ersten Audio. Statt das zu glauben, schickt das Harness dieselben deutschen Sätze durch jeden konfigurierten Provider und misst TTFA, Audiodauer, Zeichen und Kosten. Provider ohne Key werden übersprungen statt still auf Aura zurückzufallen. Ergänzend landen die Turn-Latenzen jetzt auch pro Anruf in der Datenbank (`metrics.turnLatencyMs`, `turnThinkMs`, `turnTtsMs`, `turns` — Median über alle Agenten-Turns); berechnet wurden sie schon immer, sie landeten bisher nur im Log.

**DSGVO-/EU-Residency-Einstufung** je Provider: als Badge direkt neben der Auswahl im Panel und ausführlich in `docs/tts-provider.md`, inklusive der Empfehlung, für Deepgram (STT wie TTS) den EU-Endpoint zu konfigurieren.

### Changed

- **Agenten-Panel: Modell und Stimme sind jetzt Auswahlfelder** statt Freitext, gespeist aus dem Katalog, mit Freitext-Ausweg für eigene und geklonte IDs. Das Formularmodell hält Modell und Stimme je Provider getrennt (`modelBy`/`voiceBy`), damit beim Umschalten kein Wert verlorengeht — die bisherige Sonderlösung mit zwei Feldern für eine Datenbankspalte hätte sich bei sechs Providern verzwölffacht. In der Datenbank landet unverändert nur der Wert des aktiven Providers.
- **Provider-Auswahl folgt dem Pfad.** Die Deepgram-Voice-Agent-API reicht nur eigene Stimmen und ElevenLabs durch; im Panel erscheinen deshalb nur Provider, die im gewählten `voiceProvider` auch laufen, mit Hinweiszeile statt ausgegrauter Option.
- **`buildNativeTts` ist eine Builder-Tabelle** (`src/native/ttsFactory.ts`) statt einer if/else-Kette im Orchestrator. Sechs Zweige mit identischer Form sind eine Matrix; der Fallback bleibt bewusst imperativ außerhalb der Tabelle, weil er die eigentliche Zusage ist: unvollständige Konfiguration fällt mit Warnung auf Aura zurück, ein Anruf scheitert nie an der TTS-Auswahl. Nebeneffekt: jeder Builder prüft seinen eigenen Modellstring, die providerübergreifende Heuristik `!model.startsWith("aura")` entfällt.
- Das `speak.provider`-Enum stammt jetzt aus dem Katalog und enthält — wie schon bei `voiceProvider` — bewusst nur **implementierte** Provider.
- **GlassKit auf 1.12.0 / 1.11.0 angehoben.** Beim Bau des Panels fiel auf, dass `glk-select` seine `<option>`-Kinder nur einmal übernahm — jeder Select mit dynamischer Liste (Provider je Pfad, Modelle und Stimmen je Provider) zeigte dauerhaft den ersten Stand. GlassKit hat das generisch in `base.js` behoben; der hiesige Zwischenfix ist wieder entfernt, `package.json` verlangt die reparierte Version.

### Fixed

- **Voxtral: falscher Feldname und erfundene Stimmen.** Gegen die echte API geprüft: die SSE-Deltas heißen `audio_data`, nicht `delta` — der Adapter las ins Leere und lieferte bei HTTP 200 null Audio. Und die 20 „Preset-Stimmen" aus der Doku-Recherche stammten aus dem Open-Weights-Repo; die Cloud-API kennt zehn, alle englisch, davon eine weibliche. Für einen deutschen Agenten heißt das: Voxtral braucht eine geklonte Stimme, die Presets sind ein Demo-Satz. Katalog korrigiert, PCM-Breite (float32 LE) ist jetzt verifiziert statt erkannt.
- **ElevenLabs meldet kein Turn-Ende.** Der reale `stream-input`-Endpoint sendet `isFinal` erst beim Verbindungsende, nicht nach `flush` — mit `auto_mode=true` wie `=false`. Der Kopfkommentar des Adapters behauptete das Gegenteil, der Fake-Server im Test hat es nie auffallen lassen. Produktiv folgenlos (einziger Verbraucher wäre `agentAudioDone`, und das Auflegen wartet über `MediaSession.pendingMs()`), aber dokumentiert — und das Messharness erkennt das Ende jetzt über ein Ruhefenster statt über `flushed`.
- **Nativ-only-Provider im Deepgram-Voice-Agent-Pfad ließen den Anruf scheitern.** `buildSpeak` fiel für alles außer `eleven_labs` direkt in den Deepgram-Zweig durch und hätte ein fremdes Modell (etwa `voxtral-mini-tts-latest`) als Deepgram-Modellnamen in die Settings-Message geschrieben — die Voice-Agent-API lehnt das ab. Vor der Provider-Erweiterung konnte der Fall nicht auftreten, mit ihr wäre er sofort da gewesen. Jetzt greift derselbe Warn-und-Fallback-Weg wie bei unvollständiger ElevenLabs-Konfiguration.
- **Der Admin-Error-Handler machte aus Client-Fehlern ein opakes 500.** Fastify-eigene Fehler (Schema-Validierung, 404, Payload zu groß) tragen ihren Status selbst, wurden aber verschluckt: Aufrufer erfuhren nicht, was an ihrer Anfrage falsch war, und jeder Tippfehler landete als Fehler im Server-Log. Client-Status im 4xx-Bereich werden jetzt durchgereicht.


## [0.7.5] – 2026-07-27

### Fixed
- **Der Mattglas-Effekt der Tab-Bar hatte nie gewirkt.** GlassKit setzt dort ein `backdrop-filter`, aber gleich zwei Dinge auf unserer Seite haben es neutralisiert: die Zentrierung per `transform: translateX(-50%)` und der `view-transition-name` auf dem Host. Beide isolieren das Element, sodass der Filter nichts mehr zu verwischen hat. Die Zentrierung läuft jetzt über Flexbox, und die Bar bekommt keinen Transition-Namen mehr (sie sieht über alle Views gleich aus; nur der aktive Reiter blendet weich statt hart um). Verifiziert mit einem Headless-Chrome-Vergleich beider Varianten.
- **Login-Bildschirm zeigte noch das „VOH"-Textbadge** statt des App-Icons.

### Changed
- **Die Tab-Bar behält bewusst die GlassKit-Farben.** Ein Zwischenstand hatte sie eigens eingefärbt — das war die Behandlung des Symptoms: Sie wirkte nur deshalb zu durchsichtig, weil der Blur fehlte. Mit funktionierendem Filter tragen `--gl-surface-3`/`--gl-surface-1` wie im Showcase des Design-Systems.

## [0.7.4] – 2026-07-27

### Added
- **Agent duplizieren** — Symbol oben rechts im Agent-Formular (nur bei gespeichertem Agenten). Legt die komplette Konfiguration als neuen Agenten an und öffnet ihn direkt. Bewusst **nicht** mitkopiert werden `targetNumbers` und `widget.exten`/`widget.key`: Rufnummer und Pseudo-Durchwahl identifizieren einen Agenten eindeutig — bei zwei Agenten auf derselben DDI landete ein Anruf beim erstbesten Treffer, und welcher das ist, wäre Zufall. Die Kopie startet daher ohne Nummer.

### Fixed
- **Kopfzeile lag unter der Dynamic Island** (installierte App auf iOS). `viewport-fit=cover` legt die Seite bewusst unter Notch und Home-Indicator, aber `.app-head` hatte ein festes `padding: 16px 16px 0` — nur die Tab-Bar berücksichtigte `safe-area-inset-bottom`. Jetzt gibt es `--safe-t/r/b/l` für alle vier Seiten; im **Querformat** wandert die Aussparung an den Rand, weshalb auch links/rechts zählen. `max(16px, …)` hält am Desktop die gewohnten Abstände.
- **`100dvh` statt `100vh`** — auf mobilen Browsern erzeugte die volle Viewport-Höhe einen Überhang, sobald die Adressleiste ein- und ausfuhr.

### Changed
- **Fensterleiste der installierten App nicht mehr orange.** `theme-color` stand auf der Logo-Akzentfarbe `#f5a623`; bei Chrome färbt das die komplette Titelleiste, und ein oranger Balken über der petrolfarbenen Oberfläche wirkt wie ein Fremdkörper. Jetzt der App-Hintergrund (`#0e2530` dunkel, `#e8ecf1` hell, beides GlassKit-Tokens), inkl. Splash-Screen-Farbe im Manifest. Zwei `media`-Tags decken die OS-Einstellung ab; beim manuellen Theme-Wechsel in der App zieht `applyTheme` die Farbe nach. Orange bleibt Akzent, wo es auf kleiner Fläche wirkt.
- **App-Icon statt „VOH"-Textbadge** in der Kopfzeile.

## [0.7.3] – 2026-07-27

### Fixed
- **Ein Anruf mit Sprach-Prior kostete einen LLM-Call zu viel.** Bei vorbelegter Sprache blieb der Erkennungs-Zweig aktiv, solange der Bestätigungs-Lauf lief — jeder weitere Anrufer-Turn setzte damit `rerunPending` und stieß nach dem Ergebnis einen zweiten Lauf an, der nichts Neues erbrachte. Im Live-Log als zwei „Ansagen lokalisiert" pro Prior-Anruf sichtbar (ohne Prior nur eins). Die Bestätigung braucht jetzt genau einen Lauf; ohne Prior bleibt der Rerun erhalten, weil dort mehr Kontext echter Gewinn ist.

## [0.7.2] – 2026-07-27

### Fixed
- **Vorübersetzungen wurden nie gespeichert** (`Mongoose maps do not support keys that contain "."`). Die Einträge lagen als Mongoose-`Map`, deren Keys keine Punkte enthalten dürfen — unsere Pool-Keys heißen aber genau `filler.0`, `idle.1`, `tool.<name>`. Der Fehler trat erst im Update-Cast zur Laufzeit auf, nicht beim Anlegen des Dokuments, und blieb deshalb bis zum ersten Live-Anruf unsichtbar: Der Katalog wurde übersetzt, der Write scheiterte, der Agent fiel stumm auf die Standardsprache zurück. Die Einträge liegen jetzt als **Array** mit explizitem `key`-Feld — damit existiert die Einschränkung strukturell nicht mehr. Bestehende Daten sind nicht betroffen (es wurde nie etwas geschrieben).

### Changed
- **Aktiviertes Anrufer-Gedächtnis ohne `CALLER_PROFILE_SECRET` warnt jetzt** (einmal pro Prozess). Vorher blieb es stillschweigend wirkungslos — wer den Schalter am Agenten setzt und das Secret vergisst, sucht den Fehler sonst beim Feature statt bei der Konfiguration.

## [0.7.1] – 2026-07-27

### Changed
- **Status-Abschnitt aus beiden READMEs entfernt.** Er zählte die Features ein zweites Mal auf, war inhaltlich veraltet (nannte 112 Tests, es sind 263) und stand optisch quer zum Rest. Was er sagte, steht besser in der Feature-Liste; die Roadmap-Zeile am Ende steht im [Backlog](docs/backlog.md).
- **Erster Feature-Bullet nennt keinen Provider mehr.** „call answering & natural voice dialogue (Deepgram Voice Agent)" nahm dem direkt folgenden Bullet die Aussage weg — dort steht, dass die Voice-Plattform hinter einer neutralen Schnittstelle austauschbar ist. Jetzt: „answers calls over SIP and holds a natural voice conversation".

## [0.7.0] – 2026-07-27

### Added
- **Begrüßung in der Sprache des Anrufers.** Die Begrüßung geht raus, bevor der Anrufer ein Wort gesagt hat — die Laufzeit-Lokalisierung aus 0.6.26 kommt dafür grundsätzlich zu spät, egal wie schnell sie ist. Der Agent merkt sich deshalb nach dem Gespräch die bestätigte Sprache je Rufnummer und begrüßt beim nächsten Anruf direkt in dieser Sprache. Opt-in pro Agent (`callerMemory.language`), zusätzlich `CALLER_PROFILE_SECRET` nötig. Wirkt über den aufgelösten Agenten und damit für **beide** Provider ohne Provider-Code.
- **Vorübersetzte Ansagen (`agentTranslations`).** Der Ansagen-Katalog wird außerhalb des Anrufs übersetzt — inklusive Greeting, das die Laufzeit-Übersetzung nie erreichen konnte. Zur Laufzeit ist es ein Map-Lookup. Erzeugt wird nach dem Speichern eines Agenten, nach einem Anruf in einer noch unbekannten Sprache und auf Knopfdruck im Admin.
- **Jede Übersetzung ist an ihren Quelltext gebunden.** Jeder Eintrag trägt den Hash seines Originals; passt der nicht mehr, gilt er als veraltet und wird nicht ausgespielt — egal ob über Admin-UI, API, Seed-Script oder direkt in der Datenbank geändert wurde. Es gibt bewusst keinen Lösch-Hook, der genau einen Fall vergessen könnte. Bis die Neuübersetzung durch ist, spricht der Agent die Standardsprache: lieber deutsch als veraltet-englisch.
- **`agent.contentLanguage`** — die Sprache, in der Begrüßung und Ansagen *verfasst* sind. Bislang gab es dafür kein Feld: `agent.language` ist die STT-Sprache und bei `"multi"` ohne Aussage über den Katalog, weshalb das Modell die Ausgangssprache bei **jedem** Anruf erraten musste. Leer = wird beim Speichern aus Begrüßung und System-Prompt erkannt (Stopwort-Scorer, kein LLM-Call) und eingetragen; ein gesetzter Wert wird nie überschrieben.
- **Admin: „Übersetzte Ansagen ansehen…"** zeigt je Sprache Original und Übersetzung untereinander, markiert veraltete Einträge und erlaubt das Neuerzeugen. Ein fehlender Eintrag wird als Lücke angezeigt statt weggelassen — ein Übersetzungs-Fehlschlag wie in 0.6.28 wäre damit sichtbar gewesen, statt nur im Requesty-Log zu stehen.
- **Metriken** `greetingLanguage`, `priorSource` und `priorConfirmed` je Anruf. Ohne sie ließe sich nicht beurteilen, ob der Prior überhaupt trägt.

### Changed
- **Der Lokalisierungs-Prompt bekommt die Ausgangssprache genannt** statt sie erraten zu lassen. Das Pflichtfeld `catalogLanguage` in der Antwort **bleibt** — nicht wegen des Werts, sondern weil der erzwungene Zwischenschritt vor dem Formulieren den 0.6.28-Fix trug. Aus „erkenne" wird „bestätige"; weicht die Antwort ab, wird gewarnt.
- **Der `CallLocalizer` kann vorgewärmt starten** (`preload`). Bei vorbelegter Sprache läuft die Erkennung trotzdem an — sie liefert die Anredeform, die eine statische Vorübersetzung nicht kennen kann — und ein einzelner Scorer-Widerspruch schaltet sofort um, ohne auf das LLM zu warten.

### Security
- Rufnummern im Anrufer-Gedächtnis werden als **HMAC** abgelegt, nie im Klartext; ein TTL-Index lässt Profile nach `CALLER_PROFILE_TTL_DAYS` verfallen. Ohne `CALLER_PROFILE_SECRET` bleibt das Gedächtnis vollständig aus — bewusst kein Fallback auf `ADMIN_SESSION_SECRET`. Gespeichert wird ausschließlich die Sprache: Eine Rufnummer ist keine Person, und was bei der Sprache ein Schönheitsfehler ist, wäre bei inhaltlichen Erinnerungen eine Datenpanne. Web-Anrufe, interne Durchwahlen und unterdrückte Nummern bekommen kein Profil.
- **Bestätigung und Widerspruch zählen verschieden.** Wer auf Englisch begrüßt wird, antwortet eher auf Englisch — auch wenn ihm Deutsch lieber wäre. Eine Bestätigung zählt daher nur hoch, ein Widerspruch überschreibt sofort. Aus einer Fehlzuordnung kommt man mit einem einzigen Anruf wieder heraus; dasselbe entschärft geteilte Anschlüsse.

## [0.6.30] – 2026-07-26

### Fixed
- **Tool-Fortsetzungen nach einem Filler wurden nicht mehr latenzgemessen.** `speakFiller` unterdrückt den `agentStartedSpeaking`-Emit, damit die Filler-Ansage die A/B-Latenzzahlen nicht verfälscht — das galt bisher aber für den Rest des Turns, sodass ausgerechnet die langsamen Runden (die mit Filler) gar keine Messung mehr hatten. Die Messung wird jetzt nach der Tool-Antwort neu scharf geschaltet: `total` bleibt bewusst die volle Wartezeit des Anrufers ab seinem Sprechende (inklusive Tool), `ttt`/`tts` werden für die Fortsetzungsrunde neu genommen statt veraltete Werte der ersten Runde zu zeigen. Die Log-Zeile trägt dann `afterFiller: true`, damit diese Turns beim A/B-Vergleich getrennt ausgewertet werden können.

## [0.6.29] – 2026-07-26

### Changed
- **Der Timer-Filler wird jetzt geloggt** (`Filler-Ansage` mit Text, auslösenden Tools und Wiederholungs-Flag). Bisher war ausgerechnet das schwerer zu beobachtende der beiden Ansagen-Features nur im Transkript sichtbar, während die Stille-Ansage protokolliert wurde.
- **`Stille-Ansage` nennt die Eskalationsstufe** (`stage: "1/2"`). Aus dem Log allein war vorher nicht erkennbar, welche Stufe gerade lief — nötig, um `idlePrompts.timeoutMs` sinnvoll einzustellen.
- **Tool-Aufrufe loggen ihr Ende mit Dauer** (`FunctionCall fertig` mit `ok` und `ms`). Die Tool-Dauer ist die Größe, an der `fillers.delayMs` ausgerichtet wird; bisher stand nur der Start im Log.

## [0.6.28] – 2026-07-26

### Fixed
- **Ansagen blieben bei englischen Anrufern deutsch.** Im Live-Test antwortete das Lokalisierungs-Modell mit `{"language":"en"}` **ohne** `phrases` — Sprache erkannt, Übersetzung verweigert. Ursache war der Prompt selbst: Er bot mit „spricht der Anrufer dieselbe Sprache wie der Katalog, antworte NUR mit dem Code" eine billige Abkürzung an, und gpt-4.1-mini nahm sie bei englischen Anrufern reproduzierbar auch dann, wenn der Katalog deutsch war. Bemerkenswert: Bei **Spanisch** übersetzte derselbe Prompt im selben Lauf korrekt — die Abkürzung wird also sprachabhängig falsch genommen, was sich nicht herleiten, sondern nur messen lässt.
- **Der naheliegende Gegenentwurf war schlechter.** „phrases immer zurückgeben, unverändert wenn es schon passt" lieferte bei **Italienisch** zweimal von zwei Läufen die deutschen Originale und bei Französisch einmal von zwei — dieselbe Verweigerung in anderer Verkleidung. Nebenbefund: Auch bei `temperature: 0` unterscheiden sich Läufe gelegentlich, Einzelmessungen taugen hier nichts.
- **Behoben, indem dem Modell die Entscheidung genommen wird.** Der Prompt kennt keinen Weg mehr, die Formulierung zu überspringen; stattdessen benennt das Modell in einem neuen Pflichtfeld `catalogLanguage` erst die Ausgangssprache und formuliert dann bedingungslos jeden Katalog-Wert. Dieselbe Mechanik wie beim `formality`-Feld aus 0.6.26: erst benennen lassen, dann handeln lassen. Gemessen 15/15 über fünf Sprachfälle × drei Wiederholungen.
- **Nebeneffekt, der bleiben darf:** Da nicht mehr abgekürzt wird, zieht das Modell die Anredeform jetzt auch **innerhalb derselben Sprache** nach — duzt der Anrufer auf Deutsch, wird aus „Sind Sie noch da?" ein „Bist du noch da?". Passt schon alles, kommen die Originaltexte zeichengleich zurück (gemessen 7/7).
- **Diagnose im eigenen Log:** Der CallLocalizer protokolliert jetzt `language`, `catalogLanguage`, `formality` und die Anzahl gelieferter Ansagen. Der Fehler oben war ausschließlich im Requesty-Dashboard sichtbar.

## [0.6.27] – 2026-07-26

### Added
- **Stille-Reengagement: Nachfassen, wenn der Anrufer schweigt (beide Provider).** Schweigt der Anrufer länger als `idlePrompts.timeoutMs`, spricht der Agent eine Ansage aus einem Pool. Die **Zeilenreihenfolge ist die Eskalationsstufe** (Zeile 1 = sanfte Nachfrage, Zeile 2 = konkretes Angebot) — kein Rotieren, damit der Betreiber die Leiter selbst schreibt. Nach `maxPrompts` Ansagen endet sie, mit `hangupAfter` im Auflegen: Der Abschied wird über dieselbe Drain-Logik wie `end_call` zu Ende gesprochen, bevor die Leitung fällt. Opt-in pro Agent, Default aus. Deckt mehr ab als „der Anrufer zögert": das **Dead Air nach einem abgebrochenen Barge-in** (Anrufer sagt „äh—", das Final-Transkript ist leer, es startet kein neuer Turn — bisher konnte nur der Anrufer das auflösen), **einseitige Audiostrecken** (stummes Headset, Handy in der Tasche) und **liegengelassene Anrufe**, die sonst STT-, TTS- und SIP-Minuten verbrauchen, bis die Gegenseite auflegt.
- **Wachsende Abstände statt festem Takt.** Die Wartezeit steigt je Stufe (1× / 1,5× / 2× `timeoutMs`) plus 0–20 % Jitter. Der Jitter wirkt **ausschließlich nach oben** — der konfigurierte Wert bleibt damit eine Zusage („nie vor 8 Sekunden"), denn zu früh ins Nachdenken des Anrufers zu reden ist der teurere Fehler. Für den Betreiber bleibt es ein einziges Feld; Backoff und Jitter sind Verhalten, keine Knöpfe.
- **Neue Metriken** `metrics.idlePrompts` und `metrics.idleHangup` im Request-Dokument — ohne sie lässt sich `timeoutMs` nicht sinnvoll einstellen.
- **Stille-Ansagen und ihr Abschied hängen im Lokalisierungs-Katalog** (0.6.26) und werden damit automatisch in die Anrufersprache übersetzt, inklusive Anredeform. Der `idle`-Pool war als reine Datenerweiterung vorgesehen — weder `localize.ts` noch der Localizer-Kern mussten angefasst werden.

### Changed
- **Der Stille-Detektor sitzt im callHandler, nicht in der Session.** Zwei Gründe: Nur der callHandler kennt das echte Playout-Ende (`media.pendingMs()`) — `agentAudioDone` feuert bereits, wenn der TTS-Stream geflusht ist, während der Anrufer noch mehrere Sekunden zuhört. Und über `injectMessage` funktioniert der Wächter so für **beide** Provider statt nur native. Die Logik selbst liegt in `src/ari/idleWatcher.ts` als reine Zustandsmaschine ohne eigenen Timer (der callHandler taktet sie), damit sie ohne Fake-Timer testbar bleibt.
- **`requestHangup` ist nicht mehr an `end_call` gebunden** und nimmt einen Grund entgegen — Tool und Stille-Wächter teilen sich dieselbe Abschieds-Drain-Logik.
- **Ansage-Sperren:** Der Wächter schweigt während laufender Tool-Dispatches (die Wartezeit gehört dem Filler), in der Transfer-Klingelphase, bei durchgestelltem Gespräch und nach angefordertem Auflegen. Dafür zählt der callHandler laufende Tool-Aufrufe jetzt mit (`toolsInFlight`).
- **Sprechdauer-Boden für Transporte ohne Playout-Puffer.** `MediaBridge` (RTP) sendet alle Frames sofort und führt kein `pendingMs()` — dort würde der letzte Audio-Zeitpunkt veralten, während der Anrufer noch hört. Die geschätzte Sprechdauer des letzten Agent-Turns (14 Zeichen/s, derselbe Schätzer wie beim Timer-Filler) dient deshalb als zusätzliche Untergrenze; sie kann die Ansage nur verzögern, nie verfrühen.

### Fixed
- README.md und README.de.md trugen noch die Versions-Badges von 0.6.25; das Nachziehen der Badges ist jetzt Teil der Release-Routine.

## [0.6.26] – 2026-07-25

### Added
- **Timer-Filler bei Tool-Wartezeiten (nur native).** Ruft das LLM ein langsames customTool oder MCP-Tool auf, droht bis zur Antwort (plus TTFT der Folgerunde) hörbare Stille — und wer in die Stille „Hallo?" fragt, löst ein Barge-in aus und bricht die laufende Tool-Fortsetzung ab. Die NativeSession spricht jetzt nach einer konfigurierbaren Verzögerung eine kurze Ansage aus einem rotierenden Pool. Bewusst NICHT bei `end_call` (Runde wird nie beantwortet — sonst Filler über dem Abschied) und `transfer_call` (das Modell kündigt selbst an, die Bridge ist gated). Ein eventuell vom Modell gesprochener Ansage-Text verschiebt den Filler-Start um dessen geschätzte Sprechdauer (Anti-Doppelung). Der Filler läuft über dieselben Generations-Rails wie der übrige Turn (Barge-in/close brechen ihn ab) und geht ins Transkript, aber NICHT in die LLM-Historie (eine assistant-Message zwischen `tool_calls` und den `tool`-Antworten wäre ein OpenAI-400). Opt-in pro Agent (`fillers.enabled`, `delayMs`, `phrases[]`), optionale Per-Tool-Phrase am customTool.
- **Laufzeit-Lokalisierung fest hinterlegter Ansagen (beide Provider).** Fährt ein Agent mehrsprachige STT (`language: "multi"`) und der Anrufer spricht eine andere Sprache, werden Filler-Ansagen und die Transfer-Fehlschlag-Ansage per LLM-One-Shot in die Anrufersprache übersetzt — inklusive der im Gespräch verwendeten Anrede-/ Höflichkeitsform (Sie/du, vous/tu, …). Der Betreiber pflegt jede Ansage nur EINMAL in der Standardsprache; auch Sprachen, die niemand vorgesehen hat, funktionieren. Erkennung läuft eager im Hintergrund nach dem ersten inhaltlichen Anrufer-Turn und passt sich bei einem Sprachwechsel mitten im Gespräch an (Stopwort-Scorer als Verdachtsmelder → erneuter LLM-Lauf; frühere Sprachen kommen aus dem Per-Call-Cache). Der Übersetzungs-Prompt arbeitet dafür in zwei Schritten: das Modell muss die erkannte Anredeform erst als eigenes Feld (`formality`) benennen und dann übersetzen. Diese erzwungene Zwischenentscheidung war nötig — mit einer bloßen „übernimm die Anrede"-Anweisung kippte das Register je nach Katalog-Umfang und Modell (real gegen Requesty gemessen: 1–3 von 4 Fällen richtig); mit dem `formality`-Schritt waren es 24 von 24 über zwei Modelle, zwei Katalog-Größen und Wiederholungen. Zusätzlich wahrt der Prompt die Sprecher-Perspektive (1. Person bleibt 1. Person — vorher wurde aus „Ich werfe einen Blick" schon mal die Aufforderung „Wirf einen Blick"). Fällt die Erkennung aus oder ist noch nicht fertig, gilt die Standardsprache — eine Ansage beschädigt nie ein Gespräch. Neue Bausteine `src/llm/localize.ts`, `languageScorer.ts`, `callLocalizer.ts`; eigenes günstiges Modell `LOCALIZE_MODEL` (Default `openai/gpt-4.1-mini`). Der Ansagen-Katalog ist pool-generisch angelegt, so dass künftige Ansagen-Pools (z. B. Stille-Reengagement) ohne Umbau andocken.
- **Erkannte Gesprächssprache im Anruf.** Die erkannte Anrufersprache landet in `request.language` und erscheint als Badge in der Anrufliste.
- **Transfer-Fehlschlag-Ansage pro Agent konfigurierbar** (`transferFailedAnnouncement`, vorher fest verdrahtet) — inklusive Admin-Formularfeld; wird ebenfalls lokalisiert.

### Notes
- Die übersetzte Ansage spricht die Stimme des Anrufs: eine rein deutsche Aura-Stimme sagt „One moment, please" mit Akzent (wie schon bei den normalen fremdsprachigen Antworten). Akzentfrei wird es mit einer mehrsprachigen Stimme (ElevenLabs; ggf. eine mehrsprachige Aura-Generation) — reine `speak.provider`-Frage, keine Engine-Änderung.
- Das Greeting bleibt in der Standardsprache (es wird gesprochen, bevor der Anrufer ein Wort gesagt hat — es gibt keine Sprachevidenz). Wer international erreichbar ist, textet es zweisprachig.

## [0.6.25] – 2026-07-23

### Fixed
- **16-kHz-Pipeline: „Murmelstimmen" auf der Appliance — Einschränkung dokumentiert und abgesichert.** Der AudioSocket-Treiber von Asterisk ≤ 22.6 (Appliance: 20.6) überträgt unabhängig vom `externalMedia`-Format IMMER slin@8 kHz (`format=slin16` setzt nur die NativeFormats-Deklaration; Write/Read bleiben slin) — 16-kHz-Audio läuft dann mit halber Geschwindigkeit. Multi-Format-AudioSocket (Message-Typen 0x11–0x18) existiert erst ab Asterisk 22.7 und erfordert zusätzlich eine Protokoll-Erweiterung unseres AudioSocket-Servers. Die Engine prüft jetzt beim Boot die Asterisk-Version und loggt bei 16 kHz + AudioSocket + Asterisk < 22.7 einen klaren Fehler. Doku/.env.example entsprechend korrigiert; auf der Appliance vorerst bei `AUDIO_SAMPLE_RATE=8000` bleiben.

## [0.6.24] – 2026-07-23

### Added
- **16-kHz-Audio-Pipeline (opt-in per ENV):** `AUDIO_SAMPLE_RATE=16000` + `EXTERNAL_MEDIA_FORMAT=slin16` schalten die gesamte Kette auf HD-Audio — AudioSocket-Framing, Flux-STT, Aura/ElevenLabs-TTS (`pcm_16000`), Deepgram-VA, Ambience, Rampen und DC-Blocker leiten sich bereits aus der Config ab. Größter Gewinn im Web-Widget (Breitband Ende-zu-Ende: bessere STT-Genauigkeit, brillantere Stimmen); zum G.711-Trunk transkodiert Asterisk (bleibt dort 8 kHz). Neu dafür: Bridge-Aufnahmen entstehen bei 16 kHz als Asterisk-`wav16` (Dateiendung folgt dem Format, Inhalt ist normales RIFF-WAV). Default bleibt 8 kHz — bestehende Deployments unverändert. Lokal Ende-zu-Ende verifiziert (Aufnahme-Header 16 kHz, DC ≈ 0, keine harten Kanten).

### Fixed
- **Testsuite gegen lokale `.env` abgeschirmt:** fünf Testdateien luden die Config ohne ENV-Pinning (`helpers/env`) — eine lokale 16-kHz-`.env` ließ die Frame-Größen-Tests scheitern und den Playout-Timer leaken (hängende Suite). Pinning jetzt in allen Testdateien; `AUDIO_SAMPLE_RATE`/`EXTERNAL_MEDIA_FORMAT` werden für Tests auf 8 kHz/slin fixiert.

## [0.6.23] – 2026-07-23

### Fixed
- **Rest-Wahrnehmung an Äußerungsgrenzen („fast unsichtbar") beseitigt:** Aura-Sprache sitzt auf einem DC-Sockel (bis −1600) — die Nulllinien-Verschiebung beim Übergang Rauschen ↔ Sprache blieb trotz Rampen als leiser „Bums" wahrnehmbar (und DC wandert im Widget-Pfad ungefiltert bis in den Browser-Lautsprecher). Der Playout filtert TTS-Frames jetzt durch einen Ein-Pol-DC-Blocker (Hochpass fc ≈ 6 Hz, Telefonie-Standard; Zustand läuft über Frame-Grenzen). Aufnahme-Analyse nach 0.6.22 belegte: Rampen wirken (Greeting-Onset-Sprung 67 statt >600), der Sockel war der Rest.

## [0.6.22] – 2026-07-23

### Fixed
- **Klick jetzt am Äußerungs-ANFANG (Folgefehler des 0.6.21-Dauertakts).** Messung gegen die echte Aura-API: Streams beginnen mit hartem DC-Sprung (erstes Sample −388…−627, Sockel bis −1600) — vor totenstiller Leitung als Klick am Sprechbeginn hörbar (die Sample-Rate ist unschuldig; der Sprung existiert bei 8/16/24 kHz). Zwei Playout-Bausteine: (1) ~5-ms-Ein-/Ausblende an TTS-Burst-Grenzen (Lead-in-Stille verbraucht die Einblende nicht — auch das Greeting startet gerampt); (2) hauchleises Komfortrauschen (±12 ≈ −65 dBFS) statt digitaler Nullen im Leerlauf — maskiert Mikro-Kanten und beseitigt das „tote Leitung"-Gefühl.

## [0.6.21] – 2026-07-23

### Fixed
- **Klickgeräusch am Ende jeder Agent-Äußerung (ohne Ambience).** Ursache war nicht die TTS (Aura-Streamenden klingen bei 8/16/24 kHz nachweislich sauber aus), sondern der Underrun-Stopp des Playout-Takts ~1 s nach dem Äußerungsende: Der Übergang „aktiver Stille-Strom → gar kein Strom" kippt den Jitter-Buffer der Endgeräte hörbar in den Leerlauf (Telefon wie Web-Widget; im Ambience-Modus nie aufgetreten, weil der Takt dort durchläuft). Der Playout-Takt läuft jetzt immer von attach() bis close() und sendet im Leerlauf Stille (~16 kB/s pro aktivem Anruf). end_call-Drain (`pendingMs()`) und Barge-in-Verhalten bleiben unverändert.

## [0.6.20] – 2026-07-23

### Fixed
- **Transfer bei Sofortannahme: Mitarbeiter hörte den Rest der Verbinde-Ansage.** Das Audio-Gate blockt nach dem Connect nur neue Frames; die beim Connect noch im Playout gepufferte Restansage spielte weiter in die Mixing-Bridge — bei sofort annehmenden Zielen hörbar. Der callHandler flusht den Playout-Puffer jetzt im Connect-Zweig (derselbe Mechanismus wie beim Barge-in).

## [0.6.19] – 2026-07-22

### Added
- **Spekulations-Telemetrie im Turn-Latenz-Log:** Jede `Turn-Latenz`-Zeile trägt jetzt `eager: "hit"` (Turn wurde aus der bestätigten Spekulation bedient) bzw. `"miss"` (Spekulation verworfen, normaler Neustart); verworfene Spekulationen durch Weitersprechen loggen `TurnResumed — Spekulation verworfen` auf info. Damit sind Trefferquote und Threshold-Tuning (`NATIVE_EAGER_EOT_THRESHOLD`) ohne Debug-Loglevel am Live-System ablesbar.

## [0.6.18] – 2026-07-22

### Fixed
- **`NATIVE_EAGER_EOT` griff ohne Threshold nicht:** Flux deaktiviert den Eager-Modus komplett, wenn keine `eager_eot_threshold` mitgesendet wird (im Live-Test 0.6.17 entdeckt: Latenzen unverändert, keine EagerEndOfTurn-Events). Bei aktivem Flag sendet die Engine jetzt immer eine Schwelle — `NATIVE_EAGER_EOT_THRESHOLD` oder Default 0.5 (Mitte des gültigen Bereichs 0.3–0.9; Fehlspekulationen sind dank Gate unhörbar und kosten nur LLM-Input-Tokens).

## [0.6.17] – 2026-07-22

### Added
- **EagerEndOfTurn-Spekulation (native, `NATIVE_EAGER_EOT`):** Der LLM-Turn startet bereits auf das vorläufige Flux-Turn-Ende (EagerEndOfTurn) statt erst auf das bestätigte — typischer Gewinn 200–500 ms Antwortzeit. Sicherheitsmodell: Sätze, Historie, Transkript-Events und Tool-Calls warten hinter einem Gate, bis das EndOfTurn den Wortlaut bestätigt; TurnResumed oder ein abweichendes Final-Transkript brechen die Spekulation ab (LLM-Abort + Generationszähler) — für den Anrufer unhörbar, Kosten nur LLM-Input-Tokens. `NATIVE_EAGER_EOT_THRESHOLD` übersteuert optional die Flux-Schwelle. Default aus (opt-in pro Deployment).

## [0.6.16] – 2026-07-22

### Added
- **TTS-Verbrauchsmetrik pro Anruf (native):** Die Engine zählt zeichengenau, was tatsächlich an den TTS-Anbieter gesendet wurde (= Abrechnungsbasis; per Barge-in verworfene, nie gesendete Sätze zählen nicht) und persistiert `metrics.ttsProvider/ ttsModel/ttsCharacters` — bei ElevenLabs zusätzlich `ttsCredits` (Flash/Turbo: 0,5 Credits/Zeichen, sonst 1,0). Damit ist der ElevenLabs-Credit-Verbrauch pro Gespräch exakt zuordenbar, auch wenn das Konto von mehreren Diensten geteilt wird. Anzeige als Badge im Anruf-Detail („TTS 4.714 Zeichen ≈ 2.357 Credits"). Der gebündelte Deepgram-Agent spricht intern → dort weiterhin keine Verbrauchsdaten.

## [0.6.15] – 2026-07-22

### Added
- **Anrufbeschriftung mit Agenten-Auflösung:** Anrufliste, Dashboard („Letzte Anrufe"), Live-Ansicht und Anruf-Detail zeigen den Agenten-Namen in Klammern hinter der gewählten Nummer — z. B. „Web → 123 (Weiterleitungs Fred)". Die Requests-API liefert dafür den referenzierten Agenten-Namen mit (`populate` auf `agentId`); besonders nützlich bei Web-Anrufen, wo die interne Pseudo-Durchwahl statt der vollwertigen DDI erscheint.

## [0.6.14] – 2026-07-22

### Fixed
- **Web-Widget hinter Docker-NAT (EasyPanel/Swarm): kein Audio in beide Richtungen.** Signalisierung und Engine-Seite liefen (Transkript/Begrüßung in der Aufnahme), aber Asterisk annoncierte dem Browser nur container-interne ICE-Host-Kandidaten (172.18.x/10.x) — unerreichbar, alle Kandidaten-Paare scheiterten. Der entrypoint schreibt jetzt bei **explizit gesetzter `PUBLIC_IP`** einen `[ice_host_candidates]`-Block in die rtp.conf (alle Container-IPs → öffentliche IP; RTP-Ports sind host-publiziert). Auto-erkannte PUBLIC_IP schreibt bewusst NICHT um — lokales Direktrouting (OrbStack) behält seine funktionierenden lokalen Kandidaten.
- **Widget-Exten-Auto-Vergabe übernahm eine kollidierende Nummer:** Eine früher (bei deaktiviertem Widget, daher unvalidiert) gespeicherte `widget.exten`, die inzwischen als DDI eines ANDEREN Agenten existiert, wurde beim Aktivieren respektiert → der Web-Anruf landete beim falschen Agenten. Kandidaten, die andere Agents belegen, werden jetzt übersprungen und neu vergeben.

## [0.6.13] – 2026-07-22

### Added
- **ElevenLabs-Stimm-Feinschliff pro Agent** (`speak.stability`, `speak.similarityBoost`, `speak.speed`): wird in der nativen Kaskade als `voice_settings` mit jeder (Re-)Verbindung an ElevenLabs übergeben — überlebt damit auch die harten Barge-in-Disconnects. `stability`/`similarityBoost` 0–1 (Schema-validiert), `speed` wird auf den erlaubten Bereich 0.7–1.2 geklemmt. Unset = Voice-Default aus dem ElevenLabs-Dashboard. Im Deepgram-Agent-Modus (Dritt-TTS-Durchreiche) sind `voice_settings` nicht übertragbar — dort gelten weiterhin die Dashboard-Defaults der Stimme (dokumentiert).
- **Admin-UI:** Modal „Erweiterte Stimm-Einstellungen" im Agent-Formular (sichtbar bei TTS-Provider ElevenLabs), inkl. Zusammenfassungszeile und „Zurücksetzen"; Komma als Dezimaltrenner wird akzeptiert.

### Fixed
- **Agents-Liste:** zeigt bei ElevenLabs-Agents nicht mehr irreführend das (dort bedeutungslose) gespeicherte Aura-Modell, sondern das ElevenLabs-Modell bzw. „ElevenLabs". Zeilen tragen außerdem wieder die Leading-Icons aus dem ursprünglichen Mockup (Headset = Agent, Transfer-Pfeile = Passthrough) — der leere Platz vor dem Text entfällt.
- **Anrufliste, Dashboard („Letzte Anrufe") und Live-Ansicht** haben jetzt dieselben Leading-Icons, dort nach Herkunft des Anrufs: Telefonhörer (Trunk/Softphone) bzw. Globus (Web-Widget) — der Modus steht weiterhin im Badge/Filter. Gemeinsames Modul `webui/js/icons.js`; GlassKit-Eigenheit dokumentiert (Shadow-CSS erreicht geslottete SVGs nicht — Größe muss in der View gesetzt werden, sonst 0×0).

## [0.6.12] – 2026-07-22

### Changed
- **Web-Widget: Pseudo-Durchwahl (`widget.exten`) ist jetzt server-verwaltet.** Beim Aktivieren des Widgets vergibt der Server automatisch eine freie 3-stellige Nummer (bzw. nutzt eine vorhandene 3-stellige DDI des Agenten mit) und ergänzt sie in `targetNumbers` — das manuelle Feld samt „muss auch unter Zielrufnummern stehen"-Stolperfalle entfällt im Formular (Anzeige nur noch informativ). API-Clients können `widget.exten` weiterhin explizit setzen; der Schema-Validator bleibt als Sicherheitsnetz bestehen. Behebt den Fehlversuch, das Widget an einem Agenten mit reiner E.164-Nummer zu aktivieren („Widget: exten muss gesetzt sein und in targetNumbers stehen" trotz korrekt wirkender Eingaben).

## [0.6.11] – 2026-07-22

### Fixed
- **Dev-Setup: `transfer_call` → 101 schlug direkt nach einem Container-Neustart fehl** („Could not create dialog to invalid URI '101' … Is endpoint registered?"). Ursache war KEIN Code-/NAT-Problem, sondern ein Registrierungs-Zeitfenster: Ein Neustart verwirft alle SIP-Registrierungen; bis das Softphone von sich aus neu registriert (Minuten), fehlt der 101-Contact — eingehende Anrufe funktionieren derweil normal (Digest-Auth ohne Registrierung), weshalb scheinbar „nur der Transfer" klemmte. Die Dev-AORs begrenzen die Registrierungs-Gültigkeit jetzt auf ≤ 90 s (Clients registrieren im Minutentakt neu) → das Fenster ist praktisch weg. Prod/Trunk war nie betroffen.

## [0.6.10] – 2026-07-21

**NativeSession**: eigene STT→LLM→TTS-Kaskade als dritter Voice-Provider (`voiceProvider: "native"`) — die Engine orchestriert das Gespräch selbst, callHandler/ MediaSession/Toolset bleiben unverändert hinter der `VoiceAgentSession`-Naht. Erster Live-Test: spürbar schnellere Turns als der gebündelte Agent, sauberes Barge-in; Medienkosten grob ⅓ des Voice-Agent-Preises (Flux $0.0078/min + Aura $0.03/1k Zeichen vs. $0.059/min BYO-LLM — Listenpreise 2026-07).

### Added
- **`src/native/` — die Kaskade:** `FluxSttStream` (v2-Listen-WS, 8 kHz verifiziert; Turn-Events StartOfTurn/EndOfTurn/Eager/Resumed; einmaliger Auto-Reconnect bei Drop), `streamChatCompletion` (Requesty-SSE mit index-basierter Tool-Call-Akkumulation, AbortError-Normalisierung für Barge-in; Wire-Format live verifiziert), `AuraTtsStream` (Speak-WS @ 8 kHz, `Clear`/`Cleared`-Quarantäne live verifiziert, Lazy-Reconnect gegen Idle-Drops), Satz-Chunker (Abkürzungs-/Zahlen-Heuristik) und `ConversationHistory` (Zeichenbudget-Trimming, hält tool_calls-Gruppen zusammen).
- **`NativeSession`-Orchestrator:** Turn-Loop mit **Satz-Overlap** (Sprechen beginnt, während das LLM streamt), Tool-Runden inkl. paralleler Calls und end_call-Sonderfall, `injectMessage` (Transfer-Fehlschlag) mit Stale-Response-Schutz, **zweischichtige Barge-in-Quarantäne** (Server-Clear + Turn-Generationszähler) und per-Turn-Latenzlog (`total`/`ttt`/`tts`) für A/B-Vergleiche.
- **TTS-Provider-Matrix in native:** `speak.provider` wählt Aura-2 **oder ElevenLabs** (`stream-input`-WS, `pcm_8000`, Voice-ID am Agent, Key aus `ELEVENLABS_API_KEY`; Barge-in dort per hartem Disconnect + Lazy-Reconnect, da das Protokoll kein Clear kennt). Unvollständige Konfiguration fällt mit Warnung auf Aura zurück.
- **Freischaltung:** `voiceProvider`-Enum + Factory-Case + Formular-Option „Native (STT→LLM→TTS-Kaskade)"; `config.native`-Block (`NATIVE_*`-ENV).

### Notes
- Flux erfordert den native-Modus mit `flux-*`-listen-Modell (nova-3 → Warnung + Fallback flux-general-multi). Größter Latenz-Hebel laut Messung ist das think-Modell (LLM-First-Token ≈ 2,2–2,4 s mit dem Prod-Default); EagerEndOfTurn-Spekulation ist als Ausbaustufe vorbereitet (`NATIVE_EAGER_EOT`, v1 nur Beobachtung).

## [0.6.9] – 2026-07-21

WebRTC-Web-Widget: ein **einbettbares Browser-Softphone** — Website-Besucher rufen den Agenten direkt im Browser an (SIP over WebSocket → Asterisk chan_pjsip). Der bestehende Telefonie-Pfad (Stasis → Engine → Voice-Session, Live-Ansicht/Transkript/Aufnahme/Summary/ Metriken) läuft unverändert. Doku: `docs/webrtc.md`.

### Added
- **Asterisk (ENV-gesteuert, `WEBRTC_ENABLED`):** `transport-ws` + Endpoint `webwidget` (`webrtc=yes`, DTLS-Auto-Cert, Codecs `opus,ulaw,alaw` — Opus-Modul im Ubuntu-Paket verifiziert) und dedizierter Dialplan-Context `[webrtc-inbound]`: nur 3-stellige Pseudo-DDIs wählbar, eindeutige Caller-ID `web-<uniqueid>` (kein Dedup-Konflikt, „Web" in der Anrufliste). PUBLIC_IP-Auflösung im entrypoint vorgezogen (Trunk **und** WebRTC), `icesupport` + `websocket_write_timeout` werden gesetzt.
- **`agent.widget`** (Schema-validiert): `enabled`, `exten` (3-stellig, muss in `targetNumbers` stehen), `allowedOrigins` (CSP frame-ancestors), `showTranscript`; Embed-`key` server-verwaltet inkl. Rotations-Endpoint (`POST /api/agents/:id/widget/key`) und Formular-Sektion (Snippet kopieren, Demo-Link).
- **Öffentliche Widget-Endpoints** (key-/token-gebunden, ohne Login): `POST /api/widget/session` (liefert WS-URL + SIP-Creds erst nach Kill-Switch-, Key-, Origin-, Rate-Limit- und Concurrent-Prüfung), `GET /widget/:key` (iframe-Seite mit per-Agent-frame-ancestors), `GET /api/widget/call/:token` (Live-Transkript, 120 s Nachlauf). Eigener Sliding-Window-Limiter ohne neue Dependency; Fastify jetzt mit `trustProxy`.
- **Widget-Frontend:** Loader `webui/widget.js` (ein `<script>`-Tag, Floating-Button + iframe mit Mikrofon-Permission), iframe-Seite `widget-app/index.html` (sip.js 0.21 als Vendor-ESM, registerloses INVITE, deutsche UI, Mute/Auflegen, **pegelgesteuerter Orb** über AnalyserNode am Agent-Audio + Mikro-Indikator, optionales Live-Transkript-Panel mit 2-s-Polling, Zustands-postMessage für den Button-Puls, prefers-reduced-motion), Demo-/Testseite `webui/widget-demo.html`.
- **Engine (minimal):** drittes Stasis-Argument (`X-Widget-Token` aus dem INVITE) wird als `requests.widgetToken` gespeichert (sparse Index) — Grundlage des Widget-Transkripts.

### Notes
- **Single-Port-Design:** Der Admin-Server proxyt `/ws` loopback-intern an Asterisk (`@fastify/http-proxy`, websocket) — EIN öffentlicher Port (8080) trägt UI, API, Widget und SIP-WS. Jeder simple TLS-Proxy davor funktioniert ohne Pfad-Sonderrouten (EasyPanel-Domain, OrbStack-`*.orb.local`); Asterisks HTTP-Server (trägt auch ARI) bleibt auf 127.0.0.1 gehärtet. Medien laufen über die bestehende host-mode RTP-Range; `PUBLIC_IP` bleibt Pflicht (ICE). TURN ist eine dokumentierte Ausbaustufe (~5–10 % der Besucher hinter symmetrischem NAT). Threat-Model in `docs/webrtc.md` (Worst Case bei geleaktem SIP-Passwort = Gespräche mit dem Agenten; kein Trunk-Zugriff).

## [0.6.8] – 2026-07-20

Hintergrundatmosphäre im Anruf + ElevenLabs als optionale Ausgabestimme.

### Added
- **Ambience pro Agent** (`agent.ambience { enabled, preset, volume }`): eine leise Dauerschleife (z. B. Büroatmosphäre), die der Anrufer das ganze Gespräch über hört — auch in Sprechpausen und während das LLM denkt. Der AudioSocket-Playout-Takt läuft dazu bei aktiver Ambience durchgehend (statt nach ~1 s Stille zu pausieren) und mischt den Loop in jedes 20-ms-Frame (int16-Clamp; `pendingMs()` zählt weiterhin nur TTS → `end_call`-Drain und Barge-in-Metrik unverändert). Barge-in (`flush()`) verwirft nur TTS — die Atmosphäre läuft nahtlos weiter.
- **Eingebaute, lizenzfreie Presets** `office` / `room` / `rain` — prozedural generiert (deterministisches Seed-Rauschen + Filter, 16-s-Loop mit Crossfade, ≈ −27 dBFS), keine Binär-Assets im Repo/Image, unabhängig von `AUDIO_SAMPLE_RATE`. Eigene Loops via `AMBIENCE_DIR` (`<preset>.raw`, slin 16-bit LE mono) übersteuern den Generator.
- **`GET /api/ambience`**: Preset-Manifest für die UI; Agent-Formular mit Toggle, Preset-Select und Lautstärke-Regler (0–100 %); Seed-Agent „Vertrieb Demo" (DDI 120) mit aktiver Ambience.
- **ElevenLabs-TTS optional** (`speak.provider: "eleven_labs"`, Voice-ID in `speak.voice`): Durchreiche über die Dritt-TTS-Unterstützung der Deepgram Voice Agent API (`model_id` + Endpoint mit `xi-api-key`-Header). Der API-Key kommt ausschließlich aus dem Server-Env (`ELEVENLABS_API_KEY`) — nie in der DB. Fehlt Key oder Voice-ID, fällt der Anruf mit Warn-Log auf die Deepgram-Stimme zurück (ein Anruf scheitert nie an der TTS-Auswahl).

### Notes
- Ambience wird nur beim AudioSocket-Transport unterstützt (`MEDIA_TRANSPORT=rtp` → einmalige Warnung, Anruf ohne Atmosphäre); sie landet mit in der Aufnahme (Bridge-Mix) und pausiert, sobald ein Mensch den Anruf übernimmt (Transfer connected). Passthrough-Modus: ohne Ambience.

## [0.6.7] – 2026-07-20

### Fixed
- **Verwaiste „laufende" Anrufe nach Engine-Neustart.** Stürzt die Engine mitten im Gespräch ab oder wird redeployt, blieb der Request dauerhaft auf `in_progress` — und erschien seit 0.6.3 für immer in der Live-Ansicht (auf dem Dev-Server standen so 3 Wochen alte Scanner-Anrufe als „Läuft"). Beim Engine-Start werden solche Waisen jetzt als `failed` markiert (`endedAt` bleibt leer — die echte Endezeit ist unbekannt, die UI zeigt „—").

## [0.6.6] – 2026-07-20

### Fixed
- **Anruf-Detail: Summary blieb auf „pending" stehen.** Das Auto-Refresh (0.6.3) endete mit dem Statuswechsel auf completed — Post-Call-Summary (Agent-Modus) und Batch-Transkription (Passthrough) starten aber erst danach. Das Polling läuft jetzt weiter, solange etwas auf „pending" steht (Nachlauf-Deckel ~3 min gegen dauerhaft hängende Zustände).

## [0.6.5] – 2026-07-20

MCP-Anbindung: ein Agent kann komplette MCP-Server (Model Context Protocol) als Tool-Quelle einbinden — Tools erscheinen dem LLM präfixiert als `<server>_<tool>`. Doku in `docs/tools.md`.

### Added
- **`agent.mcpServers[]`** (Schema-validiert): `name` (= Tool-Präfix), `url` (Streamable HTTP), `headers` (statisch, `${ENV:NAME}`-Platzhalter), `toolFilter` (Whitelist), `timeoutMs`, `enabled`. Editor im Agent-Formular (Liste + Modal analog Custom-Tools).
- **`src/tools/mcp.ts`**: Tool-Listen-Cache pro Server-URL (TTL ~5 min — Call-Aufbau wartet nie auf `tools/list`), Client-Aufbau via `@modelcontextprotocol/sdk` (gepinnt 1.29.0), Ergebnis-Normalisierung (structuredContent bzw. konkatenierte Text-Teile).
- **Toolset-Integration:** MCP-Tools präfixiert im per-Call-Toolset; Verbindung **lazy** beim ersten Dispatch, lebt für die Call-Dauer, `toolset.close()` (Hook aus 0.6.1) schließt sie. Unerreichbarer Server → Anruf startet ohne dessen Tools (Warn-Log), Greeting blockiert nie.
- **Tests** (`test/mcpToolset.test.ts`): Mini-MCP-Server mit demselben SDK (stateless Streamable HTTP) — list+call übers Toolset, isError→ok:false, toolFilter, Cache-Nachweis (keine HTTP-Anfragen beim zweiten Toolset), unerreichbarer Server.

## [0.6.4] – 2026-07-20

Per-Call-Metriken: Antwortlatenz und Interaktionszähler werden pro Anruf persistiert und im Admin-UI angezeigt — „fühlt sich langsam an" wird damit zur Zahl.

### Added
- **`requests.metrics`** (Subdokument, ein Write beim Finalisieren): `timeToFirstAudioMs` (Answer → erstes Begrüßungs-Audio), `bargeIns` (gezählt nur, wenn der Agent gerade hörbar war — Puffer spielt noch oder Audio < 1,5 s her), `toolCalls`/`toolErrors`, `voiceProvider`/`sttModel` (für A/B-Vergleiche nova-3 vs. flux pro Anruf).
- **Anruf-Detail:** Badge-Zeile „Erste Antwort 1,2 s", „2 Barge-ins", „3 Tools (1 Fehler)".
- `finalizeRequest(id, status, metrics?)` — abwärtskompatibel erweitert; Lifecycle-Test für Messpunkte inkl. Barge-in-Guard (kein Zähler beim regulären Nutzer-Turn).

## [0.6.3] – 2026-07-20

Live-Call-Ansicht im Admin-UI: laufende Anrufe auf einen Blick, wachsendes Transkript ohne manuelles Neuladen.

### Added
- **Tab „Live"** (`#/live`, `webui/js/views/live-view.js`): laufende Anrufe (`status=in_progress`) mit tickender Dauer (1-s-Ticker) und Läuft-Badge; 3-s-Polling, Klick öffnet das Anruf-Detail. Empty-State, stiller Retry bei Netzfehlern.
- **Anruf-Detail:** bei laufendem Anruf alle 2 s stiller Reload (kein Lade-Flackern) — Transkript und Funktionsaufrufe wachsen live mit; Polling endet mit dem Terminal-Status.
- **Partial-Index** auf `requests.status` (nur `in_progress`) — die Live-Abfrage bleibt billig, egal wie groß die Anruf-Historie wird.

### Changed
- Polling statt Push (bewusst): Admin-Prozess und Engine teilen nur die Standalone-MongoDB (keine Change Streams). Ausbaustufe Replica-Set → Change Streams → SSE steht im Backlog.
- Service-Worker-Shell-Cache auf v2 (neue View precached).

## [0.6.2] – 2026-07-20

Tool-Verwaltung im Admin-UI: eingebaute Tools als Schalter, eigene HTTP-Tools als Liste mit Modal-Editor — die Custom-Tools aus 0.6.1 sind damit ohne API-Handarbeit pflegbar.

### Added
- **Agent-Formular: Built-in-Tools als Toggle-Liste** (statt Komma-Text), gespeist aus dem neuen **`GET /api/tools`** (Registry-Namen + Beschreibungen, requireAuth).
- **Agent-Formular: Custom-Tool-Editor** (`glk-modal`): Name (Muster-, Built-in-Kollisions- und Duplikat-Prüfung), Beschreibung, Methode (POST/GET), Endpoint-URL, Timeout, dynamische Header-Zeilen mit `${ENV:NAME}`-Hinweis, Parameters als JSON-Schema-Textarea mit JSON-Validierung, Aktiv-Toggle, Entfernen. Persistiert über den normalen Agent-PATCH.

### Changed
- OpenAPI-`info.version` kommt aus package.json statt hartkodiert (neuer Export `appVersion()` in util/banner).

## [0.6.1] – 2026-07-20

Per-Agent-HTTP-Tool-Endpoints: fachliche Tools (CRM-Lookup, Terminbuchung, …) laufen als externe HTTP-Endpoints und werden pro Agent in der DB hinterlegt — die Engine bleibt Kern-Telefonie. Vollständiger Kontrakt in `docs/tools.md`.

### Added
- **`agent.customTools[]`** (Mongoose-Subschema mit Validierung): `name` (klein_mit_unterstrichen, eindeutig, Built-in-Kollisionen abgewiesen), `description`, `parameters` (JSON-Schema), `endpoint` (`url` http(s), `method` GET/POST, `headers`, `timeoutMs` 500–30000), `enabled`.
- **Per-Call-Toolset** (`src/tools/toolset.ts`): führt eingebaute Tools (`agent.tools`) und Custom-HTTP-Tools zusammen; `dispatch()` wirft nie (Fehler → sprechbares `{error}`-Ergebnis, Ergebnis-Kappung ~4 kB), `close()`-Hook für call-gebundene Ressourcen (MCP-Vorbereitung).
- **HTTP-Executor**: POST-Envelope `{arguments, call:{callId, callerNumber?, agentId?, targetNumber?}}` bzw. GET-Query; `${ENV:NAME}`-Platzhalter in URL/Headern (Secrets bleiben in der Umgebung, nicht in der DB); hartes Timeout via `AbortSignal.timeout` (`src/util/http.ts`).
- **`ToolContext`** um `agentId`/`targetNumber` erweitert (transportneutral, keine ARI-Objekte).
- **Tests** (`test/toolset.test.ts`, 10 Fälle gegen lokalen HTTP-Server): Envelope, GET-Query, `${ENV:}`-Auflösung, Text-Antwort, 5xx, Timeout, Ergebnis-Kappung, Merge/Kollision/disabled, werfender Handler, unbekanntes Tool/kaputtes JSON. Plus Lifecycle-Test: `toolset.close()` läuft im Teardown.
- `docs/tools.md`: Endpoint-Kontrakt, Secrets, Dead-Air-Hinweis, Beispiel-Endpoint.

### Changed
- **callHandler** nutzt das per-Call-Toolset statt der globalen Registry-Dispatch-Funktionen (`buildFunctionDefinitions`/`dispatchTool` entfallen); Registry enthält nur noch die Built-ins (`registerTool`/`getTool`/`listTools`).

### Fixed
- **Function-Call-Status**: fehlgeschlagene Tool-Aufrufe werden jetzt mit `status: "error"` protokolliert (vorher immer `"ok"`); das Anruf-Detail im Admin-UI zeigt Fehler damit korrekt an.

## [0.6.0] – 2026-07-20

Voice-Provider-Abstraktion als Fundament für weitere Agent-Plattformen (ElevenLabs, OpenAI Realtime, xAI Grok, eigene `NativeSession`-Kaskade) + Flux-Auswahl in der Admin-UI + Call-Lifecycle-Tests.

### Added
- **Provider-Abstraktion `VoiceAgentSession`** (`src/voice/types.ts`) + Factory (`src/voice/factory.ts`): der `callHandler` spricht nur noch gegen das neutrale Interface; die Deepgram-`AgentSession` ist der erste Adapter. Neue Provider = neuer Adapter + ein case in der Factory — ohne Änderung am Call-Pfad.
- **Agent-Feld `voiceProvider`** (Enum, Default `deepgram`; Nichtimplementiertes wird schon beim Speichern abgewiesen) end-to-end: Mongoose-Schema, `ResolvedAgent`, Resolver, Formular-Select in der Admin-UI.
- **Admin-UI: STT-Modell-Auswahl** `nova-3` / `flux-general-multi` / `flux-general-en` als Select im Agent-Formular; bei Flux erscheinen die Felder `eot_threshold` / `eot_timeout_ms` (modellintegrierte End-of-Turn-Erkennung). Flux ist damit ohne Code-Änderung pro Agent aktivierbar (A/B gegen nova-3 pro DDI).
- **Call-Lifecycle-Tests** (`test/callLifecycle.test.ts`, 14 Fälle): Doppel-INVITE-Dedup (sipgate-Regression), Unknown-DDI-Reject, Audio-Bridging, Barge-in, Transkript-Reihenfolge, FunctionCall-Korrelation, end_call-Drain (Mock-Timer), Transfer connected/failed/Klingelphase, Cleanup-Idempotenz, Session-Fehlerpfade — komplett gegen Fakes (`test/helpers/`), ohne Asterisk/Cloud/DB. Dazu ein WS-Loopback-Test des Deepgram-Adapters und Factory-Tests.
- **DI-Naht im callHandler** (`CallHandlerDeps`, optionaler 4. Parameter von `handleStasisStart`) + transportneutrales `CallMedia`-Interface — zugleich die dokumentierte Andockstelle für einen künftigen WebRTC-Ingress (siehe docs/architecture.md „Zwei Nähte").

### Changed
- **Session-Lifecycle:** WS-Connect aus dem `AgentSession`-Konstruktor in ein explizites `await session.start()` **nach** der Event-Verdrahtung verschoben. Schlägt der Connect fehl, endet der Anruf jetzt sauber mit `cleanup("failed")` + Hangup (vorher: stummes Hängen).
- `eot_threshold`/`eot_timeout_ms` werden nur noch bei `flux-*`-Modellen an Deepgram gesendet (nova-3 lehnt die Felder ab — schützt per API befüllte Altdaten).
- `FunctionDefinition` ist provider-neutral nach `src/voice/types.ts` umgezogen (`deepgram/events.ts` re-exportiert).

### Fixed
- **Flux-Settings an die aktuelle API-Spec angepasst** (empirisch gegen die Live-API verifiziert): Flux verlangt `version: "v2"` im listen-Provider und lehnt `language`/ `smart_format` mit „Error parsing client message" ab; `language_hints` nur beim multilingualen Modell. `eot_threshold`/`eot_timeout_ms` werden akzeptiert. Ohne den Fix wäre jeder über die neue GUI-Auswahl aktivierte Flux-Agent beim Anruf gescheitert.
- **Admin-UI verlor beim Speichern Subdokument-Felder:** PATCH ersetzt `listen`/`speak` komplett; das Formular schrieb bisher nur `speak.model` zurück → `speak.provider`, `speak.voice`, `listen.keyterms` u. a. fielen bei jedem UI-Save auf Defaults zurück. Jetzt werden beide Subdokumente vollständig gemergt zurückgeschrieben.

## [0.5.8] – 2026-06-29

Sicherheits-Härtung gegen SIP-Scanner + sauberes Verhalten bei unbekannter Rufnummer.

### Security
- **Kein anonymer SIP-Zutritt mehr.** SIP-Scanner (sipvicious & Co.) klopfen den öffentlichen `5060/udp` permanent ab; bisher waren die **fest ins Image gebackenen Dev-Softphones** (`softphone`/`softphone`, `101`/`101`) immer aktiv und über erratbare Logins brute-force-bar → eingeschleuste Anrufe lösten KI-Sessions aus (Kosten + volllaufendes Anruflog). Jetzt:
  - Dev-Softphones werden nur noch bei **`DEV_SOFTPHONE_ENABLED=true`** (Default **aus**) vom
    entrypoint als `pjsip_local.conf` erzeugt (Passwörter via `DEV_SOFTPHONE_PASSWORD` /
    `DEV_SOFTPHONE_101_PASSWORD`). Auf einer öffentlichen Appliance existiert **kein** ratbarer
    Endpoint mehr; Inbound läuft ausschließlich über den IP-gebundenen Trunk (`identify`).
  - `[global]`-Härtung in der pjsip.conf; **kein** `anonymous`-Endpoint → unidentifizierte INVITEs
    werden mit `401` abgewiesen.

### Added
- **`UNKNOWN_NUMBER_BEHAVIOR`** (Default `reject`): Verhalten, wenn eine DDI **keinem** Agent zugeordnet ist — `reject` (vor dem Answer mit `404 unallocated` ablehnen → Anrufer-Netz spielt „kein Anschluss"; **0 Kosten, kein Logeintrag**), `announce` (Ansage `UNKNOWN_NUMBER_ANNOUNCEMENT` abspielen + auflegen, kein LLM) oder `agent` (Default-Agent — nur Dev). Der Default-Agent ist damit **kein** stiller Catch-all mehr.

### Changed
- Dialplan `[inbound]`: **kein `Answer()`** mehr — der Anruf wird erst in der Stasis-App angenommen, sobald ein Agent passt (ermöglicht das Pre-Answer-`reject`). `agentResolver` liefert bei Miss `null`; der callHandler entscheidet anhand von `UNKNOWN_NUMBER_BEHAVIOR`.
- `docs/configuration.md` + `.env.example`: neue ENV-Parameter, Abschnitt „Unbekannte Rufnummer", erweiterte „Sicherheit / Härtung".

## [0.5.7] – 2026-06-28

Freie Trunk-Provider-Wahl (ein Trunk pro Appliance) + Doku.

### Added
- **Trunk-Anbindungsmodus** `TRUNK_AUTH_MODE` = `register` (SIP-Registrierung) **oder** `ip` (statische IP-Auth, keine Registrierung) — deckt sipgate/easybell/Placetel ebenso ab wie Telekom CompanyFlex/Twilio/Telnyx. Neu: `TRUNK_MATCH` (identify-IPs), `TRUNK_FROM_USER`, `TRUNK_CLIP_HEADER` (`ppi`/`pai`). Defaults erhalten das bestehende sipgate-Verhalten.
- **[docs/trunks.md](docs/trunks.md)**: Anbieter-Übersicht (DACH) mit Modus/CLIP/ENV je Provider und Beispiel-Konstellationen; in README verlinkt.

### Changed
- README (EN/DE): Telefonie als **provider-agnostisch** beschrieben (nicht nur sipgate) + Verweis auf docs/trunks.md. Markenschreibweise durchgängig **sipgate** (klein).

### Ops (nicht im Image)
- Auf dem Live-Host ein systemd-Watcher (`voh-ports.service`), der die Host-Mode-SIP/RTP-Ports nach jedem EasyPanel-Redeploy automatisch neu publiziert (kein manuelles `voh-ports.sh` mehr).

## [0.5.6] – 2026-06-28

### Fixed
- **Agent ohne Tools leitete nie weiter:** Über die Admin-UI angelegte Agents hatten `tools: []`, womit das LLM weder `transfer_call` noch `end_call` kannte (Agent „redete" über Weiterleiten, löste es aber nie aus). Jetzt: (a) der Resolver behandelt leere/fehlende `tools` als Default `["transfer_call","end_call"]`, (b) das Agent-Formular hat ein **Tools-Feld** (Komma-getrennt, Default `transfer_call, end_call`).

## [0.5.5] – 2026-06-28

### Fixed
- **DDI-Matching vereinheitlicht:** `normalizePhone` entfernt jetzt den internationalen Präfix (`+` **oder** `00`), sodass `+49236298381975`, `0049236298381975` und `49236298381975` (so liefert der Trunk die DDI) auf dieselbe Form matchen. Vorher matchte ein gespeichertes `+49…` nicht gegen die vom Trunk gelieferte `49…`. Ausgehende Wahl nutzt weiterhin garantiertes E.164 mit `+`.

## [0.5.4] – 2026-06-28

Ausgehende Anrufe / externer Transfer über den Trunk.

### Added
- **Externer Transfer über den SIP-Trunk:** `transfer_call` erkennt externe Ziele (PSTN/Mobil) und wählt über `PJSIP/<e164>@TRUNK_OUTBOUND_ENDPOINT` raus; interne Durchwahlen bleiben wie bisher.
- **Absender-Rufnummer (CLIP) steuerbar:** SIP-Header `P-Preferred-Identity` (sipgate-Format `49…`). Installations-ENV **`TRUNK_CLIP_NO_SCREENING`** + Agent-Feld **`useTransferCallerId`** (Admin-UI-Toggle): an + erlaubt ⇒ Original-Anrufernummer (transparente Weiterleitung), sonst eigene Agent-Nummer (`targetNumbers[0]`, Fallback **`OUTBOUND_CALLER_ID`**). Neuer ENV `TRUNK_OUTBOUND_ENDPOINT`.
- `util/phone.ts`: `looksExternal()` + `toSipgateCli()` (analog sipgate-`dialhook`), mit Tests.

### Changed
- `docs/configuration.md`: Abschnitt „Ausgehende Anrufe / externer Transfer" + neue ENV-Parameter.

## [0.5.3] – 2026-06-28

Live-Trunk-Härtung (erster echter sipgate-Anruf auf der Appliance).

### Added
- **NAT hinter Docker:** `PUBLIC_IP` (+ `LOCAL_NETS`) — der entrypoint annonciert die öffentliche IP via `external_media_address`/`external_signaling_address` und setzt `rtp_symmetric`/`force_rport`/ `rewrite_contact` am Trunk-Endpoint. Verhindert einseitiges/stummes RTP hinter Container-NAT. Best-effort-Auto-Erkennung, wenn leer und Trunk aktiv.
- **`CALL_DEDUP_WINDOW_MS`** (Default 4000): verwirft Doppel-INVITEs mancher Trunks (sipgate stellt einen Anruf als zwei parallele Dialoge zu) → keine doppelten Sessions/Requests/Summaries mehr.

### Changed
- `docs/configuration.md`: neue ENV-Parameter, Abschnitt „NAT hinter Docker" (inkl. Host-Modus-Ports bei Swarm/EasyPanel) und Hinweis auf die `#`-Falle in ENV-Editoren beim Admin-Passwort.

## [0.5.2] – 2026-06-28

### Changed
- README: Feature-Liste (Emojis), Admin-UI-Screenshots (4-spaltig), **B2B-Positionierung** (Anwendungsfälle, Self-hosted-vs-SaaS-Vergleich, Kontakt → Jungherz GmbH), **MonaHilft** verlinkt.
- README **zweisprachig**: englische `README.md` als Default (international) + deutsche `README.de.md`, mit gegenseitigem 🇬🇧/🇩🇪-Sprach-Umschalter.
- GitHub-Repo-Beschreibung + Topics gesetzt (Auffindbarkeit/SEO).

## [0.5.1] – 2026-06-28

Appliance-Härtung.

### Added
- ENV-gesteuerter **SIP-Trunk** (`TRUNK_ENABLED`/`TRUNK_SIP_ID`/`TRUNK_SIP_PASSWORD`/`TRUNK_SERVER`/ `TRUNK_CODECS`); der entrypoint generiert `pjsip_trunk.conf`, das pjsip.conf via `#include` lädt. Einzel-Trunk je Appliance; Multi-Trunk/Admin-UI-Verwaltung als spätere Ausbaustufe vorgesehen.
- **E.164-Normalisierung** im DDI-Routing (`util/phone.ts`): `+49…`/`0049…`/Schreibvarianten matchen, Dev-Durchwahlen (z. B. `120`) bleiben unberührt.
- Management-API-Zugriff für Drittsysteme via **`ADMIN_API_KEY`** (Header `x-api-key`).
- **Start-Banner** in der Konsole: „VOH"-Blockschrift (mehrfarbig) + Kernmerkmale der aktiven Konfiguration (Asterisk, MongoDB, Admin-UI, SIP-Trunk, Summary, Transport, LLM).

### Security
- Warnung bei leerem/Default-`ARI_PASSWORD`. Nach außen nur SIP (5060/udp) + RTP-Range; ARI (8088), Media (8090) und MongoDB bleiben intern (Mongo-Port-Mapping nur Dev-Komfort, lokal gebunden).

## [0.5.0] – 2026-06-28

Erste dokumentierte Version, zugleich Rebranding auf **Voice-Office-Hub / VOH-Appliance**.

### Added
- **Kern-Telefonie:** Asterisk (ARI) ↔ Deepgram Voice Agent API über **AudioSocket**; getakteter Playout (Jitter-Puffer, Greeting-Lead-in). Deutsche Konversation (nova-3 multilingual, Aura-2-Stimme), Think via **Requesty** (umschaltbar auf Deepgram-managed).
- **Persistenz:** `requests`-Collection mit Live-Transkript + `functionCalls`; Anruflänge (`durationSec`) und Aufnahmelänge erfasst.
- **Tools:** `transfer_call` (Weiterleitung mit Auto-Rückkehr + durchgeschalteter Beendigung), `end_call`, `get_weather` (Demo).
- **Aufnahme:** Bridge-Recording → **GridFS** (Bucket `recordings`).
- **Post-Call-Summary** mit eigenem Modell/Prompt (pro Agent überschreibbar), in Agent- und Passthrough-Modus.
- **Passthrough-Modus:** Durchleitung an feste Nummer, gemeinsame Aufnahme, Batch-Transkription (Diarization → `caller`/`callee`).
- **Multi-Agent / DDI-Routing:** `agents`-Collection (Routing je Zielrufnummer), Dialplan-Fix, Seed-Skript (`npm run seed`).
- **Admin-UI + Management-API:** Node/**Fastify** (JSON-API + **OpenAPI/Swagger**), **Hybrids.js**-SPA im **GlassKit**-Glas-Look (ohne Build), Login, Agents-CRUD, Anrufliste/Detail mit Audio-Player, Transkript & Summary, Hash-Routing/Deep-Links, **PWA** (Manifest, Service Worker, Icons).
- **Single-Container-Appliance** (Asterisk + Node + MongoDB + Admin) via `supervisord`; eingebetteter Asterisk (`EMBED_ASTERISK`).

### Changed
- **Rebranding** von `exius-voice-hub`/`voice-agent` → **Voice-Office-Hub** (npm `voice-office-hub`, Docker `voh-appliance`, ARI-App `voice-office-hub`); neues HUB-Familien-Icon.
- Admin-UI von Python/FastAPI auf **Node/Fastify** umgestellt (API-First, Mongoose-Modelle wiederverwendet).

### Removed
- Python-Admin-UI samt Python-Runtime aus dem Container.
- `customers`-Collection und das `lookup_customer`-Demo-Tool.
