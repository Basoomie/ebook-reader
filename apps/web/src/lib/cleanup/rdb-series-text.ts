/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Books follow RanobeDB's series: the card's types and words on /cleanup. The server's pass is
 * cleanup/rdb-series/pass.ts (GET /cleanup/rdb-series, its lists and the spot check).
 */
import { WAITS_FOR_STORES } from './daily-ids-text';
import type { DailyIds, IdRules } from './daily-ids-text';
import { etaText, n, type ProgressBar } from './cleanup-text';
import { waitingLookLine } from './empty-look-text';
import {
  dots,
  proposalWord,
  rowBook,
  type ChangeRow,
  type RowBook,
  type RowLink
} from './link-steps';

export type RdbMode = 'off' | 'analyse' | 'on';
export type RdbPhase =
  | 'lists'
  | 'related'
  | 'match'
  | 'decide'
  | 'propose'
  | 'spot'
  | 'write'
  | 'done';
export type RdbOutcome = 'join' | 'move' | 'onename' | 'edition' | 'review' | 'leave';

export interface RdbStatus {
  /** One pipeline P3: the card's rules and its pass over new books (absent on an older server). */
  rules?: IdRules;
  daily?: DailyIds | null;
  mode: RdbMode;
  pausedReason: string | null;
  pausedDetail: string | null;
  stage4Done: boolean;
  progress: {
    run: number;
    phase: RdbPhase;
    lists: { read: number; total: number; asked: number; answered: number };
    match: { done: number; total: number; matched: number; noEpub?: number };
    decide: { done: number; total: number };
    outcomes: Record<string, number>;
    propose: {
      total: number;
      done: number;
      proposed: number;
      held: number;
      yours: number;
      undone: number;
      changed: number;
      noepub?: number;
    };
    spot: { drawnAt: number | null; size: number };
    write: { rebuilt: boolean; batches: string[]; waiting: string | null; followed: number };
    finishedAt: number | null;
  };
  bar: { phase: RdbPhase; done: number; total: number | null; leftMs: number | null };
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  /** The look under today's rules left nothing to write or waiting: On needs no spot check (absent: an older server). */
  emptyLook?: boolean;
  spotSize: number;
}

export interface RdbBook {
  uuid: string;
  calibreId: number;
  title: string;
  series: string | null;
  index: number | null;
  outcome: string | null;
  name: string | null;
  number: number | null;
  why: string | null;
  entry: { sid: string; bid: string; list: string | null; title: string | null } | null;
  proposal: string | null;
}

export interface RdbSpotItem {
  uuid: string;
  verdict: 'right' | 'wrong' | null;
  book: RdbBook | null;
}

export const RDB_MODE_LABELS: Record<RdbMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const RDB_HINTS: Record<RdbMode, string> = {
  off: 'Off: nothing is looked at.',
  analyse:
    'Preview: matches each book by its own title to RanobeDB’s series lists (side stories and spin-offs too) and works out the series it belongs to. Nothing is written.',
  on: 'On: books are put in the series RanobeDB gives them, in batches through stage 4: books with no series join theirs, fanbooks, short story collections and side stories go to their own series, one series under two spellings takes one. Undo per batch.'
};

export const RDB_PHASES: Record<RdbPhase, string> = {
  lists: 'Reading RanobeDB’s series lists',
  related: 'Fetching the related series’ lists',
  match: 'Matching the books by their own titles',
  decide: 'Working out each book’s series',
  propose: 'Preparing the changes',
  spot: 'Your check waits for you',
  write: 'Writing the changes to Calibre',
  done: 'Done'
};

export const RDB_OUTCOME_LABELS: Record<RdbOutcome, string> = {
  join: 'Books with no series that join theirs',
  move: 'Books moving to their own series (fanbooks, short stories, side stories)',
  onename: 'Books of one series under another spelling',
  edition: 'Books of another edition moving to its own series (a children’s imprint)',
  review: 'Books to look at: a number another book holds, never written',
  leave: 'Books left in your own grouping'
};

