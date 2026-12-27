/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Move books by language on /cleanup: the card "Move books in English" (its words, lines and
 * bars). Pure: the server's answers in, text out.
 */

import { STOPPED } from './daily-ids-text';
import { etaText } from './cleanup-text';
import type { MoveMode } from './move-text';
import { STEP } from './run-steps';

/** How the line about an old helper starts (the panel shows it at the top). */
export const LANG_HELPER_NOTICE = 'The helper that writes to Calibre';

export type LangMovePhase = 'read' | 'select' | 'spot' | 'write' | 'done';

export interface LangMoveStatus {
  mode: MoveMode;
  pausedReason: string | null;
  pausedDetail: string | null;
  run: number;
  phase: LangMovePhase;
  waiting: string | null;
  error: string | null;
  sources: { id: string; name: string }[];
  targets: { id: string; name: string }[];
  target: { id: string; name: string } | null;
  read: {
    done: number;
    total: number;
    failed: number;
    startedAt: number | null;
    leftMs: number | null;
  };
  counts: {
    books: number;
    move: number;
    review: Record<string, number>;
    other: Record<string, number>;
    held: Record<string, number>;
    withData: number;
    alreadyMoved: number;
    forArrivals?: number;
    /** Books waiting for your answer in the manga move's review (`mangaWaits` names them). */
    forManga?: number;
  };
  /** The books waiting on the manga move's review (at most 100). */
  mangaWaits?: { title: string; library: string }[];
  moved: number;
  write: { done: number; total: number; startedAt: number | null } | null;
  spot: { total: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  batches: {
    id: string;
    kind: string;
    state: string;
    itemCount: number;
    createdAt: number;
    finishedAt: number | null;
  }[];
  sidecarReady: boolean;
}

export interface LangMoveBook {
  changeId: number;
  libraryId: string;
  calibreId: number;
  uuid: string;
  title: string;
  authors: string[];
  series: string | null;
  tags: string[];
  formats: string[];
  marked: string[];
  reason: string;
  reasonText: string;
  hold: string | null;
  holdText: string | null;
  holdDetail: string | null;
  jaShare: number;
  englishShare: number;
  letters: number;
  sampleEn: string;
  sampleJa: string;
  readerBookId: string | null;
  readerHasData: boolean;
  state: string;
  klass: string;
  decidedBy: string | null;
  verdict?: 'right' | 'wrong' | null;
}

export interface LangOtherBook {
  libraryId: string;
  uuid: string;
  calibreId: number;
  title: string | null;
  readerBookId: string | null;
  reason: string;
  reasonText: string;
  jaShare: number;
  englishShare: number;
  letters: number;
  sampleEn: string;
  sampleJa: string;
  error: string | null;
}

export const LANG_MOVE_HINTS: Record<MoveMode, string> = {
  off: 'Nothing runs.',
  analyse:
    'Preview: reads the text of every book with an EPUB (not the picture books), finds the books in English, lists the ones to look at and draws the spot check. Nothing is changed in Calibre.',
  on: 'Moves the books in English to the English library in batches: each is added there with every field and checked, then removed here the usual way. Your reading data stays with each book. Undo per batch in the batches list.'
};

export const LANG_MOVE_PHASES: Record<LangMovePhase, string> = {
  read: 'Reading the books',
  select: 'Deciding each book',
  spot: 'Your check',
  write: 'Moving the books',
  done: 'Done'
};

/** The review reasons and holds, in the order the card's chips show them. */
export const LANG_REVIEW_REASONS: { reason: string; label: string }[] = [
  { reason: 'bilingual', label: 'English and Japanese' },
  { reason: 'little_text', label: 'Little text' },
  { reason: 'same_title', label: 'Same title there' },
  { reason: 'too_long', label: 'Name too long' },
  { reason: 'not_in_reader', label: 'Not in the reader' },
  { reason: 'no_column', label: 'A column not there' }
];

/** Holds a book can't be moved past (its Move button isn't shown). */
const NEVER_MOVED = new Set(['too_long', 'not_in_reader', 'no_column']);

/** Whether "Move it" is offered for a book on the review list. */
export function langCanMove(b: { formats: string[]; hold: string | null }): boolean {
  return b.formats.includes('EPUB') && !(b.hold && NEVER_MOVED.has(b.hold));
}

const n = (x: number) => x.toLocaleString('en-US');
const pct = (x: number) => `${(x * 100).toFixed(x < 0.01 && x > 0 ? 2 : 1)} %`;
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + (b ?? 0), 0);

