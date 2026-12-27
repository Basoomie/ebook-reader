/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Store links in a series on /cleanup (the storage server's series-links/pass.ts): the card's
 * words, its bar with the time left, and the new links' store pages. Pure.
 */
import { n } from './cleanup-text';
import { WAITS_FOR_STORES, type DailyIds, type IdRules } from './daily-ids-text';
import { waitingLookLine } from './empty-look-text';
import {
  NONE,
  dots,
  proposalWord,
  rowBook,
  seriesLine,
  type ChangeRow,
  type RowBook,
  type RowLink
} from './link-steps';

export type SlMode = 'off' | 'analyse' | 'on';
export type SlPhase = 'select' | 'ask' | 'decide' | 'propose' | 'spot' | 'write' | 'done';
export type SlPart = 'isbn' | 'amazon' | 'natively';

export interface SlStatus {
  mode: SlMode;
  /** The stores' step has finished with every book: the look starts only then (absent: an older server). */
  stage4Done?: boolean;
  progress: {
    run: number;
    phase: SlPhase;
    phaseStartedAt: number | null;
    select: {
      series: number;
      totalSeries: number;
      isbn: number;
      amazon: number;
      natively?: number;
    };
    ask: { asked: number; answered: number; total: number };
    outcomes: Record<string, number>;
    propose: {
      done: number;
      proposed: number;
      held: number;
      nothing: number;
      yours: number;
      undone: number;
    };
    spot: { drawnAt: number | null; size: number };
    write: { batches: string[]; waiting: string | null; finishedAt: number | null };
    finishedAt: number | null;
  };
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number; passed: boolean };
  /** The look under today's rules left nothing to write or waiting: On needs no spot check (absent: an older server). */
  emptyLook?: boolean;
  bar: { phase: SlPhase; done: number; total: number | null } | null;
  /** One pipeline P2: the rules' version and the daily run's pass (absent: an older server). */
  rules?: IdRules;
  daily?: DailyIds | null;
}

export interface SlLink {
  uuid: string;
  calibreId: number;
  part: SlPart;
  state: string;
  value: string | null;
  natively: string | null;
  why: string | null;
  storeTitle: string | null;
  title: string | null;
  series: string | null;
  number: number | null;
  proposal: string | null;
}
export type SlSpotItem = SlLink & { verdict: 'right' | 'wrong' | null };

export const SL_MODE_LABELS: Record<SlMode, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

export const SL_HINTS: Record<SlMode, string> = {
  off: 'Off: books of a series whose store links are missing ones their series-mates have are not looked at.',
  analyse:
    'Preview: for a book without a store link its series-mates have (ISBN, honto, ebookjapan, U-NEXT, Rakuten, BOOK☆WALKER, Amazon, Natively), reads its 読書メーター listing’s store list, for Amazon its Kindle search and for Natively the series’ Natively page, and works out the links. Nothing is written.',
  on: 'On: the new links are added in Calibre in batches through stage 4 (Undo per batch). A link the book has is never changed.'
};

export const SL_PHASES: Record<SlPhase, string> = {
  select: 'Step 1 of 4: Finding books missing a link their series has',
  ask: 'Step 2 of 4: Reading 読書メーター’s store lists, Amazon’s searches and Natively’s series pages',
  decide: 'Step 3 of 4: Working out each link',
  propose: 'Step 4 of 4: Making the changes',
  spot: 'Your check waits for you',
  write: 'Writing the links to Calibre',
  done: 'Done'
};

export const PART_LABELS: Record<SlPart, string> = {
  isbn: '読書メーター store list',
  amazon: 'Amazon',
  natively: 'Natively series page'
};

/** The stores as the card names them (the server's STORE_LABELS). */
const STORE_NAMES: Record<string, string> = {
  isbn: 'ISBN',
  honto: 'honto',
  ebookjapan: 'ebookjapan',
  unext: 'U-NEXT',
  rakuten: 'Rakuten',
  bookwalker: 'BOOK☆WALKER',
  amazon_jp: 'Amazon',
  natively: 'Natively'
};

/** A store id's own page (to check it). */
function storeUrl(kind: string, id: string): string | null {
  switch (kind) {
    case 'isbn':
      return `https://ndlsearch.ndl.go.jp/search?cs=bib&f-isbn=${id}`;
    case 'amazon_jp':
      return `https://www.amazon.co.jp/dp/${id}`;
    case 'honto':
      return `https://honto.jp/ebook/pd_${id}.html`;
    case 'ebookjapan':
      return `https://ebookjapan.yahoo.co.jp/books/${id}/`;
    case 'unext':
      return `https://video.unext.jp/book/title/${id}`;
    case 'rakuten':
      return `https://books.rakuten.co.jp/${id}/`;
    case 'bookwalker':
      return `https://bookwalker.jp/de${id}/`;
    case 'natively':
      return `https://learnnatively.com/book/${id}/`;
    default:
      return null;
  }
}

/**
 * A row's new links, each with its page: the store list part keeps its ids as JSON (a run before
 * kept the ISBN alone), Amazon its id.
 */
