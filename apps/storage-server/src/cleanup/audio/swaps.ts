/**
 * "Use the new copy" (the user, 2026-12-30): a library book's files swapped for another
 * download's, in the same folder, so Audiobookshelf keeps the item and your place. Planned here
 * inside a library-changes run, carried out by the linking sidecar (1.10.0 swapOut/swapIn).
 * The library only loses a name whose download still has the same file; nothing under the
 * torrents is moved or deleted. 'put_back' does the same the other way round.
 */
import type Database from 'better-sqlite3';
import type { AudioLibrary } from './library';

/** One file of a swap: its name in the book's folder and the download that is that file. */
export interface SwapFile {
  fileId: number;
  name: string;
  rel: string;
  size: number;
  mtimeMs: number;
  dev: number;
  ino: number;
}

export interface Swap {
  reviewId: number;
  bookId: number;
  folder: string;
  out: SwapFile[];
  in: SwapFile[];
  /** This swap puts the old files back. */
  back: boolean;
}

/** What a swap's change row keeps (in `reviews_json`): enough to record it and to put it back. */
export interface SwapNote extends Swap {
  kind: 'swap';
  text: string;
}

interface FileRow {
  id: number;
  rel_path: string;
  rel_path_raw: string | null;
  size: number;
  mtime_ms: number;
  dev: number;
  ino: number;
}

interface LedgerRow {
  id: number;
  folder: string;
  files_json: string;
}

const base = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);

export const swapNote = (reviewsJson: string): SwapNote | null =>
  (JSON.parse(reviewsJson) as { kind: string }[]).find((r): r is SwapNote => r.kind === 'swap') ??
  null;

/**
 * The swaps your choices ask for, checked against what the last walks saw. A choice that can't be
 * carried out safely is returned with its reason and left open.
 */
