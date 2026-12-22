/**
 * More Bookmeter matches' daily pass: the same-title rule (the user, 2026-12-21: "Write by itself
 * only matches with the same title, same number and a shared author", after the measurement below).
 *
 * A match the daily pass lists (by the card's rules, the AI check or the second search) is written
 * by itself when
 *  1. the listing's title, its trailing imprint label set aside, is the book's title as Calibre
 *     holds it, character for character once width, case, spaces and punctuation are folded (so the
 *     volume number is the same);
 *  2. one of the listing's authors is one of the book's authors (spaces aside);
 *  3. the listing is the book's own kind: a book tagged マンガ takes only a listing whose trailing
 *     label is a comics label, a book tagged as text (小説, ライトノベル, エッセイ, ノンフィクション)
 *     only a listing whose label is no comics label; a book tagged neither way is never written; and
 *  4. the listing's store list names no BOOK☆WALKER id or ISBN other than one the book holds
 *     (bookmeter-proof.ts `compareIds`: that would be another edition's listing).
 *
 * Measured on the live list of 2026-12-20 (japanese-library, the 793 matches listed and not
 * written): rules 1-3 take 461 (399 manga, 62 text), each read against the listing's title, authors
 * and page count: 0 wrong. The other 332 (3 wrong, 4 unproven among them) stay listed. This file is
 * pinned with the two-proof rule's (tests/bookmeter-proof.test.ts): a change here bumps
 * BM_PROOF_RULES_VERSION, and the daily pass writes only under the approved version.
 */
import { compareIds, isbn13Of } from './bookmeter-proof';
import type { StoreIds } from './store-links';

const nfkc = (s: string | null | undefined): string => (s ?? '').normalize('NFKC');

/** A title as one key: width and case folded, spaces and punctuation dropped. */
export function plainKey(s: string | null | undefined): string {
  return nfkc(s)
    .toLowerCase()
    .replace(/[\s\u3000・:：!！?？~〜～\-‐―─—,、。.「」『』()（）[\]【】<>〈〉《》"'’“”…]/gu, '');
}

const IMPRINT_WORD =
  '文庫|ノベル|コミック|ブックス|books|BOOKS|新書|選書|叢書|ライブラリ|NOVELS|novels|Novels|シリーズ|レーベル|kindle|Kindle|デジタル|電子';
const TRAILING_IMPRINT = new RegExp(
  `\\s*[(（[【][^()（）[\\]【】]*(?:${IMPRINT_WORD})[^()（）[\\]【】]*[)）\\]】]\\s*$`,
  'u',
);

/** A listing's title without its trailing imprint label (two at most: 「… (文庫) (Kindle版)」). */
export function withoutImprint(title: string | null | undefined): string {
  return nfkc(title).replace(TRAILING_IMPRINT, '').replace(TRAILING_IMPRINT, '');
}

/** The words in a listing's last bracket (its label), or ''. */
export function trailingLabel(title: string | null | undefined): string {
  return /[([【]([^()[\]【】]*)[)\]】]\s*$/u.exec(nfkc(title))?.[1] ?? '';
}

/** A comics label as the measurement read it (imprints and magazines). */
const COMICS_LABEL =
  /コミック|comics|ＫＣ|\bKC\b|KCデラックス|マガジン|サンデー|ガンガン|フラワー|りぼん|マーガレット|ジャンプ|チャンピオン|ビッグ|アクション|バンチ|ブレイド|電撃コミ|MFC|ヤンマガ|モーニング|アフタヌーン|花とゆめ|まんが|漫画|GC|ゼノン|ヤングキング|バーズ|リュウ|ビーム/iu;

const TEXT_TAGS = new Set(['小説', 'ライトノベル', 'エッセイ', 'ノンフィクション']);

export interface PlainBook {
  title: string;
  authors: readonly string[];
  tags: readonly string[];
  identifiers: Record<string, string | undefined>;
}

export interface PlainHit {
  title: string;
  authors?: readonly string[] | null;
}

/** Why the match is not written by itself, or null: it is (see the top of the file). */
export function plainFails(
  book: PlainBook,
  hit: PlainHit,
  stores: StoreIds | null | undefined,
): 'title' | 'author' | 'form' | 'ids' | null {
  const key = plainKey(book.title);
  if (!key || key !== plainKey(withoutImprint(hit.title))) return 'title';
  const fold = (s: string) => nfkc(s).replace(/[\s\u3000]/gu, '');
  const mine = new Set(book.authors.map(fold).filter(Boolean));
  if (!(hit.authors ?? []).some((a) => mine.has(fold(a)))) return 'author';
  const comics = COMICS_LABEL.test(trailingLabel(hit.title));
  const manga = book.tags.includes('マンガ');
  const text = book.tags.some((t) => TEXT_TAGS.has(t));
  if (!(manga ? comics : text && !comics)) return 'form';
  const s = stores ?? {};
  const isbn = isbn13Of(s.isbn);
  const differ = compareIds(book.identifiers, {
    stores: s,
    isbns: isbn ? [isbn] : [],
    amazon: null,
  }).differ;
  return differ.length ? 'ids' : null;
}

/** The rule: the listed match is written by itself. */
export function plainMatch(
  book: PlainBook,
  hit: PlainHit,
  stores: StoreIds | null | undefined,
): boolean {
  return plainFails(book, hit, stores) === null;
}