/** The card's title: where the books go. */
export function langMoveTitle(s: LangMoveStatus | null): string {
  return s?.target
    ? `Move books in English to ${s.target.name}`
    : 'Move books in English to the English library';
}

/** The card's lines: the libraries, what was found, what was moved. */
export function langMoveLines(s: LangMoveStatus | null): string[] {
  if (!s) return [];
  const out: string[] = [];
  if (s.targets.length === 0)
    out.push(
      'No cleanup library is in English: add the English library to the cleanup’s libraries (Settings tab) first.'
    );
  else if (s.targets.length > 1)
    out.push(
      `More than one cleanup library is in English (${s.targets.map((t) => t.name).join(', ')}): books are moved only when there is one.`
    );
  if (s.mode === 'off') return out;
  if (s.sources.length)
    out.push(`Reads the books of ${s.sources.map((x) => x.name).join(' and ')}.`);
  if (s.error) out.push(`${STOPPED}${s.error}`);
  if (!s.sidecarReady && s.mode === 'on')
    out.push(`${LANG_HELPER_NOTICE} is older than 1.9.3: rebuild ttsu-cleanup-apply before On.`);
  if (s.phase === 'spot' || s.phase === 'write' || s.phase === 'done') {
    const review = sum(s.counts.review) + sum(s.counts.held);
    const other = sum(s.counts.other);
    out.push(
      `${n(s.counts.books)} books decided: ${n(s.counts.move)} in English to move, ${n(review)} for you to look at${other ? `, ${n(other)} listed only` : ''}.`
    );
    if (s.counts.withData > 0)
      out.push(
        `${n(s.counts.withData)} of them have your reading data; it stays with each book (the same book in the reader).`
      );
    if (s.counts.forArrivals)
      out.push(
        `${n(s.counts.forArrivals)} new books are left to New arrivals, which moves its own books in its run; looked at again once that run is done.`
      );
    if (s.counts.forManga) out.push(mangaWaitsLine(s));
  }
  // Once decided, the count of the selection (every unreadable book kept); during the read only this
  // pass's own failures are known (a server restart starts a new pass with the books still to read).
  const decided = s.phase === 'spot' || s.phase === 'write' || s.phase === 'done';
  const unreadable = decided ? (s.counts.other.unreadable ?? 0) : s.read.failed;
  if (unreadable > 0)
    out.push(
      decided
        ? `${n(unreadable)} books couldn’t be read (listed only).`
        : `${n(unreadable)} books couldn’t be read so far in this pass (listed only).`
    );
  if (s.moved > 0) out.push(`Moved so far: ${n(s.moved)}.`);
  if (s.spot.total > 0 && s.phase !== 'write' && s.phase !== 'done') out.push(langSpotLine(s));
  return out;
}

/**
 * The books held in the manga move's review that this rule would take: named (up to 5), with what
 * to do on the manga card.
 */
export function mangaWaitsLine(s: LangMoveStatus): string {
  const count = s.counts.forManga ?? 0;
  const names = (s.mangaWaits ?? []).slice(0, 5).map((w) => `“${w.title}”`);
  const more = count - names.length;
  const listed = names.length
    ? `: ${names.join(', ')}${more > 0 ? ` and ${n(more)} more` : ''}`
    : '';
  const target = s.target?.name ?? 'the English library';
  return `${n(count)} ${count === 1 ? 'book waits' : 'books wait'} for your answer in “Manga held back” (the step “${STEP.mv.n}”)${listed}. “Keep it here” there lets ${count === 1 ? 'it' : 'them'} move to ${target}.`;
}

