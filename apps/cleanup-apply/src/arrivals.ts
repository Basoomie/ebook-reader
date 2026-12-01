/**
 * WP20g: the Calibre library's import (plan section 11, decided 2026-11-17: books are added with
 * Calibre's own add, through this sidecar, so Calibre keeps one writer). Add batches and their
 * Undo, from the server's /api/v1/cleanup-apply/arrivals/*:
 *
 *   add       per item: the server streams the source file (read only on its side) -> the file
 *             is kept in this sidecar's own temporary folder and its SHA-256 checked -> one
 *             `calibredb add --duplicates <that file>` -> the new id read back -> reported.
 *             Never added twice: a note in the quarantine (`<item>.add.json`, the ids with that
 *             title before the add) and a marker written right before the add is sent; after an
 *             error, a timeout or a restart with the marker there, the book is looked for (as
 *             Undo's re-add does) and never added again: not found = failed, for the user to look
 *             at in Calibre.
 *   undo_add  per item: the added book exported into the quarantine, then removed to Calibre's
 *             trash (one id), checked gone.
 *
 * `--duplicates` because Calibre would otherwise skip a book whose title and author it thinks it
 * has; whether a file is a copy is decided by the server's own check (stage 1's hashes and stage
 * 3's text). The quarantine is never deleted from; the temporary file is this sidecar's own.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { shorten, type Calibredb, type Login } from './calibredb';
import { exists, sha256File, type Quarantine } from './quarantine';

export interface ArrivalItem {
  itemId: number;
  fileId: number;
  state: 'pending' | 'fetched' | 'added' | 'exported' | 'removed' | 'failed' | 'skipped';
  /** add: the file's name (kept for Calibre), its size and SHA-256, its title as its OPF says. */
  name: string;
  size: number;
  sha256: string;
  title: string;
  /** add (1.4.0): the title Calibre gets instead of the file's (its names would be too long). */
  addTitle?: string | null;
  /** undo_add: the book to take out again. */
  calibreId: number | null;
  uuid: string | null;
  /**
   * 1.9.0 (manga part C): a converted book's other formats (its archive or pictures' CBZ, a mokuro
   * volume's .mokuro), each added after the book with `add_format --dont-replace`.
   */
  formats?: { n: number; name: string; size: number; sha256: string | null }[];
  /** 1.9.0: what the add gives Calibre beside the title (a converted book's identified values). */
  meta?: {
    authors?: string[];
    series?: string;
    seriesIndex?: number;
    languages?: string;
    identifiers?: Record<string, string>;
  } | null;
}

export interface ArrivalBatch {
  id: number;
  kind: 'add' | 'undo_add';
  leaseSeconds: number;
  /** 1.7.0 (manga part B): the library the batch adds to; absent (older server): the own one. */
  calibreLibrary?: string | null;
  items: ArrivalItem[];
}

export interface ArrivalReport {
  step: 'fetched' | 'adding' | 'added' | 'exported' | 'removed' | 'failed';
  calibreId?: number;
  uuid?: string;
  quarantineDir?: string;
  detail?: string;
}

export interface ArrivalApi {
  claimArrivals(): Promise<{ batch: ArrivalBatch | null }>;
  reportArrival(itemId: number, r: ArrivalReport): Promise<{ state: string }>;
  finishArrivals(batchId: number, error: string | null): Promise<unknown>;
  downloadArrival(itemId: number, file: string): Promise<{ sha256: string | null }>;
  /** 1.9.0: one of a converted book's other formats (manga part C). */
  downloadArrivalFormat(itemId: number, n: number, file: string): Promise<void>;
  /** 1.9.1: converted books whose EPUB still carries calibre's placeholder metadata. */
  claimEmbed(): Promise<{ embed: EmbedJob | null }>;
  finishEmbed(results: EmbedResult[]): Promise<unknown>;
}

/** 1.9.1: converted books of one library to have Calibre's metadata written into their EPUB. */
export interface EmbedJob {
  calibreLibrary: string | null;
  books: { unitId: number; calibreId: number; uuid: string }[];
}

export interface EmbedResult {
  unitId: number;
  outcome: 'embedded' | 'gone' | 'failed';
  detail: string | null;
}

