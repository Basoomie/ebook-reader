/**
 * Manga part C (manga-library.md "C", decided 2026-11-23; stop 0 2026-11-29): picture books in a
 * source folder whose pair converts them become EPUBs before the import compares and adds them.
 *
 *   plan     the books (units.ts) from the catalog's rows: picture folders, mokuro volumes,
 *            calibre's HTML output, unpacked EPUBs; picture archives (zip/rar/7z/cbz/cbr/cb7 and
 *            split sets the archives phase found without an EPUB) and Kindle files. One row per
 *            version; a changed folder is a new version (the old one retired, its EPUB deleted).
 *   convert  one job at a time for the apply sidecar (1.9.0), only during a run's `convert`
 *            phase and never beside a cleanup batch, holding the shared disk lock on Calibre's
 *            side. The server streams the source read only from the sources mount: a folder as a
 *            stored CBZ (zip-write.ts, the same bytes every time), an archive as it is, a split
 *            set as its parts joined, a Kindle file as it is. The sidecar converts with calibre's
 *            own ebook-convert in its own work folder (the books-without-an-EPUB pass's commands)
 *            and uploads the EPUB; an archive of several volume folders gives one EPUB per folder,
 *            each with the CBZ of its pages (the book's second format).
 *   check    the EPUB with the books-without-an-EPUB pass's check (the reader's own import opens
 *            it; every picture of the source is on its pages; a Kindle book keeps its text).
 *   catalog  a checked EPUB becomes a catalog file (`_converted/<unit>.epub`, kind epub, its
 *            SHA-256 known), so identify, compare (D1's picture check against both libraries),
 *            plan and add take it like any EPUB.
 * The EPUBs (and a split archive's CBZs) wait in CACHE_DIR/cleanup/arrivals-convert (this module
 * is the only code that writes there; nothing under /torrents is written). An unpacked EPUB is
 * zipped back by the server itself (no conversion, stop 0).
 */
import { createHash } from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { PassThrough, type Readable, type Writable } from 'stream';
import { pipeline } from 'stream/promises';
import type Database from 'better-sqlite3';
import type { Stage3Reader } from '../../counts/book-text-worker';
import { checkEpub, type CheckResult, type JobFacts } from '../formats/check';
import { getSettings } from '../settings';
import { forEachPage, Slicer } from '../slices';
import { CONVERTED, settled } from './catalog';
import { decideExtras as extraPages, pageHashes, type PageHashes } from './extras';
import { bookNames, type NameFacts } from './identify-names';
import { PICTURE, planUnits, type PlannedUnit, type UnitFile } from './units';
import {
  containerXml,
  storedZipSize,
  writeStoredZip,
  ZipWriteError,
  type ZipEntry,
} from './zip-write';

/** The apply sidecar that converts picture books for the import (and adds their formats). */
export const CONVERT_SIDECAR_VERSION = '1.9.0';

export type UnitKind =
  | 'folder'
  | 'mokuro'
  | 'webpage'
  | 'epub_folder'
  | 'archive'
  | 'archive_part'
  | 'kindle';
export type UnitState =
  | 'waiting'
  | 'queued'
  | 'converting'
  | 'converted'
  | 'listed'
  | 'held'
  | 'failed';

export interface UnitRow {
  id: number;
  pair_key: string;
  kind: UnitKind;
  rel_path: string;
  entry_prefix: string;
  parent_id: number | null;
  source_file_id: number | null;
  signature: string;
  pages: number | null;
  bytes: number | null;
  first_seen_at: number;
  changed_at: number;
  seen_at: number;
  gone_at: number | null;
  meta_json: string;
  state: UnitState;
  detail: string | null;
  lease_until: number | null;
  attempts: number;
  source_sha256: string | null;
  source_size: number | null;
  epub_sha256: string | null;
  epub_size: number | null;
  cbz_sha256: string | null;
  cbz_size: number | null;
  result_json: string | null;
  identify_json: string | null;
  file_id: number | null;
  run_id: number | null;
}

export interface UnitMeta {
  titleHint?: string;
  /** Folder names from the source folder down to the book (for the names' facts). */
  chain?: string[];
  /** folder/mokuro/webpage/epub_folder: the files (rel paths) and their sizes. */
  files?: [string, number][];
  mokuroRel?: string;
  mokuroSize?: number;
  entry?: string;
  /** archive: a split set's later volumes (rel, size). */
  volumes?: [string, number][];
  /** archive: the book format the file is (CBZ, RAR, ZIP, 7Z…). */
  format?: string;
  /** A several-volume archive: its parts are their own units. */
  split?: number;
  /** folder/mokuro: the volume's extras (its non-volume subfolders' pictures, rel and size). */
  extras?: [string, number][];
  /** The extras compared with the volume's pages (extras.ts): the book waits until they are. */
  extrasDecided?: boolean;
  /** The extras the book gets (not already among its pages), by rel, in order. */
  extrasKept?: string[];
  /** Colour extras that take their black-and-white volume page's place (extra rel -> page rel). */
  extrasSwap?: { rel: string; page: string; bits: number }[];
  /** The extras already among its pages: the page (or half of a spread) and how close (bits). */
  extrasSame?: { rel: string; page: string | null; half: 'left' | 'right' | null; bits: number }[];
}

/** What the sidecar is handed. */
export interface ConvertJob {
  id: number;
  kind: 'pictures' | 'archive' | 'kindle' | 'webpage';
  /** The source's file name in the work folder (its extension says what it is). */
  name: string;
  size: number;
  title: string;
  /** webpage: the page calibre wrote, inside the folder's ZIP. */
  entry: string | null;
  timeoutSeconds: number;
  mokuroPagesMin: number;
  /** A folder of an archive with fewer pictures than this is not a volume of its own. */
  minPages: number;
}

/** One volume of a several-volume archive, as the sidecar made it. */
export interface ConvertPart {
  n: number;
  /** The folder inside the archive. */
  prefix: string;
  images: number;
  epubSha256: string;
  epubSize: number;
  cbzSha256: string;
  cbzSize: number;
}

export interface ConvertResult {
  outcome: 'converted' | 'listed' | 'drm' | 'failed';
  kind: string | null;
  method: string | null;
  detail: string | null;
  sourceSize: number | null;
  sourceSha256: string | null;
  sourceImages: number | null;
  sourceChars: number | null;
  epubChars: number | null;
  epubSha256: string | null;
  epubSize: number | null;
  ms: number;
  entries: number | null;
  parts?: ConvertPart[];
}

export class ConvertError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ConvertDeps {
  db: Database.Database;
  cacheDir: string;
  /** A catalog path in a pair (read only, under the sources mount). */
  sourcePath: (pairKey: string, rel: string) => string;
  reader: () => Stage3Reader;
  log?: (m: string) => void;
}

