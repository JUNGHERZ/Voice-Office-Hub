/**
 * In welcher Sprache spricht der Agent gerade? (0.21.11)
 *
 * Eine Sprachausgabe wie KugelAudio liest Uhrzeiten, Daten und Preise in der Sprache vor, die
 * man ihr nennt. Nennt man ihr keine oder die falsche, stehen deutsche Zahlwörter mitten im
 * fremden Satz („open from acht Uhr dreißig“, gemessen am 28.12.2026).
 *
 * Zwei Quellen, in dieser Reihenfolge:
 *
 *  1. **Der Satz selbst.** Er kommt vom Sprachmodell, nicht aus der Spracherkennung, ist also
 *     fehlerfrei geschrieben. Funktionswörter, Monate und Wochentage verraten die Sprache schon
 *     in der ersten Antwort, bevor der Localizer sein Urteil hat, und auch bei Agenten, die fest
 *     auf eine Sprache gestellt sind.
 *  2. **Die Gesprächssprache** des Localizers (LLM über das Gesprächsfenster). Sie gilt, wo der
 *     Satz nichts verrät („14:30.“), und für Sprachen, die die Wortlisten hier nicht kennen.
 *
 * Nicht `scoreLanguage` (llm/languageScorer.ts): Der beurteilt, was die Erkennung vom Anrufer
 * verstanden hat, und soll dort im Zweifel schweigen. Hier muss ein einzelner kurzer Satz mit
 * einer Uhrzeit genügen; dafür braucht es mehr Wörter, und die Zeitwörter gehören dazu.
 */

import { scriptLanguage } from "../llm/languageScorer.js";
import type { ResolvedAgent } from "../types.js";

/**
 * Wörter, die ihre Sprache verraten. Kommt ein Wort in mehreren Sprachen vor, steht es in jeder
 * dieser Listen: Es zählt dann für beide und entscheidet nichts. Deutsche Hauptwörter stehen
 * groß und zählen nur so, denn ein kleines „euro“ ist gerade kein Deutsch. Monate, die das
 * Englische gleich schreibt, fehlen bei ihnen.
 */
