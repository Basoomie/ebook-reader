/**
 * Manga part D1: the picture work the reader processes do (stage3-work dispatches it; tests and
 * stand-in readers run the very same functions in-process):
 *
 *   pictures      one book's picture facts (every picture in manifest order: pHash, longest side,
 *                 JPEG quantization, colour), its writing direction and cover size
 *   pictureMatch  the page index over the stored picture facts of one or more libraries (the
 *                 regenerable cache's `pictures` table, opened read-only) plus any books given,
 *                 the candidate pairs, and each pair measured at both distances: the index of
 *                 ~1 M pages takes seconds and hundreds of MB, kept off the server
 *
 * Calibre and source files are opened only through calibre/source-fs (read-only).
 */
import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { openSourceFile, resolveInside, statFile } from '../calibre/source-fs';
import { ZipFile } from '../migration/zip-read';
import { readFileMetadata } from './file-metadata';
import { epubImageFacts } from './stage3-images';
import {
  buildPictureIndex,
  colourShare,
  measurePictures,
  pictureCandidates,
  type PictureBook,
  type PictureMeasure,
  type PictureRuleSettings,
} from './stage3-pictures';
import type { ImageFact } from './stage3-rules';

export interface PicturesRequest {
  id: number;
  type: 'pictures';
  file: string;
}

export interface PicturesResult {
  images: ImageFact[];
  vertical: boolean | null;
  coverSide: number | null;
  bytesRead: number;
  durationMs: number;
}

/** A book in the picture index: a library book, or a book given with the request (a new file). */
export interface PictureRef {
  /** The library's reader id, or null for a given book. */
  library: string | null;
  /** The Calibre id, or the given book's key. */
  id: number;
}

export interface PictureMatchRequest {
  id: number;
  type: 'pictureMatch';
  cacheFile: string;
  /** The libraries whose stored picture facts go into the index (only these books of each). */
  libraries: { libraryId: string; ids: number[] }[];
  /** Books given with the request (new files: key < 0), with their picture facts. */
  extra: { key: number; pictures: ImageFact[] }[];
  /** Only pairs with one of these books (given keys, or library ids as "<library>:<id>"). */
  only: string[] | null;
  rules: Pick<
    PictureRuleSettings,
    'samePageBits' | 'presentBits' | 'reviewFloor' | 'minPages' | 'colourChroma'
  > & { commonBooks: number; minShared: number };
}

/** A measure sent back: the counts and the first unmatched pages (for the page's thumbnails). */
export type SentMeasure = Omit<PictureMeasure, 'unmatchedA' | 'unmatchedB' | 'byDistance'> & {
  unmatchedA: number[];
  unmatchedB: number[];
  unmatchedCountA: number;
  unmatchedCountB: number;
};

export interface MatchedPicturePair {
  a: PictureRef;
  b: PictureRef;
  same: SentMeasure;
  present: SentMeasure;
  colour: { a: number | null; b: number | null };
}

export interface PictureMatchResult {
  books: number;
  pages: number;
  commonPages: number;
  candidates: number;
  pairs: MatchedPicturePair[];
  durationMs: number;
}

const UNMATCHED_SENT = 24;

