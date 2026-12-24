/**
 * Whether a 読書メーター listing is the book's own publisher's edition (Bookmeter links; the user,
 * 2026-12-24, asked "May a book's Bookmeter link move to another publisher's edition of the same
 * text?": "Keep its own listing"). 青春の源流 of 角川文庫 had been offered 講談社's hardcover of the
 * same number, because the same-book check sets labels and publishers aside.
 *
 * Each listing's own page names its publisher (出版社). A move is allowed only on proof:
 *  - the page of the listing offered names the publisher the saved listing's page names, a
 *    publisher's imprints and former companies counting as one (`houseOf`: 角川書店, 富士見書房 and
 *    KADOKAWA), or both titles name one imprint (アース・スターノベル, sold by 泰文堂 and later by
 *    アース・スター エンターテイメント); or
 *  - the saved listing is not the book's publisher's (it is a comic's, an adaptation's or an
 *    audiobook's, or names another publisher), and the offered one names the publisher the file
 *    itself prints or the book's identified store title names;
 * and never when the file or that store title names other publishers only. A publisher nobody
 * names proves nothing: the book keeps its listing.
 */
import { imprintLabel } from './imprint';
import { houseOf, houseOfLabel, printedHouses } from './listing-edition';
import { nfkc } from './ref-text';

/** The publisher a listing's own page (bookmeter.com/books/<id>) names; '' when none. */
export function listingPagePublisher(body: Buffer | string): string {
  const h = typeof body === 'string' ? body : body.toString('utf8');
  const p = /current-book-detail__publisher">\s*出版社：([^<]*)</u.exec(h)?.[1].trim() ?? '';
  // 「情報なし」: the page of a book its author sells on Kindle (母なる宇宙とともに).
  return /^(?:情報なし|不明|なし|[-‐―ー]*)$/u.test(p) ? '' : p;
}

/** One company written several ways: 株式会社, spaces and marks aside. */
export function publisherKey(name: string): string {
  return nfkc(name)
    .replace(/株式会社|\((?:株|有)\)|有限会社|合同会社/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
}

/** The two names are one publisher's (both known). */
export function samePublisher(a: string, b: string): boolean {
  const ha = houseOf(a);
  const hb = houseOf(b);
  if (ha || hb) return ha === hb;
  const ka = publisherKey(a);
  return ka !== '' && ka === publisherKey(b);
}

/** The imprint a title ends with (`imprintLabel`; アース・スターノベル, MFコミックス too). */
function imprintOf(title: string): string {
  const l =
    imprintLabel(title) ??
    /[([]([^()[\]]*(?:ノベル|コミックス))[)\]]\s*$/u.exec(nfkc(title))?.[1].replace(/\s+/gu, '');
  // A bare word is no name: 「(文庫)」 is any publisher's.
  return !l ||
    /^(?:文庫|新書|ノベル[スズ]?|コミックス|ブックス|books|選書|叢書|ライブラリー)$/iu.test(l)
    ? ''
    : l;
}

/** Both titles name one imprint, also written two ways (スニーカー文庫, 角川スニーカー文庫). */
function sameImprint(a: string, b: string): boolean {
  const x = imprintOf(a);
  const y = imprintOf(b);
  return x !== '' && y !== '' && (x.endsWith(y) || y.endsWith(x));
}

export interface PublisherBook {
  /** The file's front pages and colophon. */
  text: string;
  /** The store titles identified as the book (Amazon's record, the BOOK☆WALKER page). */
  storeTitles: string[];
  /** Calibre's publisher: often wrong, heard only for a saved listing that is not the book's. */
  publisher: string | null;
}

export interface PublisherListing {
  title: string;
  /** What its own page names (`listingPagePublisher`). */
  publisher: string;
}

/** `pick` is proven the book's own publisher's edition (see the file's head). */
export function ownPublisher(
  book: PublisherBook,
  /** The saved listing; null when it is not this book's at all (a guard set it aside). */
  saved: PublisherListing | null,
  pick: PublisherListing,
): boolean {
  const own = new Set(printedHouses(book.text));
  for (const t of book.storeTitles) {
    const h = houseOfLabel(t);
    if (h) own.add(h);
  }
  const house = houseOf(pick.publisher) ?? houseOfLabel(pick.title);
  if (own.size && house && !own.has(house)) return false;
  if (saved) {
    if (samePublisher(saved.publisher, pick.publisher)) return true;
    if (sameImprint(saved.title, pick.title)) return true;
  }
  if (house && own.size === 1 && own.has(house)) return true;
  return !saved && !!book.publisher && samePublisher(book.publisher, pick.publisher);
}
