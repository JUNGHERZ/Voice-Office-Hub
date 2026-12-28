/**
 * Leichtgewichtiger Sprach-Detektor über Stopwort-Trefferquoten. KEINE Dependency.
 *
 * Zweck: nur ein *Verdachtssignal* für die adaptive Re-Detection im CallLocalizer — er
 * entscheidet NIE die Sprache, sondern triggert höchstens den LLM-One-Shot (localize.ts).
 * Deshalb genügt eine grobe, aber ausreichend robuste Heuristik mit Konfidenz-Gate; ein
 * „Okay."/„Ja." oder ein einzelnes geteiltes Wort darf die Gesprächssprache nie kippen.
 */

const STOPWORDS: Record<string, string[]> = {
  de: ["der", "die", "das", "und", "ich", "nicht", "ist", "ein", "eine", "zu", "den", "mit", "sie", "auf", "für", "haben", "kann", "wir", "was", "bitte", "gerne", "einen", "möchte", "hallo", "danke", "guten", "wie", "mir", "mich", "noch"],
  en: ["the", "and", "you", "for", "not", "are", "with", "have", "this", "that", "can", "please", "hello", "would", "like", "what", "your", "how", "help", "thanks", "want", "need", "good", "just", "about", "there", "could"],
  fr: ["le", "la", "les", "et", "je", "ne", "pas", "est", "un", "une", "vous", "avec", "pour", "bonjour", "merci", "oui", "que", "comment", "voudrais", "plaît", "besoin", "bien", "suis"],
  es: ["el", "los", "las", "no", "es", "un", "una", "con", "para", "por", "hola", "gracias", "sí", "que", "cómo", "quiero", "necesito", "buenos", "usted", "me", "está", "puede"],
  it: ["il", "le", "non", "è", "un", "una", "con", "per", "ciao", "grazie", "sì", "che", "come", "vorrei", "buongiorno", "sono", "mi", "ho", "posso", "vuole"],
  nl: ["het", "een", "en", "ik", "niet", "is", "met", "voor", "hallo", "dank", "nee", "wat", "hoe", "graag", "wil", "goedemorgen", "kan", "een", "mijn", "dat"],
  pt: ["os", "não", "é", "um", "uma", "com", "para", "por", "olá", "obrigado", "sim", "que", "como", "quero", "preciso", "bom", "você", "está", "pode", "eu"],
  pl: ["nie", "tak", "jest", "dzień", "dobry", "proszę", "dziękuję", "co", "jak", "chcę", "potrzebuję", "na", "to", "się", "mogę", "pan", "pani"],
  tr: ["bir", "ve", "değil", "için", "ben", "merhaba", "teşekkür", "evet", "hayır", "ne", "nasıl", "istiyorum", "lütfen", "bu", "var", "ile", "yardım"],
};

const STOPSETS: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(STOPWORDS).map(([lang, words]) => [lang, new Set(words)]),
);

export interface LanguageGuess {
  lang: string;
  confidence: number;
}

/**
 * Grobe Sprachschätzung. Gibt `null` zurück, wenn die Evidenz zu dünn/uneindeutig ist
 * (zu kurz, zu niedrige Trefferquote, oder zwei Sprachen zu dicht beieinander).
 */
export function scoreLanguage(text: string): LanguageGuess | null {
  const tokens = text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (tokens.length < 3) return null;

  const scored = Object.entries(STOPSETS)
    .map(([lang, set]) => {
      let matches = 0;
      for (const t of tokens) if (set.has(t)) matches++;
      return { lang, score: matches / tokens.length };
    })
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (!top) return null;
  if (top.score < 0.18) return null; // zu wenig Funktionswörter erkannt
  if (top.score - (scored[1]?.score ?? 0) < 0.08) return null; // zu knapp → unsicher
  return { lang: top.lang, confidence: top.score };
}

