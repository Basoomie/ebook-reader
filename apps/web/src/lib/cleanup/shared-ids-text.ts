/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Ids on several books: the card's types and words on /cleanup. The server's pass is
 * cleanup/shared-ids/pass.ts (GET /cleanup/shared-ids, its lists and the spot check).
 */
import { BOOK_LINKS } from '$lib/book-links/links';
import { etaText, n, type ProgressBar } from './cleanup-text';
import type { DailyIds, IdRules } from './daily-ids-text';
import { waitingLookLine } from './empty-look-text';

export type SidMode = 'off' | 'analyse' | 'on';
export type SidPhase = 'groups' | 'decide' | 'lookup' | 'propose' | 'spot' | 'write' | 'done';
export type SidOutcome = 'same' | 'settled' | 'lookup' | 'review';
export type SidHow = 'evidence' | 'record' | 'elsewhere';

export interface SidStatus {
  mode: SidMode;
  /** One pipeline P1: the rules' version and the approved one; the daily run's pass. */
  rules?: IdRules;
  daily?: DailyIds | null;
  pausedReason: string | null;
  pausedDetail: string | null;
  stage4Done: boolean;
  progress: {
    run: number;
    phase: SidPhase;
    groups: { rows: number; totalRows: number; values: number };
    decide: { done: number; total: number };
    lookup: { asked: number; answered: number; total: number };
    /** Values by "outcome" or "settled:<how>". */
    outcomes: Record<string, number>;
    propose: {
      total: number;
      done: number;
      proposed: number;
      held: number;
      nothing: number;
      yours: number;
      undone: number;
    };
    spot: { drawnAt: number | null; size: number };
    write: {
      rebuilt: boolean;
      batches: string[];
      waiting: string | null;
      /** Values decided otherwise when checked again before writing (listed, not written). */
      changed?: number;
    };
    finishedAt: number | null;
  };
  bar: { phase: SidPhase; done: number; total: number | null; leftMs: number | null };
  /** Removals by "key:how:outcome". */
  removals: Record<string, number>;
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  /** The look under today's rules listed no removal: On needs no spot check (absent: an older server). */
  emptyLook?: boolean;
  spotSize: number;
  /** The list of two editions: the write of the user's choices, and the counts. */
  choices?: { progress: SidChoiceProgress; count: { chosen: number; sets: number } };
}

export interface SidChoiceProgress {
  run: number;
  phase: 'idle' | 'propose' | 'write' | 'done';
  startedAt: number | null;
  finishedAt: number | null;
  books: Record<'proposed' | 'held' | 'yours' | 'undone' | 'nothing' | 'gone', number>;
  conflicts: { uuid: string; key: string; value: string; holds: string }[];
  batches: string[];
  waiting: string | null;
}

/** One id of a set of two editions on the list, with the user's choice. */
export interface SidChoiceId {
  key: string;
  value: string;
  origin: 'held' | 'found' | 'added';
  holders: string[];
  record: string[] | null;
  owners: string[] | null;
  status: string | null;
}

export interface SidChoiceSet {
  books: {
    uuid: string;
    calibreId: number | null;
    title: string | null;
    series: string | null;
    number: number | null;
    chars: number | null;
  }[];
  ids: SidChoiceId[];
}

export interface SidGroup {
  key: string;
  value: string;
  outcome: SidOutcome;
  how: SidHow | null;
  why: string | null;
  record: string[] | null;
  books: {
    uuid: string;
    calibreId: number | null;
    title: string | null;
    series: string | null;
    number: number | null;
    keeps: boolean;
    proposal: string | null;
  }[];
  elsewhere: { uuid: string; calibreId: number | null; title: string | null }[];
}

export interface SidSpotItem {
  uuid: string;
  key: string;
  verdict: 'right' | 'wrong' | null;
  group: SidGroup | null;
}

export const SID_MODE_LABELS: Record<SidMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const SID_HINTS: Record<SidMode, string> = {
  off: 'Off: nothing is looked at.',
  analyse:
    'Preview: finds the store ids and ISBNs that two or more books hold, and works out whose each one is from the books’ own pages, their printed ISBN, or the id’s own record (NDL Search, Google Books, Amazon). Nothing is written.',
  on: 'On: an id is taken off the books it does not belong to, in batches through stage 4. Nothing is added, and an id no record settles is only listed.'
};

