/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Series under a short and a full name on /cleanup (tier 4, Part 3): the card's words and the
 * review list's lines. Pure: the server's answers in, text out.
 */

import { STEP } from './run-steps';
import { STOPPED } from './daily-ids-text';
import { dots, rowBook, type RowBook } from './link-steps';

/** How the line about the stores' step's own open series changes opens (the panel words it itself). */
export const SERIES_PAIRS_FOLLOWED = `Open series changes “${STEP.s4.n}” had for those books: `;

export type SeriesPairsMode = 'off' | 'analyse' | 'on';
export type SeriesPairsPhase = 'pairs' | 'signals' | 'propose' | 'write' | 'done';
export type SeriesPairsView = 'review' | 'merge' | 'separate' | 'decided';
export type SeriesPairChoice = 'merge' | 'separate' | 'clear';
export type SeriesPairAnswer = 'merge' | 'separate' | 'review';

export interface SeriesPairsStatus {
  mode: SeriesPairsMode;
  pausedReason: string | null;
  stage4Done: boolean;
  analysisId: string;
  progress: {
    run: number;
    phase: SeriesPairsPhase;
    pairs: number;
    done: number;
    counts: Record<SeriesPairAnswer, number>;
    propose: { books: number; pairs: number; yours: number };
    write: { batches: string[]; waiting: string | null; repointed: number; closed: number };
    finishedAt: number | null;
    error: string | null;
  };
  bar: { label: string; done: number; total: number; leftMs: number | null } | null;
  proposals: Record<string, number>;
}

export interface SeriesPairBook {
  uuid: string;
  calibreId: number;
  title: string;
  authors: string[];
  index: number | null;
  kind: string;
  links: { site: string; url: string }[];
}

export interface SeriesPairSignals {
  collisions: number;
  collisionsWithin: number;
  collisionExamples: string[];
  sharedAuthors: string[];
  longWithShortAuthor: number;
  ranobedb: 'same' | 'different' | 'none';
  amazon: 'same' | 'different' | 'none';
  storeNamesOther: boolean;
  spinoff: string | null;
  mixed: 'short' | 'long' | 'both' | null;
}

export interface SeriesPair {
  id: number;
  short: string;
  long: string;
  group: string;
  added: string;
  kept: string;
  shortBooks: number;
  longBooks: number;
  answer: SeriesPairAnswer | null;
  rule: string | null;
  held: string | null;
  note: string | null;
  signals: SeriesPairSignals | null;
  books: { short: SeriesPairBook[]; long: SeriesPairBook[] };
  decision: {
    decision: 'different' | 'merged';
    by: string;
    note: string | null;
    at: number;
  } | null;
  merge: Record<string, number>;
}

export const SERIES_PAIRS_MODE_LABELS: Record<SeriesPairsMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const SERIES_PAIRS_PHASES: Record<SeriesPairsPhase, string> = {
  pairs: 'Finding the pairs',
  signals: 'Reading each pair’s books and stores',
  propose: 'Listing the merges',
  write: 'Writing the merges',
  done: 'Done'
};

export const SERIES_PAIRS_VIEWS: { view: SeriesPairsView; label: string }[] = [
  { view: 'review', label: 'To decide' },
  { view: 'merge', label: 'Merged' },
  { view: 'separate', label: 'Kept separate' },
  { view: 'decided', label: 'Your choices' }
];

const n = (x: number) => x.toLocaleString('en-US');

/** The card's lines: what Preview found and what On wrote. */
export function seriesPairsLines(s: SeriesPairsStatus | null): string[] {
  if (!s || s.mode === 'off') return [];
  const p = s.progress;
  const out: string[] = [];
  if (p.error) out.push(`${STOPPED}${p.error}`);
  if (p.phase !== 'pairs' && p.pairs > 0) {
    const c = p.counts;
    out.push(
      `${n(p.pairs)} pairs: ${n(c.merge)} to merge, ${n(c.separate)} kept separate, ${n(c.review)} for you to decide.`
    );
  }
  const written = (s.proposals.applied ?? 0) + (s.proposals.skipped ?? 0);
  const left = (s.proposals.proposed ?? 0) + (s.proposals.queued ?? 0);
  if (written + left > 0)
    out.push(
      `Books moved into the kept name: ${n(written)} written, ${n(left)} to write${(s.proposals.undone ?? 0) > 0 ? `, ${n(s.proposals.undone ?? 0)} undone` : ''}.`
    );
  if (p.write.closed + p.write.repointed > 0)
    out.push(
      `${SERIES_PAIRS_FOLLOWED}${n(p.write.closed)} done by the merge, ${n(p.write.repointed)} now name the kept series.`
    );
  return out;
}

