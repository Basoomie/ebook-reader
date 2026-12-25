/**
 * The Google check (2026-12-24): a Google Books id of the replaced book is given to the kept copy only when
 * Google's own page of that id is this book's volume. Pure.
 *
 * Until then every id was copied as it stood. The old records' Google ids come from before the
 * cleanup and many are another volume's (29歳独身は異世界で自由に生きた…… 1-4 all held volume 7's), so
 * the pass wrote wrong ids onto kept copies that had none. An id that is not proven is not
 * written: the kept copy stays without it.
 */
import { unescapeHtml } from '../stage4/ref-text';
import {
  bookKey,
  isbnDigits,
  matchKeys,
  otherVolume,
  recordKeys,
  sameAsRecord,
} from '../shared-ids/rules';
import { revisedEdition } from '../stage4/bookmeter-listing';
import { otherSplit } from '../series-links/natively-series';
import { parseGoogleBooksPage } from '../shared-ids/records';
import { sameAuthor } from '../wrong-volume/author';
import { judgeIsbn } from '../wrong-volume/rules';

/** What Google's page of an id says the book is. */
export interface GooglePage {
  titles: string[];
  /** The volume the page gives beside the title, or null. */
  volume: number | null;
  authors: string[];
  isbns: string[];
}

export interface GoogleBook {
  title: string;
  authors: string[];
  series: { name: string | null; index: number | null };
  /** The kept copy's ISBN, the one it takes over included. */
  isbn: string | null;
  /**
   * openBD's record of that ISBN (null: openBD has none; undefined: not asked yet). Many a book's
   * ISBN came from the same lookup as its Google id, so the two agreeing proves nothing alone.
   */
  isbnRecord: { title: string } | null | undefined;
}

/** Why an id is the book's, or why it is not proven. */
export type GoogleVerdict =
  | { proven: true; by: 'isbn' | 'title' }
  | { proven: false; why: string; wait?: 'openbd' };

const plain = (s: string): string =>
  unescapeHtml(s.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

/** Google Books' page of an id: its titles, its authors and ISBNs from the table 「書誌情報」. */
export function readGooglePage(body: Buffer | string): GooglePage | null {
  const h = typeof body === 'string' ? body : body.toString('utf8');
  const titles = parseGoogleBooksPage(h);
  if (!titles) return null;
  const table = /<table id="metadata_content_table">([\s\S]*?)<\/table>/.exec(h)?.[1] ?? '';
  const row = (label: string): string => {
    for (const m of table.matchAll(
      /<td class="metadata_label">([\s\S]*?)<\/td><td class="metadata_value">([\s\S]*?)<\/td>/g,
    ))
      if (plain(m[1]) === label) return m[2];
    return '';
  };
  const people = row('著者');
  const authors = [...people.matchAll(/<span[^>]*>([\s\S]*?)<\/span>/g)]
    .map((m) => plain(m[1]))
    .filter(Boolean);
  // 「魔法科高校の劣等生, 第 7 巻」: the volume Google knows apart from the title. With a name after
  // it (「…, 第 2 巻 Saga Forest」) it is the label's count, not the work's.
  const vol = /, 第 (\d+) 巻$/u.exec(plain(row('書籍名')));
  return {
    titles,
    volume: vol ? Number(vol[1]) : null,
    authors,
    isbns: [
      ...new Set(
        plain(row('ISBN'))
          .split(/[,\s]+/)
          .map(isbnDigits)
          .filter((d) => d.length === 13),
      ),
    ],
  };
}

/**
 * Whether a title prints which volume it is, the series' own name aside (「29歳独身は…」 and
 * 「10万年修行…」 print a number that is no volume's). Without a series name only at its end.
 */
function printsVolume(title: string, series: string | null): boolean {
  const rest = afterSeries(title, series);
  return rest === null
    ? /(?:\d|[上中下前後])$/u.test(bookKey(title))
    : /\d|[上中下前後]$/u.test(rest);
}

/** A title's key without the series' name, or null when it does not carry it. */
function afterSeries(title: string, series: string | null): string | null {
  const key = bookKey(title);
  const name = series ? bookKey(series) : '';
  return name.length >= 2 && key.includes(name) ? key.replace(name, '') : null;
}

/** Whether a volume as a record prints it (「3」, 「11上」) is the book's. */
function isVolume(volume: string, book: GoogleBook): boolean {
  const v = bookKey(volume);
  const rest = afterSeries(book.title, book.series.name) ?? bookKey(book.title);
  if (/\d/.test(rest))
    return [...rest.matchAll(/\d+[上中下前後]?/gu)].some(
      (m) => m[0] === v || (/\d$/.test(v) && m[0].slice(0, -1) === v && !/\d$/.test(m[0])),
    );
  return String(book.series.index) === v;
}

/**
 * Whether openBD's record of the shared ISBN names the book's volume: it ends with that volume,
 * or, for a title that prints none, it has none either. A record without a number is volume 1's
 * (ささみさん＠がんばらない 3 held volume 1's ISBN and Google id both).
 */
function recordIsVolume(record: string, book: GoogleBook): boolean {
  const t = record.normalize('NFKC');
  const tail = /(?<!\d)(\d+)\s*([上中下]?)\s*(?:\([^)]*\))?\s*$/u.exec(t);
  if (tail) return isVolume(tail[1] + tail[2], book);
  // A volume with a title of its own (生徒会の月末, of 生徒会の一存短編集).
  if (
    afterSeries(book.title, book.series.name) === null &&
    bookKey(book.title).startsWith(bookKey(t))
  )
    return true;
  return !printsVolume(book.title, book.series.name) || book.series.index === 1;
}