export const SID_PHASES: Record<SidPhase, string> = {
  groups: 'Finding ids that two or more books hold',
  decide: 'Working out whose each id is',
  lookup: 'Looking up the ids’ own records',
  propose: 'Preparing the changes',
  spot: 'The spot check waits for you',
  write: 'Writing the changes to Calibre',
  done: 'Done'
};

export const SID_HOW_LABELS: Record<SidHow, string> = {
  evidence: 'the book’s own page or printed ISBN',
  record: 'the id’s own record',
  elsewhere: 'the id’s record is another book of the library'
};

const KEY_LABELS: Record<string, string> = {
  isbn: 'ISBN',
  google: 'Google Books',
  amazon_jp: 'Amazon',
  amazon: 'Amazon',
  asin: 'Amazon (asin)',
  'mobi-asin': 'Amazon (mobi-asin)',
  bookwalker: 'BOOK☆WALKER',
  ranobedb: 'RanobeDB',
  bookmeter: '読書メーター',
  honto: 'honto',
  rakuten: '楽天Kobo',
  ebookjapan: 'ebookjapan',
  unext: 'U-NEXT',
  natively: 'Natively'
};

export const keyLabel = (k: string): string => KEY_LABELS[k] ?? k;

/** The page an id's record is on, where the pass looks it up. */
export function recordUrl(key: string, value: string): string | null {
  if (key === 'isbn')
    return `https://ndlsearch.ndl.go.jp/search?cs=bib&keyword=${encodeURIComponent(value)}`;
  if (key === 'google') return `https://books.google.co.jp/books?id=${encodeURIComponent(value)}`;
  if (['amazon_jp', 'amazon', 'asin', 'mobi-asin'].includes(key))
    return `https://www.amazon.co.jp/dp/${encodeURIComponent(value)}`;
  return null;
}

/** The page of an id: the store's own page (the book page's links), else where its record is. */
export function idPageUrl(key: string, value: string): string | null {
  const def = BOOK_LINKS.find((d) => d.key === key);
  return def ? def.direct(encodeURIComponent(value).replace(/%2F/g, '/')) : recordUrl(key, value);
}

/** A set's books by letter: A, B, C… */
export const bookLetter = (i: number): string => String.fromCharCode(65 + i);

/** Where an id of a set comes from, and who holds it now. */
export function choiceIdOrigin(id: SidChoiceId, books: SidChoiceSet['books']): string {
  const who = id.holders.map((u) => bookLetter(books.findIndex((b) => b.uuid === u)));
  if (id.origin === 'found')
    return `Found for ${books.length === 2 ? 'both' : 'several'} by More direct links${who.length ? `; ${who.join(', ')} holds it` : ''}`;
  if (id.origin === 'added')
    return `Added on this list${who.length ? `; ${who.join(', ')} holds it` : ''}`;
  return who.length ? `Held by ${who.join(', ')}` : 'Held by none of them now';
}

/** The state of a chosen id. */
export function choiceStatusText(status: string | null): string | null {
  if (status === 'as-chosen') return 'In Calibre as chosen';
  if (status === 'to-write') return 'To write';
  if (status === 'queued') return 'Being written';
  if (status === 'proposed') return 'Ready to write';
  return null;
}

/** The write of the user's choices, in one line. */
export function choiceWriteLine(p: SidChoiceProgress | undefined): string | null {
  if (!p || p.phase === 'idle') return null;
  const b = p.books;
  const left = [
    b.held ? `${n(b.held)} held (another change of its store links is open)` : '',
    b.yours ? `${n(b.yours)} yours (never changed)` : '',
    b.undone ? `${n(b.undone)} undone (not written again)` : ''
  ].filter(Boolean);
  if (p.phase === 'done')
    return `Your choices: ${n(b.proposed)} ${b.proposed === 1 ? 'book' : 'books'} written${left.length ? `; ${left.join(', ')}` : ''}.`;
  return `Writing your choices: ${n(b.proposed)} ${b.proposed === 1 ? 'book' : 'books'}${p.waiting ? ` (${p.waiting})` : ''}.`;
}

/** The step's bar: "Step 1 of 4: … (1,200 of 52,120)" with the time left. */
export function sidBar(s: SidStatus | null): ProgressBar | null {
  const b = s?.bar;
  if (!s || !b || s.mode === 'off') return null;
  const order: SidPhase[] = ['groups', 'decide', 'lookup', 'propose'];
  const step = order.indexOf(b.phase);
  if (step < 0 && b.phase !== 'write') return null;
  const label =
    (step < 0
      ? SID_PHASES[b.phase]
      : `Step ${step + 1} of ${order.length}: ${SID_PHASES[b.phase]}`) +
    (b.total ? ` (${n(b.done)} of ${n(b.total)})` : b.done ? ` (${n(b.done)})` : '');
  return {
    label,
    fraction: b.total ? Math.min(1, b.done / b.total) : 0,
    eta: b.leftMs === null ? null : etaText(b.leftMs)
  };
}

