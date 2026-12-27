/**
 * Converted books' placeholders (cleanup.db 63; found 2026-12-03 by stage 4's error books' spot
 * check). "Books without an EPUB" (formats/pass.ts) converted picture archives, text files and
 * single HTML pages with calibre's converter, whose EPUB then carries calibre's placeholder
 * metadata: the title "in", the default language (English) and a generated cover (the title on a
 * plain page). A new-arrivals run took each converted book in as added by hand and its stage 2
 * wrote those values over the book's own. The guard (arrivals/converted-books.ts) stops stages 2
 * and 4 reading them; this pass puts back what they replaced, per Calibre library, with its own
 * Off / Preview / On (Preview after the deploy: the proposals are listed, nothing is written).
 *
 * - Every value stage 2 took from such a file (`file`, `file-unconfirmed`: title, authors,
 *   publisher, identifiers, languages) and that is still the cleanup's last write of the field is
 *   put back as it was before (Calibre's value then, with its sort), as a stage-2 change under
 *   the analysis `placeholders`, written by stage 2's field batches with their checks and Undo
 *   (a value Calibre changed since is left as it is: the batch's own check). A field that is
 *   yours is never changed.
 * - A cover stage 2 took from such a file, while Calibre's cover is still that picture (its
 *   difference hash, `covers.sameDistance`):
 *   - the picture Calibre had before, from the cover archive, byte for byte (stage2-batches.ts
 *     `restoreCover`);
 *   - a book that had no cover, or whose earlier cover was a blank page: the content server
 *     can't remove a cover (D3), so a picture book gets its own first picture (the converter's
 *     pages after its title page, blank pages skipped: `covers.blankEntropy`), read from its
 *     EPUB like any file cover; a text book keeps the generated one (it has no picture).
 * - Stage 4 looked these books up under the file's title "in" (stage4/analysis.ts `plan` takes
 *   the file's title first). Each book goes on stage 4's list to look up again from the start
 *   (stage4/relook.ts): this pass withdraws stage 4's open proposals for it at once (its library
 *   analysis' and the new-arrivals runs': rehearsed, 655 + 109 in the two libraries),
 *   and stage 4 proposes nothing for it until it has looked the book up again, which it does once this pass is done with the book
 *   (nothing proposed, or its proposals written, refused or undone; a Preview never writes, so
 *   only books needing no change go then) and the reader's index holds the writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { gunzipSync } from 'node:zlib';
import type Database from 'better-sqlite3';
import { getLibrary } from '../../calibre/libraries';
import { snapshotFile } from '../../calibre/indexer';
import { openSourceFile, readSourceFile, resolveInside, statFile } from '../../calibre/source-fs';
import { ZipFile } from '../../migration/zip-read';
import { getSettings } from '../settings';
import { imageFacts } from '../file-metadata';
import { hammingHex, type FileFacts } from '../stage2-rules';
import { plannerSnapshot, type Stage2Book } from '../stage2-snapshot';
import { yoursOf } from '../edits/yours';
import type { CoverArchive } from '../edits/cover-archive';
import { EDITED, sameTime, type Stage2Batches } from '../stage2-batches';
import { convertedKinds } from '../arrivals/converted-books';
import { EVIDENCE_KIND } from '../stage2';
import { heldBySnapshot, withdrawOwnOpen } from '../stage4/relook';
import { found, listDb, searching } from '../list-search';

export const PLACEHOLDER_ANALYSIS = 'placeholders';
const SOURCE = 'placeholders';
/**
 * How many times a change refused as changed in Calibre since the analysis is decided again (the
 * first decision's refusal plus this many).
 */
const RETRIES = 2;
/** Books looked at in one step (each reads a few rows, at most one cover and one EPUB entry). */
const STEP_BOOKS = 25;
/** The fields stage 2 takes from a file whose placeholder values are put back. */
export const PLACEHOLDER_FIELDS = ['title', 'authors', 'publisher', 'identifiers', 'languages'];
const FILE_SOURCES = ['file', 'file-unconfirmed'];
/** A converter's first page larger than this is not read (a cover is far smaller). */
const MAX_PAGE_BYTES = 20 * 1024 * 1024;
/** Why stage 4 looks a book up again (stage4_relook.reason). */
export const RELOOK_REASON = 'placeholder';

export type PlaceholderMode = 'off' | 'analyse' | 'on';