/** The step's lists in the page's order, with each one's chip on "From the daily run: new books". */
export const RDB_LISTS: { o: RdbOutcome; label: string; chip: string }[] = [
  { o: 'join', label: RDB_OUTCOME_LABELS.join, chip: 'Join their series' },
  { o: 'move', label: RDB_OUTCOME_LABELS.move, chip: 'Move to their own series' },
  { o: 'onename', label: RDB_OUTCOME_LABELS.onename, chip: 'Another spelling' },
  { o: 'edition', label: RDB_OUTCOME_LABELS.edition, chip: 'Another edition' },
  { o: 'review', label: RDB_OUTCOME_LABELS.review, chip: 'To look at' },
  { o: 'leave', label: RDB_OUTCOME_LABELS.leave, chip: 'Left in your grouping' }
];

/** What the step reads and does that its switch does not say (lines of "Every number of this step"). */
export const RDB_FACTS = [
  'Each book is matched by its own title to RanobeDB’s series lists, side stories and spin-offs included.',
  'What On changes: a book with no series joins its series; fanbooks, short story collections and side stories go to their own series; one series under two spellings takes one spelling.'
];

export const ranobedbSeriesUrl = (sid: string): string => `https://ranobedb.org/series/${sid}`;
export const ranobedbBookUrl = (bid: string): string => `https://ranobedb.org/book/${bid}`;

/** The step's bar with the time left. */
export function rdbBar(s: RdbStatus | null): ProgressBar | null {
  const b = s?.bar;
  if (!s || !b || s.mode === 'off') return null;
  const order: RdbPhase[] = ['lists', 'related', 'match', 'decide', 'propose'];
  const step = order.indexOf(b.phase);
  if (step < 0 && b.phase !== 'write') return null;
  const label =
    (step < 0
      ? RDB_PHASES[b.phase]
      : `Step ${step + 1} of ${order.length}: ${RDB_PHASES[b.phase]}`) +
    (b.total ? ` (${n(b.done)} of ${n(b.total)})` : b.done ? ` (${n(b.done)})` : '');
  return {
    label,
    fraction: b.total ? Math.min(1, b.done / b.total) : 0,
    eta: b.leftMs === null ? null : etaText(b.leftMs)
  };
}

/** The card's lines: what was found and what was written. */
export function rdbLines(s: RdbStatus | null): string[] {
  if (!s) return [];
  const p = s.progress;
  const o = p.outcomes;
  const out: string[] = [];
  if (!s.stage4Done && s.mode !== 'off') out.push(WAITS_FOR_STORES);
  if (p.lists.read > 0)
    out.push(
      `RanobeDB series lists: ${n(p.lists.read)} read` +
        // Fetched so far only: `asked` also counts lists found stored later in the read.
        (p.lists.answered ? `, ${n(p.lists.answered)} related lists fetched` : '') +
        '.'
    );
  if (p.match.matched > 0)
    out.push(`${n(p.match.matched)} books are a RanobeDB book by their own title.`);
  if (p.match.noEpub)
    out.push(
      `${n(p.match.noEpub)} ${p.match.noEpub === 1 ? 'book without an EPUB is' : 'books without an EPUB are'} not looked at: whether one is the novel or its manga is known only once it has an EPUB (Books without an EPUB).`
    );
  const parts = [
    o.join ? `${n(o.join)} join their series` : null,
    o.move ? `${n(o.move)} move to their own series` : null,
    o.onename ? `${n(o.onename)} take their series’ one spelling` : null,
    o.edition ? `${n(o.edition)} move to their edition’s own series` : null,
    o.review ? `${n(o.review)} to look at` : null,
    o.leave ? `${n(o.leave)} left in your own grouping` : null
  ].filter((x): x is string => x !== null);
  if (parts.length) out.push(`Of them: ${parts.join('; ')}.`);
  const pr = s.proposals;
  if ((pr.proposed ?? 0) + (pr.applied ?? 0) + (pr.queued ?? 0) > 0)
    out.push(
      `Books: ${n((pr.proposed ?? 0) + (pr.queued ?? 0))} to write, ${n(pr.applied ?? 0)} written` +
        ((pr.skipped ?? 0) ? `, ${n(pr.skipped)} set aside` : '') +
        ((pr.undone ?? 0) ? `, ${n(pr.undone)} undone` : '') +
        '.'
    );
  const left = [
    p.propose.held ? `${n(p.propose.held)} wait: another change of their series is open` : null,
    p.propose.yours ? `${n(p.propose.yours)} whose series you edited` : null,
    p.propose.undone ? `${n(p.propose.undone)} you undid before` : null,
    p.propose.changed ? `${n(p.propose.changed)} whose series changed in Calibre since` : null,
    p.propose.noepub
      ? `${n(p.propose.noepub)} without an EPUB (they wait for one: Books without an EPUB)`
      : null
  ].filter((x): x is string => x !== null);
  if (left.length) out.push(`Left alone: ${left.join(', ')}.`);
  return out;
}