export function planSwaps(
  db: Database.Database,
  lib: AudioLibrary,
  analysisId: string,
): { swaps: Swap[]; refused: { reviewId: number; why: string }[] } {
  const swaps: Swap[] = [];
  const refused: { reviewId: number; why: string }[] = [];
  const reviews = db
    .prepare(
      `SELECT id, decision, detail_json FROM audio_arrival_reviews
       WHERE library = ? AND kind = 'better_copy' AND resolved_at IS NULL
         AND decision IN ('use_new', 'put_back') ORDER BY id`,
    )
    .all(lib.key) as { id: number; decision: string; detail_json: string }[];
  if (!reviews.length) return { swaps, refused };

  const ledger = db
    .prepare('SELECT id, folder, files_json FROM audio_library_books WHERE library = ?')
    .all(lib.key) as LedgerRow[];
  const libIno = db.prepare(
    `SELECT ino FROM audio_files WHERE library = ? AND root = 'library' AND rel_path = ? AND gone_at IS NULL`,
  );
  const torrentByIno = db.prepare(
    `SELECT id, rel_path, rel_path_raw, size, mtime_ms, dev, ino FROM audio_files
     WHERE library = ? AND root = 'torrents' AND ino = ? AND gone_at IS NULL ORDER BY id LIMIT 1`,
  );
  const fileById = db.prepare(
    `SELECT id, rel_path, rel_path_raw, size, mtime_ms, dev, ino FROM audio_files
     WHERE id = ? AND root = 'torrents' AND gone_at IS NULL`,
  );
  const copy = db.prepare(
    'SELECT file_ids FROM audio_dup_copies WHERE analysis_id = ? AND copy_key = ?',
  );
  const filesOf = (key: string): FileRow[] | null => {
    const c = copy.get(analysisId, key) as { file_ids: string } | undefined;
    if (!c) return null;
    const rows = (JSON.parse(c.file_ids) as number[]).map(
      (id) => fileById.get(id) as FileRow | undefined,
    );
    return rows.every(Boolean) ? (rows as FileRow[]) : null;
  };
  const swapFile = (r: FileRow, name: string): SwapFile => ({
    fileId: r.id,
    name,
    rel: r.rel_path,
    size: r.size,
    mtimeMs: r.mtime_ms,
    dev: r.dev,
    ino: r.ino,
  });
  /** The inode of a ledger file now: the library's own walk, else its download's. */
  const inoOf = (b: LedgerRow, f: { fileId: number; name: string }): number | undefined => {
    const rel = `${b.folder.slice(lib.liveFolders.main.length + 1)}/${f.name}`;
    return (
      (libIno.get(lib.key, rel) as { ino: number } | undefined)?.ino ??
      (fileById.get(f.fileId) as FileRow | undefined)?.ino
    );
  };

  for (const r of reviews) {
    const no = (why: string) => refused.push({ reviewId: r.id, why });
    if (r.decision === 'put_back') {
      const last = db
        .prepare(
          `SELECT reviews_json FROM audio_library_changes
           WHERE state = 'applied' AND reviews_json LIKE '%"kind":"swap"%'
             AND json_extract(reviews_json, '$[0].reviewId') = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(r.id) as { reviews_json: string } | undefined;
      const note = last && swapNote(last.reviews_json);
      if (!note) {
        no('There is no swap to put back');
        continue;
      }
      // The old download as it is now.
      const old = note.out.map((f) => fileById.get(f.fileId) as FileRow | undefined);
      if (old.some((f) => !f)) {
        no('The old download is gone, so it cannot be put back');
        continue;
      }
      swaps.push({
        reviewId: r.id,
        bookId: note.bookId,
        folder: note.folder,
        out: note.in,
        in: old.map((f, i) => swapFile(f!, note.out[i].name)),
        back: true,
      });
      continue;
    }

    const detail = JSON.parse(r.detail_json) as { arrivals?: string[]; linked?: string[] };
    const next = (detail.arrivals ?? []).map(filesOf);
    const have = (detail.linked ?? []).map(filesOf);
    if (!next.length || next.some((f) => !f) || have.some((f) => !f)) {
      no('A download of this book is gone or has changed since it was compared');
      continue;
    }
    // One download is one copy of the book: two new copies are not mixed into one folder.
    if (next.length > 1) {
      no('There are two new copies; only one can take the place of yours');
      continue;
    }
    const haveInos = new Set((have as FileRow[][]).flat().map((f) => f.ino));
    const books = ledger.filter((b) =>
      (JSON.parse(b.files_json) as { fileId: number; name: string }[]).some((f) =>
        haveInos.has(inoOf(b, f) ?? -1),
      ),
    );
    if (books.length !== 1) {
      no('Your copy was not found as one book in the library');
      continue;
    }
    const b = books[0];
    const out: SwapFile[] = [];
    let onlyCopy = false;
    for (const f of JSON.parse(b.files_json) as { fileId: number; name: string }[]) {
      const ino = inoOf(b, f);
      const src =
        ino === undefined ? undefined : (torrentByIno.get(lib.key, ino) as FileRow | undefined);
      if (!src || src.rel_path_raw !== null) onlyCopy = true;
      else out.push(swapFile(src, f.name));
    }
    if (onlyCopy) {
      no('A file of your copy has no download any more, so the library keeps it');
      continue;
    }
    const parts = next[0] as FileRow[];
    const names = parts.map((f) => base(f.rel_path));
    // Several files play in name order: only names that are already the story's order are taken.
    if (new Set(names).size !== names.length || parts.some((f) => f.rel_path_raw !== null)) {
      no('The new copy’s file names can’t be used as they are');
      continue;
    }
    const clash = names.some((n) => out.some((o) => o.name === n));
    swaps.push({
      reviewId: r.id,
      bookId: b.id,
      folder: b.folder,
      back: false,
      out,
      // A name the old file still has gets a number; the download keeps its own name.
      in: parts.map((f, i) => swapFile(f, clash ? `new ${names[i]}` : names[i])),
    });
  }
  return { swaps, refused };
}