/** Removals per key, all ways of deciding together. */
export function removalsByKey(s: SidStatus): { key: string; n: number }[] {
  const by = new Map<string, number>();
  for (const [k, v] of Object.entries(s.removals)) {
    const key = k.split(':')[0];
    by.set(key, (by.get(key) ?? 0) + v);
  }
  return [...by.entries()].map(([key, v]) => ({ key, n: v })).sort((a, b) => b.n - a.n);
}

/** The card's lines: what was found, how it was decided, what was written. */
export function sidLines(s: SidStatus | null): string[] {
  if (!s) return [];
  const p = s.progress;
  const o = p.outcomes;
  const out: string[] = [];
  if (!s.stage4Done && s.mode !== 'off')
    out.push('Waits for stage 4 (its analysis and the AI check) to finish.');
  if (p.groups.values > 0) out.push(`${n(p.groups.values)} ids are held by two or more books.`);
  const settled =
    (o['settled:evidence'] ?? 0) + (o['settled:record'] ?? 0) + (o['settled:elsewhere'] ?? 0);
  if (p.phase !== 'groups' && p.phase !== 'decide' && p.groups.values > 0) {
    const parts = [
      o.same ? `${n(o.same)} are on copies or editions of one book (left alone)` : null,
      settled ? `${n(settled)} belong to one of the books (the others lose them)` : null,
      o.review ? `${n(o.review)} could not be settled (listed, never changed)` : null,
      o.lookup ? `${n(o.lookup)} wait for their record` : null
    ].filter((x): x is string => x !== null);
    if (parts.length) out.push(`Of them: ${parts.join('; ')}.`);
  }
  if (p.lookup.asked > 0)
    out.push(`Records looked up: ${n(p.lookup.answered)} of ${n(p.lookup.asked)} answered.`);
  const keys = removalsByKey(s);
  if (keys.length)
    out.push(`To take off: ${keys.map((k) => `${keyLabel(k.key)} ${n(k.n)}`).join(', ')}.`);
  const pr = s.proposals;
  if ((pr.proposed ?? 0) + (pr.applied ?? 0) + (pr.queued ?? 0) > 0)
    out.push(
      `Books: ${n((pr.proposed ?? 0) + (pr.queued ?? 0))} to write, ${n(pr.applied ?? 0)} written` +
        ((pr.skipped ?? 0) ? `, ${n(pr.skipped)} set aside` : '') +
        ((pr.undone ?? 0) ? `, ${n(pr.undone)} undone` : '') +
        '.'
    );
  const left = [
    p.propose.held
      ? `${n(p.propose.held)} wait: another change of their store links is open`
      : null,
    p.propose.yours ? `${n(p.propose.yours)} with store links you edited` : null,
    p.propose.undone ? `${n(p.propose.undone)} you undid before` : null
  ].filter((x): x is string => x !== null);
  if (left.length) out.push(`Left alone: ${left.join(', ')}.`);
  if (p.write.changed)
    out.push(
      `Checked again before writing: ${n(p.write.changed)} decided otherwise now, listed and not written.`
    );
  return out;
}

/** The spot check's line. */
export function sidSpotLine(s: SidStatus | null): string {
  if (!s) return '';
  if (s.spot.size === 0) {
    if (!s.emptyLook) return waitingLookLine(s.progress);
    return s.mode === 'on'
      ? 'This look left nothing to write, so there was nothing to check.'
      : 'This look left nothing to write, so there is nothing to check: On can be switched on.';
  }
  const marked = s.spot.size - s.spot.open;
  const base = `Spot check: ${n(marked)} of ${n(s.spot.size)} marked, ${n(s.spot.wrong)} wrong.`;
  if (s.spot.wrong > 0)
    return `${base} A wrong one was found: On stays off (the rules are looked at again).`;
  if (s.spot.open > 0) return `${base} On needs every one marked and none wrong.`;
  return s.mode === 'on' ? `${base} Passed.` : `${base} Passed: On can be switched on.`;
}

/** "Series 3" or "". */
export function sidSeriesText(b: { series: string | null; number: number | null }): string {
  return b.series ? `${b.series}${b.number !== null ? ` ${b.number}` : ''}` : '';
}