/** The spot check's line. */
export function rdbSpotLine(s: RdbStatus | null): string {
  if (!s) return '';
  if (s.spot.size === 0) {
    if (!s.emptyLook) return waitingLookLine(s.progress);
    return s.mode === 'on'
      ? 'This look left nothing to write, so there was nothing to check.'
      : 'This look left nothing to write, so there is nothing to check: On can be switched on.';
  }
  const marked = s.spot.size - s.spot.open;
  const base = `Your check: ${n(marked)} of ${n(s.spot.size)} marked, ${n(s.spot.wrong)} wrong.`;
  if (s.spot.wrong > 0)
    return `${base} A wrong one was found: On stays off (the rules are looked at again).`;
  if (s.spot.open > 0) return `${base} On needs every one marked and none wrong.`;
  return s.mode === 'on' ? `${base} Passed.` : `${base} Passed: On can be switched on.`;
}

/** "Series 3", or "no series". */
export function rdbSeriesText(name: string | null, index: number | null): string {
  return name ? `${name}${index !== null ? ` ${index}` : ''}` : 'no series';
}

/** The RanobeDB pages a book was matched to: its entry, and the series list it is in. */
export function rdbPages(b: RdbBook): RowLink[] {
  if (!b.entry) return [];
  return [
    { label: `RanobeDB: ${b.entry.title ?? b.entry.bid}`, url: ranobedbBookUrl(b.entry.bid) },
    ...(b.entry.list
      ? [{ label: `Its list: ${b.entry.list}`, url: ranobedbSeriesUrl(b.entry.sid) }]
      : [])
  ];
}

/** The book of a row; a book left as it is says its series and why under its title. */
export function rdbBook(b: RdbBook, library: string | null, left = false): RowBook {
  return rowBook(b, library, b.calibreId, b.title, [
    `Calibre #${b.calibreId}`,
    left ? dots([rdbSeriesText(b.series, b.index), b.why]) : ''
  ]);
}

/** A book's series as a change row: its series now → the one RanobeDB lists it under. */
export function rdbChange(b: RdbBook, library: string | null): ChangeRow {
  return {
    book: rdbBook(b, library),
    field: 'Series',
    old: rdbSeriesText(b.series, b.index),
    now: rdbSeriesText(b.name, b.number),
    text: '',
    source: dots([b.why, proposalWord(b.proposal)]),
    links: rdbPages(b)
  };
}

/** A book of the user's check: the series the step decided for it, and the RanobeDB entry its title matched. */
export function rdbSpotRow(m: RdbSpotItem, library: string | null): ChangeRow {
  const b = m.book;
  // The book is no longer listed: the row stays, so its mark can still be given.
  if (!b)
    return {
      book: rowBook(null, library, null, null, []),
      field: '',
      old: null,
      now: null,
      text: 'This book is no longer listed',
      source: '',
      links: []
    };
  return {
    book: rdbBook(b, library),
    field: '',
    old: null,
    now: null,
    text: `This book belongs in ${rdbSeriesText(b.name, b.number)} (now: ${rdbSeriesText(b.series, b.index)})`,
    source: dots([
      b.entry ? `it is RanobeDB’s “${b.entry.title ?? b.entry.bid}”` : '',
      b.entry?.list ? `in the list “${b.entry.list}”` : ''
    ]),
    links: rdbPages(b)
  };
}