/** The bar: label, fraction and the time left. */
export function seriesPairsBar(
  s: SeriesPairsStatus | null
): { label: string; fraction: number; eta: string | null } | null {
  const b = s?.bar;
  if (!b || b.total <= 0) return null;
  const mins = b.leftMs === null ? null : Math.ceil(b.leftMs / 60000);
  return {
    label: `${SERIES_PAIRS_PHASES[s!.progress.phase]}: ${n(b.done)} of ${n(b.total)} ${b.label}`,
    fraction: Math.min(1, b.done / b.total),
    eta: mins === null ? null : mins <= 1 ? 'about a minute left' : `about ${n(mins)} minutes left`
  };
}

const RULE_TEXT: Record<string, string> = {
  'ranobedb-different': 'RanobeDB lists them as two series',
  'no-shared-author': 'No author in common',
  'spinoff-not-omnibus': 'The full name adds a spin-off word',
  'store-same': 'A store lists both as one series',
  'series-word': 'Only シリーズ added, same author',
  'spelled-series-word': 'Only シリーズ and brackets added, same author',
  subtitle: 'Only a 〜subtitle〜 added, same author'
};

const HELD_TEXT: Record<string, string> = {
  collision: 'Not merged: a book of each name has the same number',
  mixed: 'Not merged: the stores file one name’s books under more than one series',
  yours: 'Not merged: you edited a series of one of these books',
  check: 'Not merged: the check could not confirm it',
  unconfirmed: 'Not merged: no site lists either name as a series'
};

/** Why the pair has its answer, in a line. */
export function pairReason(p: SeriesPair): string {
  if (p.decision?.by === 'you')
    return p.decision.decision === 'merged' ? 'You chose: merge' : 'You chose: keep separate';
  if (p.held)
    return `${HELD_TEXT[p.held] ?? p.held}${p.rule && RULE_TEXT[p.rule] ? ` (${RULE_TEXT[p.rule]})` : ''}`;
  if (p.rule?.startsWith('decided:'))
    return p.decision?.decision === 'different'
      ? 'Not the same series (series editor)'
      : 'Merged before';
  if (p.rule) return RULE_TEXT[p.rule] ?? p.rule;
  return 'No rule decides this pair';
}

