/**
 * How well a store record fits the book it was looked up for, from the book's own file: used
 * where a record already found could be replaced by another (the one-time pass that picks again,
 * and a new page arriving for a book that had a record). A record that is the book is never
 * replaced by one that fits it less (changed-series follow-up, 2026-11-22: the pass that picked
 * again from BookWalker's first 40 volumes replaced 「Re：ゼロから始める異世界生活 6」 with the
 * guide book 「Re：zeropedia」, and Amazon's book with an empty page of another format).
 */
import { nfkc } from '../title-rules';
import {
  closeTitles,
  COMIC,
  EDITION,
  nums,
  subtitleAfterNumber,
  titleKey,
  titleMatch,
} from './pick';
import { unescapeHtml } from './ref-text';

/** The book as its file shows it. */
export interface BookFacts {
  /** The file's title (its own volume mark: 「…④」). */
  title: string;
  /** The colophon and front text (imprints: 「角川文庫」, 「電撃文庫」). */
  text: string;
  /** A text book (not manga). */
  textBook: boolean;
}

/** A store record as the judge reads it. */
export interface RecordFacts {
  title: string | null | undefined;
  /** Store words beside the title: BookWalker's keywords, Amazon's categories. */
  words?: string | null;
}

/** The imprints a book's own text names (「角川文庫」, 「電撃文庫」, 「HJ NOVELS」). */
export function imprintsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of nfkc(text).matchAll(
    /([\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}A-Za-z]{1,10}(?:文庫|ノベルス|ノベルズ|新書|ブックス|BOOKS|NOVELS|Novels))/gu,
  ))
    out.add(m[1]);
  return out;
}

/**
 * A store word naming manga: 「マンガ」, 「少年マンガ」, 「コミック」 (not Amazon's mixed category
 * 「コミック・ラノベ・BL」, which every light novel carries: the live check of 2026-11-22 threw
 * out 青春ブタ野郎's own record for it).
 */
function mangaWord(words: string): boolean {
  return words
    .split(/[,、>＞/]/u)
    .map((w) => w.trim())
    .some(
      (w) => /マンガ|漫画|コミック|COMIC/iu.test(w) && !/ラノベ|ライトノベル|小説|ノベル/u.test(w),
    );
}

/**
 * A manga record (its title's label or its store words: BookWalker's 「マンガ」, a manga label in
 * Amazon's categories). Never a text book's record (the live check of 2026-11-22: 3,882 text books
 * held a BookWalker manga edition, 161 of them took its description).
 */
export function isMangaRecord(rec: RecordFacts): boolean {
  return COMIC.test(nfkc(rec.title ?? '')) || mangaWord(nfkc(rec.words ?? ''));
}

/** Store words of an item that is no book (a CD, a video): 「ミュージック」, 「DVD」. */
const NOT_A_BOOK = /ミュージック|DVD|Blu-ray|ブルーレイ|CD・レコード|ビデオ/u;

/**
 * The record's fit, higher is better; null when it is not the book: another volume (the book's
 * number missing from it, or a numbered record with no subtitle of its own for a file without a
 * number), a manga for a text book, or a title that is not the book's.
 */
export function recordFit(book: BookFacts, rec: RecordFacts): number | null {
  const title = nfkc(rec.title ?? '');
  if (!title.trim()) return null;
  const words = nfkc(rec.words ?? '');
  if (book.textBook && isMangaRecord(rec)) return null;
  if (NOT_A_BOOK.test(words)) return null;
  const qn = nums(book.title);
  const tn = nums(title);
  const qk = titleKey(book.title);
  const tk = titleKey(title);
  if (!qk || !tk) return null;
  let fit = 0;
  if (qn.size) {
    // The book's number must be there (「…異世界生活 6」 is not 「…Re：zeropedia」 nor 「… 29」), all
    // of its numbers best (「11月3日～11月7日生まれ」 is not 「11月13日～11月17日生まれ」).
    const has = [...qn].filter((x) => tn.has(x)).length;
    if (!has && !(qn.has(1) && !tn.size)) return null;
    fit += has === qn.size ? 3 : 1;
  } else if (tn.size && !tn.has(1)) {
    // A numbered record for a file without a number: only with a subtitle of its own after the
    // number, the file's (「事情3 ～…新婚旅行～」 for 「事情～…新婚旅行!?～」; not 「…ともに。32」 for
    // volume 1 「…ともに。」).
    if (!(tk === qk && subtitleAfterNumber(title))) return null;
  }
  if (titleMatch(qk, title)) fit += 3;
  else if (tk.startsWith(qk) || qk.startsWith(tk) || tk.includes(qk)) fit += 1;
  else return null;
  // Another edition's mark the file doesn't carry (【完全版】, 単話版).
  const ed = EDITION.exec(title);
  if (ed && !nfkc(book.title).includes(ed[0])) fit -= 2;
  // The file's imprint named by the record: the edition itself (角川文庫's 「海と毒薬」, not 新潮文庫's).
  const imps = imprintsOf(book.text);
  if (imps.size && [...imps].some((i) => title.includes(i) || words.includes(i))) fit += 1;
  return fit;
}

