/**
 * English books part C: the stage-2 gate of an English library, on part B's labeled books.
 *
 * The labels are keyed by the EPUB's SHA-256 (the import records it for every file it adds):
 * english-library is filled by the import, so a labeled book has no Calibre id until then.
 *
 * - Titles: of the labeled books whose title is stage 2's to write (Calibre holds the file's
 *   own), at least the title bar right AND at least `gate.marginPoints` better than the title
 *   Calibre takes from the file.
 * - Authors: the first author at least the authors bar right.
 * The result has the Japanese gate's shape (the page shows both the same way): the books are in
 * the groups "agree" (Calibre holds the file's value) and "conflict" (it has its own).
 */
import fs from 'fs';
import path from 'path';
import { gateBar, type CleanupSettings } from '../settings';
import type { GateResult, FieldVerdict } from '../stage2-gate';
import {
  type ApplyGroup,
  type CalibreFacts,
  type FieldProposal,
  type FileFacts,
  valueAfterAuto,
} from '../stage2-rules';
import { pct, type GroupScore, type Stage2Score } from '../stage2-score';
import { authorGroupEn, calibreAuthorsFromFile, titleGroupEn } from './stage2-rules';
import { nameKeyEn, titleKeyEn } from './text';
import { readChecked } from '../measuring';

/** The English labeled books, beside the Japanese labels file. */
export const EN_LABELS_FILENAME = 'english/books.json';

/** One labeled English book (english/books.json value; the key is the file's SHA-256). */
export interface EnLabel {
  id: string;
  /** Part B's halves: the rules were written on `build` and checked on `held`. */
  half: 'build' | 'held';
  title: string;
  title_alt?: string[];
  authors: string[];
  /** Another accepted set of authors. */
  authors_alt?: string[];
  /** Other accepted spellings of the first author. */
  authors_first_alt?: string[];
  illustrators?: string[];
  [key: string]: unknown;
}

export interface EnScoredBook {
  id: string;
  gold: EnLabel;
  cal: CalibreFacts;
  file: FileFacts;
  proposals: FieldProposal[];
}

export function englishLabelsFile(japaneseLabelsFile: string): string {
  return path.join(path.dirname(japaneseLabelsFile), EN_LABELS_FILENAME);
}

const labelsRead = new Map<string, { key: string; labels: Record<string, EnLabel> }>();

export function loadEnLabels(file: string): {
  labels: Record<string, EnLabel> | null;
  error: string | null;
  missing?: boolean;
} {
  try {
    const text = readChecked(file);
    const st = fs.statSync(file);
    const key = `${st.size}|${st.mtimeMs}|${st.ino}`;
    const hit = labelsRead.get(file);
    if (hit && hit.key === key) return { labels: hit.labels, error: null };
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { labels: null, error: `${file} is not a map of labeled books` };
    }
    labelsRead.set(file, { key, labels: raw as Record<string, EnLabel> });
    return { labels: raw as Record<string, EnLabel>, error: null };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return {
      labels: null,
      missing: e.code === 'ENOENT',
      error: e.code === 'ENOENT' ? `${file} is not there` : `${file}: ${e.message}`,
    };
  }
}

export function titleRightEn(value: unknown, l: EnLabel): boolean {
  if (typeof value !== 'string') return false;
  const v = titleKeyEn(value);
  return [l.title, ...(l.title_alt ?? [])].some((t) => titleKeyEn(t) === v);
}

export function firstAuthorRightEn(value: unknown, l: EnLabel): boolean {
  const first = Array.isArray(value) ? (value[0] as unknown) : undefined;
  if (typeof first !== 'string' || first === '') return false;
  const firsts = [l.authors[0], ...(l.authors_first_alt ?? []), l.authors_alt?.[0]];
  return firsts.some((a) => !!a && nameKeyEn(a) === nameKeyEn(first));
}

const sameNames = (a: readonly string[], b: readonly string[]) => {
  const key = (xs: readonly string[]) => [...new Set(xs.map((x) => nameKeyEn(x)))].sort().join('|');
  return key(a) === key(b);
};

const emptyGroup = (): GroupScore => ({ n: 0, applied: 0, calibre: 0, file: 0, review: 0 });
const GROUPS: ApplyGroup[] = ['unknown', 'processed', 'agree', 'conflict'];
const emptyGroups = () =>
  Object.fromEntries(GROUPS.map((g) => [g, emptyGroup()])) as Record<ApplyGroup, GroupScore>;