export function slLinks(
  part: SlPart,
  value: string | null
): { kind: string; label: string; id: string; url: string | null }[] {
  if (!value) return [];
  let ids: Record<string, string>;
  if (part === 'amazon') ids = { amazon_jp: value };
  else if (part === 'natively') ids = { natively: value };
  else if (!value.startsWith('{')) ids = { isbn: value };
  else {
    try {
      ids = JSON.parse(value) as Record<string, string>;
    } catch {
      return [];
    }
  }
  return Object.entries(ids).map(([kind, id]) => ({
    kind,
    label: STORE_NAMES[kind] ?? kind,
    id,
    url: storeUrl(kind, id)
  }));
}

/** The bar: the step, how far, the time left from the step's pace so far. */
export function slBar(
  s: SlStatus | null,
  now = Date.now()
): { label: string; fraction: number; eta: string | null } | null {
  if (!s || !s.bar || !s.bar.total) return null;
  const { done, total, phase } = s.bar;
  const fraction = Math.min(1, done / total);
  const label = `${SL_PHASES[phase]} (${n(done)} of ${n(total)})`;
  const since = s.progress.phaseStartedAt;
  let eta: string | null = null;
  if (since && done > 0 && done < total) {
    const leftMs = ((now - since) / done) * (total - done);
    const min = Math.round(leftMs / 60_000);
    eta =
      min < 1
        ? 'less than a minute left'
        : min < 90
          ? `about ${min} min left`
          : `about ${Math.round(min / 60)} h left`;
  }
  return { label, fraction, eta };
}

/** What the run found, as the card says it. */
export function slLines(s: SlStatus | null): string[] {
  if (!s || s.mode === 'off') return [];
  const p = s.progress;
  const out: string[] = [];
  if (s.stage4Done === false) out.push(WAITS_FOR_STORES);
  const sel = p.select;
  if (sel.isbn + sel.amazon + (sel.natively ?? 0) > 0)
    out.push(
      `Books missing a link their series has: ${n(sel.isbn)} with a 読書メーター listing to read, ${n(sel.amazon)} without the Amazon id (Amazon never asked)` +
        (sel.natively
          ? `, ${n(sel.natively)} without the Natively id (in a Natively series a series-mate names).`
          : '.')
    );
  const o = p.outcomes;
  const found = (part: SlPart) => o[`${part}:found`] ?? 0;
  const none = (part: SlPart) => o[`${part}:none`] ?? 0;
  if (Object.keys(o).length)
    out.push(
      `Found: from 読書メーター store lists ${n(found('isbn'))} books (${n(none('isbn'))} none), Amazon ${n(found('amazon'))} (${n(none('amazon'))} not found)` +
        (found('natively') + none('natively')
          ? `, Natively ${n(found('natively'))} (${n(none('natively'))} not found).`
          : '.')
    );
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
  return out;
}

/** The spot check's line. */
export function slSpotLine(s: SlStatus | null): string {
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

/** The two lists of the step, as the page names them; `found` is what the server's list is asked for. */
export const SL_LISTS: { id: string; found: boolean; label: string; chip: string }[] = [
  { id: 'found', found: true, label: 'New links', chip: 'New links' },
  { id: 'none', found: false, label: 'Books no link was found for', chip: 'No link found' }
];

/** What the step looks for and where (lines of "Every number of this step"). */
export const SL_FACTS = [
  'The links looked for are the ones the other books of the series have: ISBN, honto, ebookjapan, U-NEXT, Rakuten, BOOK☆WALKER, Amazon and Natively.',
  'Where they are read from: the store list of the book’s 読書メーター listing; for Amazon, its Kindle search; for Natively, the series’ Natively page.'
];

/** The book of a row. */
export function slBook(l: SlLink, library: string | null, extra = ''): RowBook {
  return rowBook(l, library, l.calibreId, l.title, [
    dots([seriesLine(l.series, l.number), `Calibre #${l.calibreId}`]),
    extra
  ]);
}

const pages = (l: SlLink): RowLink[] =>
  slLinks(l.part, l.value).flatMap((k) =>
    k.url ? [{ label: `${k.label} ${k.id}`, url: k.url }] : []
  );

/** A book's new links as a change row: "(none) → the ids", read from where. */
export function slChange(l: SlLink, library: string | null): ChangeRow {
  const ids = slLinks(l.part, l.value);
  const one = ids.length === 1;
  return {
    book: slBook(l, library),
    field: one ? ids[0].label : 'Store links',
    old: NONE,
    now: one ? ids[0].id : ids.map((k) => `${k.label} ${k.id}`).join(', '),
    text: '',
    source: dots([`from ${PART_LABELS[l.part]}`, l.storeTitle, l.why, proposalWord(l.proposal)]),
    links: pages(l)
  };
}

/** A book no link was found for: what was read, and why nothing came of it. */
export function slNoneBook(l: SlLink, library: string | null): RowBook {
  return slBook(l, library, dots([PART_LABELS[l.part], l.storeTitle, l.why]));
}

/** A link of the user's check: what the step decided, and the pages to check it on. */
export function slSpotRow(l: SlLink, library: string | null): ChangeRow {
  const ids = slLinks(l.part, l.value);
  return {
    book: slBook(l, library),
    field: '',
    old: null,
    now: null,
    text: `${ids.map((k) => `${k.label} ${k.id}`).join(', ')} ${ids.length === 1 ? 'is this book’s link' : 'are this book’s links'}`,
    source: dots([`from ${PART_LABELS[l.part]}`, l.storeTitle]),
    links: pages(l)
  };
}