/** The add's options beside the title (1.9.0): plain values only, as the allowlist takes them. */
export function addMetaArgs(meta: ArrivalItem['meta']): string[] {
  if (!meta) return [];
  const plain = (v: string) =>
    v.trim() !== '' &&
    !v.startsWith('-') &&
    [...v].length <= 300 &&
    ![...v].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
  const out: string[] = [];
  // "&" splits authors in Calibre (WP20 lessons 2): a name holding one is left to stage 4.
  const authors = (meta.authors ?? []).filter((a) => plain(a) && !/[&,]/.test(a));
  if (authors.length) out.push('--authors', authors.join(' & '));
  if (meta.series && plain(meta.series)) {
    out.push('--series', meta.series);
    if (
      typeof meta.seriesIndex === 'number' &&
      Number.isFinite(meta.seriesIndex) &&
      meta.seriesIndex >= 0
    )
      out.push('--series-index', String(meta.seriesIndex));
  }
  if (meta.languages && /^[a-z]{3}$/.test(meta.languages)) out.push('--languages', meta.languages);
  for (const [k, v] of Object.entries(meta.identifiers ?? {}).slice(0, 10))
    if (/^[a-z0-9_]{1,30}$/i.test(k) && /^[^\s,:]{1,200}$/.test(v))
      out.push('--identifier', `${k}:${v}`);
  return out;
}

/** The file one of a converted book's other formats is kept in (its format by its extension). */
export function arrivalFormatFile(tmpDir: string, itemId: number, n: number, name: string): string {
  const ext = /\.([A-Za-z0-9]{1,6})$/.exec(name)?.[1]?.toLowerCase() ?? 'bin';
  return path.join(tmpDir, `ttsu-arrival-${itemId}`, `format-${n}.${ext}`);
}

export interface ArrivalWorkerOptions {
  api: ArrivalApi;
  calibredb: Calibredb;
  quarantine: Quarantine;
  tmpDir: string;
  /** How long to look for a book after an add that failed or timed out (s). */
  addWaitSeconds: number;
  pollSeconds: number;
  isStopped: () => boolean;
  /**
   * Retries a server call through network drops and server restarts (the worker's own retry;
   * refusals are final). WP20g run 7: two adds failed on a dropped connection.
   */
  retry?: <T>(fn: () => Promise<T>) => Promise<T>;
  log: { info(m: string): void; error(m: string): void };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A batch left unfinished on purpose (its lease runs out and it is claimed again). */
export class UnfinishedBatch extends Error {
  constructor(detail: string) {
    super(`Batch left unfinished, an added book could not be looked for: ${detail}`);
  }
}

/** The only name a file to add may have in the temporary folder (an EPUB, one per item). */
export function arrivalTmpFile(tmpDir: string, itemId: number, name: string): string {
  const base = path.basename(name).replace(/[\\/\0]/g, '_');
  const safe = /\.epub$/i.test(base) ? base : `${base}.epub`;
  return path.join(
    tmpDir,
    `ttsu-arrival-${itemId}`,
    safe.length > 200 ? `book-${itemId}.epub` : safe
  );
}

export class ArrivalWorker {
  constructor(private readonly o: ArrivalWorkerOptions) {}

  private arrivalDir(batchId: number): string {
    if (!Number.isSafeInteger(batchId) || batchId <= 0) throw new Error('Bad batch id');
    return path.join(this.o.quarantine.root, `arrivals-${batchId}`);
  }

  private retry<T>(fn: () => Promise<T>): Promise<T> {
    return this.o.retry ? this.o.retry(fn) : fn();
  }

  /** A step reported to the server (safe to send twice), through network drops. */
  private report(itemId: number, r: ArrivalReport): Promise<{ state: string }> {
    return this.retry(() => this.o.api.reportArrival(itemId, r));
  }

