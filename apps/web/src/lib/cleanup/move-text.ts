/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { etaText } from './cleanup-text';
/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Manga part A on /cleanup: the card "Move manga to the manga library" (its words, lines and
 * bar). Pure: the server's answers in, text out.
 */

export type MoveMode = 'off' | 'analyse' | 'on';
export type MovePhase = 'select' | 'spot' | 'write' | 'done';
export type MoveHold =
  | 'real_text'
  | 'no_epub'
  | 'no_count'
  | 'incomplete'
  | 'too_long'
  | 'not_in_reader';

export interface MoveStatus {
  mode: MoveMode;
  pausedReason: string | null;
  pausedDetail: string | null;
  analysisId: string;
  progress: {
    run: number;
    phase: MovePhase;
    counts: {
      tagged: number;
      auto: number;
      held: Partial<Record<MoveHold, number>>;
      withData: number;
      alreadyMoved: number;
    };
    write: { batches: string[]; waiting: string | null; startedAt: number | null };
    finishedAt: number | null;
    error: string | null;
  };
  bar: { label: string; done: number; total: number; leftMs: number | null } | null;
  proposals: Record<string, number>;
  moved: number;
  spot: { total: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  target: {
    id?: string;
    folder: string;
    name?: string;
    enabled?: boolean;
    language?: string | null;
    calibreLibrary?: string | null;
    missing?: boolean;
  };
  source: { id: string; folder: string | null } | null;
}

export interface MoveBook {
  changeId: number;
  calibreId: number;
  uuid: string;
  title: string;
  authors: string[];
  series: string | null;
  tags: string[];
  matched: string[];
  formats: string[];
  chars: number | null;
  hold: MoveHold | null;
  holdText: string | null;
  holdDetail: string | null;
  readerBookId: string | null;
  readerHasData: boolean;
  state: string;
  klass: string;
  decidedBy: string | null;
  verdict?: 'right' | 'wrong' | null;
}

export const MOVE_MODE_LABELS: Record<MoveMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const MOVE_HINTS: Record<MoveMode, string> = {
  off: 'Nothing runs.',
  analyse:
    'Preview: finds the books tagged マンガ or 画像のみ, holds the ones that look like text, and draws 30 for the spot check. Nothing is changed in Calibre.',
  on: 'Moves the books to the manga library in batches: each is added there with every field and checked, then removed here the usual way. Your reading data stays with each book. Undo per batch in the batches list.'
};

export const MOVE_PHASES: Record<MovePhase, string> = {
  select: 'Finding the books',
  spot: 'Your check',
  write: 'Moving the books',
  done: 'Done'
};

export const MOVE_HOLDS: { hold: MoveHold; label: string }[] = [
  { hold: 'real_text', label: 'Real text' },
  { hold: 'no_epub', label: 'No EPUB' },
  { hold: 'no_count', label: 'Not counted' },
  { hold: 'incomplete', label: 'File incomplete' },
  { hold: 'too_long', label: 'Name too long' },
  { hold: 'not_in_reader', label: 'Not in the reader' }
];

const n = (x: number) => x.toLocaleString('en-US');

/** The card's lines: what was found, what was moved, what the move waits for. */
export function moveLines(s: MoveStatus | null): string[] {
  if (!s || s.mode === 'off') return [];
  const p = s.progress;
  const out: string[] = [];
  if (p.error) out.push(`Stopped: ${p.error}`);
  if (s.target.missing)
    out.push(`The reader has no library in the folder "${s.target.folder}" yet.`);
  else if (s.target.enabled === false || !s.target.language)
    out.push(
      `Switch the library "${s.target.folder}" on in the reader (with its language) before On.`
    );
  if (p.phase !== 'select') {
    const held = Object.values(p.counts.held).reduce((a, b) => a + (b ?? 0), 0);
    out.push(
      `${n(p.counts.tagged)} books tagged マンガ or 画像のみ: ${n(p.counts.auto)} to move, ${n(held)} held for you to look at.`
    );
    if (p.counts.withData > 0)
      out.push(
        `${n(p.counts.withData)} of them have your reading data; it stays with each book (the same book in the reader).`
      );
  }
  const left = (s.proposals['auto:proposed'] ?? 0) + (s.proposals['auto:queued'] ?? 0);
  if (s.moved > 0 || (s.mode === 'on' && left > 0))
    out.push(`Moved: ${n(s.moved)}${left > 0 ? `, ${n(left)} to move` : ''}.`);
  if (s.spot.total > 0 && p.phase !== 'write' && p.phase !== 'done') out.push(spotLine(s));
  return out;
}

/** The spot check's line (On waits for it). */
export function spotLine(s: MoveStatus): string {
  const c = s.spot;
  if (s.spotPassed) return `Your check passed: ${n(c.right)} of ${n(c.total)} marked right.`;
  if (c.wrong > 0)
    return `Your check: ${n(c.wrong)} marked wrong. On stays off until none is wrong.`;
  return `Your check: ${n(c.total - c.open)} of ${n(c.total)} marked. Mark every book before On.`;
}

/** The bar: label, fraction and the time left. */
export function moveBar(
  s: MoveStatus | null
): { label: string; fraction: number; eta: string | null } | null {
  const b = s?.bar;
  if (!b || b.total <= 0) return null;
  return {
    label: `Moving the books: ${n(b.done)} of ${n(b.total)}`,
    fraction: Math.min(1, b.done / b.total),
    // The same words as every other bar ("about 2 h 10 min left").
    eta: b.leftMs === null ? null : etaText(b.leftMs)
  };
}

/** A book's line: title, authors, its count and formats. */
export function moveBookLine(b: MoveBook): string {
  const parts = [
    b.title,
    b.authors.length ? b.authors.slice(0, 2).join(', ') : null,
    b.chars === null ? null : `${n(b.chars)} characters`,
    b.formats.length ? b.formats.join(', ') : null
  ].filter(Boolean);
  return parts.join(' · ');
}

/** Why a book is held, with its detail. */
export function holdLine(b: MoveBook): string {
  if (b.state === 'kept') return 'Kept here (your choice)';
  if (b.decidedBy === 'you' && b.klass === 'auto') return 'Moved anyway (your choice)';
  return [b.holdText, b.holdDetail].filter(Boolean).join(': ');
}

/** A sentence with its full stop. */
function sentence(text: string): string {
  const t = text.trim();
  return !t || /[.!?。]$/.test(t) ? t : `${t}.`;
}

/** The small lines under a book's title in a row: who wrote it, then what the file is. */
export function moveBookLines(b: MoveBook): string[] {
  return [
    [b.authors.slice(0, 2).join(', '), b.series ?? ''].filter(Boolean).join(' · '),
    [b.formats.join(', '), b.chars === null ? '' : `${n(b.chars)} characters`]
      .filter(Boolean)
      .join(' · ')
  ].filter(Boolean);
}

/** Why a book is held back, as the question's sentence. */
export function holdWhy(b: MoveBook): string {
  return sentence([b.holdText, b.holdDetail].filter(Boolean).join(': '));
}

/** The choice made for a held book, in the words of its button; null: not decided. */
export function moveChoice(b: {
  state: string;
  klass: string;
  decidedBy: string | null;
}): string | null {
  if (b.state === 'kept') return 'Keep it here';
  if (b.decidedBy === 'you' && b.klass === 'auto') return 'Move it';
  return null;
}

/** The chips of "Manga held back": every reason a book can be held for. */
export const MOVE_HOLD_CHIPS: { id: string; label: string }[][] = [
  [{ id: 'all', label: 'All' }, ...MOVE_HOLDS.map((h) => ({ id: h.hold, label: h.label }))]
];

/** What stops the move before it can start: the error, or the manga library not being ready. */
export function moveStops(s: MoveStatus | null): string[] {
  return moveLines(s).filter(
    (l) =>
      l.startsWith('Stopped: ') ||
      l.startsWith('The reader has no library') ||
      l.startsWith('Switch the library')
  );
}

/** The sentence of "Can it be trusted?": how the user's check stands. */
export function checkText(c: {
  total: number;
  right: number;
  wrong: number;
  open: number;
}): string {
  if (c.wrong > 0)
    return `Your check: ${n(c.wrong)} of ${n(c.total)} marked wrong. On stays closed until none is wrong.`;
  if (c.open > 0)
    return `Your check: ${n(c.total - c.open)} of ${n(c.total)} marked so far. On opens when every one is marked and none is wrong.`;
  return `Your check: ${n(c.right)} of ${n(c.total)} marked right.`;
}
