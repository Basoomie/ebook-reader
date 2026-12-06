/**
 * English books part D: what the lookups start from, per book, read from stage 2's stored file
 * evidence and Calibre (part B's inputs.py): the file's ISBNs (OPF, then its pages, then the
 * source file's name), its Amazon id, and the title and first author to search with; plus the
 * book's own facts the records are judged against (rules.ts EnBookFacts).
 *
 * Pure. Nothing here is used for a Japanese library.
 */
import type { FileFacts } from '../../stage2-rules';
import type { Stage2Book } from '../../stage2-snapshot';
import { decideFileEn } from '../../en/stage2-rules';
import { annaName } from '../../en/title-rules';
import { tidySpaces } from '../../en/text';
import { isbnValid, isbnsIn, to13 } from './parse';
import { printedNumberOf, type EnBookFacts } from './rules';

export interface EnInputs {
  /** ISBN-13s to ask with (at most 2), the file's own first. */
  isbns: string[];
  /** The file's Kindle ASIN, if any. */
  asin: string | null;
  /** The title and first author for a search (short forms, as part B searched). */
  title: string;
  author: string;
  /** The book is known to be a light novel (its publisher or words say so). */
  lightNovel: boolean;
  facts: EnBookFacts;
}

/** Light-novel publishers and words (the only books RanobeDB and J-Novel Club are asked about). */
const LN_PUBLISHER =
  /\b(?:j-?novel club|seven seas|yen (?:on|press)|cross infinite world|airship|one peace|tentai|j-?novel)\b/i;
const LN_WORDS = /\blight novels?\b/i;
/** J-Novel Club's own books (its catalog is asked only for them). */
export const JNOVEL_PUBLISHER = /\bj-?novel\b/i;

/** Part B's short(): at most n characters, cut at a word. */
export function shortText(t: string, n = 110): string {
  const s = tidySpaces(t);
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const at = cut.lastIndexOf(' ');
  return at > 0 ? cut.slice(0, at) : cut;
}

/** The ISBN-13s an identifier list names (an ISBN scheme or a 978/979 number). */
export function identifierIsbns(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    if (!/97[89][\d\- ]{10,14}|isbn/i.test(raw)) continue;
    if (/\bB0[0-9A-Z]{8}\b/.test(raw)) continue;
    const d = raw
      .replace(/^[a-z:\s]+/i, '')
      .replace(/[^0-9Xx]/g, '')
      .toUpperCase();
    if (!isbnValid(d)) continue;
    const i = to13(d);
    if (!out.includes(i)) out.push(i);
  }
  return out;
}

export interface EnBookInput {
  book: Stage2Book;
  file: FileFacts | null;
  /** The name of the file the import added the book from (Anna's names carry an ISBN). */
  sourceName: string | null;
  /** Calibre's series, if any. */
  series: { name: string; index: number | null } | null;
}

/** The lookups' inputs and the book's own facts. */
export function englishInputs(x: EnBookInput): EnInputs {
  const { book, file, sourceName } = x;
  const en = file?.en ?? null;
  const decided = file ? decideFileEn(file, sourceName) : null;
  const fileIsbns: EnBookFacts['fileIsbns'] = [];
  const add = (isbn: string, from: 'opf' | 'text' | 'name') => {
    if (!fileIsbns.some((f) => f.isbn === isbn)) fileIsbns.push({ isbn, from });
  };
  for (const i of identifierIsbns(file?.identifiers ?? [])) add(i, 'opf');
  for (const i of isbnsIn((en?.pages ?? []).join('\n'))) add(i, 'text');
  const an = annaName(sourceName);
  for (const i of an?.isbn13 ?? []) if (isbnValid(i)) add(to13(i), 'name');
  const fileTitle = decided?.title.title || file?.title || null;
  const fileAuthors = decided?.people.authors ?? [];
  const creators = en?.creators ?? [];
  const titles = [
    ...new Set(
      [fileTitle, book.title, file?.title, an?.title].filter(
        (t): t is string => !!t && t.trim() !== '',
      ),
    ),
  ];
  const people = [
    ...new Set([...fileAuthors, ...book.authors].filter((a) => a && a !== 'Unknown')),
  ];
  let printed: number | null = null;
  for (const t of titles) {
    printed = printedNumberOf(t);
    if (printed !== null) break;
  }
  const fileSeries: EnBookFacts['fileSeries'] = en?.series
    ? { name: en.series.name, number: en.series.index, from: 'opf' }
    : (() => {
        for (const t of titles) {
          const s = seriesFromTitle(t);
          if (s) return s;
        }
        return null;
      })();
  const publishers = file?.publishers ?? [];
  const asin = file?.asin && /^B0[0-9A-Z]{8}$/.test(file.asin) ? file.asin : null;
  const searchTitle = shortText(file?.title || fileTitle || book.title);
  const searchAuthor = shortText(
    (creators[0]?.name ?? '').replace(/\s*\[.*?\]/g, '') ||
      fileAuthors[0] ||
      (book.authors[0] !== 'Unknown' ? book.authors[0] : '') ||
      '',
    60,
  );
  const words = [fileTitle, book.title, file?.title, ...publishers, ...(book.tags ?? [])].join(' ');
  return {
    isbns: fileIsbns.map((f) => f.isbn).slice(0, 2),
    asin,
    title: searchTitle,
    author: searchAuthor,
    lightNovel: LN_PUBLISHER.test(publishers.join(' ')) || LN_WORDS.test(words),
    facts: {
      titles,
      people,
      printed,
      fileTitle,
      fileAuthors,
      fileRoles: creators.length > 0 && creators.every((c) => !!c.role),
      fileIsbns,
      fileAsin: asin,
      fileSeries,
      filePublishers: publishers,
      pages: en?.pages ?? [],
    },
  };
}

/** A series and number a title prints (part B's title_series), as the file's series. */
function seriesFromTitle(t: string): EnBookFacts['fileSeries'] {
  const m =
    /\(([^()]+?),?\s*(?:Book|#|Vol\.?|Volume|Part)\s*(\d+(?:\.\d+)?)[^()]*\)/i.exec(t) ??
    /^(.+?)(?:,|:)?\s*(?:Vol\.?|Volume|Book)\s*(\d+(?:\.\d+)?)\b/i.exec(t);
  if (m)
    return { name: m[1].replace(/^[\s:-]+|[\s:-]+$/g, ''), number: Number(m[2]), from: 'title' };
  const w = /^(.+?)\s+(?:Omnibus|Trilogy|Box(?:ed)? Set|Complete Series)\b/i.exec(t);
  if (w) return { name: w[1].replace(/^[\s:-]+|[\s:-]+$/g, ''), number: null, from: 'title' };
  return null;
}