const WORDS: Record<string, string> = {
  de: `der die das den dem des ein eine einen einem einer und oder aber ist sind war hat haben habe hätte wird werden
    würde kann können könnte möchte möchten ich sie er es wir ihr ihnen ihre ihren ihrem unser unsere unseren uns
    mich mir man nicht kein keine keinen mit für von vom bis zum zur zu im in am an um auf aus bei beim nach noch
    nur auch als also da so wie was wann wo wer dass wenn gerne bitte danke ja nein natürlich selbstverständlich Uhr
    Euro halb viertel ab morgen heute gestern jetzt dann hier Montag Dienstag Mittwoch Donnerstag Freitag Samstag
    Sonntag montags freitags Januar Februar März Mai Juni Juli Oktober Dezember kostet kosten geöffnet Termin Moment
    einmal gleich wieder schon über unter sehr alles leider Nummer Adresse Straße Minute Minuten Stunde Stunden Tag
    Tage Tagen Woche Wochen Prozent etwa circa rund ungefähr Preis liegt liegen befindet finden findet statt
    erreichen erreichbar gibt geht macht machen kommt kommen nehmen bekommen brauchen dauert beginnt startet öffnet
    schließt schaue verbinde buchen frei freie freien offen dort direkt genau vielleicht nächste nächsten ersten
    jeden jede diese dieser diesen welche ihrer eines wäre soll sollen darf dürfen mal doch denn weil damit durch
    ohne gegen seit gern per beträgt insgesamt zuzüglich inklusive`,
  en: `the a an and or but is are was were be been has have had will would can could should may i you he she it we they
    your our my me us its their not no yes with for from to at on of off in by as so if this that these those there
    here what when which who where how please thanks thank sure just let ll re ve don t s all any some do does did
    get out up about until after before between past half quarter clock per today tomorrow now then than also am pm
    monday tuesday wednesday thursday friday saturday sunday january february march april june july august september
    october november december cost costs open closed appointment course moment sorry right back only one number
    address street minute minutes hour hours day days week weeks percent around total price euro euros opens close
    closes`,
  fr: `le la les l un une des du de d et ou mais est sont était a ont avez avons ai sera être je j vous nous il elle on
    votre vos notre nos mon ma mes me se ce c cette ces ne n pas plus non oui avec pour par sur dans en à au aux
    chez sans que qu qui quoi quand où comment très bien aussi donc s plaît merci bonjour heure heures euro euros
    demain hier jusqu jusque entre avant après lundi mardi mercredi jeudi vendredi samedi dimanche janvier février
    mars avril mai juin juillet août septembre octobre novembre décembre coûte coûtent ouvert ouverts rendez sommes
    peux pouvez voulez instant sûr désolé désolée tout numéro adresse rue minute minutes jour jours semaine semaines
    environ total prix ouvrons fermons`,
  es: `el la los las lo un una unos unas y o e pero es son está están era ha han hay tiene tenemos será yo usted
    ustedes nosotros su sus nuestro nuestra mi me se le les nos no sí si con para por de del al a en sin que qué
    cuando cuándo donde dónde cómo como muy bien más también gracias favor hola hora horas euros hoy mañana ayer
    hasta desde entre antes después lunes martes miércoles jueves viernes sábado sábados domingo domingos enero
    febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre cuesta cuestan abierto
    abiertos abrimos cita puede puedo podemos quiere claro momento este esta siento todo número teléfono dirección
    calle minuto minutos día días semana semanas ahora aquí total precio cerramos`,
  it: `il lo la i gli le l un uno una e ed o ma è sono era ha hanno ho abbiamo avete sarà io lei voi noi suo sua suoi
    nostro nostra mio mia mi si ci vi ne non no sì con per di del della dei delle dal dalla dalle da al alla alle ai
    a in nel nella nei su sul sulla che chi quando dove come molto bene più anche grazie prego ciao buongiorno ora
    ore euro oggi domani ieri fino tra fra prima dopo lunedì martedì mercoledì giovedì venerdì sabato domenica
    gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre costa costano
    aperto aperti siamo può posso possiamo vuole certo certamente attimo momento appuntamento questo questa tutto
    quello quella numero telefono indirizzo via viale piano minuto minuti giorno giorni settimana settimane anni
    circa essere totale prezzo se agli apriamo chiudiamo`,
  pt: `o a os as um uma uns umas e ou mas é são está estão estamos era foi tem têm temos há será eu você vocês senhor
    senhora nós seu sua seus suas nosso nossa meu minha me se lhe nos não sim com para por pelo pela de do da dos
    das ao aos às à em no na nas sem que quando onde como muito bem mais também obrigado obrigada olá hora horas
    euros hoje amanhã ontem até desde entre antes depois segunda terça quarta quinta sexta feira sábado domingo
    janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro custa custam aberto
    abertos abrimos consulta pode posso podemos quer claro certo momento este esta isso tudo número telefone
    endereço morada rua minuto minutos dia dias semana semanas agora aqui vou vamos cerca total preço fechamos`,
  nl: `de het een en of maar is zijn was heeft hebben heb hebt wordt worden zal zou kan kunt kunnen ik u jij je hij zij
    ze we wij uw ons onze mijn mij niet geen met voor van tot om op aan in bij uit na naar te ten door over als dan
    dat die dit deze er hier wat wanneer waar wie hoe graag alstublieft bedankt dank ja nee natuurlijk uur euro half
    kwart vanaf morgen vandaag gisteren nu maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari
    februari maart april mei juni juli augustus september oktober november december kost kosten geopend open
    afspraak moment ook wel nog heel goed helaas even dus al nummer adres straat minuut minuten dag dagen week weken
    maand maanden jaar procent ongeveer duurt totaal prijs per sluiten`,
  pl: `i w we z ze na do od o u po za przez przy dla ale albo lub oraz jest są był była będzie ma mamy mam może można
    mogę ja pan pani pana panią państwo państwa pański nasz nasza nasze naszej moja mój mi się nie tak to ten ta te
    tego tej tym co kto kiedy gdzie jak czy że bardzo dobrze też także proszę dziękuję dzień dobry oczywiście
    przepraszam godzina godzinie godziny godz euro złotych zł dziś dzisiaj jutro wczoraj teraz między przed
    poniedziałek poniedziałku wtorek wtorku środa środę czwartek piątek piątku sobota sobotę niedziela niedzielę
    stycznia lutego marca kwietnia maja czerwca lipca sierpnia września października listopada grudnia kosztuje
    kosztują otwarte otwarci wizyta chwilę chwileczkę już tylko wszystko więc ci sobie numer numerem telefonu adres
    ulica ulicy minut minuty dni tydzień tygodni procent około cena trzeba otwieramy zamykamy pasuje`,
  tr: `ve veya ama ile bir bu şu o ben sen siz biz sizin bizim size bize beni sizi benim için gibi kadar olarak olan
    var yok değil evet hayır ne nasıl nerede kim hangi çok daha en da de ki mi mı mu mü lütfen teşekkür teşekkürler
    ederim ederiz merhaba tabii tabi elbette iyi günler saat saatleri saatler buçuk avro euro bugün yarın dün şimdi
    sonra önce arasında arası pazartesi salı çarşamba perşembe cuma cumartesi pazar ocak şubat mart nisan mayıs
    haziran temmuz ağustos eylül ekim kasım aralık açık açığız kapalı randevu randevunuz ücreti fiyatı tutuyor
    yardımcı olabilirim maalesef üzgünüm hemen dakika lira numara numarası telefon adres sokak cadde caddesi hafta
    yüzde yaklaşık toplam fiyat sadece ancak tamam uygun`,
  ro: `și si sau dar este e sunt suntem era a au ai am avem aveți va vom fi eu dumneavoastră dvs noi vă ne mă îmi vi mi
    se nu da cu pentru de la în din pe prin până între după un o unui unei al ale lui cel cea cei cele acest această
    acesta aceasta care ce când unde cum foarte bine mai sigur desigur mulțumesc mulțumim rog bună ziua ora orele
    euro lei azi astăzi mâine ieri acum luni marți miercuri joi vineri sâmbătă duminică ianuarie februarie martie
    aprilie iunie iulie august septembrie octombrie noiembrie decembrie costă deschis deschiși programare
    programarea pot puteți putem momentan clipă moment tot doar numărul telefon adresa strada minut minute zi zile
    săptămână săptămâni circa aproximativ total preț prețul deschidem închidem`,
};

