/**
 * Natively's series pages (store links in a series, Natively part; 2026-11-30): Natively's
 * sitemap lists only 50,000 books, so a book whose Natively page is past that list never got its
 * id. A series-mate's stored Natively page names its series; the series page lists every volume
 * with its place ("Book #3"), its own Natively id and its title. Pure: the page text in, facts out.
 */
import { isbn13Of } from '../stage4/bookmeter-proof';
import { afterName, printedNumber, SIDE, squash } from '../stage4/series-order';
import { pageAuthor, sameAuthor } from '../wrong-volume/author';
import { hasKindTag, MANGA_MAX_CHARS, TEXT_MIN_CHARS } from '../wrong-volume/rules';

/** One volume as a Natively series page lists it. */
export interface NativelySeriesItem {
  id: string;
  /** Its place in Natively's series order ("(Book #3)"), null when the page shows none. */
  num: number | null;
  title: string;
}

const HTML_ENTITY: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#x27;': "'",
  '&#39;': "'",
};
const unescape = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#x27|#39);/g, (m) => HTML_ENTITY[m]);

/** The series a stored Natively book page names as its own ("volume 2 of <a href=/series/…>"). */
export function nativelySeriesOf(html: string): string | null {
  const m = /<div class="series">[\s\S]{0,300}?href="\/series\/([0-9a-f]{10})\//.exec(html);
  return m ? m[1] : null;
}

/**
 * The volumes a Natively series page lists, in its order: each entry's type notice
 * ("(Book #3)"), then its title link to /book/<id>/.
 */
export function parseNativelySeries(html: string): NativelySeriesItem[] {
  const out: NativelySeriesItem[] = [];
  const seen = new Set<string>();
  const re =
    /<div class="item-type-notice">([\s\S]{0,120}?)<\/div>\s*<a class="title" title="([^"]*)"[^>]*href="\/book\/([0-9a-f]{10})\/"/g;
  for (const m of html.matchAll(re)) {
    if (seen.has(m[3])) continue;
    seen.add(m[3]);
    const notice = m[1].replace(/<!-- -->/g, '');
    const n = /#\s*([0-9]+(?:\.[0-9]+)?)/.exec(notice);
    out.push({ id: m[3], num: n ? Number(n[1]) : null, title: unescape(m[2]) });
  }
  return out;
}

/**
 * The Natively volume that is the book: the only listed volume on the book's series number whose
 * title is the book's own, or prints that number after the series name. Null when none or more.
 *
 * By its number alone a side book never takes a main volume's page, nor a main volume a side
 * book's (2026-12-20: 「ソードアート・オンラインDL版外伝4」, on number 4 in Calibre, was given the
 * page of 「ソードアート・オンライン4 フェアリィ・ダンス」; of the 33 links that look found by number
 * it was the only one with a side book's word on one side). Nor a page whose own subtitle is
 * another one: with the side books out of the way, 「風の大陸 氷の島1 黄金の夜叉」 (number 1 in
 * Calibre) would take 「風の大陸<第1部 邂逅編>」 and 氷の島3 the page of 第3部. Nor a page of an
 * edition that cuts the work into other volumes (`otherSplit`).
 */
export function pickNativelyItem(
  items: readonly NativelySeriesItem[],
  book: { title: string; series: string | null; index: number | null },
): NativelySeriesItem | null {
  if (book.index === null) return null;
  const onNumber = items.filter((i) => i.num === book.index);
  if (onNumber.length !== 1) return null;
  const it = onNumber[0];
  if (squash(it.title) === squash(book.title)) return it;
  const series = book.series;
  if (!series || printedNumber(it.title, series) !== book.index) return null;
  if (otherSplit(`${book.title} ${series}`, it.title)) return null;
  const side = (t: string) => SIDE.test(afterName(t, series) ?? t);
  if (side(book.title) !== side(it.title)) return null;
  return otherSubtitle(afterName(book.title, series), afterName(it.title, series)) ? null : it;
}

/** The words of a volume's subtitle: what follows the series name, its numbers and marks aside. */
function subtitleKey(after: string | null): string {
  return squash((after ?? '').replace(/[0-9０-９一二三四五六七八九十]+/gu, ''));
}

/**
 * Two volumes whose subtitles are both printed and share nothing (no two letters in a row):
 * 「氷の島1 黄金の夜叉」 and 「<第1部 邂逅編>」. One side without a subtitle says nothing.
 */
export function otherSubtitle(a: string | null, b: string | null): boolean {
  const x = subtitleKey(a);
  const y = subtitleKey(b);
  if ([...x].length < 3 || [...y].length < 3) return false;
  const xs = [...x];
  for (let i = 0; i + 1 < xs.length; i++) if (y.includes(xs[i] + xs[i + 1])) return false;
  return true;
}

/** Words of an edition that cuts a work into other volumes than its first edition. */
const SPLIT_WORDS = [
  '新装版',
  '完全版',
  '愛蔵版',
  '文庫版',
  '大全集',
  'ワイド版',
  '豪華版',
  '分冊版',
  '単話版',
  '合本版',
  '合冊版',
  '総集編',
] as const;

/**
 * One side names an edition that cuts the work into other volumes and the other does not
 * (2026-12-21, manga-library's first look: 「美少女戦士セーラームーン 7」 of the 18 volumes was given
 * 「美少女戦士セーラームーン新装版 7」 of 12, 「ドラえもん（3）」 the 藤子・F・不二雄大全集's 3, and
 * 「世界八番目の不思議【分冊版】 1」 the whole volume 1). The same number of two such editions is
 * not the same book. 特装版, 通常版 and 電子版 are the same volume and say nothing.
 */