/** The spot check's line (On waits for it). */
export function langSpotLine(s: LangMoveStatus): string {
  const c = s.spot;
  if (s.spotPassed) return `Your check passed: ${n(c.right)} of ${n(c.total)} marked right.`;
  if (c.wrong > 0)
    return `Your check: ${n(c.wrong)} marked wrong. On stays off until none is wrong.`;
  return `Your check: ${n(c.total - c.open)} of ${n(c.total)} marked. Mark every book before On.`;
}

/** The bar of the step under way (the read, the decisions, the moves). */
export function langMoveBar(
  s: LangMoveStatus | null
): { label: string; fraction: number; eta: string | null } | null {
  if (!s || s.mode === 'off') return null;
  if (s.phase === 'read' && s.read.total > 0)
    return {
      label: `Reading the books: ${n(s.read.done)} of ${n(s.read.total)}`,
      fraction: Math.min(1, s.read.done / s.read.total),
      eta: s.read.leftMs === null ? null : etaText(s.read.leftMs)
    };
  if (s.write && s.write.total > 0)
    return {
      label: `Moving the books: ${n(s.write.done)} of ${n(s.write.total)}`,
      fraction: Math.min(1, s.write.done / s.write.total),
      eta: null
    };
  return null;
}

/** A book's line: title, authors, where it is now, its formats. */
export function langBookLine(b: LangMoveBook): string {
  return [
    b.title,
    b.authors.length ? b.authors.slice(0, 2).join(', ') : null,
    b.formats.length ? b.formats.join(', ') : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What the read found: the shares behind the decision. */
export function langFactsLine(b: {
  jaShare: number;
  englishShare: number;
  letters: number;
  marked?: string[];
}): string {
  const parts = [
    `${n(b.letters)} letters`,
    `Japanese ${pct(b.jaShare)}`,
    `common English words ${pct(b.englishShare)}`
  ];
  if (b.marked && b.marked.length) parts.push(`Calibre’s language: ${b.marked.join(', ')}`);
  return parts.join(' · ');
}

/** Why a book is listed for review, or what was chosen. */
export function langReviewLine(b: LangMoveBook): string {
  if (b.state === 'kept') return 'Kept here (your choice)';
  if (b.decidedBy === 'you' && b.klass === 'auto') return 'To move (your choice)';
  if (b.state === 'applied') return 'Moved';
  return [b.holdText ?? b.reasonText, b.holdDetail].filter(Boolean).join(': ');
}

/** A sentence with its full stop. */
function sentence(text: string): string {
  const t = text.trim();
  return !t || /[.!?。]$/.test(t) ? t : `${t}.`;
}

/** The small lines under a book's title: who wrote it and its formats, what the read found, and a sample of its text. */
export function langBookLines(b: {
  authors?: string[];
  formats?: string[];
  jaShare: number;
  englishShare: number;
  letters: number;
  marked?: string[];
  sampleEn?: string;
  sampleJa?: string;
}): string[] {
  return [
    [(b.authors ?? []).slice(0, 2).join(', '), (b.formats ?? []).join(', ')]
      .filter(Boolean)
      .join(' · '),
    langFactsLine(b),
    b.sampleEn ? `“${b.sampleEn}”` : '',
    b.sampleJa ? `「${b.sampleJa}」` : ''
  ].filter(Boolean);
}

/** Why a book waits for the user, as the question's sentence. */
export function langWhy(b: LangMoveBook): string {
  return sentence([b.holdText ?? b.reasonText, b.holdDetail].filter(Boolean).join(': '));
}

/** The chips of "Books that may be English": every reason a book can wait for. */
export const LANG_REVIEW_CHIPS: { id: string; label: string }[][] = [
  [
    { id: 'all', label: 'All' },
    ...LANG_REVIEW_REASONS.map((r) => ({ id: r.reason, label: r.label }))
  ]
];
