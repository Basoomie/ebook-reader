/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * English books part F: the words of an English library's stage-5 card (genres and tags): the
 * run's bar, what it would change, the check on the labeled books and the paused fields. The
 * server sends an English library's stage 5 in its own shape (`english: true`). Pure (tested).
 */
import type { FieldPause, Stage4Write } from './cleanup-api';
import { n, type ProgressBar } from './cleanup-text';
import { belowSentence, type Stage5Bars } from './stage5-text';

export interface En5SetScore {
  books: number;
  applied: number;
  right: number;
  core: number;
  found: number;
  rightPercent: number | null;
  foundPercent: number | null;
}

export interface En5HalfScore {
  genres: En5SetScore;
  subjects: En5SetScore;
  tags: En5SetScore;
}

export interface En5Gate {
  build: En5HalfScore;
  held: En5HalfScore;
  /** Bars the held-out half falls below (empty: passed). */
  below: string[];
  held_fields: { genres: boolean; tags: boolean };
}

export interface En5Counts {
  books: number;
  added: number;
  removed: number;
  imported: number;
  noFormat: number;
  noTerms: number;
  /** Labeled books whose change went to Review (rules 3). */
  /** Books with a term that waits for an answer in Review. */
  held?: number;
  /** Its name before (a run made earlier). */
  labeledWrong?: number;
}

export type En5Phase = 'evidence' | 'models' | 'decide' | 'gate' | 'propose' | 'done';

export interface En5Status {
  english: true;
  waiting: string | null;
  ready: boolean;
  running: boolean;
  progress: {
    phase: En5Phase;
    startedAt: number;
    finishedAt: number | null;
    items: number;
    labeledItems: number;
    decided: number;
    answers: Record<string, number> | null;
    wait: string | null;
    costUsd: number | null;
    gate: En5Gate | null;
    counts: En5Counts | null;
    error: string | null;
  } | null;
  fieldPauses: FieldPause[];
  write: Stage4Write | null;
}

/** Whether a stage-5 status is an English library's. */
export function isEn5Status(s: unknown): s is En5Status {
  return !!s && typeof s === 'object' && (s as { english?: unknown }).english === true;
}

const PHASE_WORDS: Record<En5Phase, string> = {
  evidence: 'Reading the books and their sources',
  models: 'Asking the two models',
  decide: 'Deciding each book',
  gate: 'Checking the labeled books',
  propose: 'Listing the changes',
  done: 'Done'
};

/** The run's bar while it works (null once done). */
export function en5Bar(p: En5Status['progress']): ProgressBar | null {
  if (!p || p.phase === 'done' || p.error) return null;
  const items = Math.max(0, p.items);
  if (p.phase === 'models') {
    const answered = p.answers?.answered ?? 0;
    // Two models: two answers a book.
    const total = items * 2;
    return {
      label: `${PHASE_WORDS.models}: ${n(answered)} of ${n(total)} answers`,
      fraction: total > 0 ? Math.min(1, answered / total) : 0,
      eta: null
    };
  }
  if (p.phase === 'decide' || p.phase === 'propose') {
    return {
      label: `${PHASE_WORDS[p.phase]}: ${n(p.decided)} of ${n(items)} books`,
      fraction: items > 0 ? Math.min(1, p.decided / items) : 0,
      eta: null
    };
  }
  return { label: PHASE_WORDS[p.phase], fraction: 0, eta: null };
}

/** What the run would change, once done. */
export function en5CountLines(c: En5Counts | null): string[] {
  if (!c) return [];
  const review = c.held ?? c.labeledWrong ?? 0;
  const lines = [
    `${n(c.books)} books to change: ${n(c.added)} tags added, ${n(c.removed)} taken off.`
  ];
  if (c.imported > 0)
    lines.push(
      `${n(c.imported)} of the tags taken off came with the import: junk, or another spelling of a label the book gets.`
    );
  if (review > 0)
    lines.push(
      `${n(review)} ${review === 1 ? 'book has' : 'books have'} a term that waits for your answer: in Review, not written.`
    );
  if (c.noTerms > 0) lines.push(`${n(c.noTerms)} books get no genre or subject.`);
  return lines;
}

const pct = (v: number | null) => (v === null ? '–' : `${v} %`);

/** The check on the labeled books, held-out half first: one row per field. */
export function en5GateRows(g: En5Gate | null): {
  field: string;
  name: string;
  right: string;
  found: string;
  books: number;
  paused: boolean;
}[] {
  if (!g) return [];
  const names: [keyof En5HalfScore, string, boolean][] = [
    ['genres', 'Genres and subjects', g.held_fields.genres],
    ['subjects', 'Subjects', g.held_fields.genres],
    ['tags', 'Story tags', g.held_fields.tags]
  ];
  return names.map(([field, name, paused]) => ({
    field,
    name,
    right: pct(g.held[field].rightPercent),
    found: pct(g.held[field].foundPercent),
    books: g.held[field].books,
    paused
  }));
}

/** A paused field, in words. */
export function en5PauseLine(p: FieldPause): string {
  const name = p.field === 'tags' ? 'Story tags' : p.field === 'genres' ? 'Genres' : p.field;
  const why =
    p.reason === 'gate'
      ? 'paused because these rules measured below its bar'
      : `paused (${p.reason})`;
  return `${name}: ${why}${p.detail ? ` (${p.detail})` : ''}. A change that adds one waits.`;
}

const EN_SET_NAMES: Record<string, string> = { genres: 'Genres and subjects', tags: 'Story tags' };

/** "Can it be trusted?" in one sentence ('' before the labeled books were checked). */
export function en5CheckText(g: En5Gate | null): string {
  if (!g) return '';
  if (g.below.length) return g.below.map((b) => belowSentence(b, EN_SET_NAMES)).join(' ');
  if (!g.held.genres.books && !g.held.tags.books)
    return 'These rules reached the bars when they were measured.';
  return `On the labeled books: genres ${pct(g.held.genres.rightPercent)} right, story tags ${pct(g.held.tags.rightPercent)} right.`;
}

/** The rows of "Checked on the labeled books" (the held-out half), with each bar. */
export function en5GateTable(
  g: En5Gate | null,
  bars: Stage5Bars | null = null
): { label: string; right: string; bar: string; ok: boolean | null; more: string[] }[] {
  return en5GateRows(g).map((r) => ({
    label: r.name,
    right: `${r.right} right · ${r.found} found`,
    bar:
      !bars || r.field === 'subjects'
        ? ''
        : r.field === 'tags'
          ? `${bars.tagsRight} % right${bars.tagsFound ? ` · ${bars.tagsFound} % found` : ''}`
          : `${bars.genresRight} % right${bars.genresFound ? ` · ${bars.genresFound} % found` : ''}`,
    ok: r.field === 'subjects' ? null : !r.paused,
    more: [n(r.books)]
  }));
}