/** The cache table the stored picture facts live in (regenerable from cleanup.db's text_facts). */
export const PICTURES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS pictures (
    library_id  TEXT NOT NULL,
    calibre_id  INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    mtime_ms    INTEGER NOT NULL,
    facts       TEXT NOT NULL,
    PRIMARY KEY (library_id, calibre_id)
  )`;

export async function readPictures(file: string): Promise<PicturesResult> {
  const started = Date.now();
  const counted = { bytes: 0 };
  const meta = await readFileMetadata(file, { text: false, cover: true, layout: true, counted });
  const images = await epubImageFacts(
    file,
    (meta.layout?.images ?? []).map((i) => i.entry),
    counted,
  );
  return {
    images,
    vertical: meta.layout?.vertical ?? null,
    coverSide: meta.cover ? Math.max(meta.cover.width, meta.cover.height) : null,
    bytesRead: counted.bytes,
    durationMs: Date.now() - started,
  };
}

function sent(m: PictureMeasure): SentMeasure {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { byDistance, ...rest } = m;
  return {
    ...rest,
    unmatchedA: m.unmatchedA.slice(0, UNMATCHED_SENT),
    unmatchedB: m.unmatchedB.slice(0, UNMATCHED_SENT),
    unmatchedCountA: m.unmatchedA.length,
    unmatchedCountB: m.unmatchedB.length,
  };
}

/** Restores a sent measure as a PictureMeasure for the rules (only the counts are read there). */
export function asMeasure(m: SentMeasure): PictureMeasure {
  const pad = (xs: number[], n: number) =>
    xs.length >= n ? xs : [...xs, ...Array.from({ length: n - xs.length }, () => -1)];
  return {
    ...m,
    unmatchedA: pad(m.unmatchedA, m.unmatchedCountA),
    unmatchedB: pad(m.unmatchedB, m.unmatchedCountB),
    byDistance: [],
  };
}

export function matchPictures(req: Omit<PictureMatchRequest, 'id' | 'type'>): PictureMatchResult {
  const started = Date.now();
  const refs: PictureRef[] = [];
  const books: PictureBook[] = [];
  const add = (ref: PictureRef, pictures: ImageFact[]) => {
    refs.push(ref);
    books.push({ id: refs.length - 1, pictures });
  };
  if (req.libraries.length) {
    const db = new Database(req.cacheFile, { readonly: true, fileMustExist: true });
    try {
      for (const lib of req.libraries) {
        const wanted = new Set(lib.ids);
        const rows = db
          .prepare(
            'SELECT calibre_id, facts FROM pictures WHERE library_id = ? ORDER BY calibre_id',
          )
          .iterate(lib.libraryId) as Iterable<{ calibre_id: number; facts: string }>;
        for (const r of rows) {
          if (!wanted.has(r.calibre_id)) continue;
          add({ library: lib.libraryId, id: r.calibre_id }, JSON.parse(r.facts) as ImageFact[]);
        }
      }
    } finally {
      db.close();
    }
  }
  for (const e of req.extra) add({ library: null, id: e.key }, e.pictures);
  const keyOf = (r: PictureRef) => (r.library === null ? String(r.id) : `${r.library}:${r.id}`);
  const onlySet = req.only ? new Set(req.only) : null;
  const only = onlySet
    ? new Set(refs.map((r, i) => (onlySet.has(keyOf(r)) ? i : -1)).filter((i) => i >= 0))
    : undefined;
  const index = buildPictureIndex(books, { commonBooks: req.rules.commonBooks });
  const cands = pictureCandidates(index, {
    minShared: req.rules.minShared,
    maxDistance: req.rules.samePageBits,
    only,
  });
  const pairs: MatchedPicturePair[] = [];
  for (const c of cands) {
    const a = books[c.a];
    const b = books[c.b];
    const same = measurePictures(a, b, index, { maxDistance: req.rules.samePageBits });
    if (
      Math.max(same.aInB, same.bInA) < req.rules.reviewFloor ||
      same.matched < req.rules.minPages
    ) {
      continue;
    }
    const present = measurePictures(a, b, index, { maxDistance: req.rules.presentBits });
    pairs.push({
      a: refs[c.a],
      b: refs[c.b],
      same: sent(same),
      present: sent(present),
      colour: {
        a: colourShare(a, index.counted.get(a.id) ?? [], req.rules),
        b: colourShare(b, index.counted.get(b.id) ?? [], req.rules),
      },
    });
  }
  return {
    books: books.length,
    pages: index.pages,
    commonPages: index.commonPages,
    candidates: cands.length,
    pairs,
    durationMs: Date.now() - started,
  };
}

/**
 * One picture of a Calibre book (by its place among the book's pictures, manifest order: as the
 * picture facts count them) as a JPEG 300 px high, for the review row. Read only (source-fs);
 * kept by the file's size and mtime in CACHE_DIR/cleanup/pages, this module's only write (the
 * cleanup's static guard pins it there: never near a Calibre library).
 */
export async function pageThumbnail(
  libDir: string,
  filePath: string,
  at: number,
  cacheRoot: string,
): Promise<Buffer> {
  const pagesDir = path.join(cacheRoot, 'cleanup', 'pages');
  const file = resolveInside(libDir, filePath);
  const st = await statFile(file);
  if (!st) throw new Error('The file is gone');
  const key = createHash('sha1')
    .update(`${filePath}|${st.size}|${Math.round(st.mtimeMs)}|${at}`)
    .digest('hex');
  const cached = path.join(pagesDir, `${key}.jpg`);
  try {
    return await fs.promises.readFile(cached);
  } catch {
    // made below
  }
  const meta = await readFileMetadata(file, { text: false, cover: false, layout: true });
  const entry = meta.layout?.images[at]?.entry;
  if (!entry) throw new Error('No picture at that place');
  const zip = await ZipFile.open(file, openSourceFile);
  let bytes: Buffer;
  try {
    const e = zip.get(entry);
    if (!e) throw new Error('No picture at that place');
    bytes = await zip.readBytes(e, 64 * 1024 * 1024);
  } finally {
    await zip.close();
  }
  const jpeg = await sharp(bytes, { failOn: 'none', limitInputPixels: 100_000_000 })
    .resize({ height: 300, withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .toBuffer();
  await fs.promises.mkdir(pagesDir, { recursive: true });
  await fs.promises.writeFile(cached, jpeg);
  return jpeg;
}