/** The words of a title that name a revised edition (改訂版, 新版, 第7版). */
function editionWords(title: string): string[] {
  return [...revisedEdition(title), ...(title.normalize('NFKC').match(/第\s*\d+\s*版/gu) ?? [])];
}

/**
 * Whether one title goes on where the other ends. With no record of the ISBN one must start with
 * the other: 『「好き」を言語化する技術 推しの素晴らしさを語りたいのに…』 is the retitled edition of the
 * book its last words name.
 */
function contains(a: string, b: string, recorded: boolean): boolean {
  return recorded ? a.includes(b) || b.includes(a) : a.startsWith(b) || b.startsWith(a);
}

/**
 * Whether the page is the book's volume: its ISBN is the book's own, or its title is the book's
 * with what tells the volumes apart (a number, 上/下, or a title of the volume's own) and one of
 * its authors is the book's. Google leaves the number out of many later volumes' titles, so a
 * title that is only the series' name proves nothing.
 */
export function judgeGoogle(page: GooglePage, book: GoogleBook): GoogleVerdict {
  const record = recordKeys(page.titles);
  const series = book.series.name;
  // A title that prints its volume is read as it stands: the series' own count may be another
  // (リビルドワールドIV is 7 of its series). Else the series number tells the volume.
  const keys = printsVolume(book.title, series)
    ? [...new Set([bookKey(book.title), bookKey(book.title, true)])]
    : matchKeys({ titles: [book.title], index: book.series.index, series });
  if (otherVolume(keys, record)) return { proven: false, why: 'its title is another volume' };
  // 「無職転生 5」 and 「無職転生【ノベル分冊版】 5」: the keys leave an edition's words out.
  if (page.titles.some((t) => otherSplit(`${book.title} ${series ?? ''}`, t)))
    return { proven: false, why: 'its title is an edition cut into other volumes' };
  // 「伊藤真の憲法入門（第7版）」 holds the first edition's ISBN and Google id of 1999.
  const editions = editionWords(book.title);
  if (editions.some((w) => !page.titles.some((t) => editionWords(t).includes(w))))
    return { proven: false, why: 'its title names no edition' };
  // The title's own number first: beside it the page's volume is often the label's or a wrong one.
  const printed = page.titles.some((t) => printsVolume(t, series));
  const own = book.isbn ? isbnDigits(book.isbn) : '';
  if (own.length === 13 && page.isbns.length > 0) {
    if (!page.isbns.includes(own)) return { proven: false, why: 'its ISBN is not the book’s' };
    if (book.isbnRecord === undefined)
      return { proven: false, why: 'openBD was not asked about the ISBN yet', wait: 'openbd' };
    if (
      book.isbnRecord &&
      judgeIsbn({ title: book.title, series }, book.isbnRecord).verdict === 'wrong'
    )
      return { proven: false, why: 'the ISBN they share is another volume’s' };
    // One title goes on where the other ends (「魔法科高校の劣等生」 for volume 7), else the shared
    // ISBN is another book's (生徒会の一存×僕は友達が少ない holding 生徒会の二心's).
    if (
      !sameAsRecord(keys, record) &&
      !keys.some((k) => [...record].some((r) => contains(k, r, !!book.isbnRecord)))
    )
      return { proven: false, why: 'its title is not the book’s' };
    // Google's title is bare: the volume must come from the ISBN's own record.
    if (!printed && !(page.volume !== null && isVolume(String(page.volume), book))) {
      if (page.volume !== null) return { proven: false, why: 'its title is another volume' };
      if (book.isbnRecord ? !recordIsVolume(book.isbnRecord.title, book) : !!series)
        return { proven: false, why: 'its title names no volume' };
    }
    return { proven: true, by: 'isbn' };
  }
  if (!page.authors.some((a) => book.authors.some((b) => sameAuthor(a, b))))
    return { proven: false, why: 'it names none of the book’s authors' };
  if (!printed && page.volume !== null) {
    const full = recordKeys(page.titles.map((t) => `${t} ${page.volume}`));
    return sameAsRecord(keys, full)
      ? { proven: true, by: 'title' }
      : { proven: false, why: 'its title is another volume' };
  }
  if (!sameAsRecord(keys, record)) return { proven: false, why: 'its title is not the book’s' };
  const bare = new Set([bookKey(series ?? ''), bookKey(series ?? '', true)]);
  const tells = printed || (!!series && [...record].every((k) => !bare.has(k)));
  return tells
    ? { proven: true, by: 'title' }
    : { proven: false, why: 'its title names no volume' };
}
