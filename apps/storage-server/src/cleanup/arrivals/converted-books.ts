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

function stamp(db: Database.Database): string | null {
  try {
    const a = db
      .prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM calibre_arrival_batch_items')
      .get() as { n: number; u: number | null };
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
    const m = db.prepare('SELECT MAX(id) AS n, MAX(undone_at) AS u FROM calibre_moves').get() as {
      n: number | null;
      u: number | null;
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
  for (const r of db
    .prepare(
      `SELECT i.calibre_uuid AS u FROM calibre_arrival_batch_items i
         JOIN calibre_arrival_files f ON f.id = i.file_id
       WHERE f.unit_id IS NOT NULL AND i.calibre_uuid IS NOT NULL AND i.state = 'added'`,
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