const BOOK_FORMATS_CONVERTED: Record<string, 'archive' | 'kindle'> = {
  CBZ: 'archive',
  CBR: 'archive',
  CB7: 'archive',
  AZW3: 'kindle',
  AZW: 'kindle',
  MOBI: 'kindle',
  PRC: 'kindle',
};
const ARCHIVE_EXT: Record<string, string> = {
  zip: 'ZIP',
  cbz: 'CBZ',
  rar: 'RAR',
  cbr: 'CBR',
  '7z': '7Z',
  cb7: 'CB7',
};
const OPEN: UnitState[] = ['waiting', 'queued', 'converting'];

/** The book format of an archive by its name (a split set by the name before .001). */
export function archiveFormat(rel: string): string {
  const base = rel.replace(/\.\d{3}$/i, '');
  const ext = /\.([A-Za-z0-9]+)$/.exec(base)?.[1]?.toLowerCase() ?? '';
  return ARCHIVE_EXT[ext] ?? 'ZIP';
}

/** The facts the check reads (the sidecar's result, or the server's own for an unpacked EPUB). */
function factsOf(r: ConvertResult, method: string, images: number | null): JobFacts {
  return {
    outcome: 'converted',
    kind: r.kind,
    method,
    detail: r.detail,
    sourceSize: r.sourceSize,
    sourceSha256: r.sourceSha256,
    sourceChars: r.sourceChars,
    epubChars: r.epubChars,
    sourceImages: images,
    epubSha256: r.epubSha256,
    epubSize: r.epubSize,
    ms: r.ms,
    entries: r.entries,
  };
}

export class ArrivalConversions {
  readonly root: string;
  private readonly log: (m: string) => void;

  constructor(private readonly deps: ConvertDeps) {
    this.root = path.join(deps.cacheDir, 'cleanup', 'arrivals-convert');
    this.log = deps.log ?? (() => {});
  }

  private get db() {
    return this.deps.db;
  }

  // ------------------------------------------------------------------ the store

  /** A unit's EPUB (or a part's, before its unit exists: `<job>-p<n>`). */
  storeFile(key: string, ext: 'epub' | 'cbz'): string {
    if (!/^\d+(-p\d+)?$/.test(key)) throw new ConvertError(400, 'bad_id', 'Bad id');
    return path.join(this.root, `${key}.${ext}`);
  }

  private async receiveFile(file: string, body: Readable, sha256: string, size: number) {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new ConvertError(400, 'bad_sha', 'Bad SHA-256');
    const tmp = `${file}.part`;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const hash = createHash('sha256');
    let bytes = 0;
    body.on('data', (c: Buffer) => {
      hash.update(c);
      bytes += c.length;
    });
    try {
      await pipeline(body, fs.createWriteStream(tmp));
    } catch (err) {
      await fsp.rm(tmp, { force: true });
      throw err;
    }
    if (hash.digest('hex') !== sha256 || (size > 0 && bytes !== size)) {
      await fsp.rm(tmp, { force: true });
      throw new ConvertError(400, 'incomplete', 'The file arrived incomplete or changed');
    }
    await fsp.rename(tmp, file);
  }

  private removeStored(id: number): void {
    for (const ext of ['epub', 'cbz'] as const)
      fs.rmSync(this.storeFile(String(id), ext), { force: true });
  }