  /** One add or undo batch if the server has one. Returns whether there was one. */
  /**
   * 1.9.1 (manga part C): converted books' EPUBs get Calibre's own metadata (embed_metadata, the
   * EPUB only). Each book is the one the server names (its uuid) or it is left alone.
   */
  async embedCycle(own: Login): Promise<boolean> {
    const { embed } = await this.o.api.claimEmbed();
    if (!embed || !embed.books.length) return false;
    const login: Login = embed.calibreLibrary ? { ...own, libraryId: embed.calibreLibrary } : own;
    const results: EmbedResult[] = [];
    for (const b of embed.books) {
      if (this.o.isStopped()) break;
      try {
        const book = await this.o.calibredb.book(login, b.calibreId);
        if (!book || book.uuid !== b.uuid) {
          results.push({ unitId: b.unitId, outcome: 'gone', detail: 'Not this book any more' });
          continue;
        }
        if (!book.formats.some((f) => /\.epub$/i.test(f) || f.toUpperCase() === 'EPUB')) {
          results.push({ unitId: b.unitId, outcome: 'gone', detail: 'The book has no EPUB' });
          continue;
        }
        await this.o.calibredb.embedEpub(login, b.calibreId);
        results.push({ unitId: b.unitId, outcome: 'embedded', detail: null });
      } catch (err) {
        results.push({
          unitId: b.unitId,
          outcome: 'failed',
          detail: shorten((err as Error).message, 300)
        });
      }
    }
    if (results.length) await this.o.api.finishEmbed(results);
    const ok = results.filter((r) => r.outcome === 'embedded').length;
    this.o.log.info(
      `Embedded Calibre's metadata in ${ok} of ${results.length} converted books' EPUBs`
    );
    return true;
  }

  async cycle(own: Login): Promise<boolean> {
    const { batch } = await this.o.api.claimArrivals();
    if (!batch) return false;
    // 1.7.0: the batch's own library (the folder's pair: japanese-library or manga-library).
    const login: Login = batch.calibreLibrary ? { ...own, libraryId: batch.calibreLibrary } : own;
    let error: string | null = null;
    try {
      await fsp.mkdir(this.arrivalDir(batch.id), { recursive: true });
      for (const item of batch.items) {
        if (this.o.isStopped()) break;
        if (item.state === 'added' || item.state === 'removed' || item.state === 'failed') continue;
        try {
          if (batch.kind === 'add') await this.add(login, batch, item);
          else await this.undo(login, batch, item);
        } catch (err) {
          const detail = shorten((err as Error).message, 500);
          this.o.log.error(`Arrival item ${item.itemId}: ${detail}`);
          if (batch.kind === 'add' && (await exists(this.sentFile(batch.id, item.itemId)))) {
            // The add was sent: an error after it (the server gone while the book was added,
            // WP20g run 7) is no proof the book isn't in Calibre. Look for it, as after a restart.
            try {
              await this.add(login, batch, item);
            } catch (err2) {
              // Still unreachable: leave the batch unfinished, so its lease runs out and it is
              // claimed again, and the add looked for then (never failed, never sent twice).
              throw new UnfinishedBatch(shorten((err2 as Error).message, 300));
            }
            continue;
          }
          await this.report(item.itemId, { step: 'failed', detail });
        }
      }
    } catch (err) {
      if (err instanceof UnfinishedBatch) throw err;
      error = shorten((err as Error).message, 500);
    }
    if (!this.o.isStopped()) await this.retry(() => this.o.api.finishArrivals(batch.id, error));
    return true;
  }

  private sentFile(batchId: number, itemId: number): string {
    return path.join(this.arrivalDir(batchId), `${itemId}.add-sent`);
  }

  /** The ids of Calibre's books with this title that appeared since `before`. */
  private async newSince(login: Login, title: string, before: number[]) {
    const now = await this.o.calibredb.idsWithTitle(login, title);
    const added = now.filter((id) => !before.includes(id));
    if (added.length > 1)
      throw new Error('More than one new book with this title; look in Calibre');
    return added.length === 1 ? await this.o.calibredb.book(login, added[0]) : null;
  }

  private async lookFor(login: Login, title: string, before: number[]) {
    const until = Date.now() + this.o.addWaitSeconds * 1000;
    for (;;) {
      try {
        const b = await this.newSince(login, title, before);
        if (b) return b;
      } catch (err) {
        if (/More than one/.test((err as Error).message)) throw err;
        // A failed lookup while Calibre is busy: asked again.
      }
      if (Date.now() >= until || this.o.isStopped()) return null;
      await sleep(this.o.pollSeconds * 1000);
    }
  }

