/**
 * Manga part D1: new picture books checked by their pages before they are added (the arrivals'
 * compare, part "pictures"). Stage 3's own picture code on the new files: their page facts read
 * (calibre_arrival_quality, by path, size and mtime), the page index over the stored picture
 * facts of every library (the regenerable cache's pictures table) with the new files given, each
 * pair measured and classified with stage 3's picture rules. A library picture book without
 * current page facts is read first (as stage 3's pictures phase reads it), so a new file is
 * compared with every picture book.
 *
 * Library books are read only through source-fs (read-only); source files through the sources
 * mount (read-only). Nothing here decides what to do with the result: the run's decide does.
 */
import type Database from 'better-sqlite3';
import { resolveInside, statFile } from '../../calibre/source-fs';
import type { Stage3Reader } from '../../counts/book-text-worker';
import { readFileMetadata } from '../file-metadata';
import type { SnapshotBook } from '../stage1';
import { sampleChroma } from '../stage3-images';
import { openStage3Cache, readerPictureMatch, readerPictures, stage3CacheFile } from '../stage3';
import { asMeasure, type MatchedPicturePair } from '../stage3-picture-work';
import {
  classifyPictures,
  colourShare,
  DEFAULT_PICTURE_RULES,
  isPage,
  type PictureVerdict,
} from '../stage3-pictures';
import type { BestCopy, ImageFact } from '../stage3-rules';
import type { MeasuredPair } from './compare';
import type { SourcePacer } from './sources-fs';

export interface PictureLibrary {
  libraryId: string;
  libDir: string;
  /**
   * The same library folder on disk1's own path (CALIBRE_DISK_DIR, read only): its picture books
   * are read there, not through Unraid's share layer. Undefined = libDir.
   */
  readDir?: string;
  books: Map<number, SnapshotBook>;
}

interface FactRow {
  calibre_id: number;
  calibre_uuid: string;
  size: number | null;
  mtime_ms: number | null;
  file_title: string | null;
  quality_size: number | null;
  quality_mtime_ms: number | null;
  /** 1 when stage 3 has page facts for the book (text_facts.images_json is not null). */
  has_images: number;
  quality_error: string | null;
}

/**
 * A library's picture books now: image-only, read by stage 3, in Calibre. Without their page
 * facts: read on the main thread, manga-library's 8,828 books' 83 MB of images_json took 3.7 s a
 * call on the NAS (0.25 s without them; 2026-12-09, run 66), and the pictures step called it on
 * every turn. `pageFacts` reads one book's when they are needed.
 */
function pictureRows(db: Database.Database, lib: PictureLibrary): FactRow[] {
  return (
    db
      .prepare(
        `SELECT calibre_id, calibre_uuid, size, mtime_ms, file_title, quality_size,
                quality_mtime_ms, images_json IS NOT NULL AS has_images, quality_error
           FROM text_facts WHERE library_id = ? AND image_only = 1 AND error IS NULL`,
      )
      .all(lib.libraryId) as FactRow[]
  ).filter((f) => lib.books.get(f.calibre_id)?.uuid === f.calibre_uuid);
}

/** One book's stored page facts (text_facts.images_json). */
function pageFacts(db: Database.Database, libraryId: string, id: number): string | null {
  return (
    (db
      .prepare('SELECT images_json FROM text_facts WHERE library_id = ? AND calibre_id = ?')
      .pluck()
      .get(libraryId, id) as string | null | undefined) ?? null
  );
}

