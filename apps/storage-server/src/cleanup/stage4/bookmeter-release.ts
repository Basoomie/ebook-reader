/**
 * Whether a 読書メーター listing that More Bookmeter matches would write by itself (the two-proof
 * rule, bookmeter-proof.ts, or the same-title rule, bookmeter-plain.ts) is another release than
 * the book, or not proven to be the book's (2026-12-23, the card's "Look again from the start").
 *
 * The two-proof rule trusts an id the book already holds, and a book can hold another's id. The
 * first whole-library look (372 matches, each read against the file's own pages) found: 単話売 1 with
 * the volume's ISBN, 【全2巻合本版】 with volume 1's Amazon id, インド神話 (岩波少年文庫) with マハーバーラタ
 * 入門's ISBN, a free chapter with 涼宮ハルヒの溜息's, one story with its anthology's, the first
 * edition with the later 文庫版's (心配事の9割は起こらない), 悲鳴伝 made from 講談社ノベルス at the 講談社文庫
 * listing. Holds only: a held match is listed like any other, never written by itself. The signs:
 *
 * - form: one title says single chapter, split or collected edition, one story of a collection, or
 *   the colour edition, the other does not;
 * - words: the titles share too few of their words, or both go on with words of their own;
 * - issued: the file says it was issued as another label than the listing's;
 * - the ISBN alone (no BOOK☆WALKER or Amazon id agrees, both of which name one item for sale): the
 *   titles must begin alike and the search hold no second listing of the title and number.
 */
import { nfkc } from '../title-rules';

export interface ReleaseBook {
  /** Calibre's title and the file's. */
  titles: readonly string[];
  /** The file's front pages and colophon. */
  text: string;
}

export interface ReleaseListing {
  id: string;
  title: string;
}

const FORMS: [string, RegExp][] = [
  ['a single chapter', /単話|話売|[第#]\s*\d+\s*話|\d+話(?!題)/u],
  ['a split edition', /分冊/u],
  ['a collected edition', /合本|合冊|全\s*\d+\s*巻/u],
  ['one story of a collection', /収録作/u],
  // カラー版, パートカラー版, カラーページ増量版: a comic's e-book coloured more pages than the print;
  // カラーイラスト増量版 is a novel with more pictures.
  ['the colour edition', /カラー(?!イラスト)[^\s()【】[\]]*版|フルカラー/u],
];

const LABEL = /\s*[([【〔]([^()[\]【】〔〕]*)[)\]】〕]\s*$/u;

/** The title without its trailing labels in brackets; a number in brackets is the volume's. */
function unlabelled(title: string): string {
  let t = nfkc(title).trim();
  for (;;) {
    const m = LABEL.exec(t);
    if (!m || !/\p{L}/u.test(m[1]) || !t.slice(0, m.index).trim()) return t;
    t = t.slice(0, m.index).trim();
  }
}

/** The title's letters, its trailing labels and numbers set aside. */
function key(title: string): string {
  return unlabelled(title)
    .replace(/(?<![A-Za-z])[IVX]+(?![A-Za-z])/gu, '')
    .replace(/[^\p{L}●]/gu, '')
    .toLowerCase();
}

const numbers = (title: string) => (unlabelled(title).match(/\d+/gu) ?? []).map(Number).join();

/** The share of the shorter text's letter pairs the longer one holds. */
function shared(a: string, b: string): number {
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  if (few.length < 2) return many.includes(few) ? 1 : 0;
  const pairs = Array.from({ length: few.length - 1 }, (_, k) => few.slice(k, k + 2));
  return pairs.filter((p) => many.includes(p)).length / pairs.length;
}

/** The fewest characters that make words of a title's own. */
const OWN_WORDS = 4;
/** Under this share of the other's letter pairs, two endings are not the same words reordered. */
const SAME_ENDING = 0.5;
/** Under this share the titles are not one title. */
const SAME_TITLE = 0.7;
/** From this share on, two listings carry one title. */
const ONE_TITLE = 0.9;

/** Both titles start alike and end in words of their own, not the same ones in another order. */
function apart(a: string, b: string): boolean {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === 0) return false;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const x = a.slice(i, a.length - j);
  const y = b.slice(i, b.length - j);
  return x.length >= OWN_WORDS && y.length >= OWN_WORDS && shared(x, y) < SAME_ENDING;
}

/** The labels the file says it was issued as, each ending what is read: 「小社より講談社ノベルス」として刊行. */
function issuedAs(text: string): string[] {
  return [
    ...nfkc(text).matchAll(
      /([^\s、。「」『』()]{1,20}?(?:文庫|ノベルス|新書|単行本))として[^。]{0,12}(?:刊行|発売|発行|出版)/gu,
    ),
  ].map((m) => m[1]);
}

/** Why the listing is another release than the book by its title and the file's pages, or null. */
export function otherRelease(book: ReleaseBook, listing: string): string | null {
  const own = book.titles.filter((t) => t.trim() !== '');
  if (!own.length) return null;
  for (const [what, re] of FORMS) {
    const mine = own.some((t) => re.test(nfkc(t)));
    if (mine !== re.test(nfkc(listing))) return `the ${mine ? 'book' : 'listing'} is ${what}`;
  }
  // 【Amazon.co.jp限定】…ポストカード付き: the print sold with an extra at one shop.
  if (/\.co\.jp\s*限定/iu.test(nfkc(listing)) && !own.some((t) => /限定/u.test(t)))
    return 'the listing is one shop’s edition';
  const theirs = key(listing);
  const keys = own.map(key);
  if (keys.every((k) => shared(k, theirs) < SAME_TITLE)) return 'the titles differ';
  // Every title of the book must go another way: one that agrees is the book's own name.
  if (keys.every((k) => apart(k, theirs))) return 'the two titles go on with other words';
  const label = LABEL.exec(nfkc(listing))?.[1].trim().split(/\s/u)[0] ?? '';
  const issued = issuedAs(book.text);
  if (/文庫|ノベルス|新書/u.test(label) && issued.length && !issued.some((l) => l.endsWith(label)))
    return `the file was issued as ${issued[0]}`;
  return null;
}

/**
 * Why an agreeing ISBN alone does not prove the listing, or null. `others`: the search's results
 * for the book (another listing of the title and number is another edition's, or may be).
 */
export function isbnAlone(
  book: ReleaseBook,
  listing: ReleaseListing,
  others: readonly ReleaseListing[],
): string | null {
  const theirs = key(listing.title);
  if (
    !book.titles.some((t) => {
      const k = key(t);
      return k !== '' && (k.startsWith(theirs) || theirs.startsWith(k));
    })
  )
    return 'only its ISBN agrees, and the titles differ';
  const n = numbers(listing.title);
  const second = others.find(
    (o) =>
      o.id !== listing.id &&
      numbers(o.title) === n &&
      key(o.title).slice(0, 6) === theirs.slice(0, 6) &&
      // A search result's long title is cut with 「…」; else a shorter one is another title.
      (/…$/u.test(o.title) || key(o.title).length >= theirs.length * SAME_TITLE) &&
      shared(key(o.title), theirs) >= ONE_TITLE,
  );
  return second
    ? `only its ISBN agrees, and 読書メーター lists the title twice (${second.id})`
    : null;
}
