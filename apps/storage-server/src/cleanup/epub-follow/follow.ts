/**
 * Converted EPUBs follow Calibre (cleanup.db 64; plan approved 2026-12-04, Q1 (b), Q2 (a)).
 *
 * A converted book's EPUB carries calibre's converter placeholders (title "in" or "book", author
 * "Unknown", language English, a generated cover) until Calibre's own values are written into it,
 * and the reader shows the EPUB's own title while reading (the tab title Yomitan copies into Anki)
 * and stores a device's copy under it. Manga part C embeds its imports once, when added
 * (arrivals/embed.ts). This pass, per Calibre library, with its own Off / Preview / On:
 *
 * - looks once at every converted book of the library (the formats pass's conversions without
 *   source metadata, `placeholder`, and part C's imports once their first embed is done) and
 *   compares the EPUB's own title, authors, series, language and cover with Calibre's (the
 *   reader's snapshot and index; the EPUB's OPF, a few KB, read from the read-only mount);
 * - follows Calibre after that: when the reader's index sees one of those values change, the book
 *   is due again once `epubFollow.quietMinutes` have passed without another change (several
 *   cleanup writes of one book make one embed);
 * - On: hands the due books to the apply sidecar through the embed job it already runs for part C
 *   (`calibredb embed_metadata --only-formats EPUB <id>`, after checking the book's uuid and that
 *   it has an EPUB, never beside a batch; part C's own first embeds go first). The row ids are
 *   handed out above FOLLOW_BASE, so the sidecar's answer comes back to this pass;
 * - keeps the formats pass's Undo: the EPUB is still the one the cleanup stored, with Calibre's
 *   values in its OPF, so after each embed its new size and time go into calibre_format_store,
 *   only when the file was the stored one before and every entry but the OPF and the covers is
 *   byte for byte as before (the zip directory's CRC and size, read before and after).
 *
 * Nothing else is written; a book Calibre no longer holds, a file that can't be read and a book
 * whose placeholders the placeholders pass still has open are never handed out.
 *
 * Zero regressions (rules.ts `holdReason`, checked at every look and again when handed out): a
 * book is `held`, never embedded, while Calibre's authors leave out someone its EPUB credits,
 * while the cleanup has an open change (any stage or class) of a field whose value the embed
 * would write, and, for a placeholder conversion, while Calibre's title or authors are still the
 * ones the placeholders pass put back (the file name calibre took when the book was added) until
 * stage 4 has written them after looking the book up again or they are yours. It is due again,
 * and embedded on its own, once they are settled.
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { getLibrary } from '../../calibre/libraries';
import { snapshotFile } from '../../calibre/indexer';
import { openSourceFile, resolveInside, statFile, statFileSync } from '../../calibre/source-fs';
import { ZipFile } from '../../migration/zip-read';
import { getSettings } from '../settings';
import { convertedKinds } from '../arrivals/converted-books';
import type { EmbedJob, EmbedResult } from '../arrivals/embed';
import { EMBED_PER_JOB, EMBED_TRIES } from '../arrivals/embed';
import {
  calibreChanged,
  fileDiffers,
  holdReason,
  parseOpf,
  sameValue,
  type CalibreValues,
  type FollowField,
} from './rules';
import { found, listDb } from '../list-search';

/** The ids handed to the sidecar above this are the follow's rows (part C's are unit ids). */
export const FOLLOW_BASE = 2_000_000_000;
/** Books compared in one turn (a few small reads each). */
const STEP_BOOKS = 100;
/** EPUBs looked at for the first time in one turn (each reads its zip directory and OPF). */
const FIRST_LOOKS = 10;
/** The whole list is compared again at most this often (sooner when the snapshot changed). */
const REFRESH_MS = 10 * 60_000;
/** An OPF larger than this is not read (calibre's are a few KB). */
const MAX_OPF_BYTES = 4 * 1024 * 1024;
/** Entries an embed may change: the OPF and the cover pictures (calibre 9.18's own names). */
const COVER_ENTRY = /(^|\/)(cover_image|cover)\.(jpe?g|png|gif)$/i;

export type FollowMode = 'off' | 'analyse' | 'on';
export type FollowKind = 'placeholder' | 'import';
export type FollowState =
  | 'same'
  | 'due'
  | 'claimed'
  | 'embedded'
  | 'gone'
  | 'failed'
  | 'unreadable'
  /** Calibre's authors drop someone the EPUB credits: never embedded while that lasts. */
  | 'held';

export interface FollowDeps {
  db: Database.Database;
  main: Database.Database;
  cacheDir: string;
  calibreDir: string | null;
  log?: (msg: string) => void;
}