/**
 * Ausgangssprache der Agent-Texte aus Begrüßung + System-Prompt schätzen (für `contentLanguage`,
 * wenn am Agenten nichts gesetzt ist). Anders als bei der Anrufer-Erkennung ist die Textmenge
 * hier groß (ein System-Prompt hat mehrere hundert Zeichen) — in dieser Länge ist die
 * Stopwort-Heuristik sehr sicher, und ein LLM-Call wäre reine Verschwendung.
 *
 * `null` heißt „nicht eindeutig"; der Aufrufer setzt dann seinen Default (diese Datei bleibt
 * bewusst ohne Config-Abhängigkeit).
 */
export function detectContentLanguage(...texts: Array<string | undefined>): string | null {
  const text = texts.filter((t) => t && t.trim()).join(" ").trim();
  if (!text) return null;
  return scoreLanguage(text)?.lang ?? null;
}

// ── Schrift statt Wörter ─────────────────────────────────────────────────────

/** Ukrainische Wörter, die das Russische nicht kennt, dazu „о 13:45“. */
const UKRAINIAN_WORDS = new RegExp(
  "(?<!\\p{L})(о \\d|(це|та|або|щодо|буде|будемо|вже|дуже|можемо|маємо|має|дякую|добре|звісно|гаразд|ласка|" +
    "вибачте|вулиця|години|годин|коштує|грн)(?!\\p{L}))",
  "iu",
);

/** Schriften, die ihre Sprache (fast) von selbst verraten. */
const SCRIPTS: Array<[RegExp, (text: string) => string[]]> = [
  // Die erste Sprache gilt, wenn die erwartete keine davon ist.
  [
    /\p{Script=Cyrillic}/gu,
    (t) => {
      // Buchstaben, die es nur in einer gibt, entscheiden. Im Russischen folgt auf „ъ“ immer ein Vokal.
      if (/[іїєґ]|\p{L}['’ʼ][яюєї]/iu.test(t)) return ["uk"];
      if (/[ыэё]/i.test(t)) return ["ru"];
      if (/[ђјљњћџ]/i.test(t)) return ["sr"];
      if (/ъ(?![еёюя])/i.test(t)) return ["bg"];
      return UKRAINIAN_WORDS.test(t) ? ["uk", "ru", "bg", "sr"] : ["ru", "uk", "bg", "sr"];
    },
  ],
  [/\p{Script=Arabic}/gu, (t) => (/[ٹڈڑںے]/.test(t) ? ["ur"] : /[پچژگ]/.test(t) ? ["fa", "ur"] : ["ar", "fa", "ur"])],
  [/\p{Script=Greek}/gu, () => ["el"]],
  [/\p{Script=Hebrew}/gu, () => ["he"]],
  [/\p{Script=Devanagari}/gu, () => ["hi"]],
  [/\p{Script=Bengali}/gu, () => ["bn"]],
  [/\p{Script=Tamil}/gu, () => ["ta"]],
  [/\p{Script=Thai}/gu, () => ["th"]],
  [/\p{Script=Hangul}/gu, () => ["ko"]],
  [
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu,
    (t) => (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t) ? ["ja"] : ["zh", "yue", "ja"]),
  ],
];

/**
 * Sprache eines Textes, dessen Schrift sie verrät (Kyrillisch, Arabisch, Griechisch …), oder
 * undefined bei lateinischer Schrift. Teilen sich mehrere Sprachen eine Schrift und nichts
 * unterscheidet sie, gilt die erwartete, sonst die häufigste.
 */
export function scriptLanguage(text: string, expected?: string): string | undefined {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return undefined;
  for (const [script, languages] of SCRIPTS) {
    // Mindestens die Hälfte: Ein Markenname in lateinischer Schrift ändert nichts.
    if ((text.match(script)?.length ?? 0) * 2 < letters) continue;
    const found = languages(text);
    return expected && found.includes(expected) ? expected : found[0];
  }
  return undefined;
}
