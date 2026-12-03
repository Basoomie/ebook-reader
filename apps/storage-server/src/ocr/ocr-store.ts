/**
 * Manga part E: the stored OCR files (user 2026-12-02: the reader's own data folder, a database
 * row plus a record file beside each result, every result kept).
 *
 * - Only this module writes under DATA_DIR/ocr, and only new files: each result gets a new
 *   folder `<book id>/<time>-<engine>` (mkdir fails if it exists), every file is created with
 *   'wx'. Nothing is overwritten, renamed or deleted (a test enforces this).
 * - The folder holds `book.mokuro` (the `.mokuro`-shaped text every engine's result is stored
 *   as), the engine's own output when it has one (`ndlocr.json`), `manifest.json` (which
 *   picture of the EPUB each page is) and `record.ocr.json` (what made it).
 * - The newest result is the book's current one. If the book's EPUB has no text (its own count
 *   is under settings.pictureBookMaxChars), its count becomes the OCR count, marked (books.char_count_ocr = 1): "estimated
 *   from the pages". A book whose EPUB has text keeps its own count.
 */
import type Database from 'better-sqlite3';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { countText, mokuroText, type MokuroDoc } from './ocr-text';

export type OcrKind = 'manga' | 'scan' | 'art';

export interface OcrUpload {
  kind: OcrKind;
  engine: string;
  manifest: {
    epub_sha256: string;
    manifest_sha256: string;
    pages: { page: number; file: string; sha256: string }[];
    [key: string]: unknown;
  };
  /** The PC's part of the record: versions, models, settings, device, seconds. */
  record: Record<string, unknown>;
  mokuro: MokuroDoc;
  /** The engine's own output (NDLOCR-Lite: its JSON per page), kept as it came. */
  raw?: unknown;
}

export interface OcrFile {
  id: number;
  bookId: string;
  kind: OcrKind;
  engine: string;
  dir: string;
  pages: number;
  charCount: number;
  current: boolean;
  createdAt: number;
}

export class OcrCheckError extends Error {}

const SHA = /^[0-9a-f]{64}$/;
const KINDS: OcrKind[] = ['manga', 'scan', 'art'];

/** Checks an upload: the shape, one page per manifest entry, every page a picture it names. */
export function checkUpload(body: unknown, maxPages: number): OcrUpload {
  const u = (body ?? {}) as Partial<OcrUpload>;
  const fail = (m: string): never => {
    throw new OcrCheckError(m);
  };
  if (!KINDS.includes(u.kind as OcrKind)) fail('The result names no kind of book');
  if (typeof u.engine !== 'string' || !/^[a-z0-9._-]{1,40}$/.test(u.engine))
    fail('The result names no engine');
  const m = u.manifest;
  if (!m || typeof m !== 'object' || !Array.isArray(m.pages)) fail('The result has no page list');
  if (!SHA.test(String(m!.epub_sha256)) || !SHA.test(String(m!.manifest_sha256))) {
    fail("The page list has no fingerprint of the book's pages");
  }
  if (m!.pages.length === 0 || m!.pages.length > maxPages)
    fail(`The page list has ${m!.pages.length} pages`);
  const files = new Set<string>();
  m!.pages.forEach((p, i) => {
    if (!p || p.page !== i + 1 || typeof p.file !== 'string' || !SHA.test(String(p.sha256))) {
      fail(`Page ${i + 1} of the page list is not valid`);
    }
    files.add(p.file);
  });
  const doc = u.mokuro;
  if (!doc || !Array.isArray(doc.pages)) fail('The result has no text pages');
  if (doc!.pages.length !== m!.pages.length) {
    fail(`The result has ${doc!.pages.length} pages; the book has ${m!.pages.length}`);
  }
  const seen = new Set<string>();
  for (const p of doc!.pages) {
    if (!p || typeof p.img_path !== 'string' || !files.has(p.img_path) || seen.has(p.img_path)) {
      fail(
        `A text page names a picture that is not in the page list: ${String(p?.img_path).slice(0, 40)}`,
      );
    }
    seen.add(p.img_path);
    if (!Array.isArray(p.blocks)) fail(`Page ${p.img_path} has no blocks`);
    for (const b of p.blocks) {
      if (
        !b ||
        !Array.isArray(b.box) ||
        !Array.isArray(b.lines) ||
        b.lines.some((l) => typeof l !== 'string')
      ) {
        fail(`A block of page ${p.img_path} is not valid`);
      }
    }
  }
  if (!u.record || typeof u.record !== 'object') fail('The result has no record of what made it');
  return u as OcrUpload;
}