export function scoreStage2En(books: Iterable<EnScoredBook>): Stage2Score {
  const s: Stage2Score = {
    books: 0,
    title: emptyGroups(),
    authors: emptyGroups(),
    illustrator: { n: 0, applied: 0 },
    misses: [],
  };
  for (const b of books) {
    s.books += 1;
    const { gold: l, cal, file, proposals } = b;
    const tg = titleGroupEn(cal, file);
    const t = s.title[tg];
    t.n += 1;
    const title = valueAfterAuto('title', cal, proposals);
    if (titleRightEn(title, l)) t.applied += 1;
    else if (tg !== 'conflict')
      s.misses.push({ id: b.id, field: 'title', group: tg, value: title, label: l.title });
    if (titleRightEn(cal.title, l)) t.calibre += 1;
    if (titleRightEn(file.title ?? '', l)) t.file += 1;
    if (proposals.some((p) => p.field === 'title' && p.class === 'review')) t.review += 1;

    const ag = authorGroupEn(cal, file);
    const a = s.authors[ag];
    a.n += 1;
    const authors = valueAfterAuto('authors', cal, proposals);
    if (firstAuthorRightEn(authors, l)) a.applied += 1;
    else if (ag !== 'conflict')
      s.misses.push({ id: b.id, field: 'authors', group: ag, value: authors, label: l.authors });
    if (firstAuthorRightEn(cal.authors, l)) a.calibre += 1;
    if (firstAuthorRightEn(calibreAuthorsFromFile(file.en?.creators ?? []), l)) a.file += 1;
    if (proposals.some((p) => p.field === 'authors' && p.class === 'review')) a.review += 1;

    const ill = proposals.find((p) => p.field === 'illustrator' && p.class === 'auto');
    if (ill && Array.isArray(l.illustrators)) {
      s.illustrator.n += 1;
      if (sameNames(ill.new as string[], l.illustrators)) s.illustrator.applied += 1;
    }
  }
  return s;
}

const f1 = (x: number) => `${x.toFixed(1)} %`;

function titleVerdictEn(t: GroupScore, s: CleanupSettings): FieldVerdict {
  if (t.n < s.gate.minBooks) return { ok: true, reason: null };
  const bar = gateBar(s, 'title');
  const applied = pct(t.applied, t.n)!;
  const file = pct(t.file, t.n)!;
  if (applied < bar)
    return {
      ok: false,
      reason: `Titles paused: ${f1(applied)} right on the labeled books, below ${bar} %`,
    };
  if (applied - file < s.gate.marginPoints)
    return {
      ok: false,
      reason: `Titles paused: ${f1(applied)} right, only ${(applied - file).toFixed(1)} points better than the titles Calibre takes from the files (${f1(file)}); needs ${s.gate.marginPoints}`,
    };
  return { ok: true, reason: null };
}

function authorsVerdictEn(a: GroupScore, s: CleanupSettings): FieldVerdict {
  if (a.n < s.gate.minBooks) return { ok: true, reason: null };
  const bar = gateBar(s, 'authors');
  const p = pct(a.applied, a.n)!;
  return p < bar
    ? {
        ok: false,
        reason: `Authors paused: the first author is right on ${f1(p)} of the labeled books, below ${bar} %`,
      }
    : { ok: true, reason: null };
}

export function evaluateGateEn(
  books: EnScoredBook[],
  missing: number,
  settings: CleanupSettings,
  now = Date.now(),
): GateResult {
  const score = scoreStage2En(books);
  const { misses, ...rest } = score;
  const review: Record<string, { n: number; review: number }> = {};
  for (const b of books) {
    for (const f of new Set(b.proposals.map((p) => p.field))) {
      const r = (review[f] ??= { n: 0, review: 0 });
      r.n += 1;
      if (b.proposals.some((p) => p.field === f && p.class === 'review')) r.review += 1;
    }
  }
  return {
    evaluatedAt: now,
    labeled: books.length,
    missing,
    score: rest,
    misses: misses.slice(0, 200),
    fields: {
      title: titleVerdictEn(score.title.agree, settings),
      authors: authorsVerdictEn(score.authors.agree, settings),
    },
    reviewShare: Object.fromEntries(
      Object.entries(review).map(([f, r]) => [
        f,
        Math.round((1000 * r.review) / Math.max(1, books.length)) / 10,
      ]),
    ),
  };
}
