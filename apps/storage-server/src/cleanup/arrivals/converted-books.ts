/**
 * The Calibre books whose EPUB came from a conversion, and which of the file's own metadata is
 * calibre's placeholder rather than the book's.
 *
 * - Manga part C (`import`): picture folders, archives, mokuro volumes, Kindle files or saved web
 *   pages converted to EPUB on import. The sidecar converts a file named `in.cbz`, so the title
 *   is "in" and the creator calibre's default; the values come from the identification
 *   (identify-pictures.ts). Found live 2026-12-01 (stop 3): stage 2 proposed the title "in" for
 *   all 334 added books and stage 4's models, given "in" as the file's title, guessed another
 *   manga for 79 of them. Their language (`--language ja`) and cover (the first page,
 *   `--no-default-epub-cover`) are set at conversion and stay.
 * - "Books without an EPUB" (formats/pass.ts) whose source holds no metadata of its own
 *   (`placeholder`): a picture archive (`comic`), a text file or one HTML page. calibre's
 *   converter gives them the title "in" (the archive is converted as `in.cbz`) or the file's
 *   name, its default language (English) and a generated cover (the title on a plain page,
 *   1200×1600 `cover_image.jpg`). Found 2026-12-03 (stage 4's error books' spot check): the next
 *   new-arrivals run took each converted book in as added by hand and its stage 2 wrote the
 *   title "in" over 146 books, calibre's picture over 138 covers (91 replacing a real one) and
 *   "eng" on 31; stage 4 searched the stores for "in" (placeholders/pass.ts puts back what
 *   Calibre still holds: rehearsed, 138 titles, 123 covers and 23 languages). Their file's title, people, publisher,
 *   identifiers, ASIN, description, languages and cover are therefore never read.
 * - The formats pass's other conversions (a Kindle file, HTMLZ, a rebuilt EPUB, an EPUB inside
 *   an archive) carry the source's own metadata and cover: read as any EPUB (measured: their
 *   132 stage-2 changes were the publisher's values).
 *
 * Stages 2 and 4 read the stored file facts through `blankFileFacts` / `blankRefFile`.
 */
import type Database from 'better-sqlite3';
import type { FileFacts } from '../stage2-rules';
import { novelListingForComic } from '../stage4/bookmeter-rules';
import { COMIC, nums, pickByVolume } from '../stage4/pick';
import type { RefFile } from '../stage4/ref-epub';

/** How often the set is checked for new add batches, conversions or moves (a few numbers). */
export const CONVERTED_CHECK_MS = 5_000;

/** `import`: manga part C; `placeholder`: a formats-pass conversion without source metadata. */
export type ConvertedKind = 'import' | 'placeholder';

/**
 * Whether a formats-pass conversion's EPUB carries calibre's placeholder metadata: the source
 * had none (pictures, a text file, one HTML page). `method` and `sourceFormat` as the pass
 * stored them (calibre_format_books.result_json's method, source_format).
 */
export function formatPlaceholder(method: string | null, sourceFormat: string | null): boolean {
  if (method === 'comic' || method === 'txt' || method === 'html') return true;
  const sf = (sourceFormat ?? '').toUpperCase();
  return method === 'convert' && (sf === 'TXT' || sf === 'HTML' || sf === 'HTM');
}

interface Cached {
  key: string;
  at: number;
  kinds: Map<string, ConvertedKind>;
}

const cache = new WeakMap<Database.Database, Cached>();

/**
 * A few numbers that change whenever the set can. Each MAX is its own statement, on its own index
 * (cleanup.db 75): SQLite answers a lone MAX from the index's end, but a MAX beside a COUNT reads
 * every row. On the NAS (2026-12-09, live cleanup.db) the two-aggregate forms took 0.3 s and 1.0 s
 * on the main thread every 5 seconds.
 */