/**
 * Manga D2: a record a book holds is clearly another book: the judge refuses it AND its title is
 * not close to the query (closeTitles' bar) or it names another volume (the book's numbers none of
 * the record's). The judge alone is not enough to take a page away: on a live copy 3 of 40 pages
 * it refused were the book written another way (「9 TAILS III ─…─」 / 「9TAILS III ―…―」, parts in
 * another order, 「COUNT&gt;DOWN」 stored with its entity).
 */
export function clearlyNotTheBook(book: BookFacts, query: string, rec: RecordFacts): boolean {
  const title = unescapeHtml(rec.title ?? '');
  if (!title.trim()) return false;
  if (recordFit(book, { ...rec, title }) !== null) return false;
  // A trailing bracket of the book's title is its label (「差がつく読書 (角川oneテーマ21)」: not
  // volume 21), as closeTitles reads the store's.
  const bare = (t: string) => t.replace(/[(（][^()（）]*[)）]\s*$/u, '').trim();
  if (closeTitles(bare(query), [[null, title]]).length === 0) return true;
  const qn = nums(bare(book.title));
  const tn = nums(title);
  return qn.size > 0 && tn.size > 0 && ![...qn].some((x) => tn.has(x));
}

/**
 * The letters and digits of a title, for comparing two forms of it: width folded, punctuation,
 * dashes, spaces and brackets dropped, lower case (「８６―エイティシックス―」 =
 * 「86─エイティシックス─」, 「SHI－NO -シノ-」 = 「SHI-NO ─シノ─」).
 */
export function titleCore(t: string): string {
  return nfkc(unescapeHtml(t))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** The length of the longest run of characters two strings share. */
export function sharedRun(a: string, b: string): number {
  if (!a || !b) return 0;
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++)
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    prev = cur;
  }
  return best;
}

/** A text book and the store page it holds (cleanup leftovers, item 1). */
export interface TextPageFacts {
  /** The book's titles: the file's and the one stage 4 looked it up by. */
  titles: string[];
  /** The book's authors (Calibre's, as stage 4 looked it up). */
  authors: string[];
}

/**
 * A text book's BookWalker page that is clearly another book (cleanup leftovers, item 1,
 * 2026-12-08): the judge refuses it (clearlyNotTheBook) AND the two share nothing that could
 * make it the same work written another way: no run of `minShared` characters of their titles
 * (letters and digits only) nor one title inside the other, and the page credits none of the
 * book's authors. Measured on japanese-library's 6,804 text books whose page the judge refused:
 * the 67 whose Calibre id or description came from that page were each the book, under a label
 * or series name (「戦国ぼっち３（桜ノ杜ぶんこ）」, 「アフナスの貴石」 for 「クレギオン アフナスの
 * 貴石」), another width or dash form, a ruby dropped (「学園忍法帖」), or a title that is the
 * author's name (「難波利三」, by 「てんのじ村」: the two swapped in Calibre); none of them passes this.
 */
export function textPageNotTheBook(
  book: BookFacts,
  query: string,
  rec: RecordFacts & { credits?: { role: string; name: string }[] | null },
  facts: TextPageFacts,
  minShared = 4,
): boolean {
  if (!clearlyNotTheBook(book, query, rec)) return false;
  const page = titleCore(rec.title ?? '');
  if (!page) return false;
  const authors = facts.authors.map(titleCore).filter((a) => a.length >= 2);
  // Calibre's title and author swapped (「難波利三」 by 「てんのじ村」): the page named after the author.
  if (authors.some((a) => a === page)) return false;
  // The page's title printed on the book's own pages (its title page, its colophon).
  if (page.length >= minShared && titleCore(book.text).includes(page)) return false;
  for (const t of facts.titles) {
    const core = titleCore(t);
    // A title that is only the author's name (or nothing) says nothing about the book.
    if (!core || authors.some((a) => core === a || a.includes(core))) return false;
    if (core.includes(page) || page.includes(core)) return false;
    if (sharedRun(core, page) >= Math.min(minShared, core.length, page.length)) return false;
  }
  const credited = (rec.credits ?? []).map((c) => titleCore(c.name)).filter(Boolean);
  if (authors.some((a) => credited.some((c) => c === a || c.includes(a) || a.includes(c))))
    return false;
  return true;
}

/** Whether a new record should replace the one a book has: only one that fits it better. */
export function replaces(book: BookFacts, current: RecordFacts | null, next: RecordFacts): boolean {
  const n = recordFit(book, next);
  if (n === null) return false;
  const c = current ? recordFit(book, current) : null;
  return c === null || n > c;
}

/** Amazon's product page as the judge reads it (its categories name the imprint). */
export function amazonFacts(
  product:
    | { title?: string | null; rank_categories?: string[]; breadcrumbs?: string[] }
    | null
    | undefined,
): RecordFacts {
  return {
    title: product?.title ?? null,
    words: [...(product?.rank_categories ?? []), ...(product?.breadcrumbs ?? [])].join(','),
  };
}

/** BookWalker's book page as the judge reads it (its keywords name the imprint and the kind). */
export function bwFacts(
  detail: { title?: string | null; keywords?: string | null } | null | undefined,
): RecordFacts {
  return { title: detail?.title ?? null, words: detail?.keywords ?? null };
}