/** Schreibweisen, die es unter den Sprachen oben nur in einer gibt. Jede zählt wie ein Wort. */
const TRAITS: Record<string, RegExp[]> = {
  de: [/ß/],
  en: [/\d ?([AP]M|[ap]\.m\.)/],
  es: [/[ñ¿¡]/],
  pt: [/[ãõ]/],
  nl: [/ij|uu|aa/i],
  pl: [/[ąćęłńśźż]/i],
  // Türkisch hat wenige Funktionswörter, dafür unverkennbare Endungen, auch direkt an der Zahl:
  // „adresimiz“, „arayabilirsiniz“, „14:30'da“, „450 TL'den“.
  tr: [
    /[ğĞışŞİ]/,
    /\p{L}{3}[nm][ıiuü]z(?!\p{L})|\p{L}{2}([ae]bilir|[ıiuü]yor|[ae][cç]a[kğ]|[ae]ce[kğ])/u,
    /[\p{L}\d]['’]([dt][ae]n?|[yn][ae]|[ıiuü]n?|n[ıiuü]n)(?!\p{L})|\d['’][ae](?!\p{L})/u,
  ],
  ro: [/[ășț]/i],
};

const LISTS: Array<[string, Set<string>]> = Object.entries(WORDS).map(([lang, words]) => [
  lang,
  new Set(words.split(/\s+/).filter(Boolean)),
]);

