/**
 * Natively's series pages (store links in a series, Natively part; 2026-11-30): Natively's
 * sitemap lists only 50,000 books, so a book whose Natively page is past that list never got its
 * id. A series-mate's stored Natively page names its series; the series page lists every volume
 * with its place ("Book #3"), its own Natively id and its title. Pure: the page text in, facts out.
 */
import { printedNumber, squash } from '../stage4/series-order';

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
  if (book.series && printedNumber(it.title, book.series) === book.index) return it;
  return null;
}