function stamp(db: Database.Database): string | null {
  try {
    const one = <T>(sql: string) => db.prepare(sql).pluck().get() as T;
    const a = {
      n: one<number>('SELECT COUNT(*) FROM calibre_arrival_batch_items'),
      u: one<number | null>('SELECT MAX(updated_at) FROM calibre_arrival_batch_items'),
    };
    // The formats pass's conversions (their proposals follow a moved book: rekey.ts). Written ones,
    // and those recorded skipped: a content-server timeout hides a finished add_format
    // (japanese-library 2590, 2026-12-04: Calibre holds the EPUB, its change says skipped). Never
    // written, the book has no EPUB of ours; a later EPUB of its own only loses its file facts.
    const f = db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM proposed_changes INDEXED BY proposed_changes_stage
         WHERE stage = 12 AND state IN ('applied', 'skipped')`,
      )
      .get() as { n: number; u: number | null };
    const m = {
      n: one<number | null>('SELECT MAX(id) FROM calibre_moves'),
      u: one<number | null>('SELECT MAX(undone_at) FROM calibre_moves'),
    };
    return `${a.n}|${a.u ?? 0}|${f.n}|${f.u ?? 0}|${m.n ?? 0}|${m.u ?? 0}`;
  } catch {
    // A database without these tables (tests of other stages): nothing converted.
    return null;
  }
}

/** Every converted book's uuid with its kind (any library: uuids are unique). */
export function convertedKinds(
  db: Database.Database,
  now = Date.now(),
): Map<string, ConvertedKind> {
  const c = cache.get(db);
  if (c && now - c.at < CONVERTED_CHECK_MS) return c.kinds;
  const key = stamp(db);
  if (key === null) {
    const empty = { key: '', at: now, kinds: new Map<string, ConvertedKind>() };
    cache.set(db, empty);
    return empty.kinds;
  }
  if (c && c.key === key) {
    c.at = now;
    return c.kinds;
  }
  const kinds = new Map<string, ConvertedKind>();
  for (const r of db
    .prepare(
      `SELECT p.calibre_uuid AS u, b.source_format AS sf,
         json_extract(b.result_json, '$.method') AS m
       FROM proposed_changes AS p INDEXED BY proposed_changes_stage
         JOIN calibre_format_books b ON b.change_id = p.id
       WHERE p.stage = 12 AND p.state IN ('applied', 'skipped') AND p.field = 'epub'`,
    )
    .all() as { u: string; sf: string | null; m: string | null }[])
    if (formatPlaceholder(r.m, r.sf)) kinds.set(r.u, 'placeholder');
  // From the converted files (their own small index) to their add items: the other way round read
  // every add item and then each one's whole file row (3.5 s on the NAS, 2026-12-09), again
  // whenever a running add batch moved the stamp.
  for (const r of db
    .prepare(
      `SELECT i.calibre_uuid AS u FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
         CROSS JOIN calibre_arrival_batch_items i INDEXED BY calibre_arrival_batch_items_file
           ON i.file_id = f.id
       WHERE f.unit_id IS NOT NULL AND i.calibre_uuid IS NOT NULL AND i.state = 'added'
       ORDER BY i.id`,
    )
    .all() as { u: string }[])
    kinds.set(r.u, 'import');
  cache.set(db, { key, at: now, kinds });
  return kinds;
}

/** The uuids of the Calibre books an add batch added from a converted unit (manga part C). */
export function convertedUuids(db: Database.Database, now = Date.now()): Set<string> {
  const out = new Set<string>();
  for (const [u, k] of convertedKinds(db, now)) if (k === 'import') out.add(u);
  return out;
}

export function convertedKindOf(db: Database.Database, uuid: string): ConvertedKind | null {
  return convertedKinds(db).get(uuid) ?? null;
}

export function isConvertedBook(db: Database.Database, uuid: string): boolean {
  return convertedKinds(db).has(uuid);
}

/** The titles calibre's converter writes: the name of the file it was given (in.cbz, book.txt). */
const CONVERTER_TITLES = new Set(['in', 'book']);

/**
 * Whether stage 4's stored lookups of a converted book were made under the converter's
 * placeholder title ("in" found 「In These Words 4」 for all 226 of them, 2026-12-01), not under
 * the book's own: the records in them, and the models' answers about those, are another book's.
 */
export function placeholderLookups(ev: { query?: { title?: string | null } } | null): boolean {
  return CONVERTER_TITLES.has((ev?.query?.title ?? '').trim().toLowerCase());
}

/** Stage 4's best guesses, one model's or the rules': the fields and sources an import never takes. */
const GUESSED_FIELDS = new Set(['title', 'authors', 'series']);
const GUESS_SOURCES = new Set(['ai:secondary_guess', 'ai:rules_guess']);

/**
 * Whether a stage-4 proposal is an unconfirmed guess at an imported picture book's title, people
 * or series. Its own were identified by its pages against a store's record before it was added
 * (identify-pictures.ts), so a guess is never offered in their place: decided again, they were
 * 「To LOVEる -とらぶる- 3」 without its artist and ダークネス 15 as カラー版 19 (2026-12-24). The runs
 * withdrew them once per book (run.ts withdrawPlaceholderProposals); what both models or a
 * record's own rules say is proposed as for any book.
 */
export function importGuess(x: { field: string; class: string; source: string }): boolean {
  return x.class === 'review' && GUESSED_FIELDS.has(x.field) && GUESS_SOURCES.has(x.source);
}

/**
 * The Amazon result an imported picture book takes. Pages show a comic, so where the pick is the
 * novel's volume and the results list the comic's of the same number, the comic's is the book
 * (「とらドラ5！ とらドラ！ (電撃文庫)」 before 「とらドラ！(5) (電撃コミックス)」: the manga とらドラ！ 5 and 6
 * were given the novel's Amazon page, listing and ISBN, 2026-12-24).
 */
export function importPick(
  title: string,
  cands: [string, string][],
  textBook: boolean,
): [string, string] | null {
  const pick = pickByVolume(title, cands, textBook);
  if (!pick || !novelListingForComic(pick[1], [title])) return pick;
  const comic = pickByVolume(
    title,
    cands.filter((c) => COMIC.test(c[1])),
    textBook,
  );
  const numbers = (t: string) => [...nums(t)].sort().join(',');
  return comic && numbers(comic[1]) === numbers(title) ? comic : pick;
}

/** What a light novel's Amazon record still leaves an imported picture book: its form. */
const OF_THE_FILE = new Set(['format', 'kind']);

/** Whether a stage-4 proposal of an import rests on a light novel's Amazon record. */
export function novelRecordOnImport(
  field: string,
  breadcrumbs: readonly string[] | null | undefined,
): boolean {
  return !OF_THE_FILE.has(field) && (breadcrumbs ?? []).join(' ').includes('ライトノベル');
}

/** A title without its form: 「夏目友人帳 2巻」, 「夏目友人帳: 2」 and 「夏目友人帳（2）」 are one. */
const formless = (t: string): string =>
  t
    .normalize('NFKC')
    .replace(/第?(\d+)巻/gu, '$1')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();

interface NameProposal {
  field: string;
  old: unknown;
  new: unknown;
}

/**
 * The names an imported picture book already has right, which stage 4 leaves as they are. Its
 * title, people and series were identified by its pages before it was added; asked under its own
 * title, the models and Amazon only offered another way to write them (the 226 books looked up
 * again, live Preview 2026-12-24):
 * - a title that says the same in another form (「ゆるゆり 1」 as 「ゆるゆり: 1」);
 * - people that drop one the book has (とらドラ！ 7 without 竹宮ゆゆこ, ハルヒ without ツガノガク), and
 *   the sort name that goes with them;
 * - an illustrator who is already the book's author (a comic's artist);
 * - a series name that takes the book away from the others of its series (17 of 桜蘭高校ホスト部's 18
 *   to 「桜蘭高校ホスト部(クラブ)」, 13 left behind). `mates`: how many other books hold its series.
 * A name added, a number and a book alone in its series are proposed as for any book.
 */
export function importNamesKept<T extends NameProposal>(
  proposals: readonly T[],
  book: { authors: readonly string[] },
  mates: number,
): T[] {
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => formless(`${x}`)) : []);
  const own = new Set(names(book.authors));
  const drops = proposals.some(
    (x) => x.field === 'authors' && names(x.old).some((a) => !names(x.new).includes(a)),
  );
  return proposals.filter((x) => {
    if (x.field === 'title') return formless(`${x.old ?? ''}`) !== formless(`${x.new ?? ''}`);
    if (x.field === 'authors' || x.field === 'author_sort') return !drops;
    if (x.field === 'illustrator') {
      const added = names(x.new).filter((n) => !names(x.old).includes(n));
      return !added.some((n) => own.has(n));
    }
    if (x.field === 'series') {
      const name = (v: unknown) => (v as { name?: string | null } | null)?.name ?? null;
      return !(mates > 0 && name(x.old) && name(x.new) !== name(x.old));
    }
    return true;
  });
}

/**
 * The shops of a 読書メーター listing's store list that an imported picture book doesn't take: no
 * record says which edition their link opens. Of the 199 ebookjapan pages read for the 226 books
 * (2026-12-24) 14 were another: the colour edition (約束のネバーランド, かぐや様), the novel's bundle
 * (狼と香辛料 1), volume 3 for volume 1, an unrelated comic (とらドラ！ 8); honto and Rakuten refuse to be
 * read and U-NEXT's page names no book. The ISBN (openBD) and BOOK☆WALKER (its page) are proven.
 */
const UNPROVEN_STORES = new Set(['ebookjapan', 'honto', 'rakuten', 'unext']);

/** Whether a store's link from a 読書メーター listing is left off this book. */
export function storeHeldOnImport(kind: ConvertedKind | null | undefined, store: string): boolean {
  return kind === 'import' && UNPROVEN_STORES.has(store);
}

const SPECIAL_EDITION = /特装版|限定版|特別版|小冊子付|同梱/gu;

/**
 * Whether a listing is a special edition's that an imported picture book's title doesn't name:
 * its ISBN is another product's (「ゆるゆり 10」 was given the 特装版's 9784758072526; the volume's
 * own is 9784758072519). A listing that names an id the book holds is its own.
 */
export function specialEditionListing(
  listing: string,
  stores: object,
  book: { title: string; identifiers: Record<string, string | undefined> },
): boolean {
  if (Object.entries(stores).some(([k, v]) => v && book.identifiers[k] === v)) return false;
  return (listing.normalize('NFKC').match(SPECIAL_EDITION) ?? []).some(
    (w) => !book.title.normalize('NFKC').includes(w),
  );
}

/** Stage 2's file facts of a converted book: its placeholder metadata left out. */
export function blankFileFacts(f: FileFacts, kind: ConvertedKind = 'import'): FileFacts {
  const out: FileFacts = {
    ...f,
    title: null,
    creators: [],
    publishers: [],
    identifiers: [],
    asin: null,
  };
  if (kind === 'placeholder') {
    out.languages = [];
    out.cover = null;
  }
  return out;
}

/** Stage 4's file facts of a converted book: its placeholder metadata left out. */
export function blankRefFile(f: RefFile, kind: ConvertedKind = 'import'): RefFile {
  return {
    ...f,
    opf_title: null,
    creators: [],
    publisher: [],
    identifiers: [],
    asin: null,
    description: '',
    ...(kind === 'placeholder' ? { language: [] } : {}),
  };
}