export function otherSplit(a: string, b: string): boolean {
  const x = a.normalize('NFKC');
  const y = b.normalize('NFKC');
  return SPLIT_WORDS.some((w) => x.includes(w) !== y.includes(w));
}

/** The ids a Natively book page names for its own book: its ISBNs and its Amazon links. */
export interface NativelyPageIds {
  isbns: string[];
  amazon: string[];
}

/**
 * A Natively book page's own ids: the ISBN lines of its details and the Amazon links of its
 * "where to find" list (never an Amazon link elsewhere on the page: the series' blurb names
 * volume 1's).
 */
export function nativelyPageIds(html: string): NativelyPageIds {
  const isbns = new Set<string>();
  const amazon = new Set<string>();
  for (const m of html.matchAll(/ISBN(?:13)?:[^0-9]{0,80}([0-9]{9,12}[0-9Xx])/g)) {
    const v = isbn13Of(m[1]);
    if (v) isbns.add(v);
  }
  for (const m of html.matchAll(
    /class="where-to-find-url"[^>]{0,40}href="https:\/\/www\.amazon\.co\.jp\/(?:dp|gp\/product)\/([0-9A-Z]{10})/g,
  )) {
    amazon.add(m[1]);
    const v = /^[0-9]/.test(m[1]) ? isbn13Of(m[1]) : null;
    if (v) isbns.add(v);
  }
  return { isbns: [...isbns], amazon: [...amazon] };
}

/**
 * The Natively page names an ISBN or an Amazon id the book holds (2026-12-21): a volume picked by
 * its number alone is written only with this second proof. Read on all 833 picks of
 * manga-library's first look: titles and numbers agreed on every one, and about 20 were another
 * edition's or another form's page (the 文庫 of クレヨンしんちゃん, the 大全集 of ドラえもん). A page
 * that names none of the book's ids is not proven either way: the link is listed, never written.
 */
export function nativelyPageNames(
  held: Record<string, string | undefined>,
  page: NativelyPageIds,
): boolean {
  const isbn = isbn13Of(held.isbn);
  if (isbn && page.isbns.includes(isbn)) return true;
  return [held.amazon_jp, held.asin, held['mobi-asin']].some((x) => !!x && page.amazon.includes(x));
}

/**
 * A book with no format tag yet whose file says the other form than the Natively entry's type
 * (2026-12-21: 「さくら荘のペットな彼女3」, a scan of the manga with no tag, held the novel's ISBN and
 * was given the light novel's page): pictures only and the entry a text book's, or a text and
 * the entry a manga's. A tagged book is judged by the kind rule; 画像のみ (scans of any book) is
 * never judged.
 */
export function untaggedOtherForm(
  tags: readonly string[],
  chars: number | null,
  entry: 'text' | 'comic' | null,
): boolean {
  if (!entry || chars === null) return false;
  if (hasKindTag(tags) || tags.includes('画像のみ')) return false;
  return entry === 'text' ? chars <= MANGA_MAX_CHARS : chars >= TEXT_MIN_CHARS;
}

const ASCII = /^[\x20-\x7e]+$/;

/**
 * A picture book (画像のみ, no format tag) and a text book's Natively entry that does not credit
 * one of the book's authors: the manga of that work, whose artist the novel's entry lacks
 * (2026-12-21: manga-library 「ありふれた職業で世界最強 1」 by RoGa, 白米良 and たかやKi held the light
 * novel's ISBN and was given the light novel's page, which credits 白米良 and たかやKi). A scan of
 * the text book itself credits nobody its entry lacks. An entry naming nobody, or one side in
 * Latin letters only, proves nothing.
 */
export function pictureBookOfText(
  tags: readonly string[],
  authors: readonly string[],
  credits: readonly string[],
  entry: 'text' | 'comic' | null,
): boolean {
  if (entry !== 'text' || hasKindTag(tags) || !tags.includes('画像のみ')) return false;
  const mine = authors.map((x) => x.trim()).filter(Boolean);
  const theirs = credits.map((c) => c.trim()).filter(Boolean);
  if (!mine.length || !theirs.length) return false;
  if (mine.every((x) => ASCII.test(x)) !== theirs.every((c) => ASCII.test(c))) return false;
  return mine.some((x) => !theirs.some((c) => sameAuthor(x, c)));
}

/**
 * A Natively entry that is another author's book (2026-12-20: Calibre's series 「三国志」 holds
 * 吉川英治's and 宮城谷昌光's; a volume of 宮城谷昌光's named his Natively series, and 吉川英治's
 * 「三国志 08 望蜀の巻」 was given 宮城谷昌光's 「三国志 第八巻」). The rule that takes a BOOK☆WALKER id of
 * another author's book off (wrong-volume/author.ts `pageAuthor`): only when the entry names
 * people and none of them is one of the book's authors under any spelling. A name Natively writes
 * in Latin letters for a book credited in Japanese (Hideo Okuda, 奥田英朗) proves nothing.
 */
export function nativelyOtherAuthor(
  authors: readonly string[],
  credits: readonly string[],
): boolean {
  const mine = authors.map((a) => a.trim()).filter(Boolean);
  const theirs = credits.map((c) => c.trim()).filter(Boolean);
  if (!mine.length || !theirs.length) return false;
  if (mine.every((a) => ASCII.test(a)) !== theirs.every((c) => ASCII.test(c))) return false;
  return (
    pageAuthor(mine, { credits: theirs.map((name) => ({ role: '', name })), keywords: '' })
      .verdict === 'wrong'
  );
}
