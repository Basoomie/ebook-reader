/**
 * English books part C: the text a word library's copies are compared by (stage 3).
 *
 * Stage 3 hashes every 8-unit window of a book's text. For Japanese a unit is a character of the
 * reader's counted text; for English that text is letters run together and common runs ("ofthe",
 * "andthe") are in every book (part B, english-library-b-stop2.md section 3: 91 % of unrelated
 * pairs passed the review floor). Here a unit is one word of the reader's word rule
 * (get-word-count.ts WORD_RE), so a window is an 8-word shingle: unrelated books share none.
 *
 * A word is compared without its case and with one spelling of the apostrophe and the hyphen
 * (two typesettings of one text: don't / don’t, well-known / well‑known), and becomes one 32-bit
 * number; stage 3's own window hash, containment and extra-text code then run on those numbers
 * exactly as they run on characters.
 *
 * Pure functions.
 */

/** Words per window: stage 3's WINDOW (8), counted in words. */
export const WORD_WINDOW = 8;
/** 1 word window in 32 is kept in the sketch (part B: the same class as the exact measure on every labeled pair). */
export const WORD_SAMPLE_MOD = 32;

const APOSTROPHES = /[’ʼ]/g;
const HYPHENS = /[‐‑]/g;

/** A word as it is compared. */
export function wordKey(word: string): string {
  return word.toLowerCase().replace(APOSTROPHES, "'").replace(HYPHENS, '-');
}

/** FNV-1a over the word's UTF-16 units, then murmur3's finalizer (as stage 3's window hash). */
function hashWord(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** One number per word, in text order (stage 3's units for a word library). */
export function wordUnits(words: readonly string[]): Uint32Array {
  const out = new Uint32Array(words.length);
  const seen = new Map<string, number>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let h = seen.get(w);
    if (h === undefined) {
      h = hashWord(wordKey(w));
      seen.set(w, h);
    }
    out[i] = h;
  }
  return out;
}
