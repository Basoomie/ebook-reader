/**
 * Goodreads reviews (2026-12-08, design goodreads-hardcover.md part B): which reviews are in
 * English, and which announce spoilers. Pure; shaped at stop 1 on 200 blind-labeled reviews
 * (`.tmp-e2e/goodreads/data/review-labels.json`: language 135/135 English and 65/65 other right;
 * spoiler warnings 13 of 13 English ones found, 5 jokes blurred too).
 */

const words = (t: string): string[] => t.toLowerCase().match(/\p{L}+(?:'\p{L}+)?/gu) ?? [];

/** English function words (a review's share of them says it is English). */
const EN = new Set(
  'the and this that was is it of to i a in for but with my not have you be as so on just book read story'.split(
    ' ',
  ),
);

/** Other languages' function words (Spanish, Italian, German, French, Portuguese, Romanian,
 * Turkish, Czech/Croatian, Polish, Lithuanian: the languages met on Goodreads' pages). */
const OTHER = new Set(
  (
    'que de la el y los las es en un una por con para del lo se no muy pero libro ' +
    'il di che e per non mi un una sono questo libro ' +
    'der die das und ist nicht ich ein eine zu mit auf es buch ' +
    'le les et est pas je un une des du ce livre que ' +
    'o os as um uma não com para por mas livro ' +
    'și în nu cu pe la este o un ' +
    've bir bu da de ile çok ama kitap ' +
    'je se na a v to že ale si ' +
    'i w z na nie się to że jest do ' +
    'ir ne kad tai yra su'
  )
    .split(' ')
    .filter((w) => !EN.has(w)),
);

/** The share of a review's letters that are plain Latin letters, at least. */
export const LATIN_MIN = 0.8;
/** The share of its words that are English function words, at least. */
export const ENGLISH_WORDS_MIN = 0.08;
/** A review under this many words in plain ASCII, with no other language's word, is English. */
export const SHORT_WORDS = 6;

/**
 * A review written in English: Latin letters ≥ 80 %, English function words ≥ 8 % and more than
 * another language's; or under 6 words in plain ASCII with no other language's word ("Loved
 * it!", "Meh."). A review with no letters at all is not.
 */
export function isEnglish(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (!letters.length) return false;
  const w = words(text);
  if (!w.length) return false;
  const latin = letters.replace(/[^A-Za-z]/g, '').length / letters.length;
  if (latin >= LATIN_MIN) {
    const en = w.filter((x) => EN.has(x)).length / w.length;
    const other = w.filter((x) => OTHER.has(x)).length / w.length;
    if (en >= ENGLISH_WORDS_MIN && en > other) return true;
  }
  return w.length < SHORT_WORDS && /^[\s\x20-\x7E’…]*$/.test(text) && !w.some((x) => OTHER.has(x));
}

/**
 * Phrases that announce spoilers ("spoiler alert", "spoilers ahead/below/to follow",
 * "contains/minor/mild spoilers", "this review will contain spoilers", "SPOILERS:", "*spoiler*").
 * The verb ("would spoil", "spoiled") never counts.
 */
const WARN = new RegExp(
  [
    /\bspoiler (?:alert|warning)s?\b/,
    /\bspoilers? (?:ahead|below|follow|inside)\b/,
    /\b(?:contains?|minor|major|mild|some|heavy|full of|with) spoilers?\b/,
    /\bspoilers? for\b/,
    /[*([]\s*spoilers?\b/,
    /^\s*spoilers?\s*[:!-]/,
    /\b(?:will|there (?:are|will be)|review (?:will )?(?:contains?|has)) (?:be )?(?:some )?(?:very )?(?:mild )?spoilers?\b/,
    /\bspoilers? to follow\b/,
    /\bspoilers?\s*[:!]/,
    /\bspoilers? in this review\b/,
  ]
    .map((r) => r.source)
    .join('|'),
  'im',
);

/** A denial ("without spoilers", "not to spoil", "spoiler-free"): cancels only its own words. */
const DENY =
  /\b(?:spoiler[- ]?free|no spoilers?|non[- ]?spoil(?:er|ery)|not (?:a )?spoil(?:er|ery)|without (?:any )?spoil(?:er|ers|ing)|n'?t (?:want to |wanna )?spoil|(?:avoid|not to|without) spoil|hope (?:not|i don'?t) to spoil|isn'?t a spoiler|not exactly a spoiler)\b/gi;

/** The writer announces spoilers somewhere outside a denial. */
export function announcesSpoilers(text: string): boolean {
  return WARN.test(text.replace(DENY, ' '));
}