/** The one write of this module: a new file, never over an existing one. */
function writeNew(file: string, data: Buffer): Promise<void> {
  return fsp.writeFile(file, data, { flag: 'wx' });
}

/** A new folder `<parent>/<time>[-n]` (never an existing one). */
async function newFolder(parent: string, at: number, suffix = ''): Promise<string> {
  await fsp.mkdir(parent, { recursive: true });
  for (let n = 0; ; n += 1) {
    const dir = path.join(parent, `${stamp(at)}${suffix}${n ? `-${n}` : ''}`);
    try {
      await fsp.mkdir(dir);
      return dir;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 50) throw err;
    }
  }
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export class OcrStore {
  readonly root: string;

  constructor(
    private readonly db: Database.Database,
    dataRoot: string,
    private readonly now: () => number = Date.now,
    /** An EPUB counting fewer characters holds pictures only (settings.pictureBookMaxChars). */
    private readonly below: () => number = () => 2000,
  ) {
    this.root = path.join(dataRoot, 'ocr');
  }

  /** Writes a checked upload as a new result and makes it the book's current one. */
  async save(
    bookId: string,
    u: OcrUpload,
    extra: { jobId: number | null; serverRecord: Record<string, unknown> },
  ): Promise<OcrFile> {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(bookId)) throw new OcrCheckError('Not a book id');
    const at = this.now();
    const bookDir = path.join(this.root, bookId);
    await fsp.mkdir(bookDir, { recursive: true });
    let rel = '';
    for (let n = 0; ; n += 1) {
      rel = `${bookId}/${stamp(at)}-${u.engine}${n ? `-${n}` : ''}`;
      try {
        await fsp.mkdir(path.join(this.root, rel));
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || n > 50) throw err;
      }
    }
    const dir = path.join(this.root, rel);
    const charCount = countText(mokuroText(u.mokuro));
    const record = {
      ...u.record,
      server: extra.serverRecord,
      kind: u.kind,
      engine: u.engine,
      bookId,
      jobId: extra.jobId,
      epubSha256: u.manifest.epub_sha256,
      manifestSha256: u.manifest.manifest_sha256,
      pages: u.manifest.pages.length,
      charCount,
      savedAt: new Date(at).toISOString(),
    };
    const write = (name: string, data: unknown) =>
      writeNew(path.join(dir, name), Buffer.from(JSON.stringify(data), 'utf8'));
    await write('book.mokuro', u.mokuro);
    if (u.raw !== undefined) await write(`${u.engine}.json`, u.raw);
    await write('manifest.json', u.manifest);
    await write('record.ocr.json', record);
    const id = this.db.transaction(() => {
      this.db
        .prepare('UPDATE ocr_files SET current = 0 WHERE book_id = ? AND current = 1')
        .run(bookId);
      const newId = Number(
        this.db
          .prepare(
            `INSERT INTO ocr_files (book_id, kind, engine, dir, epub_sha256, manifest_sha256, pages, char_count, record, job_id, pipeline_version, current, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
          )
          .run(
            bookId,
            u.kind,
            u.engine,
            rel,
            u.manifest.epub_sha256,
            u.manifest.manifest_sha256,
            u.manifest.pages.length,
            charCount,
            JSON.stringify(record),
            extra.jobId,
            Number(extra.serverRecord.pipelineVersion ?? 0),
            at,
          ).lastInsertRowid,
      );
      this.applyCount(bookId);
      return newId;
    })();
    return this.get(id)!;
  }

  /**
   * The book's count: its EPUB's own when that has text; the current OCR count (marked) when
   * the EPUB counted 0 characters. Called after a save and after the counter stores a count.
   */
  applyCount(bookId: string): void {
    const epub = this.db
      .prepare(`SELECT status, characters FROM char_counts WHERE book_id = ?`)
      .get(bookId) as { status: string; characters: number | null } | undefined;
    const ocr = this.db
      .prepare('SELECT char_count FROM ocr_files WHERE book_id = ? AND current = 1')
      .get(bookId) as { char_count: number } | undefined;
    if (!ocr) return;
    const epubHasNoText = !!epub && epub.status === 'ok' && (epub.characters ?? 0) < this.below();
    if (epubHasNoText) {
      this.db
        .prepare('UPDATE books SET char_count = ?, char_count_ocr = 1 WHERE id = ?')
        .run(ocr.char_count, bookId);
    } else if (epub && epub.status === 'ok') {
      this.db
        .prepare('UPDATE books SET char_count_ocr = 0 WHERE id = ? AND char_count_ocr = 1')
        .run(bookId);
    }
  }

  current(bookId: string): OcrFile | null {
    const r = this.db
      .prepare('SELECT * FROM ocr_files WHERE book_id = ? AND current = 1')
      .get(bookId) as Row | undefined;
    return r ? view(r) : null;
  }

  get(id: number): OcrFile | null {
    const r = this.db.prepare('SELECT * FROM ocr_files WHERE id = ?').get(id) as Row | undefined;
    return r ? view(r) : null;
  }

  // ---- 12b: some pages of a picture book the import could not identify ----

  /**
   * Keeps the pages to read (named 0001.jpg… by their place in the book) in a new folder
   * `DATA_DIR/ocr/pages/<key>/<time>/`; returns the folder relative to the OCR root.
   */
  async savePages(key: string, pages: { name: string; data: Buffer }[]): Promise<string> {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(key)) throw new OcrCheckError('Not a page key');
    if (!pages.length) throw new OcrCheckError('No pages to read');
    const dir = await newFolder(path.join(this.root, 'pages', key), this.now());
    for (const p of pages) {
      if (!/^\d{4}\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(p.name)) {
        throw new OcrCheckError(`Not a page name: ${p.name}`);
      }
      await writeNew(path.join(dir, p.name), p.data);
    }
    return path.relative(this.root, dir).split(path.sep).join('/');
  }

  /** The pages' files in a page folder (for the PC), in order. */
  async pageFiles(rel: string): Promise<{ name: string; file: string; size: number }[]> {
    const dir = this.pagesDir(rel);
    const names = (await fsp.readdir(dir)).filter((n) => /^\d{4}\./.test(n)).sort();
    return Promise.all(
      names.map(async (name) => {
        const file = path.join(dir, name);
        return { name, file, size: (await fsp.stat(file)).size };
      }),
    );
  }

  /** Keeps the text the PC read off the pages (result.mokuro beside them, written once). */
  async savePagesResult(rel: string, u: OcrUpload): Promise<void> {
    await writeNew(
      path.join(this.pagesDir(rel), 'result.mokuro'),
      Buffer.from(JSON.stringify(u.mokuro), 'utf8'),
    );
  }

  /** The text read off the pages, or null while it isn't there. */
  pagesResult(rel: string): MokuroDoc | null {
    const file = path.join(this.pagesDir(rel), 'result.mokuro');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as MokuroDoc;
  }

  private pagesDir(rel: string): string {
    const dir = path.resolve(this.root, rel);
    if (!dir.startsWith(path.resolve(this.root, 'pages') + path.sep)) {
      throw new OcrCheckError('Not a page folder');
    }
    return dir;
  }

  /** The current `.mokuro` of a book, as stored (for the later reader and summaries). */
  currentPath(bookId: string): string | null {
    const f = this.current(bookId);
    if (!f) return null;
    const p = path.join(this.root, f.dir, 'book.mokuro');
    return fs.existsSync(p) ? p : null;
  }
}

interface Row {
  id: number;
  book_id: string;
  kind: OcrKind;
  engine: string;
  dir: string;
  pages: number;
  char_count: number;
  current: number;
  created_at: number;
}

function view(r: Row): OcrFile {
  return {
    id: r.id,
    bookId: r.book_id,
    kind: r.kind,
    engine: r.engine,
    dir: r.dir,
    pages: r.pages,
    charCount: r.char_count,
    current: r.current === 1,
    createdAt: r.created_at,
  };
}
