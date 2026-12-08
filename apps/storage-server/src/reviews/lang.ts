/**
 * Goodreads reviews (2026-12-08, design goodreads-hardcover.md part B): which reviews are in
 * English, and which announce spoilers. Pure. Shaped at stop 1 on 200 blind-labeled reviews
 * (`.tmp-e2e/goodreads/data/review-labels.json`), then measured on every review of the cached
 * Goodreads pages (10,940): the word lists below changed 27 verdicts from stop 1's rule, each
 * checked by hand and right (Dutch, Swedish, Norwegian, Hungarian, Serbian, Indonesian and
 * Polish reviews dropped; short English ones such as "Five stars only because six weren't
 * available." kept); the 200 labels stay 200/200. The spoiler phrases found every labeled
 * warning (13/13) and blurred 7 more of the 10,940, each a real warning.
 */

const words = (t: string): string[] => t.toLowerCase().match(/\p{L}+(?:'\p{L}+)?/gu) ?? [];

/** English function words (a review's share of them says it is English). */
const EN = new Set(
  (
    'the and this that was is it of to i a in for but with my not have you be as so on just book read story ' +
    'by only because some one all are were an at from if or me he she they we his her their them our your its ' +
    'who what which when how why there here than then more most very really much too can could would will ' +
    "should has had been don't didn't it's i'm i've isn't wasn't doesn't can't about into " +
    'out up no any other also even well good great loved like books reading author written'
  ).split(' '),
);

/** Other languages' function words (Spanish, Italian, German, French, Portuguese, Romanian,
 * Turkish, Czech, Polish, Hungarian, Serbian/Croatian, Lithuanian, Dutch, Norwegian/Danish,
 * Swedish, Indonesian: the languages met on Goodreads' pages). A word that is also English
 * counts as English only. */
const OTHER = new Set(
  (
    'que de la el y los las es en un una por con para del lo se muy pero libro este esta ' +
    'il di che e per mi sono questo ' +
    'der das und ist nicht ich ein eine zu mit auf es buch sie sehr ' +
    'le les et est pas je des du ce livre ' +
    'o os um uma não com mas livro do ' +
    'și în nu cu pe este ' +
    've bir bu da ile çok ama kitap ' +
    'je se na v že ale si ' +
    'w z nie się jest bardzo było jak tak ' +
    'az és hogy nem egy meg ' +
    'od ima bi za kao nije koji koje knjiga sam sve ovo ' +
    'ir ne kad tai yra su ' +
    'het een van ik niet met voor op te om maar zijn wel ook naar boek ' +
    'og ikke jeg til er ingenting så ' +
    'och att det som en på är jag för inte av den till har boken bok men ' +
    'yang di ini itu saya dengan untuk tidak ada buku'
  )
    .split(' ')
    .filter((w) => !EN.has(w)),
);

/** The share of a review's letters that are plain Latin letters, at least. */
export const LATIN_MIN = 0.8;
/** The share of its words that are English function words, at least. */
export const ENGLISH_WORDS_MIN = 0.08;
/** A short review (under this many words) in plain ASCII may be English without the share. */
export const SHORT_WORDS = 16;
/** A short review under this many words needs no English word at all ("Loved it!", "Meh."). */
const TINY_WORDS = 6;

/**
 * A review written in English: Latin letters ≥ 80 %, and English function words ≥ 8 % and more
 * than another language's; or a short review (under 16 words) in plain ASCII with no other
 * language's word and, from 6 words, an English one ("Starts well, becomes trite."). A review
 * with no letters, or under 80 % Latin letters, is not.
 */
export function isEnglish(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (!letters.length) return false;
  const w = words(text);
  if (!w.length) return false;
  const latin = letters.replace(/[^A-Za-z]/g, '').length / letters.length;
  if (latin < LATIN_MIN) return false;
  const en = w.filter((x) => EN.has(x)).length / w.length;
  const other = w.filter((x) => OTHER.has(x)).length / w.length;
  if (en >= ENGLISH_WORDS_MIN && en > other) return true;
  return (
    w.length < SHORT_WORDS &&
    /^[\s\x20-\x7E’…]*$/.test(text) &&
    other === 0 &&
    (w.length < TINY_WORDS || en > 0)
  );
}

/**
 * Phrases that announce spoilers ("spoiler alert", "spoilers ahead/below/to follow",
 * "contains/minor/mild/slight spoilers", "this review will contain spoilers", "SPOILERS:",
 * "*spoiler*", "spoilers and … ahead", "spoilery bits", "don't want to be spoiled").
 * The verb ("would spoil", "spoiled") never counts.
 */
const WARN = new RegExp(
  [
    /\bspoiler (?:alert|warning)s?\b/,
    /\bspoilers? (?:ahead|below|follow|inside)\b/,
    /\bspoilers? and [^.!?\n]{1,40}? ahead\b/,
    /\b(?:contains?|minor|major|mild|some|heavy|full of|with|slight|small|little|big|huge|super|extra|light|tiny) spoilers?\b/,
    /\bspoilers? for\b/,
    /[*([]\s*spoilers?\b/,
    /^\s*spoilers?\s*[:!-]/,
    /\b(?:will|there (?:are|will be)|review (?:will )?(?:contains?|has)) (?:be )?(?:some )?(?:very )?(?:mild )?spoilers?\b/,
    /\bspoilers? to follow\b/,
    /\bspoil(?:i)?ers?\s*[:!]/,
    /\bspoilers? in this review\b/,
    /\bspoilery (?:stuff|bits|content|parts|details|territory)\b/,
    /\b(?:don'?t|do not) want to be spoiled\b/,
  ]
    .map((r) => r.source)
    .join('|'),
  'im',
);

/** A denial ("without spoilers", "not to spoil", "spoiler-free", "aren't spoilery"): cancels
 * only its own words. */
const DENY =
  /\b(?:spoiler[- ]?free|no spoilers?|non[- ]?spoil(?:er|ery)|not (?:a )?spoil(?:er|ery)|(?:aren'?t|isn'?t|not) spoilery|without (?:any )?spoil(?:er|ers|ing)|n'?t (?:want to |wanna )?spoil|(?:avoid|not to|without) spoil|hope (?:not|i don'?t) to spoil|isn'?t a spoiler|not exactly a spoiler)\b/gi;

/** The writer announces spoilers somewhere outside a denial. */
export function announcesSpoilers(text: string): boolean {
  return WARN.test(text.replace(DENY, ' '));
}
