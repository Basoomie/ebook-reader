/**
 * English books part F: stage 5's gate on the English genre labels (english/genre-labels.json
 * beside part B's labels: 131 books labeled blind on 2026-12-07 before any source or model answer
 * was read; build and held-out halves). Each label is (core, ok) as in Japanese (gate.ts): core
 * terms must be found, ok terms are also right. Scored with Japanese stage 5's scoreSet, each half
 * on its own; the bars (gate.stage5, the user's 2026-12-07) apply to the held-out half (the
 * rules were written from the build half only).
 *
 *   genres  genres and nonfiction subjects together (the bar), subjects also on their own line
 *   tags    story tags of the fiction books labeled with tags
 */
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { scoreSet, type SetScore } from '../gate';
import { GENRE_IDS, SUBJECT_IDS, TAG_IDS } from '../vocab';

export const EN_GENRE_LABELS_FILENAME = 'genre-labels.json';

export interface EnGenreLabel {
  id: string;
  half: 'build' | 'held';
  kind: 'fiction' | 'nonfiction';
  genres: [string[], string[]];
  tags?: [string[], string[]];
}

export function loadEnGenreLabels(file: string): Record<string, EnGenreLabel> | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as { books?: Record<string, EnGenreLabel> };
    return v && v.books && typeof v.books === 'object' ? v.books : null;
  } catch {
    return null;
  }
}

/** The English genre labels' file, beside part B's labels (english/books.json). */
export function enGenreLabelsFile(enLabelsFile: string | null): string | null {
  return enLabelsFile ? path.join(path.dirname(enLabelsFile), EN_GENRE_LABELS_FILENAME) : null;
}

/** The labeled books of a library by Calibre uuid (the file's SHA-256 through the import). */
export function labeledEn5Books(
  db: Database.Database,
  libraryId: string,
  file: string | null,
): Map<string, EnGenreLabel> {
  const out = new Map<string, EnGenreLabel>();
  const labels = file ? loadEnGenreLabels(file) : null;
  if (!labels) return out;
  const find = db.prepare(
    `SELECT calibre_uuid FROM calibre_arrival_files INDEXED BY calibre_arrival_files_sha
     WHERE sha256 = ? AND calibre_uuid IS NOT NULL AND outcome IN ('added', 'better')`,
  );
  const inLib = db.prepare(
    `SELECT 1 FROM en4_books WHERE library_id = ? AND calibre_uuid = ? LIMIT 1`,
  );
  for (const [sha, l] of Object.entries(labels))
    for (const r of find.all(sha) as { calibre_uuid: string }[]) {
      if (!inLib.get(libraryId, r.calibre_uuid)) continue;
      out.set(r.calibre_uuid, l);
      break;
    }
  return out;
}

export interface En5HalfScore {
  genres: SetScore;
  subjects: SetScore;
  tags: SetScore;
}

export interface En5GateResult {
  build: En5HalfScore;
  held: En5HalfScore;
  /** Bars the held-out half falls below (empty: passed). */
  below: string[];
  /** The fields held by the gate (genres: genres and subjects; tags). */
  held_fields: { genres: boolean; tags: boolean };
}

export interface En5Bars {
  genresRight: number;
  genresFound: number;
  tagsRight: number;
  tagsFound: number;
}

/**
 * The ids stage 5 decided for a labeled book that its label doesn't allow, as the gate counts them
 * wrong (genres and subjects against the label's genres, story tags against its tags). Such a
 * book's change goes to Review: a value known to be wrong is never written.
 */
export function labeledWrongIds(label: EnGenreLabel, ids: readonly string[]): string[] {
  const [gc, go] = label.genres;
  const genres = new Set([...gc, ...go]);
  const tags = label.tags ? new Set([...label.tags[0], ...label.tags[1]]) : null;
  return ids.filter((x) => {
    if (GENRE_IDS.has(x) || SUBJECT_IDS.has(x)) return !genres.has(x);
    if (tags && TAG_IDS.has(x)) return !tags.has(x);
    return false;
  });
}

/** Scores the labeled books; `applied(uuid)` gives the ids stage 5 decided for a book. */
export function scoreEn5(
  labeled: ReadonlyMap<string, EnGenreLabel>,
  applied: (uuid: string) => ReadonlySet<string> | null,
  bars: En5Bars,
): En5GateResult {
  const half = (h: 'build' | 'held'): En5HalfScore => {
    const g: Record<string, [string[], string[]]> = {};
    const s: Record<string, [string[], string[]]> = {};
    const t: Record<string, [string[], string[]]> = {};
    const byGid = new Map<string, string>();
    for (const [uuid, l] of labeled) {
      if (l.half !== h) continue;
      byGid.set(l.id, uuid);
      g[l.id] = l.genres;
      const [core, ok] = l.genres;
      if (l.kind === 'nonfiction')
        s[l.id] = [core.filter((x) => SUBJECT_IDS.has(x)), ok.filter((x) => SUBJECT_IDS.has(x))];
      if (l.tags) t[l.id] = l.tags;
    }
    const pick = (gid: string) => {
      const u = byGid.get(gid);
      return u ? applied(u) : null;
    };
    return {
      genres: scoreSet(g, pick, (x) => GENRE_IDS.has(x) || SUBJECT_IDS.has(x)),
      subjects: scoreSet(s, pick, (x) => SUBJECT_IDS.has(x)),
      tags: scoreSet(t, pick, (x) => TAG_IDS.has(x)),
    };
  };
  const build = half('build');
  const held = half('held');
  const below: string[] = [];
  const check = (name: string, s: SetScore, right: number, found: number) => {
    if (s.books === 0) return;
    if ((s.rightPercent ?? 100) < right)
      below.push(`${name}: ${s.rightPercent} % right (bar ${right} %)`);
    if ((s.foundPercent ?? 0) < found)
      below.push(`${name}: ${s.foundPercent} % found (bar ${found} %)`);
  };
  check('genres', held.genres, bars.genresRight, bars.genresFound);
  check('tags', held.tags, bars.tagsRight, bars.tagsFound);
  return {
    build,
    held,
    below,
    held_fields: {
      genres: below.some((b) => b.startsWith('genres')),
      tags: below.some((b) => b.startsWith('tags')),
    },
  };
}