/** Saves a library book's page facts where stage 3 keeps them (text_facts and the cache). */
function saveLibraryPictures(
  db: Database.Database,
  cache: Database.Database,
  libraryId: string,
  id: number,
  st: { size: number; mtimeMs: number },
  images: ImageFact[],
  vertical: boolean | null,
  coverSide: number | null,
): void {
  const mtime = Math.round(st.mtimeMs);
  const json = JSON.stringify(images);
  db.prepare(
    `UPDATE text_facts SET
       sha256 = CASE WHEN quality_size = ? AND quality_mtime_ms = ? THEN sha256 ELSE NULL END,
       quality_size = ?, quality_mtime_ms = ?, vertical = ?, cover_side = ?, images_json = ?,
       quality_at = ?, quality_error = NULL
     WHERE library_id = ? AND calibre_id = ?`,
  ).run(
    st.size,
    mtime,
    st.size,
    mtime,
    vertical === null ? null : vertical ? 1 : 0,
    coverSide,
    json,
    Date.now(),
    libraryId,
    id,
  );
  cache
    .prepare(
      `INSERT OR REPLACE INTO pictures (library_id, calibre_id, size, mtime_ms, facts) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(libraryId, id, st.size, mtime, json);
}

/**
 * Every picture book of the library has page facts in the cache for the index: copied from
 * text_facts where they are current, read now where not (paced; `limit` books at most a call).
 * `refresh` books are read again whatever they have (their colour was not measured).
 *
 * "Current" is the file as it is now: stage 3's text facts keep the size and mtime its text was
 * read at, and a file rewritten since (part C's embed of Calibre's metadata into converted books)
 * keeps those until stage 3 reads its text again, so pages read here from the file as it is now
 * are current when they match the file's own size and mtime (manga part C, run 34: 66 such books
 * were read again on every call and the step never ended). A book that can't be read is recorded
 * (`quality_error` at the file's size and mtime) and not read again until its file changes; a
 * book whose file is not there is left for the next snapshot. Neither holds the step.
 *
 * Returns the books still to read (`left`, after this call; a book not checked yet counts) and
 * the books this call found to read (`pending`, before its reads), with `stopped` when the stream
 * ended first (what it read is kept and counted); null when the reader process failed. `pause`:
 * before each read, while it says so, the read waits (the server lags: loop-lag.ts).
 */
export async function ensureLibraryPictures(
  db: Database.Database,
  cacheDir: string,
  reader: Stage3Reader,
  lib: PictureLibrary,
  pacer: SourcePacer,
  shouldStop: () => boolean,
  opts: { limit: number; refresh?: Set<number>; pause?: () => boolean },
): Promise<{ left: number; pending: number; stopped: boolean } | null> {
  const cache = openStage3Cache(cacheDir);
  try {
    const stored = new Map(
      (
        cache
          .prepare('SELECT calibre_id, size, mtime_ms FROM pictures WHERE library_id = ?')
          .all(lib.libraryId) as { calibre_id: number; size: number; mtime_ms: number }[]
      ).map((r) => [r.calibre_id, r]),
    );
    const maybe: FactRow[] = [];
    const copy = cache.prepare(
      `INSERT OR REPLACE INTO pictures (library_id, calibre_id, size, mtime_ms, facts) VALUES (?, ?, ?, ?, ?)`,
    );
    const copyIfOld = (f: FactRow) => {
      const c = stored.get(f.calibre_id);
      if (!c || c.size !== f.quality_size || c.mtime_ms !== f.quality_mtime_ms)
        copy.run(
          lib.libraryId,
          f.calibre_id,
          f.quality_size,
          f.quality_mtime_ms,
          pageFacts(db, lib.libraryId, f.calibre_id),
        );
    };
    cache.transaction(() => {
      for (const f of pictureRows(db, lib)) {
        const current =
          f.has_images === 1 && f.quality_size === f.size && f.quality_mtime_ms === f.mtime_ms;
        if (!current || opts.refresh?.has(f.calibre_id)) {
          maybe.push(f);
          continue;
        }
        copyIfOld(f);
      }
    })();
    // The file as it is now decides what is left to read. Each book is checked and, when it must
    // be, read before the next is checked (the same books in the same order as checking all
    // first): run 66 (2026-12-09) checked manga-library's 601 books one at a time at 0.46 s each
    // through the share layer, longer than the run's 5-minute stream, so a call that checked
    // first often never reached a read, and what it had checked was lost.
    const nowCurrent: FactRow[] = [];
    let checked = 0;
    let toRead = 0;
    let read = 0;
    let stopped = false;
    const saveCurrent = () => {
      if (nowCurrent.length) cache.transaction(() => nowCurrent.splice(0).forEach(copyIfOld))();
    };
    for (const f of maybe) {
      if (shouldStop()) {
        stopped = true;
        break;
      }
      const found = await libraryFile(lib, lib.books.get(f.calibre_id)!.filePath);
      checked++;
      if (!found) continue;
      const { file, st } = found;
      const atFile = f.quality_size === st.size && f.quality_mtime_ms === Math.round(st.mtimeMs);
      if (atFile && !opts.refresh?.has(f.calibre_id)) {
        if (f.has_images === 1) nowCurrent.push(f);
        if (f.has_images === 1 || f.quality_error !== null) continue;
      }
      toRead++;
      if (read >= opts.limit) continue;
      // Wait while the server is slow to answer (its health check gives up at 5 s).
      while (opts.pause?.()) {
        if (shouldStop()) break;
        await new Promise((r) => setTimeout(r, PAUSE_POLL_MS));
      }
      if (shouldStop()) {
        stopped = true;
        toRead--;
        checked--;
        break;
      }
      const out = await readerPictures(reader, file);
      // The reader process stopped, crashed or could not start: not the book's fault; next turn.
      if (
        !out.ok &&
        (out.code === 'stopped' || out.code === 'start_failed' || out.code === 'crashed')
      ) {
        saveCurrent();
        return null;
      }
      read++;
      if (!out.ok) {
        unreadableLibraryPictures(db, cache, lib.libraryId, f.calibre_id, st, out);
        continue;
      }
      await pacer.take(out.data.bytesRead);
      saveLibraryPictures(
        db,
        cache,
        lib.libraryId,
        f.calibre_id,
        st,
        out.data.images,
        out.data.vertical,
        out.data.coverSide,
      );
    }
    saveCurrent();
    // Books not checked yet count as left to read until a call has checked them.
    const unchecked = maybe.length - checked;
    return { left: toRead - read + unchecked, pending: toRead + unchecked, stopped };
  } finally {
    cache.close();
  }
}

/** How often a read waiting for the server to answer quickly again looks (ms). */
const PAUSE_POLL_MS = 1000;

/**
 * A library book's file: on disk1's own path when it is given and the file is there, else under
 * the library folder as the reader sees it. Null when it is in neither.
 */
async function libraryFile(
  lib: PictureLibrary,
  rel: string,
): Promise<{ file: string; st: { size: number; mtimeMs: number } } | null> {
  for (const dir of lib.readDir ? [lib.readDir, lib.libDir] : [lib.libDir]) {
    const file = resolveInside(dir, rel);
    const st = await statFile(file).catch(() => null);
    if (st) return { file, st };
  }
  return null;
}

/** A library book whose pages can't be read: recorded at the file's size and mtime (no pages). */
function unreadableLibraryPictures(
  db: Database.Database,
  cache: Database.Database,
  libraryId: string,
  id: number,
  st: { size: number; mtimeMs: number },
  out: { code?: string; message?: string },
): void {
  const mtime = Math.round(st.mtimeMs);
  db.prepare(
    `UPDATE text_facts SET quality_size = ?, quality_mtime_ms = ?, images_json = NULL,
       quality_at = ?, quality_error = ?
     WHERE library_id = ? AND calibre_id = ?`,
  ).run(
    st.size,
    mtime,
    Date.now(),
    `${out.code ?? 'read_failed'}: ${out.message ?? ''}`.slice(0, 500),
    libraryId,
    id,
  );
  cache.prepare('DELETE FROM pictures WHERE library_id = ? AND calibre_id = ?').run(libraryId, id);
}

/** A new file to check: its key (-catalog id), titles, and page facts. */
export interface NewPictureBook {
  key: number;
  titles: string[];
  pictures: ImageFact[];
}

/** One verdict of a new file against a library book or another new file. */
export type PictureVerdictOf = MeasuredPair & {
  basis: 'pictures';
  /** The library of a library book (null: another new file). */
  library: string | null;
};

/** The colour share of a book's pages, or null when not measured (facts read before). */
function colourOf(pictures: ImageFact[]): number | null {
  const pages = pictures.map((_, i) => i).filter((i) => isPage(pictures[i]));
  return colourShare({ id: 0, pictures }, pages);
}

/**
 * The new files' pairs with every library's picture books and with each other, each measured
 * and classified. A pair whose library copy's colour was not measured yet is classified after
 * `refreshColour` reads that copy again (the caller gives it; it saves the book's facts).
 */
export async function matchNewPictures(
  db: Database.Database,
  cacheDir: string,
  reader: Stage3Reader,
  libs: PictureLibrary[],
  news: NewPictureBook[],
  refreshColour: (library: string, id: number) => Promise<ImageFact[] | null>,
): Promise<Map<number, PictureVerdictOf[]>> {
  const out = new Map<number, PictureVerdictOf[]>();
  if (!news.length) return out;
  const libIds = libs.map((l) => ({
    libraryId: l.libraryId,
    ids: pictureRows(db, l).map((f) => f.calibre_id),
  }));
  const cache = openStage3Cache(cacheDir);
  try {
    cache.pragma('wal_checkpoint(PASSIVE)');
  } finally {
    cache.close();
  }
  const rules = DEFAULT_PICTURE_RULES;
  const res = await readerPictureMatch(reader, {
    cacheFile: stage3CacheFile(cacheDir),
    libraries: libIds,
    extra: news.map((n) => ({ key: n.key, pictures: n.pictures })),
    only: news.map((n) => String(n.key)),
    rules: { ...rules, commonBooks: 50, minShared: 3 },
  });
  if (!res.ok) throw new Error(`The picture index failed: ${res.message}`);
  const newOf = new Map(news.map((n) => [n.key, n]));
  const titleOf = new Map<string, string[]>();
  for (const l of libs) {
    for (const f of pictureRows(db, l)) {
      const b = l.books.get(f.calibre_id);
      if (b)
        titleOf.set(
          `${l.libraryId}:${f.calibre_id}`,
          [b.title, f.file_title ?? ''].filter(Boolean),
        );
    }
  }
  const titles = (r: MatchedPicturePair['a']) =>
    r.library === null
      ? (newOf.get(r.id)?.titles ?? [])
      : (titleOf.get(`${r.library}:${r.id}`) ?? []);
  for (const m of res.data.pairs) {
    // Each verdict is kept by the new file (a): the other copy is b.
    const flip = m.a.library !== null;
    const a = flip ? m.b : m.a;
    const b = flip ? m.a : m.b;
    const sameM = asMeasure(m.same);
    const presentM = asMeasure(m.present);
    const swap = <T extends { aInB: number; bInA: number }>(x: T): T =>
      flip ? { ...x, aInB: x.bInA, bInA: x.aInB } : x;
    const same = flip ? swapMeasure(sameM) : sameM;
    const present = flip ? swapMeasure(presentM) : presentM;
    let colour = flip ? { a: m.colour.b, b: m.colour.a } : m.colour;
    if (colour.b === null && b.library !== null) {
      const fresh = await refreshColour(b.library, b.id);
      if (fresh) colour = { a: colour.a, b: colourOf(fresh) };
    }
    const v: PictureVerdict = classifyPictures(titles(a), titles(b), same, present, rules, colour);
    if (v.cls === 'different') continue;
    let keep: MeasuredPair['keep'] = null;
    if (v.cls === 'duplicate') {
      if (v.keep === 'a') keep = 'new';
      else if (v.keep === 'b') keep = 'other';
      // The same pages at the same quality: the library's copy stays; of two new files, the
      // one found first (the lower catalog id) is added and the other is its copy.
      else keep = b.library !== null ? 'other' : -a.id < -b.id ? 'new' : 'other';
    }
    const best: BestCopy | null =
      v.cls === 'duplicate'
        ? {
            keep: keep === 'new' ? 'a' : 'b',
            by: v.keep === 'tie' ? 'tie' : 'measures',
            measures: [
              {
                name: 'images',
                winner: v.keep === 'tie' ? 'tie' : keep === 'new' ? 'a' : 'b',
                detail: v.reason,
              },
            ],
            reason: v.reason,
          }
        : null;
    const verdict: PictureVerdictOf = {
      newKey: a.id,
      otherKey: b.id,
      ...swap({ aInB: m.same.aInB, bInA: m.same.bInA }),
      cls: v.cls === 'never' ? 'never' : v.cls === 'duplicate' ? 'duplicate' : 'review',
      rule: `pictures:${v.rule}`,
      reason: v.reason,
      keep,
      best,
      basis: 'pictures',
      library: b.library,
    };
    out.set(a.id, [...(out.get(a.id) ?? []), verdict]);
    // A pair of two new files: the other one's verdict too.
    if (b.library === null) {
      const back: PictureVerdictOf = {
        ...verdict,
        newKey: b.id,
        otherKey: a.id,
        aInB: verdict.bInA,
        bInA: verdict.aInB,
        keep: keep === 'new' ? 'other' : keep === 'other' ? 'new' : null,
        best: best ? { ...best, keep: best.keep === 'a' ? 'b' : 'a' } : null,
      };
      out.set(b.id, [...(out.get(b.id) ?? []), back]);
    }
  }
  return out;
}

function swapMeasure<T extends ReturnType<typeof asMeasure>>(m: T): T {
  return {
    ...m,
    pagesA: m.pagesB,
    pagesB: m.pagesA,
    aInB: m.bInA,
    bInA: m.aInB,
    unmatchedA: m.unmatchedB,
    unmatchedB: m.unmatchedA,
    extraAt: { a: m.extraAt.b, b: m.extraAt.a },
    sharper: { a: m.sharper.b, b: m.sharper.a, tradeoff: m.sharper.tradeoff },
    sideA: m.sideB,
    sideB: m.sideA,
  };
}

/** For the library books a match read again for their colour (stage 3's own facts updated). */
export async function readLibraryPictures(
  db: Database.Database,
  cacheDir: string,
  reader: Stage3Reader,
  lib: PictureLibrary,
  id: number,
  pacer: SourcePacer,
): Promise<ImageFact[] | null> {
  const book = lib.books.get(id);
  if (!book) return null;
  const file = resolveInside(lib.libDir, book.filePath) as string;
  const st = await statFile(file).catch(() => null);
  if (!st) return null;
  // Facts read before the colour measure: the colour of 16 sampled pages, not the whole book.
  const f = db
    .prepare(
      `SELECT quality_size, quality_mtime_ms, images_json, vertical, cover_side FROM text_facts
       WHERE library_id = ? AND calibre_id = ?`,
    )
    .get(lib.libraryId, id) as
    | {
        quality_size: number | null;
        quality_mtime_ms: number | null;
        images_json: string | null;
        vertical: number | null;
        cover_side: number | null;
      }
    | undefined;
  let images: ImageFact[];
  let vertical: boolean | null;
  let coverSide: number | null;
  if (
    f?.images_json &&
    f.quality_size === st.size &&
    f.quality_mtime_ms === Math.round(st.mtimeMs)
  ) {
    const meta = await readFileMetadata(file, { text: false, cover: false, layout: true });
    const counted = { bytes: 0 };
    images = await sampleChroma(
      file,
      (meta.layout?.images ?? []).map((i) => i.entry),
      JSON.parse(f.images_json) as ImageFact[],
      counted,
    );
    await pacer.take(counted.bytes);
    vertical = f.vertical === null ? null : f.vertical === 1;
    coverSide = f.cover_side;
  } else {
    const out = await readerPictures(reader, file);
    if (!out.ok) return null;
    await pacer.take(out.data.bytesRead);
    images = out.data.images;
    vertical = out.data.vertical;
    coverSide = out.data.coverSide;
  }
  const cache = openStage3Cache(cacheDir);
  try {
    saveLibraryPictures(db, cache, lib.libraryId, id, st, images, vertical, coverSide);
  } finally {
    cache.close();
  }
  return images;
}