/** The evidence, one short line. */
export function pairSignalsLine(p: SeriesPair): string {
  const s = p.signals;
  if (!s) return '';
  const store = (v: 'same' | 'different' | 'none', name: string) =>
    v === 'same' ? `${name}: one series` : v === 'different' ? `${name}: two series` : null;
  return [
    s.sharedAuthors.length
      ? `Same author (${s.sharedAuthors.slice(0, 2).join(', ')})`
      : 'No author in common',
    store(s.ranobedb, 'RanobeDB'),
    store(s.amazon, 'Amazon'),
    s.spinoff ? `「${s.spinoff}」` : null,
    s.collisions ? `${n(s.collisions)} number${s.collisions > 1 ? 's' : ''} both names use` : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Merge is refused where two books would share a number; the button says why. */
export function mergeBlocked(p: SeriesPair): string | null {
  if (!p.signals) return 'Not read yet';
  if (p.signals.collisions > 0)
    return 'Two books would share a number: set their numbers in the series editor first';
  if (p.held === 'yours')
    return 'You edited the series of a book here: merge them in the series editor';
  return null;
}

/** A store page's link in words (the server sends the id's key). */
const STORE_WORDS: Record<string, string> = {
  amazon: 'Amazon',
  bookwalker: 'BOOK☆WALKER',
  ranobedb: 'RanobeDB',
  bookmeter: '読書メーター',
  isbn: 'ISBN',
  google: 'Google Books',
  kobo: 'Kobo'
};

/** A book's line in the list: number, title, authors. */
export function bookLine(b: SeriesPairBook): string {
  const num =
    b.index === null ? '' : `#${Number.isInteger(b.index) ? b.index : b.index.toFixed(1)} `;
  return `${num}${b.title}${b.authors.length ? ` — ${b.authors.slice(0, 2).join(', ')}` : ''}`;
}

/** The Library search for one series name, or null when the name can't be put in quotes. */
export function seriesQuery(name: string): string | null {
  return name.includes('"') ? null : `series:"${name}"`;
}

/** The question's sentences (the prototype's `decidePanel` for the kind "series"). */
export const PAIRS_TITLE = 'Series under two names';
export const PAIRS_UNTIL = 'Until you decide, they stay two series.';
export const PAIRS_HINT =
  'One series may be stored under two names. The stores do not settle it. A choice is carried out by the next run and can be changed until then.';
/** The question's two views. */
export const PAIRS_CHIPS: { id: SeriesPairsView; label: string }[] = [
  { id: 'review', label: 'To decide' },
  { id: 'decided', label: 'Your choices' }
];
export const CHOICE_WORDS: Record<'merge' | 'separate', string> = {
  merge: 'Merge',
  separate: 'Keep separate'
};

/** Books of a name listed under its first one before "and N more". */
const SHOWN = 5;

export interface PairCard {
  id: number;
  sides: (RowBook & {
    side: string;
    linkLabel: string;
    lineLinks: { label: string; url: string }[][];
  })[];
  why: string;
  choices: { id: 'merge' | 'separate'; label: string }[];
  /** The user's choice in words (null: the user has not chosen). */
  chosen: string | null;
}

/** "#3 · Author, Author" of a book under its title. */
function bookFacts(b: SeriesPairBook): string {
  return dots([
    b.index === null ? '' : `#${Number.isInteger(b.index) ? b.index : b.index.toFixed(1)}`,
    b.authors.slice(0, 2).join(', ')
  ]);
}

/**
 * A pair as a question card: each name with its first book's cover and its other books under
 * it, why the pair has its answer, and the choices. Merge is not offered where two books would
 * share a number (the reason is said). `seriesHref`: the Library search for a series name.
 */
export function pairCard(
  p: SeriesPair,
  library: string | null,
  seriesHref: (name: string) => string | null
): PairCard {
  const side = (name: string, count: number, books: SeriesPairBook[]) => {
    const [first, ...rest] = books;
    const more = rest.length - SHOWN;
    // A line per listed book, kept in place (an empty one too), so its links stay with it.
    const lines = [
      first ? bookFacts(first) : '',
      ...rest.slice(0, SHOWN).map(bookLine),
      ...(more > 0 ? [`and ${n(more)} more`] : [])
    ];
    const book = rowBook(
      first ?? null,
      library,
      first?.calibreId ?? null,
      first?.title ?? name,
      []
    );
    // Each listed book keeps the links to its store pages, at the end of its own line.
    const links = (b: SeriesPairBook | undefined) =>
      (b?.links ?? []).map((l) => ({ label: STORE_WORDS[l.site] ?? l.site, url: l.url }));
    return {
      ...book,
      lines,
      lineLinks: [links(first), ...rest.slice(0, SHOWN).map(links)],
      href: seriesHref(name),
      side: `「${name}」 · ${n(count)} ${count === 1 ? 'book' : 'books'}`,
      linkLabel: 'Open the series'
    };
  };
  const mine = p.decision?.by === 'you';
  const blocked = mergeBlocked(p);
  return {
    id: p.id,
    sides: [side(p.short, p.shortBooks, p.books.short), side(p.long, p.longBooks, p.books.long)],
    why: dots([
      mine ? '' : pairReason(p),
      pairSignalsLine(p),
      `kept name if merged: 「${p.kept}」`,
      p.note,
      p.signals?.collisionExamples.length
        ? `same number: ${p.signals.collisionExamples.join(', ')}`
        : '',
      blocked && !mine
        ? `Merge is not offered: ${blocked.charAt(0).toLowerCase()}${blocked.slice(1)}`
        : ''
    ]),
    choices: (['merge', 'separate'] as const)
      .filter((c) => c !== 'merge' || !blocked)
      .map((c) => ({ id: c, label: CHOICE_WORDS[c] })),
    chosen: mine ? CHOICE_WORDS[p.decision?.decision === 'merged' ? 'merge' : 'separate'] : null
  };
}

/** The job's state in a few words, for "Where it stands". */
export function seriesPairsState(s: SeriesPairsStatus): string {
  const p = s.progress;
  if (s.mode === 'off') return 'Off';
  const looked = `${n(p.pairs)} ${p.pairs === 1 ? 'pair' : 'pairs'} looked at`;
  const left = (s.proposals.proposed ?? 0) + (s.proposals.queued ?? 0);
  if (p.phase === 'done') return `Done · ${looked}`;
  if (s.mode === 'analyse' && p.phase === 'write')
    return `Lists only · ${n(left)} ${left === 1 ? 'book' : 'books'} to write`;
  return SERIES_PAIRS_PHASES[p.phase];
}