interface FollowRow {
  id: number;
  library_id: string;
  calibre_uuid: string;
  calibre_id: number;
  kind: FollowKind;
  state: FollowState;
  reason: 'first' | 'changed' | null;
  calibre_fp: string | null;
  due_fp: string | null;
  fields_json: string;
  file_title: string | null;
  changed_at: number;
  tries: number;
  detail: string | null;
  claimed_until: number | null;
  undoable: number;
  zip_sig: string | null;
  store_due: number;
  embeds: number;
  embedded_at: number | null;
}

interface Progress {
  snapKey?: string;
  /** The followed books (count and uuids' digest): a book joining or leaving is looked at at once. */
  booksKey?: string;
  refreshedAt?: number;
  /** The last refresh left first looks for the next turn (FIRST_LOOKS a turn). */
  firstLeft?: boolean;
}

/** A converted book of this library: where Calibre holds it now. */
interface FollowBook {
  uuid: string;
  calibreId: number;
  kind: FollowKind;
}

interface SnapBook {
  id: number;
  uuid: string;
  title: string;
  path: string;
  lastModified: string | null;
  epub: string | null;
  values: CalibreValues;
}

const fpOf = (v: CalibreValues) => JSON.stringify(v);
const valuesOf = (fp: string | null) => (fp ? (JSON.parse(fp) as CalibreValues) : null);

/**
 * The zip directory's signature without the entries an embed may change (the OPF and the
 * covers): name, CRC-32 and size of every other entry, in name order.
 */
export function zipSignature(
  entries: readonly { name: string; crc32: number; size: number }[],
  opfPath: string | null,
): string {
  const kept = entries
    .filter((e) => e.name !== opfPath && !COVER_ENTRY.test(e.name) && !e.name.endsWith('/'))
    .map((e) => `${e.name}\u0000${e.crc32}\u0000${e.size}`)
    .sort();
  return createHash('sha256').update(kept.join('\n')).digest('hex');
}

/** The EPUB's OPF values and its zip signature (null when it can't be read as an EPUB). */
export async function readEpub(
  file: string,
): Promise<{ values: ReturnType<typeof parseOpf>; zipSig: string } | null> {
  let zip: ZipFile;
  try {
    zip = await ZipFile.open(file, openSourceFile);
  } catch {
    return null;
  }
  try {
    const container = zip.get('META-INF/container.xml');
    if (!container) return null;
    const opfPath = /full-path\s*=\s*["']([^"']+)["']/.exec(await zip.readText(container))?.[1];
    const opfEntry = opfPath ? zip.get(opfPath) : undefined;
    if (!opfPath || !opfEntry || opfEntry.size > MAX_OPF_BYTES) return null;
    const values = parseOpf(await zip.readText(opfEntry));
    return { values, zipSig: zipSignature(zip.entries, opfPath) };
  } catch {
    return null;
  } finally {
    await zip.close().catch(() => {});
  }
}

/** A cover signature's time ("size:mtimeMs" from the reader's index), or null. */
function coverTime(sig: string | null): number | null {
  const m = sig ? /^\d+:(\d+)$/.exec(sig) : null;
  return m ? Number(m[1]) : null;
}

function followMode(db: Database.Database, libraryId: string): FollowMode {
  const r = db
    .prepare('SELECT mode FROM calibre_epub_follow_state WHERE library_id = ?')
    .get(libraryId) as { mode: FollowMode } | undefined;
  return r?.mode ?? 'analyse';
}

