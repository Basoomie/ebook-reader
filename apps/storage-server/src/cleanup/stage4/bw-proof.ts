/**
 * Whether a BOOK☆WALKER id stage 4 would add is proven to be the book's own page (rules 39,
 * 2026-12-22). Read before On in japanese-library and manga-library: of 128 BOOK☆WALKER ids On
 * would have written, 18 came from a 読書メーター listing's store list with no page ever read
 * (manga-library's 8番出口: the page answers "not found"), and four were another edition's page:
 * a 青空文庫 file given 新潮文庫's page (ヰタ・セクスアリス), a translation by another translator
 * (父と子, 阿Q正伝), a 青空文庫 file given a page naming no edition (夢十夜).
 */
import type { RefRecord } from './rules-v3';

export type BwProofHold = 'no page' | 'aozora file' | 'other credits';

/** A page's label (the imprint or line), as BOOK☆WALKER lists it among the people. */
const LABEL =
  /文庫|新書|ノベルス|ノベルズ|ノベル|NOVELS|ブックス|BOOKS|選書|叢書|ライブラリー|コミックス|^MF|^GC|^HJ/iu;

/** Amazon's roles for a picture credit. */
const PICTURE_ROLE = /^(?:イラスト|挿絵|挿画|装画|絵)/u;

const key = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[\s・=＝,，.．\-‐－()（）]/gu, '')
    .toLowerCase();

/**
 * Why a BOOK☆WALKER id is not added, or null when its page proves it the book's:
 * - no page: the book's stored BOOK☆WALKER page is not this id's (a listing's id, never read);
 * - aozora file: the file is a 青空文庫 one and the page's label is not 青空文庫 (another edition);
 * - other credits: the page credits someone who is none of the book's authors, the file's
 *   creators, its illustrators (Calibre's, Amazon's picture credits, RanobeDB's artists), and whom
 *   the file's own front pages and colophon never name (a translator or editor of another
 *   edition).
 */
export function bwProofHold(
  record: RefRecord,
  id: string,
  calibre: { authors: string[]; illustrators: string[] | null },
): BwProofHold | null {
  const d = record.bookwalker?.detail as { url?: string; keywords?: string | null } | null;
  if (!d?.url?.includes(`/de${id}`)) return 'no page';
  // keywords: title, reading, the people and labels, category, 電子書籍.
  const t = (d.keywords ?? '').split(',').map((x) => x.trim());
  const mid = t.slice(2, Math.max(2, t.length - 2)).filter(Boolean);
  const labels = mid.filter((x) => LABEL.test(x.normalize('NFKC')));
  const people = mid.filter((x) => !labels.includes(x));
  const text = `${record.file.front_text ?? ''}${record.file.colophon_text ?? ''}`.normalize(
    'NFKC',
  );
  const aozora = text.includes('青空文庫作成ファイル') || text.includes('aozora.gr.jp');
  if (aozora && !labels.some((l) => l.includes('青空文庫'))) return 'aozora file';
  const product = record.amazon?.product;
  const known = [
    ...calibre.authors,
    ...(calibre.illustrators ?? []),
    ...(record.file.creators ?? []).map((c) => c.name),
    ...(product?.authors ?? []).filter((a) => PICTURE_ROLE.test(a.role ?? '')).map((a) => a.name),
    ...(record.ranobedb?.book?.staff ?? []).filter((s) => s.role === 'artist').map((s) => s.name),
  ]
    .map(key)
    .filter(Boolean);
  const textKey = key(text);
  const unknown = people.filter((p) => {
    const k = key(p);
    if (!k || known.includes(k)) return false;
    if (known.some((n) => n.length >= 2 && (n.includes(k) || k.includes(n)))) return false;
    return !textKey.includes(k);
  });
  return unknown.length ? 'other credits' : null;
}