  private async add(login: Login, batch: ArrivalBatch, item: ArrivalItem): Promise<void> {
    const dir = this.arrivalDir(batch.id);
    const note = path.join(dir, `${item.itemId}.add.json`);
    const sent = this.sentFile(batch.id, item.itemId);
    let before: number[];
    if (await exists(note)) {
      before = (JSON.parse(await fsp.readFile(note, 'utf8')) as { idsBefore: number[] }).idsBefore;
    } else {
      before = await this.o.calibredb.idsWithTitle(login, item.title);
      await this.o.quarantine.createOnce(
        note,
        JSON.stringify({
          fileId: item.fileId,
          sha256: item.sha256,
          title: item.title,
          idsBefore: before,
          at: new Date().toISOString()
        })
      );
    }
    if (await exists(sent)) {
      // An add was sent before (a restart or a lost answer): never sent again.
      const b = await this.lookFor(login, item.title, before);
      if (!b) {
        await this.report(item.itemId, {
          step: 'failed',
          detail:
            'An earlier add of this file did not show in Calibre; look in Calibre before adding it again'
        });
        return;
      }
      const formats = await this.addFormats(login, item, b.id);
      await this.report(item.itemId, {
        step: 'added',
        calibreId: b.id,
        uuid: b.uuid,
        ...(formats ? { detail: formats } : {})
      });
      return;
    }
    const tmp = arrivalTmpFile(this.o.tmpDir, item.itemId, item.name);
    await fsp.mkdir(path.dirname(tmp), { recursive: true });
    await fsp.rm(tmp, { force: true });
    try {
      await this.retry(async () => {
        await fsp.rm(tmp, { force: true });
        await this.o.api.downloadArrival(item.itemId, tmp);
      });
      const st = await fsp.stat(tmp);
      const sha = await sha256File(tmp);
      if (st.size !== item.size || sha !== item.sha256) {
        await this.report(item.itemId, {
          step: 'failed',
          detail:
            'The file changed since it was checked (size or SHA-256); it is checked again at the next run'
        });
        return;
      }
      await this.report(item.itemId, { step: 'fetched' });
      await this.o.quarantine.createOnce(sent, new Date().toISOString());
      await this.report(item.itemId, { step: 'adding' });
      let book: { id: number; uuid: string } | null = null;
      try {
        const r = await this.o.calibredb.ok('add', login, [
          '--duplicates',
          ...(item.addTitle ? ['--title', item.addTitle] : []),
          ...addMetaArgs(item.meta ?? null),
          tmp
        ]);
        const m = /Added book ids?:\s*([\d,\s]+)/i.exec(r.stdout);
        const id = m ? Number(m[1].split(',')[0].trim()) : NaN;
        book = Number.isInteger(id) ? await this.o.calibredb.book(login, id) : null;
        if (!book)
          throw new Error(
            `calibredb add did not report the new book: ${shorten(r.stdout.trim(), 200)}`
          );
      } catch (err) {
        // calibredb's errors and timeouts aren't proof: look whether Calibre added it.
        this.o.log.info(
          `Add ${item.itemId}: ${shorten((err as Error).message, 200)}; looking whether Calibre added it`
        );
        book = await this.lookFor(login, item.title, before);
        if (!book) throw err;
      }
      const formats = await this.addFormats(login, item, book.id);
      await this.report(item.itemId, {
        step: 'added',
        calibreId: book.id,
        uuid: book.uuid,
        ...(formats ? { detail: formats } : {})
      });
      this.o.log.info(`Added file ${item.fileId} as Calibre book ${book.id}`);
    } finally {
      await fsp.rm(path.dirname(tmp), { recursive: true, force: true });
    }
  }