/** Books of the library whose placeholders the placeholders pass still has open. */
function placeholdersOpen(db: Database.Database, libraryId: string): Set<string> {
  return new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes INDEXED BY proposed_changes_stage
           WHERE stage = 2 AND state IN ('proposed', 'queued') AND library_id = ?
             AND analysis_id = 'placeholders'`,
        )
        .all(libraryId) as { u: string }[]
    ).map((r) => r.u),
  );
}

/**
 * Why a book's EPUB must not take Calibre's values now (rules.ts `holdReason`), from the
 * cleanup's own records of the book: the fields that are yours, its open changes, and the title
 * and authors stage 4 wrote after looking it up again (a placeholder conversion's, see
 * stage4/relook.ts).
 */
export function holdDetail(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  kind: FollowKind,
  calibre: CalibreValues,
  fileAuthors: readonly string[],
): string | null {
  const yours = new Set(
    (
      db
        .prepare('SELECT field FROM user_fields WHERE library_id = ? AND calibre_uuid = ?')
        .all(libraryId, uuid) as { field: string }[]
    ).map((r) => r.field),
  );
  const open = (
    db
      .prepare(
        `SELECT DISTINCT field FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND state IN ('proposed', 'queued')
           AND field IN ('title', 'authors', 'series', 'series_index', 'languages')`,
      )
      .all(libraryId, uuid) as { field: string }[]
  ).map((r) => r.field);
  const confirmed = new Set<string>();
  if (kind === 'placeholder') {
    // Stage 4's writes count from its look again at the book (the placeholders pass's relook),
    // else from the conversion's write: before that it looked the book up under "in".
    const relook = db
      .prepare(
        'SELECT created_at AS at FROM stage4_relook WHERE library_id = ? AND calibre_uuid = ?',
      )
      .get(libraryId, uuid) as { at: number } | undefined;
    const converted = relook
      ? undefined
      : (db
          .prepare(
            `SELECT MAX(written_at) AS at FROM calibre_format_writes
             WHERE calibre_uuid = ? AND kind = 'convert'`,
          )
          .get(uuid) as { at: number | null } | undefined);
    const written = db
      .prepare(
        `SELECT field, new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND state = 'applied'
           AND field IN ('title', 'authors') AND updated_at >= ?`,
      )
      .all(libraryId, uuid, relook?.at ?? converted?.at ?? 0) as {
      field: 'title' | 'authors';
      new_json: string | null;
    }[];
    for (const w of written)
      if (w.new_json !== null && sameValue(w.field, JSON.parse(w.new_json), calibre))
        confirmed.add(w.field);
  }
  return holdReason({ kind, calibre, fileAuthors, yours, open, confirmed });
}

/**
 * The next books to embed, across the libraries whose follow is On (one library per job, as the
 * sidecar's job is): due books whose last change in Calibre is `quietMinutes` old, and books
 * handed out before whose lease ran out.
 */
export function followClaim(
  db: Database.Database,
  calibreLibraryOf: (readerLibraryId: string) => string | null,
  defaultLibrary: string | null,
  now = Date.now(),
): EmbedJob | null {
  const s = getSettings(db).epubFollow;
  const libs = (
    db
      .prepare(
        `SELECT library_id AS l FROM calibre_epub_follow_state WHERE mode = 'on' ORDER BY library_id`,
      )
      .all() as { l: string }[]
  ).map((r) => r.l);
  for (const lib of libs) {
    const held = placeholdersOpen(db, lib);
    // A hold found since the last look (a cleanup change opened meanwhile) is recorded here.
    const hold = db.prepare(
      `UPDATE calibre_epub_follow SET state = 'held', detail = ?, claimed_until = NULL, updated_at = ?
       WHERE id = ?`,
    );
    const rows: { id: number; calibre_uuid: string; calibre_id: number }[] = [];
    for (const r of db
      .prepare(
        `SELECT id, calibre_uuid, calibre_id, kind, due_fp, file_authors_json FROM calibre_epub_follow
         WHERE library_id = ? AND (state = 'due' OR (state = 'claimed' AND claimed_until < ?))
           AND changed_at <= ?
         ORDER BY changed_at, id`,
      )
      .all(lib, now, now - s.quietMinutes * 60_000) as {
      id: number;
      calibre_uuid: string;
      calibre_id: number;
      kind: FollowKind;
      due_fp: string | null;
      file_authors_json: string | null;
    }[]) {
      if (rows.length >= EMBED_PER_JOB) break;
      if (held.has(r.calibre_uuid)) continue;
      const cal = valuesOf(r.due_fp);
      const detail = cal
        ? holdDetail(
            db,
            lib,
            r.calibre_uuid,
            r.kind,
            cal,
            JSON.parse(r.file_authors_json ?? '[]') as string[],
          )
        : null;
      if (detail) {
        hold.run(detail, now, r.id);
        continue;
      }
      rows.push({ id: r.id, calibre_uuid: r.calibre_uuid, calibre_id: r.calibre_id });
    }
    if (!rows.length) continue;
    const claim = db.prepare(
      `UPDATE calibre_epub_follow SET state = 'claimed', claimed_until = ?, updated_at = ? WHERE id = ?`,
    );
    db.transaction(() => {
      for (const r of rows) claim.run(now + s.leaseMinutes * 60_000, now, r.id);
    })();
    return {
      calibreLibrary: calibreLibraryOf(lib) ?? defaultLibrary,
      books: rows.map((r) => ({
        unitId: FOLLOW_BASE + r.id,
        calibreId: r.calibre_id,
        uuid: r.calibre_uuid,
      })),
    };
  }
  return null;
}

/** The sidecar's answers for the follow's books (ids above FOLLOW_BASE). */
export function followDone(db: Database.Database, results: EmbedResult[], now = Date.now()): void {
  const get = db.prepare('SELECT state, due_fp, tries FROM calibre_epub_follow WHERE id = ?');
  const embedded = db.prepare(
    `UPDATE calibre_epub_follow SET state = 'embedded', calibre_fp = due_fp,
       file_authors_json = json_extract(due_fp, '$.authors'), due_fp = NULL,
       fields_json = '[]', tries = 0, detail = NULL, claimed_until = NULL, embedded_at = ?,
       embeds = embeds + 1, store_due = 1, updated_at = ? WHERE id = ?`,
  );
  const gone = db.prepare(
    `UPDATE calibre_epub_follow SET state = 'gone', claimed_until = NULL, detail = ?, updated_at = ?
     WHERE id = ?`,
  );
  const failed = db.prepare(
    `UPDATE calibre_epub_follow SET state = ?, tries = ?, detail = ?, claimed_until = NULL,
       updated_at = ? WHERE id = ?`,
  );
  db.transaction(() => {
    for (const r of results) {
      const id = r.unitId - FOLLOW_BASE;
      const row = get.get(id) as
        | { state: FollowState; due_fp: string | null; tries: number }
        | undefined;
      if (!row || row.state !== 'claimed') continue;
      if (r.outcome === 'embedded') embedded.run(now, now, id);
      else if (r.outcome === 'gone') gone.run(r.detail, now, id);
      else {
        const tries = row.tries + 1;
        failed.run(tries >= EMBED_TRIES ? 'failed' : 'due', tries, r.detail, now, id);
      }
    }
  })();
}

export class EpubFollow {
  constructor(
    private readonly deps: FollowDeps,
    readonly libraryId: string,
  ) {}

  private get db() {
    return this.deps.db;
  }

  state(): { mode: FollowMode; progress: Progress } {
    const r = this.db
      .prepare('SELECT mode, progress_json FROM calibre_epub_follow_state WHERE library_id = ?')
      .get(this.libraryId) as { mode: FollowMode; progress_json: string } | undefined;
    return {
      mode: r?.mode ?? 'analyse',
      progress: r ? (JSON.parse(r.progress_json) as Progress) : {},
    };
  }

  private saveProgress(p: Progress, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO calibre_epub_follow_state (library_id, progress_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET progress_json = excluded.progress_json,
           updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, JSON.stringify(p), now);
  }

  setMode(mode: FollowMode, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO calibre_epub_follow_state (library_id, mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, mode, now);
    // Looked at again at once (the books may have changed while it was Off).
    this.saveProgress({}, now);
    this.deps.log?.(
      `Converted EPUBs follow Calibre: set ${mode === 'analyse' ? 'Preview' : mode} (${this.libraryId})`,
    );
  }

  /**
   * This library's converted books: the formats pass's conversions without source metadata
   * (their stage-12 changes are re-keyed when the manga move takes a book to another library)
   * and part C's imports once their first embed is done (arrivals/embed.ts does that one).
   */
  books(): FollowBook[] {
    const kinds = convertedKinds(this.db);
    const out = new Map<string, FollowBook>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid AS u, calibre_id AS id FROM proposed_changes INDEXED BY proposed_changes_stage
         WHERE stage = 12 AND state = 'applied' AND field = 'epub' AND library_id = ?
         ORDER BY calibre_uuid`,
      )
      .all(this.libraryId) as { u: string; id: number }[])
      if (kinds.get(r.u) === 'placeholder')
        out.set(r.u, { uuid: r.u, calibreId: r.id, kind: 'placeholder' });
    for (const r of this.db
      .prepare(
        `SELECT i.calibre_uuid AS u, i.calibre_id AS id
         FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
           JOIN calibre_arrival_units u ON u.id = f.unit_id
           JOIN calibre_arrival_batch_items i ON i.file_id = f.id
           JOIN calibre_arrival_batches b ON b.id = i.batch_id
         WHERE f.unit_id IS NOT NULL AND i.state = 'added' AND b.kind = 'add' AND b.library_id = ?
           AND i.calibre_id IS NOT NULL AND i.calibre_uuid IS NOT NULL
           AND json_extract(u.identify_json, '$.embedded') = 1`,
      )
      .all(this.libraryId) as { u: string; id: number }[])
      if (!out.has(r.u)) out.set(r.u, { uuid: r.u, calibreId: r.id, kind: 'import' });
    return [...out.values()];
  }

  private libraryDir(): string | null {
    const lib = getLibrary(this.deps.main, this.libraryId);
    return lib && this.deps.calibreDir ? path.join(this.deps.calibreDir, lib.folder) : null;
  }

  /** Calibre's values of these books from the reader's snapshot (by id; a moved id is gone). */
  private snapBooks(file: string, ids: number[]): Map<number, SnapBook> {
    const out = new Map<number, SnapBook>();
    if (!ids.length) return out;
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const marks = ids.map(() => '?').join(',');
      const books = db
        .prepare(
          `SELECT b.id, b.uuid, b.title, b.path, b.last_modified AS lm, b.series_index AS si,
             (SELECT s.name FROM books_series_link l JOIN series s ON s.id = l.series WHERE l.book = b.id) AS series,
             (SELECT d.name FROM data d WHERE d.book = b.id AND d.format = 'EPUB') AS epub
           FROM books b WHERE b.id IN (${marks})`,
        )
        .all(...ids) as {
        id: number;
        uuid: string;
        title: string;
        path: string;
        lm: string | null;
        si: number | null;
        series: string | null;
        epub: string | null;
      }[];
      const authors = db.prepare(
        `SELECT a.name FROM books_authors_link l JOIN authors a ON a.id = l.author WHERE l.book = ? ORDER BY l.id`,
      );
      const langs = db.prepare(
        `SELECT g.lang_code AS c FROM books_languages_link l JOIN languages g ON g.id = l.lang_code
         WHERE l.book = ? ORDER BY l.item_order`,
      );
      for (const b of books)
        out.set(b.id, {
          id: b.id,
          uuid: b.uuid,
          title: b.title,
          path: b.path,
          lastModified: b.lm,
          epub: b.epub ? `${b.path}/${b.epub}.epub` : null,
          values: {
            title: b.title,
            authors: (authors.all(b.id) as { name: string }[]).map((a) => a.name),
            series: b.series,
            seriesIndex: b.series ? b.si : null,
            languages: (langs.all(b.id) as { c: string }[]).map((l) => l.c),
            cover: null,
          },
        });
    } finally {
      db.close();
    }
    return out;
  }

  /** The reader's index's cover signature per uuid ('nocover' without one). */
  private coverSigs(uuids: string[]): Map<string, string | null> {
    const out = new Map<string, string | null>();
    if (!uuids.length) return out;
    const marks = uuids.map(() => '?').join(',');
    for (const r of this.deps.main
      .prepare(
        `SELECT calibre_uuid AS u, has_cover AS h, cover_sig AS s FROM book_sources
         WHERE library_id = ? AND kind = 'calibre' AND calibre_uuid IN (${marks})`,
      )
      .all(this.libraryId, ...uuids) as { u: string; h: number | null; s: string | null }[])
      out.set(r.u, r.h === 1 ? (r.s && r.s !== 'none' ? r.s : null) : 'nocover');
    return out;
  }

  /** Whether a placeholder book's EPUB is still the one the formats pass stored (its Undo). */
  private storedHere(uuid: string): { changeId: number; size: number; mtime: number } | null {
    const r = this.db
      .prepare(
        `SELECT w.change_id AS c, s.stored_size AS size, s.stored_mtime AS mtime
         FROM calibre_format_writes w JOIN calibre_format_store s ON s.change_id = w.change_id
         WHERE w.kind = 'convert' AND w.state = 'written' AND w.library_id = ? AND w.calibre_uuid = ?
           AND s.state IN ('same', 'repacked')
         ORDER BY w.written_at DESC LIMIT 1`,
      )
      .get(this.libraryId, uuid) as { c: number; size: number; mtime: number } | undefined;
    return r ? { changeId: r.c, size: r.size, mtime: r.mtime } : null;
  }

  /**
   * One turn: compare every book with Calibre again when the snapshot changed (or REFRESH_MS
   * passed), a slice at a time, then record the formats Undo's file after each embed. Returns
   * whether there is more to do now.
   */
  async step(now = Date.now()): Promise<boolean> {
    // One turn at a time (the round's loop and the card may both wake it).
    if (this.stepping) return this.stepping;
    this.stepping = this.turn(now).finally(() => {
      this.stepping = null;
    });
    return this.stepping;
  }

  private stepping: Promise<boolean> | null = null;
  /** Compare every book again at the next turn (lookAgain). */
  private forceRefresh = false;

  /** Compares every book with Calibre now, whatever the snapshot (the card, tests). */
  async lookAgain(): Promise<void> {
    this.forceRefresh = true;
    for (let i = 0; i < 100; i++) {
      const more = await this.step();
      if (!more && !this.forceRefresh) break;
    }
  }

  private async turn(now: number): Promise<boolean> {
    const { mode, progress } = this.state();
    if (mode === 'off') return false;
    if (await this.recordStored(now)) return true;
    const snap = snapshotFile(this.deps.cacheDir, this.libraryId);
    const st = await statFile(snap).catch(() => null);
    if (!st) return false;
    const snapKey = `${st.size}:${st.mtimeMs}`;
    const books = this.books();
    const booksKey = `${books.length}:${createHash('sha1')
      .update(books.map((b) => `${b.uuid}/${b.calibreId}`).join('|'))
      .digest('hex')}`;
    if (
      !this.forceRefresh &&
      !progress.firstLeft &&
      progress.snapKey === snapKey &&
      progress.booksKey === booksKey &&
      now - (progress.refreshedAt ?? 0) < REFRESH_MS
    )
      return false;
    this.forceRefresh = false;
    const firstLeft = await this.refresh(snap, books, now);
    this.saveProgress({ snapKey, booksKey, refreshedAt: now, firstLeft }, now);
    return firstLeft;
  }

  /**
   * Compares the books with Calibre: first looks (at most FIRST_LOOKS a turn) and changes.
   * Returns whether first looks were left for the next turn (a book whose placeholders are still
   * open waits for them, not counted).
   */
  private async refresh(snapFile: string, books: FollowBook[], now: number): Promise<boolean> {
    const dir = this.libraryDir();
    const held = placeholdersOpen(this.db, this.libraryId);
    const rowOf = this.db.prepare(
      'SELECT * FROM calibre_epub_follow WHERE library_id = ? AND calibre_uuid = ?',
    );
    let firstLooks = 0;
    let firstLeft = false;
    for (let i = 0; i < books.length; i += STEP_BOOKS) {
      const slice = books.slice(i, i + STEP_BOOKS);
      const snap = this.snapBooks(
        snapFile,
        slice.map((b) => b.calibreId),
      );
      const covers = this.coverSigs(slice.map((b) => b.uuid));
      for (const b of slice) {
        const row = rowOf.get(this.libraryId, b.uuid) as FollowRow | undefined;
        const sb = snap.get(b.calibreId);
        if (!sb || sb.uuid !== b.uuid || !sb.epub) {
          if (!row)
            this.insert(
              b,
              'gone',
              null,
              null,
              [],
              null,
              now,
              sb ? 'No EPUB in Calibre' : 'Not in Calibre',
            );
          else if (row.state !== 'claimed' && row.state !== 'gone')
            this.update(
              row.id,
              { state: 'gone', detail: sb ? 'No EPUB in Calibre' : 'Not in Calibre' },
              now,
            );
          continue;
        }
        const values: CalibreValues = { ...sb.values, cover: covers.get(b.uuid) ?? null };
        if (!row) {
          if (held.has(b.uuid) || !dir) continue;
          if (firstLooks >= FIRST_LOOKS) {
            firstLeft = true;
            continue;
          }
          firstLooks++;
          await this.firstLook(b, sb, values, dir, now);
          continue;
        }
        if (row.state === 'gone') {
          // Calibre holds it again (a book undone back): looked at from the start.
          this.db.prepare('DELETE FROM calibre_epub_follow WHERE id = ?').run(row.id);
          continue;
        }
        if (row.state === 'claimed') {
          // Handed out and never answered (the sidecar stopped): due again, compared next time.
          if ((row.claimed_until ?? 0) < now) {
            this.update(row.id, { state: 'due', claimed_until: null }, now);
            this.settleHold(row.id, now);
          }
          continue;
        }
        if (row.state === 'failed' || row.state === 'unreadable') continue;
        this.compare(row, values, now);
        this.settleHold(row.id, now);
      }
      await new Promise((res) => setImmediate(res));
    }
    // A book no longer followed (its conversion undone): gone, never handed out. One handed out
    // keeps its claim until the sidecar answers or the claim runs out.
    const followed = new Set(books.map((b) => b.uuid));
    const stale = (
      this.db
        .prepare(
          `SELECT id, calibre_uuid FROM calibre_epub_follow
           WHERE library_id = ? AND state <> 'gone'
             AND (state <> 'claimed' OR IFNULL(claimed_until, 0) < ?)`,
        )
        .all(this.libraryId, now) as { id: number; calibre_uuid: string }[]
    ).filter((r) => !followed.has(r.calibre_uuid));
    for (const r of stale)
      this.update(r.id, { state: 'gone', detail: 'No longer a converted book here' }, now);
    return firstLeft;
  }

  /** The first look at a book: its EPUB's own values against Calibre's. */
  private async firstLook(
    b: FollowBook,
    sb: SnapBook,
    values: CalibreValues,
    dir: string,
    now: number,
  ): Promise<void> {
    const file = resolveInside(dir, sb.epub!);
    const st = await statFile(file).catch(() => null);
    const epub = st ? await readEpub(file) : null;
    if (!st || !epub) {
      this.insert(
        b,
        'unreadable',
        null,
        null,
        [],
        null,
        now,
        st ? 'The EPUB could not be read' : 'The EPUB is not on the disk',
      );
      return;
    }
    const fields: FollowField[] = fileDiffers(values, epub.values);
    // Calibre's cover is newer than the EPUB: it was not written into it.
    const ct = coverTime(values.cover);
    if (ct !== null && ct > st.mtimeMs) fields.push('cover');
    const stored = b.kind === 'placeholder' ? this.storedHere(b.uuid) : null;
    const undoable =
      stored !== null && stored.size === st.size && stored.mtime === Math.floor(st.mtimeMs);
    const changedAt = sb.lastModified ? Date.parse(sb.lastModified) || 0 : 0;
    this.db
      .prepare(
        `INSERT INTO calibre_epub_follow (library_id, calibre_uuid, calibre_id, kind, state, reason,
           calibre_fp, due_fp, fields_json, file_title, file_authors_json, changed_at, undoable, zip_sig,
           checked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'first', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (library_id, calibre_uuid) DO NOTHING`,
      )
      .run(
        this.libraryId,
        b.uuid,
        b.calibreId,
        b.kind,
        fields.length ? 'due' : 'same',
        fields.length ? null : fpOf(values),
        fields.length ? fpOf(values) : null,
        JSON.stringify(fields),
        epub.values.title,
        JSON.stringify(epub.values.authors),
        Math.min(changedAt, now),
        undoable ? 1 : 0,
        epub.zipSig,
        now,
        now,
      );
    const added = this.db
      .prepare('SELECT id FROM calibre_epub_follow WHERE library_id = ? AND calibre_uuid = ?')
      .get(this.libraryId, b.uuid) as { id: number } | undefined;
    if (added) this.settleHold(added.id, now);
  }

  /** A book looked at before: Calibre's values now against the ones its EPUB holds. */
  private compare(row: FollowRow, values: CalibreValues, now: number): void {
    const fp = fpOf(values);
    if (row.state === 'due' || row.state === 'held') {
      if (row.due_fp === fp) return;
      const before = valuesOf(row.calibre_fp);
      // Calibre went back to the values the EPUB holds.
      if (before && calibreChanged(before, values).length === 0) {
        this.update(
          row.id,
          { state: 'same', due_fp: null, fields_json: '[]', calibre_fp: fp },
          now,
        );
        return;
      }
      const prev = valuesOf(row.due_fp);
      const moved = prev ? calibreChanged(prev, values) : [];
      const fields = new Set<string>(JSON.parse(row.fields_json) as string[]);
      for (const f of before ? calibreChanged(before, values) : moved) fields.add(f);
      // A cover signature only now known is no change: the rest decides.
      this.update(
        row.id,
        {
          due_fp: fp,
          fields_json: JSON.stringify([...fields]),
          ...(moved.length ? { changed_at: now } : {}),
        },
        now,
      );
      return;
    }
    // same / embedded
    const before = valuesOf(row.calibre_fp);
    if (!before) return;
    const changed = calibreChanged(before, values);
    if (!changed.length) {
      // A cover signature the index fills in later is recorded, not followed.
      if (row.calibre_fp !== fp) this.update(row.id, { calibre_fp: fp }, now);
      return;
    }
    this.update(
      row.id,
      {
        state: 'due',
        reason: 'changed',
        due_fp: fp,
        fields_json: JSON.stringify(changed),
        changed_at: now,
        tries: 0,
        detail: null,
      },
      now,
    );
  }

  private insert(
    b: FollowBook,
    state: FollowState,
    calibreFp: string | null,
    dueFp: string | null,
    fields: string[],
    fileTitle: string | null,
    now: number,
    detail: string | null = null,
  ) {
    this.db
      .prepare(
        `INSERT INTO calibre_epub_follow (library_id, calibre_uuid, calibre_id, kind, state, reason,
           calibre_fp, due_fp, fields_json, file_title, changed_at, detail, checked_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'first', ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (library_id, calibre_uuid) DO NOTHING`,
      )
      .run(
        this.libraryId,
        b.uuid,
        b.calibreId,
        b.kind,
        state,
        calibreFp,
        dueFp,
        JSON.stringify(fields),
        fileTitle,
        now,
        detail,
        now,
        now,
      );
  }

  /**
   * Zero regressions (rules.ts `holdReason`): a due book whose Calibre values are known wrong or
   * in doubt is held, never handed out, and due again once they are settled.
   */
  private settleHold(id: number, now: number): void {
    const row = this.db
      .prepare(
        'SELECT calibre_uuid, kind, state, due_fp, file_authors_json, detail FROM calibre_epub_follow WHERE id = ?',
      )
      .get(id) as
      | {
          calibre_uuid: string;
          kind: FollowKind;
          state: FollowState;
          due_fp: string | null;
          file_authors_json: string | null;
          detail: string | null;
        }
      | undefined;
    if (!row || (row.state !== 'due' && row.state !== 'held')) return;
    const cal = valuesOf(row.due_fp);
    const detail = cal
      ? holdDetail(
          this.db,
          this.libraryId,
          row.calibre_uuid,
          row.kind,
          cal,
          JSON.parse(row.file_authors_json ?? '[]') as string[],
        )
      : null;
    if (detail) {
      if (row.state !== 'held' || row.detail !== detail)
        this.update(id, { state: 'held', detail }, now);
    } else if (row.state === 'held') this.update(id, { state: 'due', detail: null }, now);
  }

  private update(id: number, set: Record<string, unknown>, now: number) {
    const keys = Object.keys(set);
    this.db
      .prepare(
        `UPDATE calibre_epub_follow SET ${keys.map((k) => `${k} = @${k}`).join(', ')},
           checked_at = @now, updated_at = @now WHERE id = @id`,
      )
      .run({ ...set, now, id });
  }

  /**
   * After an embed: the formats Undo's record follows the file (its new size and time), only
   * when the file was the stored one before and every entry but the OPF and the covers is as
   * before. One book a turn. Returns whether one was looked at.
   */
  private async recordStored(now: number): Promise<boolean> {
    const row = this.db
      .prepare(
        `SELECT * FROM calibre_epub_follow WHERE library_id = ? AND store_due = 1 ORDER BY id LIMIT 1`,
      )
      .get(this.libraryId) as FollowRow | undefined;
    if (!row) return false;
    const done = (undoable: boolean, zipSig: string | null, detail: string | null = null) =>
      this.update(
        row.id,
        {
          store_due: 0,
          undoable: undoable ? 1 : 0,
          zip_sig: zipSig,
          ...(detail ? { detail } : {}),
        },
        now,
      );
    const dir = this.libraryDir();
    const snap = snapshotFile(this.deps.cacheDir, this.libraryId);
    const sb = dir ? this.snapBooks(snap, [row.calibre_id]).get(row.calibre_id) : undefined;
    // The snapshot may not hold the book's folder yet; the file is looked for where it was.
    if (!dir || !sb || sb.uuid !== row.calibre_uuid || !sb.epub) {
      done(false, row.zip_sig, 'After the embed the EPUB was not found: the Undo record is left');
      return true;
    }
    const file = resolveInside(dir, sb.epub);
    const st = statFileSync(file);
    const epub = st ? await readEpub(file) : null;
    if (!st || !epub) {
      done(
        false,
        row.zip_sig,
        'After the embed the EPUB could not be read: the Undo record is left',
      );
      return true;
    }
    const same = row.zip_sig !== null && epub.zipSig === row.zip_sig;
    if (row.kind === 'placeholder' && row.undoable === 1 && same) {
      const stored = this.storedHere(row.calibre_uuid);
      if (stored) {
        this.db
          .prepare(
            `UPDATE calibre_format_store SET stored_size = ?, stored_mtime = ?, detail = ?, checked_at = ?
             WHERE change_id = ?`,
          )
          .run(
            st.size,
            st.mtimeMs,
            `Calibre's metadata embedded ${new Date(now).toISOString().slice(0, 16)}Z`,
            now,
            stored.changeId,
          );
        done(true, epub.zipSig);
        return true;
      }
    }
    done(
      false,
      epub.zipSig,
      row.kind === 'placeholder' && !same
        ? 'After the embed the EPUB held other content: the Undo record is left'
        : null,
    );
    return true;
  }

  /** The card: counts, and the books due or listed with their reason. */
  view(offset = 0, limit = 50): unknown {
    const { mode } = this.state();
    const counts = Object.fromEntries(
      (
        this.db
          .prepare(
            `SELECT state, COUNT(*) AS n FROM calibre_epub_follow WHERE library_id = ? GROUP BY state`,
          )
          .all(this.libraryId) as { state: string; n: number }[]
      ).map((r) => [r.state, r.n]),
    );
    const kinds = Object.fromEntries(
      (
        this.db
          .prepare(
            `SELECT kind, COUNT(*) AS n FROM calibre_epub_follow WHERE library_id = ? GROUP BY kind`,
          )
          .all(this.libraryId) as { kind: string; n: number }[]
      ).map((r) => [r.kind, r.n]),
    );
    const listed = `state IN ('due', 'claimed', 'failed', 'unreadable', 'held')`;
    const ofBook = found.bookOrText(['calibre_uuid'], ['file_title']);
    const list = (
      listDb(this.db)
        .prepare(
          `SELECT calibre_id, kind, state, reason, fields_json, file_title, due_fp, detail, tries
           FROM calibre_epub_follow WHERE library_id = ? AND ${listed}${ofBook}
           ORDER BY CASE state WHEN 'failed' THEN 0 WHEN 'held' THEN 1 WHEN 'unreadable' THEN 2 ELSE 3 END, calibre_id
           LIMIT ? OFFSET ?`,
        )
        .all(this.libraryId, limit, offset) as {
        calibre_id: number;
        kind: FollowKind;
        state: FollowState;
        reason: string | null;
        fields_json: string;
        file_title: string | null;
        due_fp: string | null;
        detail: string | null;
        tries: number;
      }[]
    ).map((r) => ({
      calibreId: r.calibre_id,
      kind: r.kind,
      state: r.state,
      reason: r.reason,
      fields: JSON.parse(r.fields_json) as string[],
      fileTitle: r.file_title,
      title: valuesOf(r.due_fp)?.title ?? null,
      detail: r.detail,
      tries: r.tries,
    }));
    const listTotal = (
      listDb(this.db)
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_epub_follow WHERE library_id = ? AND ${listed}${ofBook}`,
        )
        .get(this.libraryId) as { n: number }
    ).n;
    return {
      mode,
      books: this.books().length,
      counts,
      kinds,
      quietMinutes: getSettings(this.db).epubFollow.quietMinutes,
      list,
      listTotal,
      offset,
    };
  }
}

/** The mode of a library's follow (for the claim's caller and tests). */
export { followMode };