export interface PlaceholderDeps {
  db: Database.Database;
  calibreDir: string | null;
  cacheDir: string;
  main: Database.Database;
  batches: { stage2: Pick<Stage2Batches, 'plan'> };
  archive: Pick<CoverArchive, 'keptBefore' | 'file'> | null;
  /** Why the pass's write must wait now (another write, the safety checks), or null. */
  writeWait: (libraryId: string) => string | null;
  log?: (msg: string) => void;
}

interface Progress {
  write?: { startedAt: number; writtenAtStart: number };
  waiting?: string | null;
}

/** What one book's look found (calibre_placeholder_books.notes_json): shown on the card. */
export interface PlaceholderNote {
  field: string;
  note: string;
}

interface StageChange {
  id: number;
  field: string;
  old_json: string | null;
  new_json: string | null;
  evidence_json: string;
}

/** Spine pages looked at for the book's first picture (title page and blank pages skipped). */
const FIRST_PAGES = 8;

/** Whether a picture is a blank page (its entropy below `covers.blankEntropy`). */
export async function blankPicture(bytes: Buffer, blankEntropy: number): Promise<boolean> {
  const st = await sharp(bytes, { failOn: 'none', limitInputPixels: 100_000_000 })
    .stats()
    .catch(() => null);
  return st === null || st.entropy < blankEntropy;
}

/**
 * The book's first picture: the first picture of the converter's pages after its title page
 * (its generated cover), blank pages skipped (`isBlank`; measured: some archives start with a
 * blank or credits page), or null.
 */
export async function firstPagePicture(
  epub: string,
  isBlank: (bytes: Buffer) => Promise<boolean> = async () => false,
): Promise<{ entry: string; bytes: Buffer; skipped: number } | null> {
  const zip = await ZipFile.open(epub, openSourceFile);
  try {
    const container = zip.get('META-INF/container.xml');
    if (!container) return null;
    const opfPath = /full-path\s*=\s*["']([^"']+)["']/.exec(await zip.readText(container))?.[1];
    const opfEntry = opfPath ? zip.get(opfPath) : undefined;
    if (!opfPath || !opfEntry) return null;
    const opf = await zip.readText(opfEntry);
    const base = path.posix.dirname(opfPath) === '.' ? '' : `${path.posix.dirname(opfPath)}/`;
    const items = new Map<string, string>();
    for (const m of opf.matchAll(/<item\b[^>]*>/g)) {
      const id = /\bid\s*=\s*["']([^"']+)["']/.exec(m[0])?.[1];
      const href = /\bhref\s*=\s*["']([^"']+)["']/.exec(m[0])?.[1];
      if (id && href) items.set(id, href);
    }
    const spine = [...opf.matchAll(/<itemref\b[^>]*\bidref\s*=\s*["']([^"']+)["']/g)].map(
      (m) => m[1],
    );
    let skipped = 0;
    for (const id of spine.slice(0, FIRST_PAGES)) {
      const href = items.get(id);
      if (!href) continue;
      const pageName = path.posix.normalize(base + decodeURIComponent(href));
      const page = zip.get(pageName);
      if (!page || page.size > 1024 * 1024) continue;
      const text = await zip.readText(page);
      const src =
        /(?:<img\b[^>]*\bsrc|<image\b[^>]*\bxlink:href|<image\b[^>]*\bhref)\s*=\s*["']([^"']+)["']/i.exec(
          text,
        )?.[1];
      if (!src) continue;
      const name = path.posix.normalize(
        path.posix.join(path.posix.dirname(pageName), decodeURIComponent(src)),
      );
      // The converter's title page shows its generated cover: the book's own first page follows.
      if (/(^|\/)cover_image\.(jpe?g|png)$/i.test(name)) continue;
      const entry = zip.get(name);
      if (!entry || entry.size > MAX_PAGE_BYTES) return null;
      const bytes = await zip.readBytes(entry, MAX_PAGE_BYTES);
      if (await isBlank(bytes)) {
        skipped++;
        continue;
      }
      return { entry: name, bytes, skipped };
    }
    return null;
  } finally {
    await zip.close();
  }
}

export class PlaceholderPass {
  constructor(
    private readonly deps: PlaceholderDeps,
    readonly libraryId: string,
  ) {}

  private get db() {
    return this.deps.db;
  }