  /**
   * 1.9.0: a converted book's other formats, each fetched (SHA-256 checked when the server knows
   * it) and added with `add_format --dont-replace` (sent again after a restart: Calibre refuses a
   * format the book has). One Calibre refuses (a `.mokuro`) is said, never failing the book.
   * Returns the words for the item's detail, or null.
   */
  private async addFormats(
    login: Login,
    item: ArrivalItem,
    bookId: number
  ): Promise<string | null> {
    if (!item.formats?.length) return null;
    const said: string[] = [];
    for (const f of item.formats) {
      const file = arrivalFormatFile(this.o.tmpDir, item.itemId, f.n, f.name);
      const fmt = path.extname(file).slice(1).toUpperCase();
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await this.retry(async () => {
          await fsp.rm(file, { force: true });
          await this.o.api.downloadArrivalFormat(item.itemId, f.n, file);
        });
        const st = await fsp.stat(file);
        if (st.size !== f.size || (f.sha256 && (await sha256File(file)) !== f.sha256)) {
          said.push(`${fmt} not added: it changed since it was converted`);
          continue;
        }
        try {
          await this.o.calibredb.ok('add_format', login, ['--dont-replace', String(bookId), file]);
          said.push(`${fmt} added`);
        } catch (err) {
          // An error or a timeout is no proof: Calibre is looked at.
          const b = await this.o.calibredb.book(login, bookId).catch(() => null);
          if (
            b?.formats.some((x) => x.toUpperCase().endsWith(`.${fmt}`) || x.toUpperCase() === fmt)
          )
            said.push(`${fmt} added`);
          else said.push(`${fmt} not added: ${shorten((err as Error).message, 120)}`);
        }
      } finally {
        await fsp.rm(file, { force: true }).catch(() => {});
      }
    }
    return said.join('; ');
  }

  private async undo(login: Login, batch: ArrivalBatch, item: ArrivalItem): Promise<void> {
    if (!item.calibreId || !item.uuid) throw new Error('The book to take out is not known');
    const present = await this.o.calibredb.book(login, item.calibreId);
    if (!present || present.uuid !== item.uuid) {
      await this.report(item.itemId, {
        step: 'removed',
        detail: 'Not in Calibre any more'
      });
      return;
    }
    const dir = path.join(this.arrivalDir(batch.id), String(item.calibreId));
    if (item.state !== 'exported') {
      if (!(await exists(dir))) await fsp.mkdir(dir);
      await this.o.calibredb.ok('export', login, [
        '--to-dir',
        dir,
        '--single-dir',
        '--dont-update-metadata',
        '--template',
        'book',
        String(item.calibreId)
      ]);
      await this.report(item.itemId, { step: 'exported', quarantineDir: dir });
    }
    try {
      await this.o.calibredb.ok('remove', login, [String(item.calibreId)]);
    } catch (err) {
      this.o.log.info(
        `Undo add ${item.calibreId}: ${shorten((err as Error).message, 200)}; waiting to see whether Calibre removes it`
      );
      const until = Date.now() + this.o.addWaitSeconds * 1000;
      for (;;) {
        const b = await this.o.calibredb.book(login, item.calibreId).catch(() => undefined);
        if (b === null) break;
        if (Date.now() >= until || this.o.isStopped()) throw err;
        await sleep(this.o.pollSeconds * 1000);
      }
    }
    await this.report(item.itemId, { step: 'removed', quarantineDir: dir });
  }
}

/** The server calls of the arrivals (on the sidecar's ServerApi base URL and token). */
export function arrivalApi(
  call: <T>(method: string, p: string, body?: unknown) => Promise<T>,
  download: (p: string, file: string) => Promise<Response>
): ArrivalApi {
  return {
    claimArrivals: () => call('POST', '/arrivals/claim', {}),
    claimEmbed: () => call('POST', '/arrivals/embed/claim', {}),
    finishEmbed: (results) => call('POST', '/arrivals/embed/done', { results }),
    reportArrival: (itemId, r) => call('POST', `/arrivals/items/${itemId}`, r),
    finishArrivals: (batchId, error) =>
      call('POST', `/arrivals/batches/${batchId}/finish`, error ? { error } : {}),
    async downloadArrivalFormat(itemId, n, file) {
      const res = await download(`/arrivals/items/${itemId}/formats/${n}`, file);
      if (!res.ok || !res.body)
        throw new Error(`The format could not be fetched (HTTP ${res.status})`);
      const out = fs.createWriteStream(file, { flags: 'wx' });
      await pipeline(Readable.fromWeb(res.body as never), out);
    },
    async downloadArrival(itemId, file) {
      const res = await download(`/arrivals/items/${itemId}/file`, file);
      if (!res.ok || !res.body)
        throw new Error(`The file could not be fetched (HTTP ${res.status})`);
      const out = fs.createWriteStream(file, { flags: 'wx' });
      await pipeline(Readable.fromWeb(res.body as never), out);
      return { sha256: res.headers.get('x-file-sha256') };
    }
  };
}