/** In wie vielen Listen ein Wort steht. Bei Gleichstand gewinnt, wer mehr eigene Wörter vorweist. */
const SPREAD = new Map<string, number>();
for (const [, words] of LISTS) for (const word of words) SPREAD.set(word, (SPREAD.get(word) ?? 0) + 1);

/** Sprachen, die am Wortlaut erkannt werden. Alle übrigen kennt nur der Localizer. */
const KNOWN = new Set(Object.keys(WORDS));

/** So viele Wörter muss die beste Sprache der erwarteten voraus sein. Ein einzelnes kann ein Name sein. */
const LEAD = 2;
/**
 * Mehr Vorsprung, wenn die erwartete Sprache in keiner Wortliste steht: Ihre eigenen Treffer kennt
 * dann niemand, und „for“, „at“ und „to“ gibt es auch im Dänischen.
 */
const LEAD_OVER_UNKNOWN = 4;

/** Basissprache eines Codes: „de-DE“ → „de“, „multi“ und Leeres → undefined. */
export function baseLanguage(code: string | undefined): string | undefined {
  const lang = (code ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return lang && lang !== "multi" ? lang : undefined;
}

interface Word {
  raw: string;
  lower: string;
  /** Großgeschrieben mitten im Satz: ein Name („Fit for You“, „Oxford Street“) oder deutsches Hauptwort. */
  name: boolean;
}

/** Verschiedene Wörter eines Textes, ohne Abkürzungen und Adressen im Netz. */
function wordsOf(text: string): Word[] {
  const clean = text.normalize("NFC").replace(/İ/g, "I").replace(/\S*[@/]\S*/g, " ");
  const words = new Map<string, Word>();
  for (const m of clean.matchAll(/\p{L}+/gu)) {
    const raw = m[0];
    const lower = raw.toLowerCase();
    // Abkürzungen sind keine Wörter: „11:00 AM“ ist kein deutsches „am“.
    if (raw.length > 1 && raw === raw.toUpperCase() && raw !== lower) continue;
    const before = clean.slice(Math.max(0, m.index - 4), m.index);
    const startsSentence = /(^|[.!?…:;„“"«»¿¡(–—-])\s*$/u.test(before);
    const name = !startsSentence && /^\p{Lu}/u.test(raw);
    const known = words.get(lower);
    if (!known || (known.name && !name)) words.set(lower, { raw, lower, name });
  }
  return [...words.values()];
}

/**
 * Sprache eines Textes, oder undefined, wenn er sie nicht verrät.
 *
 * `expected` ist die Sprache, die ohne weiteres Zeugnis gilt. Weicht der Text ab, muss er das
 * deutlich tun (`lead` Wörter Vorsprung): In einem deutschen Satz darf „The Barber Shop“ stehen,
 * ohne dass die Uhrzeit dahinter englisch vorgelesen wird.
 */
export function textLanguage(text: string, expected?: string, lead = LEAD): string | undefined {
  const byScript = scriptLanguage(text, expected);
  if (byScript) return byScript;

  const words = wordsOf(text);
  let best: { lang: string; hits: number; unique: number } | undefined;
  let tie = false;
  let own = 0;
  for (const [lang, list] of LISTS) {
    let hits = 0;
    let unique = 0;
    for (const { raw, lower, name } of words) {
      const word = list.has(raw) ? raw : list.has(lower) ? lower : undefined;
      // Namen zählen nur für die erwartete Sprache. „Uhr“ und „Euro“ sind keine, sie stehen so
      // in der deutschen Liste.
      if (!word || (name && word !== raw && lang !== expected)) continue;
      hits += 1;
      if (SPREAD.get(word) === 1) unique += 1;
    }
    for (const trait of TRAITS[lang] ?? []) if (trait.test(text)) hits += 1;
    if (lang === expected) own = hits;
    if (!best || hits > best.hits || (hits === best.hits && unique > best.unique)) {
      best = { lang, hits, unique };
      tie = false;
    } else if (hits === best.hits && unique === best.unique) {
      tie = true;
    }
  }
  if (!best || best.hits < lead) return undefined;
  if (own === best.hits) return expected;
  if (tie || best.hits - own < lead) return undefined;
  return best.lang;
}

/**
 * Sprache, in der die Ausgabe eines Agenten beginnt: ausdrücklich gesetzt, sonst die feste
 * Gesprächssprache, bei mehrsprachigen Agenten die von Begrüßung und Prompt.
 */
export function homeLanguage(agent: ResolvedAgent): string | undefined {
  return baseLanguage(agent.speak.language) ?? baseLanguage(agent.language) ?? baseLanguage(agent.contentLanguage);
}

/**
 * Führt die Sprache der Ausgabe durch ein Gespräch: Satz für Satz, mit dem Gedächtnis der
 * laufenden Antwort und der Gesprächssprache als Rückhalt.
 */
export class SpokenLanguage {
  /** Sprache des Agenten (Begrüßung und Prompt). In sie fällt ein Modell zurück. */
  private readonly home?: string;
  /** Gilt, solange der Text nichts anderes sagt: die zuletzt gesprochene Sprache. */
  private current?: string;
  /** Vom Localizer gemeldet, während eine Antwort läuft. Gilt ab der nächsten. */
  private next?: string;
  /** Text der laufenden Antwort. */
  private answer = "";

  constructor(home?: string) {
    this.home = baseLanguage(home);
    this.current = this.home;
  }

  /** Eine neue Antwort (oder Ansage) beginnt. */
  startAnswer(): void {
    this.answer = "";
    if (this.next) this.current = this.next;
    this.next = undefined;
  }

  /**
   * Der Localizer hat die Gesprächssprache bestimmt. In eine angefangene Antwort greift das
   * nicht ein: Deren Sprache steht in ihr selbst.
   */
  expect(language: string): void {
    const lang = baseLanguage(language);
    if (!lang) return;
    if (this.answer) this.next = lang;
    else this.current = lang;
  }

  /** Sprache des nächsten Satzes einer Antwort. */
  ofAnswer(sentence: string): string | undefined {
    this.answer += ` ${sentence}`;
    // Erst der Satz für sich, dann die Antwort bis hierher: „Sure, happy to help. 8:30 to 14:30.“
    this.current = this.judge(sentence) ?? this.judge(this.answer) ?? this.current;
    return this.current;
  }

  /**
   * Sprache einer Ansage mitten in einer Antwort (Warteansage). Sie kommt aus dem Katalog und
   * kann noch in der Standardsprache stehen; über die Antwort sagt sie deshalb nichts.
   */
  ofPhrase(phrase: string): string | undefined {
    return this.judge(phrase) ?? this.current;
  }

  private judge(text: string): string | undefined {
    if (!this.current || KNOWN.has(this.current)) return textLanguage(text, this.current);
    const found = textLanguage(text, this.current, LEAD_OVER_UNKNOWN);
    if (!found || found === this.current) return found;
    // Die erwartete Sprache steht in keiner Wortliste (etwa Kroatisch): Ähnlich klingende
    // Sprachen gewännen hier zu Unrecht. Glaubhaft ist nur der Rückfall in die Sprache des
    // Agenten oder ins Englische, sowie eine andere Schrift.
    return found === this.home || found === "en" || !KNOWN.has(found) ? found : undefined;
  }
}