  state(): { mode: PlaceholderMode; progress: Progress } {
    const r = this.db
      .prepare('SELECT mode, progress_json FROM calibre_placeholder_state WHERE library_id = ?')
      .get(this.libraryId) as { mode: PlaceholderMode; progress_json: string } | undefined;
    return {
      mode: r?.mode ?? 'analyse',
      progress: r ? (JSON.parse(r.progress_json) as Progress) : {},
    };
  }

  private saveProgress(p: Progress, now = Date.now()) {
    this.db
      .prepare(
        `INSERT INTO calibre_placeholder_state (library_id, progress_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET progress_json = excluded.progress_json,
           updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, JSON.stringify(p), now);
  }

  setMode(mode: PlaceholderMode, now = Date.now()): void {
    this.db
      .prepare(
        `INSERT INTO calibre_placeholder_state (library_id, mode, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`,
      )
      .run(this.libraryId, mode, now);
    this.deps.log?.(`Converted books' placeholders: set ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  /** This library's converted books with placeholder metadata (their conversions written). */
  books(): { uuid: string; calibreId: number }[] {
    const kinds = convertedKinds(this.db);
    return (
      this.db
        .prepare(
          `SELECT calibre_uuid AS u, calibre_id AS id FROM proposed_changes INDEXED BY proposed_changes_stage
           WHERE stage = 12 AND state = 'applied' AND field = 'epub' AND library_id = ?
           ORDER BY calibre_uuid`,
        )
        .all(this.libraryId) as { u: string; id: number }[]
    )
      .filter((r) => kinds.get(r.u) === 'placeholder')
      .map((r) => ({ uuid: r.u, calibreId: r.id }));
  }

  /** The books not looked at yet. */
  pending(limit = STEP_BOOKS): { uuid: string; calibreId: number }[] {
    const seen = this.db.prepare(
      'SELECT 1 FROM calibre_placeholder_books WHERE library_id = ? AND calibre_uuid = ?',
    );
    const out: { uuid: string; calibreId: number }[] = [];
    for (const b of this.books()) {
      if (seen.get(this.libraryId, b.uuid)) continue;
      out.push(b);
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Books whose change the planner refused as changed in Calibre since the analysis while the
   * field still holds stage 2's placeholder value: another cleanup write (stage 5's tags, live
   * 2026-12-03) moves a book's last-modified time, which a cover's check compares. Decided again
   * from the current snapshot once it holds that write (the book's last-modified is no longer the
   * refused change's, and it holds every cleanup write of the book), at most RETRIES times a field and once per refusal, never while a change of
   * the field is open or written.
   */
  async retryable(): Promise<{ uuid: string; calibreId: number }[]> {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid AS u, calibre_id AS id, field, COUNT(*) AS n, MAX(updated_at) AS at,
           json_extract(evidence_json, '$.lastModified') AS lm
         FROM proposed_changes INDEXED BY proposed_changes_stage
         WHERE stage = 2 AND library_id = ? AND analysis_id = '${PLACEHOLDER_ANALYSIS}'
           AND state = 'skipped' AND review_reason = ?
         GROUP BY calibre_uuid, field`,
      )
      .all(this.libraryId, EDITED) as {
      u: string;
      id: number;
      field: string;
      n: number;
      at: number;
      lm: string | null;
    }[];
    if (rows.length === 0) return [];
    const other = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND analysis_id = '${PLACEHOLDER_ANALYSIS}'
         AND field = ? AND state <> 'skipped' LIMIT 1`,
    );
    // Every write the cleanup made to the book is in the snapshot (the write-time check compares
    // Calibre's last-modified with the one this decision reads).
    const writes = this.db.prepare(
      `SELECT last_modified_after AS m FROM applied_values
       WHERE library_id = ? AND calibre_uuid = ? AND last_modified_after IS NOT NULL`,
    );
    const decided = this.db.prepare(
      'SELECT decided_at AS d FROM calibre_placeholder_books WHERE library_id = ? AND calibre_uuid = ?',
    );
    const snap = await plannerSnapshot(snapshotFile(this.deps.cacheDir, this.libraryId));
    const out = new Map<string, number>();
    for (const r of rows) {
      if (r.n > RETRIES || out.has(r.u)) continue;
      // Once a field's latest refusal: decided again only after a refusal newer than the decision.
      const d = decided.get(this.libraryId, r.u) as { d: number } | undefined;
      if (d && d.d >= r.at) continue;
      if (other.get(this.libraryId, r.u, r.field)) continue;
      const book = snap.byUuid.get(r.u);
      if (!book || sameTime(book.lastModified, r.lm)) continue;
      const held = (writes.all(this.libraryId, r.u) as { m: string }[]).every((w) =>
        heldBySnapshot(book.lastModified, w.m),
      );
      if (!held) continue;
      out.set(r.u, book.calibreId);
    }
    return [...out].map(([uuid, calibreId]) => ({ uuid, calibreId }));
  }

  private libDir(): string | null {
    const lib = getLibrary(this.deps.main, this.libraryId);
    return lib && this.deps.calibreDir ? path.join(this.deps.calibreDir, lib.folder) : null;
  }

  /** Stage 2's file facts as stored, without the guard (the placeholder picture's facts). */
  private rawFile(uuid: string): FileFacts | null {
    const r = this.db
      .prepare(
        'SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
      )
      .get(this.libraryId, uuid, EVIDENCE_KIND) as { data: Buffer } | undefined;
    if (!r) return null;
    try {
      return (JSON.parse(gunzipSync(r.data).toString('utf8')) as { file?: FileFacts }).file ?? null;
    } catch {
      return null;
    }
  }

  /** The stage-2 changes taken from the file and still the cleanup's last write of the field. */
  private fileChanges(uuid: string): StageChange[] {
    return this.db
      .prepare(
        `SELECT c.id, c.field, c.old_json, c.new_json, c.evidence_json
         FROM proposed_changes AS c INDEXED BY proposed_changes_book
           JOIN applied_values a ON a.library_id = c.library_id AND a.calibre_uuid = c.calibre_uuid
             AND a.field = c.field AND a.change_id = c.id
         WHERE c.library_id = ? AND c.calibre_uuid = ? AND c.stage = 2 AND c.state = 'applied'
           AND c.source IN (${FILE_SOURCES.map(() => '?').join(',')})
         ORDER BY c.id`,
      )
      .all(this.libraryId, uuid, ...FILE_SOURCES) as StageChange[];
  }

  /**
   * Looks at the books given: proposals putting back what stage 2 took from their placeholder
   * file. Returns how many books were looked at and changes proposed.
   */
  async propose(
    list: { uuid: string; calibreId: number }[],
    now = Date.now(),
    opts: { retry?: boolean } = {},
  ): Promise<{ books: number; changes: number; withdrawn: number }> {
    const libDir = this.libDir();
    if (!libDir) return { books: 0, changes: 0, withdrawn: 0 };
    const snap = await plannerSnapshot(snapshotFile(this.deps.cacheDir, this.libraryId));
    const covers = getSettings(this.db).covers;
    const rows: {
      uuid: string;
      calibreId: number;
      state: 'proposed' | 'nothing' | 'gone';
      inserts: unknown[][];
      fields: string[];
      notes: PlaceholderNote[];
    }[] = [];
    for (const { uuid, calibreId } of list) {
      const book = snap.byUuid.get(uuid);
      const notes: PlaceholderNote[] = [];
      if (!book) {
        rows.push({ uuid, calibreId, state: 'gone', inserts: [], fields: [], notes });
        continue;
      }
      const yours = new Set(yoursOf(this.db, this.libraryId, uuid).map((y) => y.field));
      const inserts: unknown[][] = [];
      const fields: string[] = [];
      const add = (field: string, oldV: unknown, newV: unknown, ev: Record<string, unknown>) => {
        inserts.push([
          book.calibreId,
          field,
          JSON.stringify(oldV),
          JSON.stringify(newV),
          JSON.stringify({ title: book.title, lastModified: book.lastModified, ...ev }),
        ]);
        fields.push(field);
      };
      for (const c of this.fileChanges(uuid)) {
        if (yours.has(c.field)) {
          notes.push({ field: c.field, note: 'Yours: left as it is' });
          continue;
        }
        const ev = JSON.parse(c.evidence_json || '{}') as {
          extra?: Record<string, { old: unknown; new: unknown }> | null;
        };
        if (PLACEHOLDER_FIELDS.includes(c.field)) {
          const extra = Object.fromEntries(
            Object.entries(ev.extra ?? {}).map(([k, v]) => [k, { old: v.new, new: v.old }]),
          );
          add(c.field, JSON.parse(c.new_json ?? 'null'), JSON.parse(c.old_json ?? 'null'), {
            restore: { changeId: c.id },
            ...(Object.keys(extra).length ? { extra } : {}),
          });
          continue;
        }
        if (c.field !== 'cover') continue;
        const cover = await this.coverChange(libDir, book, c, covers, notes);
        if (cover) add('cover', cover.old, cover.new, cover.ev);
      }
      rows.push({
        uuid,
        calibreId: book.calibreId,
        state: inserts.length ? 'proposed' : 'nothing',
        inserts,
        fields,
        notes,
      });
    }
    const insert = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
         new_json, source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (2, ?, ?, ?, ?, ?, ?, '${SOURCE}', ?, 'auto', NULL, 'proposed', '${PLACEHOLDER_ANALYSIS}', ?, ?)`,
    );
    const record = this.db.prepare(
      `INSERT OR REPLACE INTO calibre_placeholder_books (library_id, calibre_uuid, calibre_id, state,
         fields_json, notes_json, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const relook = this.db.prepare(
      `INSERT INTO stage4_relook (library_id, calibre_uuid, reason, created_at)
       VALUES (?, ?, '${RELOOK_REASON}', ?)
       ON CONFLICT (library_id, calibre_uuid) DO UPDATE SET reason = excluded.reason,
         created_at = excluded.created_at, checked_at = NULL, done_at = NULL, outcome = NULL`,
    );
    const before = this.db.prepare(
      `SELECT state, fields_json, notes_json FROM calibre_placeholder_books
       WHERE library_id = ? AND calibre_uuid = ?`,
    );
    let changes = 0;
    let withdrawn = 0;
    this.db.transaction(() => {
      for (const r of rows) {
        for (const [calibreId, field, o, n, ev] of r.inserts) {
          insert.run(this.libraryId, calibreId, r.uuid, field, o, n, ev, now, now);
          changes++;
        }
        if (opts.retry) {
          // Decided again: the book's first decision stays on the card, with this one added;
          // stage 4 looks the book up again already (its title was written).
          const was = before.get(this.libraryId, r.uuid) as
            | { state: string; fields_json: string; notes_json: string }
            | undefined;
          const fields = [...new Set([...JSON.parse(was?.fields_json ?? '[]'), ...r.fields])];
          const notes = [...JSON.parse(was?.notes_json ?? '[]'), ...r.notes];
          record.run(
            this.libraryId,
            r.uuid,
            r.calibreId,
            r.inserts.length ? 'proposed' : (was?.state ?? r.state),
            JSON.stringify(fields),
            JSON.stringify(notes),
            now,
          );
          continue;
        }
        record.run(
          this.libraryId,
          r.uuid,
          r.calibreId,
          r.state,
          JSON.stringify(r.fields),
          JSON.stringify(r.notes),
          now,
        );
        if (r.state !== 'gone') {
          relook.run(this.libraryId, r.uuid, now);
          // Stage 4's proposals for the book came from lookups under the placeholder title.
          withdrawn += withdrawOwnOpen(this.db, this.libraryId, r.uuid, '');
        }
      }
    })();
    return { books: rows.length, changes, withdrawn };
  }

  /** The cover to write over a placeholder picture stage 2 wrote (change `c`), or null. */
  private async coverChange(
    libDir: string,
    book: Stage2Book,
    c: StageChange,
    covers: { sameDistance: number; blankEntropy: number },
    notes: PlaceholderNote[],
  ): Promise<{ old: unknown; new: unknown; ev: Record<string, unknown> } | null> {
    const same = covers.sameDistance;
    const isBlank = (b: Buffer) => blankPicture(b, covers.blankEntropy);
    const placed = this.rawFile(book.uuid)?.cover ?? null;
    if (!placed?.dhash) {
      notes.push({ field: 'cover', note: "The placeholder picture's facts are not stored" });
      return null;
    }
    if (!book.hasCover) {
      notes.push({ field: 'cover', note: 'Calibre has no cover now' });
      return null;
    }
    const nowBytes = await readSourceFile(
      resolveInside(libDir, path.posix.join(book.path, 'cover.jpg')),
    ).catch(() => null);
    const nowFacts = nowBytes ? await imageFacts(nowBytes) : null;
    const d = hammingHex(nowFacts?.dhash ?? null, placed.dhash);
    if (d === null || d > same) {
      notes.push({ field: 'cover', note: 'Calibre has another cover now: left as it is' });
      return null;
    }
    const old = { width: nowFacts!.width, height: nowFacts!.height, dhash: nowFacts!.dhash };
    const hadOld = (JSON.parse(c.old_json ?? 'null') as unknown) !== null;
    if (hadOld) {
      const sha = this.deps.archive?.keptBefore(c.id) ?? null;
      const file = sha ? this.deps.archive?.file(sha) : null;
      const bytes = file ? await fs.promises.readFile(file).catch(() => null) : null;
      const facts = bytes ? await imageFacts(bytes) : null;
      if (!sha || !bytes || !facts) {
        notes.push({ field: 'cover', note: 'The earlier cover is not in the archive' });
        return null;
      }
      if (!(await isBlank(bytes)))
        return {
          old,
          new: {
            sha256: sha,
            width: facts.width,
            height: facts.height,
            mediaType: /\.png$/i.test(file!) ? 'image/png' : 'image/jpeg',
            bytes: bytes.length,
          },
          ev: { restoreCover: { sha256: sha }, restore: { changeId: c.id } },
        };
      // A blank picture is no cover: the book's own first picture, like a book without one.
      notes.push({
        field: 'cover',
        note: "The earlier cover was a blank page: the book's first picture instead",
      });
    }
    // No cover before: the book's own first page (a picture book), else nothing.
    if (!book.filePath) {
      notes.push({ field: 'cover', note: 'The book has no EPUB' });
      return null;
    }
    const epub = resolveInside(libDir, book.filePath);
    // As the planner and the verify read it (whole milliseconds).
    const st = await statFile(epub).catch(() => null);
    const page = st ? await firstPagePicture(epub, isBlank).catch(() => null) : null;
    const facts = page ? await imageFacts(page.bytes) : null;
    if (!st || !page || !facts) {
      notes.push({
        field: 'cover',
        note: 'No cover before, and the book has no picture of its own',
      });
      return null;
    }
    const sha256 = createHash('sha256').update(page.bytes).digest('hex');
    return {
      old,
      new: {
        sha256,
        width: facts.width,
        height: facts.height,
        mediaType: /\.png$/i.test(page.entry) ? 'image/png' : 'image/jpeg',
        bytes: page.bytes.length,
      },
      ev: {
        epub: { path: book.filePath, size: st.size, mtimeMs: st.mtimeMs },
        cover: { entry: page.entry, sha256, hadCover: true },
        firstPage: true,
        ...(page.skipped ? { blankPagesSkipped: page.skipped } : {}),
        restore: { changeId: c.id },
      },
    };
  }

  /** Open proposals of the pass (proposed or queued). */
  open(): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_stage
           WHERE stage = 2 AND state IN ('proposed', 'queued') AND library_id = ?
             AND analysis_id = '${PLACEHOLDER_ANALYSIS}'`,
        )
        .get(this.libraryId) as { n: number }
    ).n;
  }

  /** Plans the pass's next stage-2 batch. Returns the batch planned, or why nothing was. */
  async writeNext(): Promise<{ batch: string | null; reason: string | null }> {
    const wait = this.deps.writeWait(this.libraryId);
    if (wait) return { batch: null, reason: wait };
    const r = await this.deps.batches.stage2.plan(this.libraryId, {
      analysisId: PLACEHOLDER_ANALYSIS,
    });
    if (r.batch) {
      this.deps.log?.(`Converted books' placeholders: batch ${r.batch.id} planned`);
      return { batch: r.batch.id, reason: null };
    }
    return { batch: null, reason: r.reason && !/nothing/i.test(r.reason) ? r.reason : null };
  }

  /**
   * One round: look at the books not looked at yet, send the settled ones to stage 4, and (On)
   * plan the next batch. Returns whether there is more to do now.
   */
  async step(now = Date.now()): Promise<boolean> {
    const { mode, progress } = this.state();
    if (mode === 'off') return false;
    const list = this.pending();
    if (list.length) {
      const r = await this.propose(list, now);
      if (r.changes || r.withdrawn)
        this.deps.log?.(
          `Converted books' placeholders: ${r.books} books, ${r.changes} changes; stage 4's ${r.withdrawn} proposals made under the placeholder title withdrawn`,
        );
      return true;
    }
    if (mode === 'on' && this.open() === 0 && !this.deps.writeWait(this.libraryId)) {
      const again = await this.retryable();
      if (again.length) {
        const r = await this.propose(again, now, { retry: true });
        this.deps.log?.(
          `Converted books' placeholders: ${r.books} books changed in Calibre since the analysis decided again, ${r.changes} changes`,
        );
        return true;
      }
    }
    if (mode !== 'on' || this.open() === 0) {
      if (progress.waiting) this.saveProgress({ ...progress, waiting: null }, now);
      return false;
    }
    const w = await this.writeNext();
    this.saveProgress({ ...progress, waiting: w.batch ? null : w.reason }, now);
    return false;
  }

  /** The card: counts and the books with what was proposed or why nothing. */
  view(offset = 0, limit = 50): unknown {
    const { mode, progress } = this.state();
    const total = this.books().length;
    const counts = Object.fromEntries(
      (
        this.db
          .prepare(
            `SELECT state, COUNT(*) AS n FROM calibre_placeholder_books WHERE library_id = ? GROUP BY state`,
          )
          .all(this.libraryId) as { state: string; n: number }[]
      ).map((r) => [r.state, r.n]),
    );
    // From the proposals' count table (kept by triggers): the same counts as grouping the
    // proposals, which read every stage-2 change of the library on each look (0.56 s on the NAS,
    // 2026-12-09, at each poll of the page).
    const changes = Object.fromEntries(
      (
        this.db
          .prepare(
            `SELECT field || ':' || state AS k, SUM(n) AS n FROM proposal_counts
             WHERE library_id = ? AND stage = 2 AND analysis_id = '${PLACEHOLDER_ANALYSIS}' AND n > 0
             GROUP BY field, state`,
          )
          .all(this.libraryId) as { k: string; n: number }[]
      ).map((r) => [r.k, r.n]),
    );
    const relook = this.db
      .prepare(
        `SELECT COUNT(*) AS n, SUM(done_at IS NOT NULL) AS done FROM stage4_relook
         WHERE library_id = ? AND reason = '${RELOOK_REASON}'`,
      )
      .get(this.libraryId) as { n: number; done: number | null };
    const ofBook = found.bookOrText(
      ['c.calibre_uuid'],
      ["json_extract(c.evidence_json, '$.title')"],
    );
    const list = (
      listDb(this.db)
        .prepare(
          `SELECT c.calibre_id AS id, c.field, c.old_json, c.new_json, c.state, c.review_reason,
             json_extract(c.evidence_json, '$.title') AS title,
             json_extract(c.evidence_json, '$.firstPage') AS first_page
           -- Every book the pass proposed for is one it looked at (propose() records it; a move
           -- re-keys both): its few books first, then each one's changes by the book index.
           FROM calibre_placeholder_books AS b
             CROSS JOIN proposed_changes AS c INDEXED BY proposed_changes_book
               ON c.library_id = b.library_id AND c.calibre_uuid = b.calibre_uuid
           WHERE b.library_id = ? AND c.stage = 2 AND c.analysis_id = '${PLACEHOLDER_ANALYSIS}'${ofBook}
           ORDER BY c.calibre_id, c.field, c.id LIMIT ? OFFSET ?`,
        )
        .all(this.libraryId, limit, offset) as {
        id: number;
        field: string;
        old_json: string;
        new_json: string;
        state: string;
        review_reason: string | null;
        title: string | null;
        first_page: number | null;
      }[]
    ).map((r) => ({
      calibreId: r.id,
      title: r.title,
      field: r.field,
      old: JSON.parse(r.old_json),
      new: JSON.parse(r.new_json),
      state: r.state,
      detail: r.review_reason,
      firstPage: !!r.first_page,
    }));
    const listTotal = searching()
      ? (
          listDb(this.db)
            .prepare(
              `SELECT COUNT(*) AS n FROM calibre_placeholder_books AS b
                 CROSS JOIN proposed_changes AS c INDEXED BY proposed_changes_book
                   ON c.library_id = b.library_id AND c.calibre_uuid = b.calibre_uuid
               WHERE b.library_id = ? AND c.stage = 2 AND c.analysis_id = '${PLACEHOLDER_ANALYSIS}'${ofBook}`,
            )
            .get(this.libraryId) as { n: number }
        ).n
      : Object.values(changes).reduce((a, b) => a + (b as number), 0);
    return {
      mode,
      waiting: progress.waiting ?? null,
      books: total,
      looked: Object.values(counts).reduce((a, b) => a + (b as number), 0),
      counts,
      changes,
      open: this.open(),
      relook: { total: relook.n, done: relook.done ?? 0 },
      list,
      listTotal,
      offset,
    };
  }
}