  /** Bytes the store holds for books not added yet (the cache limit). */
  storedBytes(): number {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(u.epub_size, 0) + COALESCE(u.cbz_size, 0)), 0) AS n
         FROM calibre_arrival_units u WHERE u.gone_at IS NULL AND u.epub_sha256 IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM calibre_arrival_files f WHERE f.id = u.file_id
             AND f.outcome IN ('added', 'identical', 'duplicate', 'removed_by_you', 'undone'))`,
      )
      .get() as { n: number };
    return r.n;
  }

  /**
   * Store files of books that are added, copies or gone: deleted (a copy's EPUB is not needed;
   * an added book's is in Calibre). Returns how many were deleted.
   */
  prune(): number {
    const rows = this.db
      .prepare(
        `SELECT u.id FROM calibre_arrival_units u
         LEFT JOIN calibre_arrival_files f ON f.id = u.file_id
         WHERE u.epub_sha256 IS NOT NULL AND (u.gone_at IS NOT NULL
           OR f.outcome IN ('identical', 'duplicate', 'removed_by_you')
           OR (f.outcome = 'added' AND EXISTS (SELECT 1 FROM calibre_arrival_batch_items i
                JOIN calibre_arrival_batches b ON b.id = i.batch_id
                WHERE i.file_id = f.id AND b.kind = 'add' AND i.state = 'added' AND b.state = 'done')))`,
      )
      .all() as { id: number }[];
    let n = 0;
    for (const r of rows) {
      const any = ['epub', 'cbz'].some((e) =>
        fs.existsSync(this.storeFile(String(r.id), e as 'epub' | 'cbz')),
      );
      if (!any) continue;
      this.removeStored(r.id);
      n++;
    }
    return n;
  }

  // ------------------------------------------------------------------ planning

  /** The units of these pairs that are not finished (the run's phase waits for them). */
  open(pairKeys: string[]): { waiting: number; queued: number; converting: number; check: number } {
    if (!pairKeys.length) return { waiting: 0, queued: 0, converting: 0, check: 0 };
    const ph = pairKeys.map(() => '?').join(', ');
    const out = { waiting: 0, queued: 0, converting: 0, check: 0 };
    for (const r of this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state IN ('waiting', 'queued', 'converting') AND pair_key IN (${ph}) AND gone_at IS NULL
         GROUP BY state`,
      )
      .all(...pairKeys) as { state: 'waiting' | 'queued' | 'converting'; n: number }[])
      out[r.state] = r.n;
    out.check = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
           WHERE state = 'converted' AND pair_key IN (${ph}) AND gone_at IS NULL AND file_id IS NULL
             AND epub_sha256 IS NOT NULL`,
        )
        .get(...pairKeys) as { n: number }
    ).n;
    return out;
  }

  /** Units not settled yet that have settled now, made ready to convert. */
  release(pairKeys: string[], settleMs: number, now = Date.now()): number {
    if (!pairKeys.length) return 0;
    const ph = pairKeys.map(() => '?').join(', ');
    return this.db
      .prepare(
        `UPDATE calibre_arrival_units SET state = 'queued', detail = NULL, updated_at = ?
         WHERE state = 'waiting' AND pair_key IN (${ph}) AND gone_at IS NULL
           AND first_seen_at <= ? AND changed_at <= ?
           AND (json_extract(meta_json, '$.extras') IS NULL
             OR json_extract(meta_json, '$.extrasDecided') = 1)`,
      )
      .run(now, ...pairKeys, now - settleMs, now - settleMs).changes;
  }

  /** A unit retired: gone from the folder or changed (a new version replaces it). */
  private retire(u: { id: number; file_id: number | null }, now: number, why: string): void {
    this.db
      .prepare(
        `UPDATE calibre_arrival_units SET gone_at = ?, detail = COALESCE(detail, ?), lease_until = NULL,
           updated_at = ? WHERE id = ? OR parent_id = ?`,
      )
      .run(now, why, now, u.id, u.id);
    const files = this.db
      .prepare(
        `SELECT file_id FROM calibre_arrival_units WHERE (id = ? OR parent_id = ?) AND file_id IS NOT NULL`,
      )
      .all(u.id, u.id) as { file_id: number }[];
    // A book in Calibre keeps its row; one not added yet ('better' is also a better copy waiting
    // for its add) is gone with its source, never added from the store.
    for (const f of files)
      this.db
        .prepare(
          `UPDATE calibre_arrival_files SET gone_at = ? WHERE id = ? AND gone_at IS NULL
             AND outcome <> 'added'
             AND NOT EXISTS (SELECT 1 FROM calibre_arrival_batch_items i
                              WHERE i.file_id = calibre_arrival_files.id AND i.state = 'added')`,
        )
        .run(now, f.file_id);
  }

  /**
   * Plans the units of a pair from its catalog (picture folders, archives and Kindle files), in
   * slices. A held unit gets a review item (`addReview`).
   */
  async sync(
    pairKey: string,
    opts: {
      now?: number;
      settleMs: number;
      addReview: (key: string, unitId: number, detail: Record<string, unknown>) => void;
      sliceMs?: number;
    },
  ): Promise<{ units: number; added: number; retired: number }> {
    const now = opts.now ?? Date.now();
    const s = getSettings(this.db).convert;
    const sl = new Slicer({ sliceMs: opts.sliceMs });
    sl.part('convert: read the folder');
    const files: UnitFile[] = [];
    await forEachPage<{ rel_path: string; size: number; mtime_ms: number; first_seen_at: number }>(
      sl,
      (limit, last) =>
        this.db
          .prepare(
            `SELECT rel_path, size, mtime_ms, first_seen_at FROM calibre_arrival_files
             INDEXED BY calibre_arrival_files_path
             WHERE pair_key = ? AND rel_path > ? AND kind = 'other' AND gone_at IS NULL
               AND archive_id IS NULL AND unit_id IS NULL
             ORDER BY rel_path LIMIT ?`,
          )
          .all(pairKey, last?.rel_path ?? '', limit) as {
          rel_path: string;
          size: number;
          mtime_ms: number;
          first_seen_at: number;
        }[],
      (r) => {
        files.push({
          rel: r.rel_path,
          size: r.size,
          mtime: r.mtime_ms,
          firstSeen: r.first_seen_at,
        });
      },
    );
    sl.part('convert: plan the books');
    await sl.turn();
    const planned = await planUnits(files, s.minPages, () => sl.maybeTurn());
    files.length = 0;
    await sl.turn();
    sl.part('convert: write the books');
    const live = new Map<
      string,
      { id: number; signature: string; file_id: number | null; state: UnitState }
    >();
    for (const r of this.db
      .prepare(
        `SELECT id, kind, rel_path, entry_prefix, signature, file_id, state FROM calibre_arrival_units
         INDEXED BY calibre_arrival_units_pair WHERE pair_key = ? AND gone_at IS NULL AND parent_id IS NULL`,
      )
      .all(pairKey) as {
      id: number;
      kind: string;
      rel_path: string;
      entry_prefix: string;
      signature: string;
      file_id: number | null;
      state: UnitState;
    }[])
      live.set(`${r.kind}|${r.rel_path}|${r.entry_prefix}`, r);
    let added = 0;
    let retired = 0;
    const seen = new Set<string>();
    const insert = this.db.prepare(
      `INSERT INTO calibre_arrival_units (pair_key, kind, rel_path, source_file_id, signature, pages,
         bytes, first_seen_at, changed_at, seen_at, meta_json, state, detail, created_at, updated_at)
       VALUES (@pair, @kind, @rel, @source, @sig, @pages, @bytes, @first, @changed, @now, @meta,
         @state, @detail, @now, @now)
       ON CONFLICT (pair_key, kind, rel_path, entry_prefix, signature) DO UPDATE SET
         gone_at = NULL, seen_at = excluded.seen_at, updated_at = excluded.updated_at
       RETURNING id`,
    );
    const seenStmt = this.db.prepare('UPDATE calibre_arrival_units SET seen_at = ? WHERE id = ?');
    const upsert = (
      kind: UnitKind,
      rel: string,
      sig: string,
      row: {
        source: number | null;
        pages: number | null;
        bytes: number | null;
        first: number;
        changed: number;
        meta: UnitMeta;
        state: UnitState;
        detail: string | null;
        review?: Record<string, unknown>;
      },
    ) => {
      const key = `${kind}|${rel}|`;
      seen.add(key);
      const old = live.get(key);
      if (old && old.signature === sig) {
        seenStmt.run(now, old.id);
        return;
      }
      if (old) {
        this.retire(old, now, 'Changed: looked at again as a new version');
        this.removeStored(old.id);
        retired++;
      }
      // A volume with extras waits until they are compared with its pages (decideExtras).
      const ready =
        row.state === 'waiting' &&
        !row.meta.extras &&
        settled({ first_seen_at: row.first, mtime_ms: row.changed }, now, opts.settleMs);
      const r = insert.get({
        pair: pairKey,
        kind,
        rel,
        source: row.source,
        sig,
        pages: row.pages,
        bytes: row.bytes,
        first: row.first,
        changed: row.changed,
        now,
        meta: JSON.stringify(row.meta),
        state: ready ? 'queued' : row.state,
        detail: ready ? null : row.detail,
      }) as { id: number };
      added++;
      if (row.state === 'held' && row.review) opts.addReview(`convert:${r.id}`, r.id, row.review);
    };
    const tx = (fn: () => void) => this.db.transaction(fn)();
    let i = 0;
    for (const u of planned) {
      tx(() => upsertPlanned(u));
      if (++i % 50 === 0) await sl.maybeTurn();
    }
    function chainOf(rel: string): string[] {
      return rel.split('/').filter(Boolean);
    }
    function upsertPlanned(u: PlannedUnit) {
      const state: UnitState = u.listed ? 'listed' : u.hold ? 'held' : 'waiting';
      const holdText =
        u.hold === 'nested'
          ? 'Pictures of its own and folders of pictures inside: look at it before it is converted'
          : u.hold === 'order'
            ? 'Its pages’ names give no order: look at it before it is converted'
            : u.hold === 'webpage'
              ? 'A saved web page (calibre’s HTML output): converted, then looked at before it is added'
              : null;
      // A saved web page is converted first and held before its add (stop 0).
      const st: UnitState = u.hold === 'webpage' ? 'waiting' : state;
      const meta: UnitMeta = {
        titleHint: u.titleHint,
        chain: chainOf(u.rel),
        files: u.files,
        ...(u.mokuroRel ? { mokuroRel: u.mokuroRel, mokuroSize: u.mokuroSize } : {}),
        ...(u.entry ? { entry: u.entry } : {}),
        ...(u.extras ? { extras: u.extras } : {}),
      };
      upsert(u.kind, u.rel, u.signature, {
        source: null,
        pages: u.pages,
        bytes: u.bytes,
        first: u.firstSeen,
        changed: u.changedAt,
        meta,
        state: st,
        detail:
          u.listed ??
          holdText ??
          'Waiting to settle (looked at once unchanged for the settle time)',
        review:
          st === 'held'
            ? { rel: u.rel, title: u.titleHint, pages: u.pages, hold: u.hold }
            : undefined,
      });
    }
    // Archives the archives phase found without an EPUB, CBZ/CBR/CB7 and Kindle files.
    sl.part('convert: archives and Kindle files');
    const fileRows = this.db
      .prepare(
        `SELECT f.id, f.rel_path, f.size, f.mtime_ms, f.first_seen_at, f.kind, f.format, f.outcome,
           a.state AS archive_state, a.volumes_json
         FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_outcome
         LEFT JOIN calibre_arrival_archives a ON a.pair_key = f.pair_key AND a.rel_path = f.rel_path
         WHERE f.outcome IN ('pending', 'not_imported', 'skipped') AND f.pair_key = ? AND f.gone_at IS NULL
           AND f.archive_id IS NULL AND f.unit_id IS NULL AND f.kind IN ('book', 'archive')`,
      )
      .all(pairKey) as {
      id: number;
      rel_path: string;
      size: number;
      mtime_ms: number;
      first_seen_at: number;
      kind: string;
      format: string;
      outcome: string;
      archive_state: string | null;
      volumes_json: string | null;
    }[];
    const markSource = this.db.prepare(
      `UPDATE calibre_arrival_files SET outcome = 'skipped', detail = ?, decided_at = ? WHERE id = ?`,
    );
    for (const f of fileRows) {
      let kind: 'archive' | 'kindle' | null = null;
      if (f.kind === 'book') kind = BOOK_FORMATS_CONVERTED[f.format] ?? null;
      // An archive without an EPUB, or one bsdtar can't read (solid RARs: "RAR solid archive
      // support unavailable"; names in two encodings): calibre's own readers try it (stop 0).
      else if (
        f.kind === 'archive' &&
        ['no_books', 'not_archive', 'failed', 'names'].includes(f.archive_state ?? '')
      )
        kind = 'archive';
      if (!kind) continue;
      const vols = f.volumes_json
        ? (JSON.parse(f.volumes_json) as { rel: string; size: number; mtimeMs: number }[])
        : [];
      const sig = [
        `${f.size}:${f.mtime_ms}`,
        ...vols.map((v) => `${v.rel}:${v.size}:${v.mtimeMs}`),
      ].join('|');
      const changed = Math.max(f.mtime_ms, ...vols.map((v) => v.mtimeMs));
      const meta: UnitMeta = {
        titleHint: f.rel_path
          .slice(f.rel_path.lastIndexOf('/') + 1)
          .replace(/\.\d{3}$/i, '')
          .replace(/\.[A-Za-z0-9]+$/, ''),
        chain: chainOf(f.rel_path),
        format:
          kind === 'archive'
            ? f.kind === 'book'
              ? f.format
              : archiveFormat(f.rel_path)
            : f.format,
        ...(vols.length ? { volumes: vols.map((v) => [v.rel, v.size] as [string, number]) } : {}),
      };
      tx(() => {
        upsert(kind!, f.rel_path, sig, {
          source: f.id,
          pages: null,
          bytes: f.size + vols.reduce((a, v) => a + v.size, 0),
          first: f.first_seen_at,
          changed,
          meta,
          state: 'waiting',
          detail: 'Waiting to settle (looked at once unchanged for the settle time)',
        });
        markSource.run('Converted on import (see Picture books)', now, f.id);
      });
      await sl.maybeTurn();
    }
    // Units no longer in the folder (or whose source file is gone): retired.
    const keepFile = this.db.prepare('SELECT gone_at FROM calibre_arrival_files WHERE id = ?');
    for (const [key, u] of live) {
      const [kind] = key.split('|');
      if (kind === 'archive' || kind === 'kindle') {
        const src = this.db
          .prepare('SELECT source_file_id FROM calibre_arrival_units WHERE id = ?')
          .get(u.id) as { source_file_id: number | null };
        const g = src.source_file_id
          ? (keepFile.get(src.source_file_id) as { gone_at: number | null } | undefined)
          : undefined;
        if (g && g.gone_at === null) continue;
      } else if (seen.has(key)) continue;
      tx(() => this.retire(u, now, 'No longer in the folder'));
      this.removeStored(u.id);
      retired++;
    }
    this.log(`New arrivals: ${pairKey}: ${planned.length} picture books planned; ${sl.summary()}`);
    return { units: planned.length, added, retired };
  }

  // ------------------------------------------------------------------ the sidecar's jobs

  /** Leases run out: the job is handed out again, or failed after its last try. */
  expireLeases(now = Date.now()): number {
    const f = getSettings(this.db).formats;
    const rows = this.db
      .prepare(
        `SELECT id, attempts FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state = 'converting' AND lease_until < ?`,
      )
      .all(now) as { id: number; attempts: number }[];
    for (const r of rows)
      this.db
        .prepare(
          `UPDATE calibre_arrival_units SET state = ?, lease_until = NULL, detail = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          r.attempts >= f.maxAttempts ? 'failed' : 'queued',
          r.attempts >= f.maxAttempts
            ? 'The conversion was not heard of again (it took too long, or the sidecar stopped)'
            : null,
          now,
          r.id,
        );
    return rows.length;
  }

  /** The next conversion for the sidecar (one at a time), among these pairs' units. */
  claim(pairKeys: string[], now = Date.now()): ConvertJob | null {
    if (!pairKeys.length) return null;
    this.expireLeases(now);
    const ph = pairKeys.map(() => '?').join(', ');
    if (
      this.db
        .prepare(
          `SELECT 1 FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
           WHERE state = 'converting' AND lease_until >= ? LIMIT 1`,
        )
        .get(now)
    )
      return null;
    const s = getSettings(this.db);
    if (this.storedBytes() > s.convert.cacheMaxGB * 1024 ** 3) return null;
    const u = this.db
      .prepare(
        `SELECT * FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state = 'queued' AND pair_key IN (${ph}) AND gone_at IS NULL
           AND kind IN ('folder', 'mokuro', 'webpage', 'archive', 'kindle')
         ORDER BY id LIMIT 1`,
      )
      .get(...pairKeys) as UnitRow | undefined;
    if (!u) return null;
    const lease = s.formats.jobLeaseMinutes * 60_000;
    this.db
      .prepare(
        `UPDATE calibre_arrival_units SET state = 'converting', lease_until = ?, attempts = attempts + 1,
           detail = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(now + lease, now, u.id);
    const meta = JSON.parse(u.meta_json) as UnitMeta;
    const src = this.sourceOf(u);
    return {
      id: u.id,
      kind:
        u.kind === 'archive'
          ? 'archive'
          : u.kind === 'kindle'
            ? 'kindle'
            : u.kind === 'webpage'
              ? 'webpage'
              : 'pictures',
      name: src.name,
      size: src.size,
      title: meta.titleHint ?? '',
      entry: u.kind === 'webpage' && meta.entry ? meta.entry.slice(u.rel_path.length + 1) : null,
      timeoutSeconds: s.formats.convertTimeoutSeconds,
      mokuroPagesMin: s.formats.mokuroPagesMin,
      minPages: s.convert.minPages,
    };
  }

  private unit(id: number): UnitRow {
    const u = this.db.prepare('SELECT * FROM calibre_arrival_units WHERE id = ?').get(id) as
      | UnitRow
      | undefined;
    if (!u) throw new ConvertError(404, 'no_unit', 'No such book');
    return u;
  }

  private converting(id: number): UnitRow {
    const u = this.unit(id);
    if (u.state !== 'converting' || u.gone_at !== null)
      throw new ConvertError(409, 'not_converting', 'The book is not being converted');
    return u;
  }

  alive(id: number, now = Date.now()): void {
    this.converting(id);
    const lease = getSettings(this.db).formats.jobLeaseMinutes * 60_000;
    this.db
      .prepare('UPDATE calibre_arrival_units SET lease_until = ?, updated_at = ? WHERE id = ?')
      .run(now + lease, now, id);
  }

  /**
   * The settled volumes with extras not yet compared: each volume's pages and its extras hashed
   * (read under the disk lock, by the caller), the extras already among its pages set aside
   * (extras.ts; never one that can't be shown to be there). Returns how many were decided.
   */
  async decideExtras(
    pairKeys: string[],
    settleMs: number,
    shouldStop: () => boolean,
    now = Date.now(),
  ): Promise<number> {
    if (!pairKeys.length) return 0;
    const ph = pairKeys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state = 'waiting' AND pair_key IN (${ph}) AND gone_at IS NULL
           AND first_seen_at <= ? AND changed_at <= ?
           AND json_extract(meta_json, '$.extras') IS NOT NULL
           AND json_extract(meta_json, '$.extrasDecided') IS NULL`,
      )
      .all(...pairKeys, now - settleMs, now - settleMs) as UnitRow[];
    const cs = getSettings(this.db).convert;
    const sameBits = cs.extraSameBits;
    let n = 0;
    for (const u of rows) {
      if (shouldStop()) break;
      const meta = JSON.parse(u.meta_json) as UnitMeta;
      const read = async (list: [string, number][]): Promise<PageHashes[] | null> => {
        const out: PageHashes[] = [];
        for (const [rel, size] of list) {
          const file = this.deps.sourcePath(u.pair_key, rel);
          const buf = await fs.promises.readFile(file).catch(() => null);
          // Changed or gone since it was looked at: the next look makes a new version.
          if (!buf || buf.length !== size) return null;
          out.push(await pageHashes(buf));
          if (shouldStop()) return null;
        }
        return out;
      };
      const volume = await read(meta.files ?? []);
      const extras = volume ? await read(meta.extras ?? []) : null;
      if (!volume || !extras) continue;
      const d = extraPages(volume, extras, sameBits, {
        swapBits: cs.colourSwapBits,
        chroma: cs.colourChroma,
        bwChroma: cs.bwChroma,
      });
      const files = meta.files ?? [];
      const ex = meta.extras ?? [];
      const next: UnitMeta = {
        ...meta,
        extrasDecided: true,
        extrasKept: d.keep.map((i) => ex[i][0]),
        extrasSwap: d.swap.map((x) => ({
          rel: ex[x.index][0],
          page: files[x.page][0],
          bits: x.bits,
        })),
        extrasSame: d.same.map((m) => ({
          rel: ex[m.index][0],
          page: m.page === null ? null : files[m.page][0],
          half: m.half,
          bits: m.bits ?? 0,
        })),
      };
      const kept = d.keep.map((i) => ex[i]);
      this.db
        .prepare(
          `UPDATE calibre_arrival_units SET meta_json = ?, pages = ?, bytes = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          JSON.stringify(next),
          files.length + kept.length,
          [...files, ...kept].reduce((a, [, b]) => a + b, 0),
          now,
          u.id,
        );
      n++;
    }
    return n;
  }

  /**
   * What a unit's source is for the sidecar: its name, size and how to stream it. `original`: the
   * format kept beside the EPUB, a volume's every picture with all its extras (the conversion's
   * source has only the extras not already among its pages).
   */
  sourceOf(
    u: UnitRow,
    original = false,
  ): {
    name: string;
    size: number;
    contentType: string;
    write: (out: Writable, shouldStop?: () => boolean) => Promise<void>;
  } {
    const meta = JSON.parse(u.meta_json) as UnitMeta;
    const pathOf = (rel: string) => this.deps.sourcePath(u.pair_key, rel);
    // Each file's size, checked off the main thread (a book's every picture on a busy disk1 held
    // it 1.3 s: the server's stalls, part 7, 2026-11-30).
    const statSize = async (file: string, want: number) => {
      const st = await fs.promises.stat(file);
      if (st.size !== want)
        throw new ConvertError(409, 'changed', 'The folder changed since it was looked at');
    };
    if (u.kind === 'archive' || u.kind === 'kindle') {
      const parts: [string, number][] = [
        [u.rel_path, (u.bytes ?? 0) - (meta.volumes ?? []).reduce((a, [, n]) => a + n, 0)],
        ...(meta.volumes ?? []),
      ];
      const ext =
        u.kind === 'kindle'
          ? (meta.format ?? 'AZW3').toLowerCase()
          : (meta.format ?? archiveFormat(u.rel_path)).toLowerCase();
      return {
        name: `source.${ext}`,
        size: u.bytes ?? 0,
        contentType: 'application/octet-stream',
        write: async (out) => {
          for (const [rel, size] of parts) {
            const file = pathOf(rel);
            await statSize(file, size);
            await pipeline(fs.createReadStream(file), out, { end: false });
          }
        },
      };
    }
    const kept = new Set(meta.extrasKept ?? []);
    // The book: a colour page in its black-and-white page's place, then the new extras. The
    // original: every picture as it is, extras after.
    const swapOf = new Map((original ? [] : (meta.extrasSwap ?? [])).map((x) => [x.page, x.rel]));
    const sizeOf = new Map((meta.extras ?? []).map(([rel, size]) => [rel, size]));
    const files: [string, number][] = [
      ...(meta.files ?? []).map(([rel, size]): [string, number] => {
        const c = swapOf.get(rel);
        return c ? [c, sizeOf.get(c) ?? 0] : [rel, size];
      }),
      ...(meta.extras ?? []).filter(([rel]) => original || kept.has(rel)),
    ];
    const base = u.kind === 'webpage' ? u.rel_path : null;
    const entries: ZipEntry[] = files.map(([rel, size], i) => ({
      name:
        base !== null
          ? rel.slice(base.length + 1)
          : // Pictures by their own names, in page order: a number before each keeps the order
            // for any reader of the CBZ (names in two folders can repeat: images/ under a book).
            `${String(i + 1).padStart(4, '0')}-${rel.slice(rel.lastIndexOf('/') + 1)}`,
      file: pathOf(rel),
      size,
    }));
    return {
      name: u.kind === 'webpage' ? 'source.zip' : 'source.cbz',
      size: storedZipSize(entries),
      contentType: 'application/zip',
      write: async (out, shouldStop) => {
        for (const e of entries) await statSize(e.file!, e.size);
        await writeStoredZip(entries, out, { shouldStop });
      },
    };
  }

  /**
   * 12b: a picture folder's first `front` and last `back` pages from its source (the converted
   * EPUB of a book held before 12b is gone), named 0001.jpg… by their place in the book. Only
   * folders and mokuro volumes (archives, web pages and Kindle files have no page list here).
   */
  async sourcePages(
    u: UnitRow,
    front: number,
    back: number,
  ): Promise<{ name: string; data: Buffer }[]> {
    if (u.kind !== 'folder' && u.kind !== 'mokuro') return [];
    const files = (JSON.parse(u.meta_json) as UnitMeta).files ?? [];
    const picks = new Set<number>();
    for (let i = 0; i < Math.min(front, files.length); i++) picks.add(i);
    for (let i = Math.max(0, files.length - back); i < files.length; i++) picks.add(i);
    const out: { name: string; data: Buffer }[] = [];
    for (const i of [...picks].sort((a, b) => a - b)) {
      const [rel, size] = files[i];
      const data = await fs.promises.readFile(this.deps.sourcePath(u.pair_key, rel));
      if (data.length !== size)
        throw new ConvertError(409, 'changed', 'The folder changed since it was looked at');
      const ext = (/\.([a-z]+)$/i.exec(rel)?.[1] ?? 'jpg').toLowerCase().replace('jpeg', 'jpg');
      out.push({ name: `${String(i + 1).padStart(4, '0')}.${ext}`, data });
    }
    return out;
  }

  /** The job's source, streamed (only while it is being converted). */
  jobSource(id: number) {
    return this.sourceOf(this.converting(id));
  }

  /** The EPUB (part 0, or one volume of an archive) and a volume's CBZ, uploaded by the sidecar. */
  async receive(
    id: number,
    part: number | null,
    what: 'epub' | 'cbz',
    body: Readable,
    sha256: string,
    size: number,
  ): Promise<void> {
    this.converting(id);
    if (part === null && what === 'cbz')
      throw new ConvertError(400, 'bad_part', 'A CBZ is a volume’s');
    await this.receiveFile(
      this.storeFile(part === null ? String(id) : `${id}-p${part}`, what),
      body,
      sha256,
      size,
    );
  }

  /** The sidecar's result: converted (one EPUB or one per volume), listed, locked or failed. */
  finish(id: number, r: ConvertResult, now = Date.now()): void {
    const u = this.converting(id);
    const f = getSettings(this.db).formats;
    const base = {
      lease_until: null,
      source_sha256: r.sourceSha256,
      source_size: r.sourceSize,
      result_json: JSON.stringify(r),
    };
    const set = (state: UnitState, detail: string | null, extra: Record<string, unknown> = {}) => {
      const fields = { ...base, ...extra, state, detail, updated_at: now };
      const keys = Object.keys(fields);
      this.db
        .prepare(
          `UPDATE calibre_arrival_units SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`,
        )
        .run({ ...fields, id });
    };
    if (r.outcome === 'failed') {
      if (u.attempts < f.maxAttempts) set('queued', `Tried again: ${r.detail ?? 'failed'}`);
      else {
        set('failed', r.detail ?? 'The conversion failed');
        this.sourceNotImported(u, `Could not be converted: ${r.detail ?? 'failed'}`, now);
      }
      return;
    }
    if (r.outcome === 'listed' || r.outcome === 'drm') {
      const why = r.outcome === 'drm' ? 'Locked with DRM' : (r.detail ?? 'Not a picture book');
      set('listed', why);
      this.sourceNotImported(u, why, now);
      return;
    }
    const parts = r.parts ?? [];
    if (parts.length >= 2) {
      // One unit per volume folder of the archive; the archive itself is no book.
      const meta = JSON.parse(u.meta_json) as UnitMeta;
      this.db.transaction(() => {
        for (const p of parts) {
          const childMeta: UnitMeta = {
            titleHint: p.prefix.split('/').filter(Boolean).pop() ?? meta.titleHint,
            chain: [...(meta.chain ?? []), ...p.prefix.split('/').filter(Boolean)],
          };
          const child = this.db
            .prepare(
              `INSERT INTO calibre_arrival_units (pair_key, kind, rel_path, entry_prefix, parent_id,
                 signature, pages, bytes, first_seen_at, changed_at, seen_at, meta_json, state, detail,
                 epub_sha256, epub_size, cbz_sha256, cbz_size, result_json, created_at, updated_at)
               VALUES (?, 'archive_part', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'converted', NULL, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (pair_key, kind, rel_path, entry_prefix, signature) DO UPDATE SET
                 gone_at = NULL, parent_id = excluded.parent_id, state = 'converted',
                 epub_sha256 = excluded.epub_sha256, epub_size = excluded.epub_size,
                 cbz_sha256 = excluded.cbz_sha256, cbz_size = excluded.cbz_size,
                 result_json = excluded.result_json, file_id = NULL, updated_at = excluded.updated_at
               RETURNING id`,
            )
            .get(
              u.pair_key,
              u.rel_path,
              p.prefix,
              id,
              u.signature,
              p.images,
              p.cbzSize,
              u.first_seen_at,
              u.changed_at,
              now,
              JSON.stringify(childMeta),
              p.epubSha256,
              p.epubSize,
              p.cbzSha256,
              p.cbzSize,
              JSON.stringify({ ...r, parts: undefined, sourceImages: p.images, method: 'comic' }),
              now,
              now,
            ) as { id: number };
          for (const ext of ['epub', 'cbz'] as const) {
            const from = this.storeFile(`${id}-p${p.n}`, ext);
            if (fs.existsSync(from)) fs.renameSync(from, this.storeFile(String(child.id), ext));
          }
        }
        meta.split = parts.length;
        this.db
          .prepare('UPDATE calibre_arrival_units SET meta_json = ? WHERE id = ?')
          .run(JSON.stringify(meta), id);
        set('converted', `${parts.length} volumes: each its own book`);
      })();
      return;
    }
    if (!r.epubSha256 || !fs.existsSync(this.storeFile(String(id), 'epub'))) {
      set('failed', 'The EPUB did not arrive');
      return;
    }
    set('converted', null, {
      epub_sha256: r.epubSha256,
      epub_size: r.epubSize,
      pages: u.pages ?? r.sourceImages,
    });
  }

  /** A unit that is no book (or failed for good): its source file back on "Not imported". */
  private sourceNotImported(u: UnitRow, why: string, now: number): void {
    if (!u.source_file_id) return;
    this.db
      .prepare(
        `UPDATE calibre_arrival_files SET outcome = 'not_imported', detail = ?, decided_at = ?
         WHERE id = ? AND outcome = 'skipped'`,
      )
      .run(why.slice(0, 300), now, u.source_file_id);
  }

  // ------------------------------------------------------------------ the server's own work

  /**
   * Unpacked EPUBs zipped back (no conversion): the files of the folder, `mimetype` first and a
   * container.xml naming the package document when the folder lacks one. One at a time.
   */
  async buildEpubFolders(
    pairKeys: string[],
    shouldStop: () => boolean,
    now = Date.now(),
  ): Promise<number> {
    if (!pairKeys.length) return 0;
    const ph = pairKeys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state = 'queued' AND pair_key IN (${ph}) AND gone_at IS NULL AND kind = 'epub_folder'`,
      )
      .all(...pairKeys) as UnitRow[];
    let n = 0;
    for (const u of rows) {
      if (shouldStop()) break;
      const meta = JSON.parse(u.meta_json) as UnitMeta;
      const files = meta.files ?? [];
      const inside = (rel: string) => rel.slice(u.rel_path.length + 1);
      const opf = inside(meta.entry ?? '');
      const entries: ZipEntry[] = [
        { name: 'mimetype', data: Buffer.from('application/epub+zip'), size: 20 },
      ];
      if (!files.some(([f]) => inside(f).toLowerCase() === 'meta-inf/container.xml')) {
        const c = containerXml(opf);
        entries.push({ name: 'META-INF/container.xml', data: c, size: c.length });
      }
      for (const [rel, size] of files) {
        const name = inside(rel);
        if (name === 'mimetype') continue;
        entries.push({ name, file: this.deps.sourcePath(u.pair_key, rel), size });
      }
      const file = this.storeFile(String(u.id), 'epub');
      await fsp.mkdir(path.dirname(file), { recursive: true });
      const hash = createHash('sha256');
      let size = 0;
      try {
        const pass = new PassThrough();
        pass.on('data', (c: Buffer) => {
          hash.update(c);
          size += c.length;
        });
        const done = pipeline(pass, fs.createWriteStream(`${file}.part`));
        await writeStoredZip(entries, pass, { shouldStop });
        pass.end();
        await done;
        await fsp.rename(`${file}.part`, file);
      } catch (err) {
        await fsp.rm(`${file}.part`, { force: true });
        const why =
          err instanceof ZipWriteError
            ? err.message
            : `Could not be read: ${(err as Error).message}`;
        this.db
          .prepare(
            `UPDATE calibre_arrival_units SET state = 'failed', detail = ?, updated_at = ? WHERE id = ?`,
          )
          .run(why.slice(0, 300), now, u.id);
        continue;
      }
      const r: ConvertResult = {
        outcome: 'converted',
        kind: 'epub-folder',
        method: 'extract',
        detail: 'An unpacked EPUB zipped back',
        sourceSize: u.bytes,
        sourceSha256: null,
        sourceImages: u.pages,
        sourceChars: null,
        epubChars: null,
        epubSha256: hash.digest('hex'),
        epubSize: size,
        ms: 0,
        entries: files.length,
      };
      this.db
        .prepare(
          `UPDATE calibre_arrival_units SET state = 'converted', epub_sha256 = ?, epub_size = ?,
             result_json = ?, detail = NULL, updated_at = ? WHERE id = ?`,
        )
        .run(r.epubSha256, r.epubSize, JSON.stringify(r), now, u.id);
      n++;
    }
    return n;
  }

  /**
   * Converted books not checked yet: checked (the reader's own import, every picture on a page),
   * and a book that passes gets its catalog file. Returns how many were checked.
   */
  async checkConverted(
    pairKeys: string[],
    shouldStop: () => boolean,
    limit = 20,
    now = Date.now(),
  ): Promise<number> {
    if (!pairKeys.length) return 0;
    const ph = pairKeys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM calibre_arrival_units INDEXED BY calibre_arrival_units_state
         WHERE state = 'converted' AND pair_key IN (${ph}) AND gone_at IS NULL AND file_id IS NULL
           AND epub_sha256 IS NOT NULL
         ORDER BY id LIMIT ?`,
      )
      .all(...pairKeys, limit) as UnitRow[];
    const s = getSettings(this.db).formats;
    let n = 0;
    for (const u of rows) {
      if (shouldStop()) break;
      const file = this.storeFile(String(u.id), 'epub');
      const r = JSON.parse(u.result_json ?? '{}') as ConvertResult;
      const method =
        u.kind === 'kindle'
          ? 'convert'
          : u.kind === 'webpage'
            ? 'html'
            : u.kind === 'epub_folder'
              ? 'extract'
              : 'comic';
      let check: CheckResult;
      if (!fs.existsSync(file))
        check = {
          ok: false,
          reason: 'The converted EPUB is missing from the server’s cache',
          readerChars: null,
          chapters: null,
          epubImages: null,
          textShare: null,
          group: 'picture',
          ms: 0,
        };
      else
        check = await checkEpub(
          file,
          factsOf(r, method, r.sourceImages ?? u.pages),
          this.deps.reader(),
          s,
        );
      n++;
      if (!check.ok) {
        this.db
          .prepare(
            `UPDATE calibre_arrival_units SET state = ?, detail = ?, result_json = json_set(COALESCE(result_json, '{}'), '$.check', json(?)),
               updated_at = ? WHERE id = ?`,
          )
          .run(
            check.listedAs ? 'listed' : 'failed',
            check.reason ?? 'The check failed',
            JSON.stringify(check),
            now,
            u.id,
          );
        this.sourceNotImported(u, check.reason ?? 'The converted book failed its check', now);
        this.removeStored(u.id);
        continue;
      }
      const meta = JSON.parse(u.meta_json) as UnitMeta;
      const names = bookNames(meta.chain ?? []);
      const st = fs.statSync(file);
      this.db.transaction(() => {
        const fileId = Number(
          this.db
            .prepare(
              `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at,
                 kind, format, sha256, hashed_at, outcome, unit_id, facts_json)
               VALUES (?, ?, ?, ?, ?, ?, 'epub', ?, ?, ?, 'pending', ?, ?)`,
            )
            .run(
              u.pair_key,
              `${CONVERTED}/${u.id}.epub`,
              st.size,
              Math.round(st.mtimeMs),
              u.first_seen_at,
              now,
              `EPUB (converted from ${u.kind === 'kindle' ? 'a Kindle file' : u.kind === 'epub_folder' ? 'an unpacked EPUB' : 'pictures'})`,
              u.epub_sha256,
              now,
              u.id,
              JSON.stringify({ names }),
            ).lastInsertRowid,
        );
        this.db
          .prepare(
            `UPDATE calibre_arrival_units SET file_id = ?, identify_json = ?,
               result_json = json_set(COALESCE(result_json, '{}'), '$.check', json(?)), updated_at = ? WHERE id = ?`,
          )
          .run(fileId, JSON.stringify({ names }), JSON.stringify(check), now, u.id);
      })();
    }
    return n;
  }

  /** The unit a catalog file was converted from (null: an ordinary file). */
  unitOfFile(fileId: number): UnitRow | null {
    return (
      (this.db.prepare('SELECT * FROM calibre_arrival_units WHERE file_id = ?').get(fileId) as
        | UnitRow
        | undefined) ?? null
    );
  }

  /** A converted book's names (title, volume, people) as identify decided them. */
  /** Plan 2 Q: the names read afresh from the folder and file names (never the stored ones). */
  freshNamesOf(u: UnitRow): NameFacts & { series: string | null } {
    return bookNames((JSON.parse(u.meta_json) as UnitMeta).chain ?? []);
  }

  namesOf(u: UnitRow): NameFacts & { series: string | null } {
    const ident = u.identify_json
      ? (JSON.parse(u.identify_json) as { names?: NameFacts & { series: string | null } })
      : {};
    return ident.names ?? bookNames((JSON.parse(u.meta_json) as UnitMeta).chain ?? []);
  }

  // ------------------------------------------------------------------ the formats added with a book

  /**
   * The formats a converted book keeps beside its EPUB (decided): the archive itself, or for a
   * folder (and a volume of an archive) a CBZ of its pictures; a mokuro volume's .mokuro too.
   */
  extraFormats(fileId: number): { n: number; name: string; size: number; sha256: string | null }[] {
    const u = this.unitOfFile(fileId);
    if (!u) return [];
    const meta = JSON.parse(u.meta_json) as UnitMeta;
    const out: { n: number; name: string; size: number; sha256: string | null }[] = [];
    if (u.kind === 'archive_part')
      out.push({ n: 1, name: 'book.cbz', size: u.cbz_size ?? 0, sha256: u.cbz_sha256 });
    else if (u.kind === 'archive' || u.kind === 'kindle') {
      const ext = (meta.format ?? archiveFormat(u.rel_path)).toLowerCase();
      out.push({
        n: 1,
        name: `book.${ext}`,
        size: u.source_size ?? u.bytes ?? 0,
        sha256: u.source_sha256,
      });
    } else if ((u.kind === 'folder' || u.kind === 'mokuro') && meta.extras?.length)
      // Every picture, extras too (its own stored CBZ, made again for the add).
      out.push({ n: 1, name: 'book.cbz', size: this.sourceOf(u, true).size, sha256: null });
    else if (u.kind === 'folder' || u.kind === 'mokuro')
      out.push({ n: 1, name: 'book.cbz', size: u.source_size ?? 0, sha256: u.source_sha256 });
    else if (u.kind === 'webpage')
      out.push({ n: 1, name: 'book.zip', size: u.source_size ?? 0, sha256: u.source_sha256 });
    if (u.kind === 'mokuro' && meta.mokuroRel)
      out.push({ n: 2, name: 'book.mokuro', size: meta.mokuroSize ?? 0, sha256: null });
    return out.filter((x) => x.size > 0);
  }

  /** One of those formats, streamed for the sidecar's add (read only). */
  formatSource(
    fileId: number,
    n: number,
  ): { size: number; write: (out: Writable) => Promise<void> } {
    const u = this.unitOfFile(fileId);
    if (!u) throw new ConvertError(404, 'no_unit', 'Not a converted book');
    const meta = JSON.parse(u.meta_json) as UnitMeta;
    if (n === 2) {
      if (u.kind !== 'mokuro' || !meta.mokuroRel)
        throw new ConvertError(404, 'no_format', 'No such format');
      const file = this.deps.sourcePath(u.pair_key, meta.mokuroRel);
      const size = fs.statSync(file).size;
      return { size, write: (out) => pipeline(fs.createReadStream(file), out, { end: false }) };
    }
    if (n !== 1) throw new ConvertError(404, 'no_format', 'No such format');
    if (u.kind === 'archive_part') {
      const file = this.storeFile(String(u.id), 'cbz');
      if (!fs.existsSync(file))
        throw new ConvertError(404, 'no_format', 'The volume’s CBZ is gone from the cache');
      return {
        size: fs.statSync(file).size,
        write: (out) => pipeline(fs.createReadStream(file), out, { end: false }),
      };
    }
    const src = this.sourceOf(u, true);
    return { size: src.size, write: (out) => src.write(out) };
  }
}

/** Whether a picture's name is a page (for the tests and the lists). */
export const isPicture = (name: string) => PICTURE.test(name);
export { OPEN as OPEN_UNIT_STATES };
