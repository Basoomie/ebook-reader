/**
 * Whether a 読書メーター listing the two-proof rule (bookmeter-proof.ts) takes is another release of
 * the work than the book (2026-12-23, "Look again from the start" of More Bookmeter matches). The
 * rule trusts an id the book already holds, and a book can hold another release's id: measured on
 * the whole library, 単話売 1 with the volume's ISBN, 【全2巻合本版】 with volume 1's Amazon id, a
 * pocket edition under a new subtitle with the first edition's ISBN. Holds only, two signs:
 *
 * - form: one title says it is a single chapter, a split or collected edition or the colour
 *   edition, the other does not;
 * - words: after the words the two titles share, each goes on with words of its own.
 *
 * A held match is listed like any other near miss, never written by itself.
 */
import { nfkc } from '../title-rules';

const FORMS: [string, RegExp][] = [
  ['a single chapter', /単話|話売|[第#]\s*\d+\s*話|\d+話(?!題)/u],
  ['a split edition', /分冊/u],
  ['a collected edition', /合本|合冊|全\s*\d+\s*巻/u],
  // カラー版, パートカラー版, カラーページ増量版: the e-book coloured more pages than the print.
  ['the colour edition', /カラー[^\s()【】[\]]*版|フルカラー/u],
];

/** The title's letters, a trailing label in brackets and its numbers set aside. */
function key(title: string): string {
  let t = nfkc(title).trim();
  for (;;) {
    const m = /\s*[([【〔]([^()[\]【】〔〕]*)[)\]】〕]\s*$/u.exec(t);
    if (!m || !t.slice(0, m.index).trim()) break;
    t = t.slice(0, m.index).trim();
  }
  return t
    .replace(/(?<![A-Za-z])[IVX]+(?![A-Za-z])/gu, '')
    .replace(/[^\p{L}●]/gu, '')
    .toLowerCase();
}

/** The fewest characters that make words of a title's own. */
const OWN_WORDS = 4;
/** The share of one side's own words (letter pairs) the other must hold to be the same words. */
const SHARED = 0.5;

/** Both titles start alike and end in words of their own, not the same ones in another order. */
function apart(a: string, b: string): boolean {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === 0) return false;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const x = a.slice(i, a.length - j);
  const y = b.slice(i, b.length - j);
  if (x.length < OWN_WORDS || y.length < OWN_WORDS) return false;
  const [few, many] = x.length <= y.length ? [x, y] : [y, x];
  const pairs = Array.from({ length: few.length - 1 }, (_, k) => few.slice(k, k + 2));
  return pairs.filter((p) => many.includes(p)).length < pairs.length * SHARED;
}

/** Why the listing is another release than the book, or null. `titles`: Calibre's and the file's. */
export function otherRelease(titles: readonly string[], listing: string): string | null {
  const own = titles.filter((t) => t.trim() !== '');
  if (!own.length) return null;
  for (const [what, re] of FORMS) {
    const mine = own.some((t) => re.test(nfkc(t)));
    if (mine !== re.test(nfkc(listing))) return `the ${mine ? 'book' : 'listing'} is ${what}`;
  }
  // Every title of the book must go another way: one that agrees is the book's own name.
  const theirs = key(listing);
  return own.every((t) => apart(key(t), theirs)) ? 'the two titles go on with other words' : null;
}
