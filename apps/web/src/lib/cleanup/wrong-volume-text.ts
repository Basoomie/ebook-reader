/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Ids of another volume on /cleanup (the storage server's wrong-volume/pass.ts): the card's
 * words, its bar with the time left, and each removed id's own page. Pure.
 */
import { n } from './cleanup-text';
import type { DailyIds, IdRules } from './daily-ids-text';
import { waitingLookLine } from './empty-look-text';
import {
  NONE,
  dots,
  rowBook,
  seriesLine,
  type ChangeRow,
  type RowBook,
  type RowLink
} from './link-steps';

export type WvMode = 'off' | 'analyse' | 'on';
export type WvPhase = 'select' | 'ask' | 'decide' | 'propose' | 'spot' | 'write' | 'done';

export interface WvStatus {
  mode: WvMode;
  /** One pipeline P1: the rules' version and the approved one; the daily run's pass. */
  rules?: IdRules;
  daily?: DailyIds | null;
  progress: {
    run: number;
    phase: WvPhase;
    phaseStartedAt: number | null;
    select: { books: number; total: number; judgeable: number; yours: number };
    ask: { requests: number; answered: number; total: number };
    decide: { done: number; total: number };
    verdicts: Record<string, number>;
    removals: Record<string, number>;
    propose: {
      done: number;
      total: number;
      proposed: number;
      held: number;
      nothing: number;
      yours: number;
      undone: number;
      changed: number;
      restored?: number;
    };
    write: { waiting: string | null; finishedAt: number | null };
    /** When the look over every book finished (absent: an older server). */
    finishedAt?: number | null;
  };
  bar: { phase: WvPhase; done: number; total: number | null; leftMs: number | null } | null;
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number; passed: boolean };
  /** The look under today's rules left nothing to write or waiting: On needs no spot check (absent: an older server). */
  emptyLook?: boolean;
  spotSize: number;
}

export interface WvRemoval {
  uuid: string;
  calibreId: number;
  title: string;
  series: string;
  bookNumber: number;
  isbn: string;
  recordTitle: string | null;
  recordNumber: number | null;
  why: string | null;
  removals: Record<string, string>;
  /** Ids put in a removed one's place (the ISBN RanobeDB lists for the book; absent before). */
  adds?: Record<string, string>;
  /** Its Amazon and Natively ids' own records, as judged (absent from a run made before). */
  ids?: Record<string, { title: string | null; verdict: string | null; why: string | null }>;
  outcome: string | null;
}

export interface WvSpotItem {
  key: string;
  verdict: 'right' | 'wrong' | null;
  book: WvRemoval;
}

export const WV_MODE_LABELS: Record<WvMode, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

export const WV_HINTS: Record<WvMode, string> = {
  off: 'Off: ISBNs that belong to another volume of the book’s series are not looked at.',
  analyse:
    'Preview: reads openBD’s record of each ISBN (the publisher’s registration) and the stored Amazon and Natively pages, and lists the books whose ISBN is another volume of their series, or whose ISBN, Amazon or Natively id is the other kind of edition (a manga’s on a novel, a novel’s on a manga, proven by who the record credits), with the ids that came with it, the books whose BOOK☆WALKER id is another author’s book of the same title (its saved page names nobody the book credits), and the books whose 読書メーター listing is the same work’s other form (the novel’s on a manga, the manga’s on a novel, by the listing’s own ISBN) with the store ids its store list gave. Nothing is written.',
  on: 'On: those ids are taken off the books in Calibre, in batches through stage 4 (Undo per batch). A book whose title prints no number gets the ISBN its own RanobeDB entry lists in place of the wrong one, and a book whose 読書メーター listing goes gets its own listing where the saved 読書メーター answers prove it; nothing else is added (its other ids come back through Store links in a series).'
};

export const WV_PHASES: Record<WvPhase, string> = {
  select: 'Step 1 of 4: Finding books whose ISBN can be checked',
  ask: 'Step 2 of 4: Reading openBD’s records',
  decide: 'Step 3 of 4: Checking each ISBN against its record',
  propose: 'Step 4 of 4: Making the changes',
  spot: 'Your check waits for you',
  write: 'Taking the ids off in Calibre',
  done: 'Done'
};

/** The ids as the card names them. */
export const KEY_LABELS: Record<string, string> = {
  isbn: 'ISBN',
  restore: 'ISBN put back',
  natively: 'Natively',
  bookwalker: 'BOOK☆WALKER',
  amazon_jp: 'Amazon',
  bookmeter: '読書メーター',
  honto: 'honto',
  ebookjapan: 'ebookjapan',
  unext: 'U-NEXT',
  rakuten: 'Rakuten'
};

/** An id's own page (to check it). */
export function idUrl(key: string, id: string): string | null {
  switch (key) {
    case 'isbn':
    case 'restore':
      return `https://ndlsearch.ndl.go.jp/search?cs=bib&keyword=${encodeURIComponent(id)}`;
    case 'amazon_jp':
      return `https://www.amazon.co.jp/dp/${encodeURIComponent(id)}`;
    case 'bookwalker':
      return `https://bookwalker.jp/de${encodeURIComponent(id)}/`;
    case 'natively':
      return `https://learnnatively.com/book/${encodeURIComponent(id)}/`;
    case 'bookmeter':
      return `https://bookmeter.com/books/${encodeURIComponent(id)}`;
    case 'honto':
      return `https://honto.jp/ebook/pd_${encodeURIComponent(id)}.html`;
    case 'ebookjapan':
      return `https://ebookjapan.yahoo.co.jp/books/${id}/`;
    case 'unext':
      return `https://video.unext.jp/book/title/${id}`;
    case 'rakuten':
      return `https://books.rakuten.co.jp/${id}/`;
    default:
      return null;
  }
}

/** The book as a list line: its title, its series and number, its Calibre id. */
export function wvBookLine(b: WvRemoval): string {
  // A book judged by its kind of edition only has no series or number (stored as '' and 0).
  const series = b.series ? ` · ${b.series}${b.bookNumber ? ` ${b.bookNumber}` : ''}` : '';
  return `${b.title}${series} · Calibre ${b.calibreId}`;
}

/** Why the ISBN is another volume's, as the card says it. */
export function wvRecordLine(b: WvRemoval): string {
  return b.recordTitle
    ? `openBD: ${b.recordTitle}${b.recordNumber !== null ? ` (volume ${b.recordNumber})` : ''}`
    : (b.why ?? '');
}

/**
 * An Amazon or Natively id's own record, when the pass takes it off for its kind of edition; a
 * BOOK☆WALKER id's own page with its authors, when it is another author's book.
 */
function idRecord(b: WvRemoval, key: string): string | null {
  const v = b.ids?.[key];
  return v && v.verdict === 'wrong' ? `${KEY_LABELS[key] ?? key}: ${v.title ?? ''}` : null;
}

/** Ids a 読書メーター listing's store list gives (taken off with a listing of the other form). */
const LISTING_STORES = ['rakuten', 'honto', 'ebookjapan', 'unext', 'bookwalker'];

/** Why an id is put in, by its kind. */
const PUT_IN_WHY: Record<string, string> = {
  isbn: 'RanobeDB lists it for this book',
  bookmeter: 'the book’s own listing'
};

/** The id a spot-check item names: the one taken off, or the ISBN put back. */
export function wvSpotValue(b: WvRemoval, key: string): string {
  return key === 'restore' ? b.isbn : (b.removals[key] ?? '');
}

/** The record a spot-check removal is checked against: its own (Amazon, Natively) or the ISBN's. */
export function wvSpotRecordLine(b: WvRemoval, key: string): string {
  const own = idRecord(b, key);
  const listing = idRecord(b, 'bookmeter');
  if (key === 'bookmeter' && own)
    return b.adds?.bookmeter ? `${own} · puts in 読書メーター ${b.adds.bookmeter}` : own;
  if (own) return own;
  // A store id that came with a listing of the other form: that listing's record.
  if (listing && LISTING_STORES.includes(key)) return `${listing} (its store list gave this id)`;
  return wvRecordLine(b);
}

/** A listed book's records: its ISBN's (when it has one), its Amazon and Natively ids', and what goes. */
export function wvListLine(b: WvRemoval): string {
  const parts: string[] = [];
  if (b.isbn) parts.push(`ISBN ${b.isbn} · ${wvRecordLine(b)}`);
  for (const k of ['amazon_jp', 'natively', 'bookwalker', 'bookmeter']) {
    const r = idRecord(b, k);
    if (r) parts.push(r);
  }
  if (!parts.length && b.why) parts.push(b.why);
  const off = Object.entries(b.removals);
  const on = Object.entries(b.adds ?? {});
  return (
    parts.join(' · ') +
    (off.length
      ? ` · takes off ${off.map(([k, id]) => `${KEY_LABELS[k] ?? k} ${id}`).join(', ')}`
      : '') +
    (on.length
      ? ` · puts in ${on
          .map(([k, id]) => `${KEY_LABELS[k] ?? k} ${id} (${PUT_IN_WHY[k] ?? 'this book’s own'})`)
          .join(', ')}`
      : '')
  );
}

/** The bar: the step, how far, the time left from the step's pace so far. */
export function wvBar(
  s: WvStatus | null,
  now = Date.now()
): { label: string; fraction: number; eta: string | null } | null {
  if (!s || !s.bar || !s.bar.total) return null;
  const { done, total, phase } = s.bar;
  const fraction = Math.min(1, done / total);
  const label = `${WV_PHASES[phase]} (${n(done)} of ${n(total)})`;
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
export function wvLines(s: WvStatus | null): string[] {
  if (!s || s.mode === 'off') return [];
  const p = s.progress;
  const out: string[] = [];
  if (p.select.judgeable > 0)
    out.push(
      `Books whose ids can be checked (an ISBN with a series and a number their title prints, or a format tag): ${n(p.select.judgeable)} of ${n(p.select.total)}.`
    );
  const v = p.verdicts;
  if (Object.keys(v).length)
    out.push(
      `Books: ${n(v.right ?? 0)} with their own ids, ${n(v.wrong ?? 0)} holding another volume’s, the other kind of edition’s or another author’s book’s, ${n(v.unknown ?? 0)} can’t be told (no record, or a record without a number or kind).`
    );
  const r = p.removals;
  if (Object.keys(r).length)
    out.push(
      `To take off: ${Object.entries(r)
        .map(([k, c]) => `${KEY_LABELS[k] ?? k} ${n(c)}`)
        .join(', ')}.`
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
    p.propose.undone ? `${n(p.propose.undone)} you undid before` : null,
    p.propose.changed ? `${n(p.propose.changed)} changed in Calibre since` : null
  ].filter((x): x is string => x !== null);
  if (left.length) out.push(`Left alone: ${left.join(', ')}.`);
  if (p.propose.restored)
    out.push(
      `Put back: ${n(p.propose.restored)} ISBNs an earlier run took off that are the book’s own (a novel printed under a comic label).`
    );
  return out;
}

/** The spot check's line. */
export function wvSpotLine(s: WvStatus | null): string {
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

/** The two lists of the step, as the page names them; `wrong` is what the server's list is asked for. */
export const WV_LISTS: { id: string; wrong: boolean; label: string; chip: string }[] = [
  {
    id: 'wrong',
    wrong: true,
    label: 'Books with an id of another book',
    chip: 'Ids of another book'
  },
  {
    id: 'unknown',
    wrong: false,
    label: 'ISBNs that cannot be told, left as they are',
    chip: 'ISBNs that cannot be told'
  }
];

/** What the step reads and does that its switch does not say (lines of "Every number of this step"). */
export const WV_FACTS = [
  'What it reads: openBD’s record of each ISBN (the publisher’s registration) and the Amazon and Natively pages already stored.',
  'It also finds a BOOK☆WALKER id of another author’s book with the same title, and a 読書メーター listing of the same work’s other form (the novel’s on a manga, the manga’s on a novel) with the store ids that listing’s store list gave.',
  'On puts in two things only: the ISBN RanobeDB lists for a book whose title prints no number, in place of the wrong one, and the book’s own 読書メーター listing where the saved answers prove it. The other ids come back through “Store links in a series”.'
];

const label = (k: string) => KEY_LABELS[k] ?? k;
const pageOf = (k: string, id: string): RowLink[] => {
  const url = idUrl(k, id);
  return url ? [{ label: `${label(k)} ${id}`, url }] : [];
};

/** The book of a row: its title, its series and number, its Calibre id. */
export function wvBook(b: WvRemoval, library: string | null): RowBook {
  // A book judged by its kind of edition only has no series or number (stored as '' and 0).
  return rowBook(b, library, b.calibreId, b.title, [
    dots([seriesLine(b.series, b.bookNumber || null), `Calibre #${b.calibreId}`])
  ]);
}

/** The records a book's ids were judged by: its ISBN's, its Amazon, Natively, BOOK☆WALKER and 読書メーター ids'. */
function wvRecords(b: WvRemoval): string {
  const parts: string[] = [];
  if (b.isbn && wvRecordLine(b)) parts.push(wvRecordLine(b));
  for (const k of ['amazon_jp', 'natively', 'bookwalker', 'bookmeter']) {
    const r = idRecord(b, k);
    if (r) parts.push(r);
  }
  if (!parts.length && b.why) parts.push(b.why);
  return parts.join(' · ');
}

const OUTCOME_WORDS: Record<string, string> = {
  applied: 'written',
  undone: 'undone',
  skipped: 'set aside',
  proposed: 'to write',
  queued: 'to write'
};

/** A book losing ids as a change row: the ids taken off, what is put in their place, and the records that say so. */
export function wvChange(b: WvRemoval, library: string | null): ChangeRow {
  const off = Object.entries(b.removals);
  const on = Object.entries(b.adds ?? {});
  const one = off.length === 1 && on.every(([k]) => k === off[0][0]);
  const show = ([k, id]: [string, string]) => (one ? id : `${label(k)} ${id}`);
  return {
    book: wvBook(b, library),
    field: one ? label(off[0][0]) : 'Store ids',
    old: off.length ? off.map(show).join(', ') : null,
    now: on.length ? on.map(show).join(', ') : NONE,
    text: '',
    source: dots([
      wvRecords(b),
      ...on.map(([k]) => `${label(k)} put in: ${PUT_IN_WHY[k] ?? 'this book’s own'}`),
      b.outcome ? (OUTCOME_WORDS[b.outcome] ?? '') : ''
    ]),
    links: [...off, ...on].flatMap(([k, id]) => pageOf(k, id))
  };
}

/** A book whose ISBN can't be told: its lines under the title. */
export function wvUnknownBook(b: WvRemoval, library: string | null): RowBook {
  const book = wvBook(b, library);
  return { ...book, lines: [...book.lines, dots([b.isbn ? `ISBN ${b.isbn}` : '', wvRecords(b)])] };
}

/** One id of the user's check: what the step decided about it, the record it was checked against, its page. */
export function wvSpotRow(m: WvSpotItem, library: string | null): ChangeRow {
  const b = m.book;
  const id = wvSpotValue(b, m.key);
  const put = m.key === 'bookmeter' && b.adds?.bookmeter;
  return {
    book: wvBook(b, library),
    field: '',
    old: null,
    now: null,
    text:
      m.key === 'restore'
        ? `ISBN ${id} is this book’s own, and is put back`
        : `${label(m.key)} ${id} is another book’s, and is taken off` +
          (put ? `; 読書メーター ${put} is this book’s own listing, and is put in` : ''),
    source:
      m.key === 'bookmeter'
        ? (idRecord(b, 'bookmeter') ?? wvRecordLine(b))
        : wvSpotRecordLine(b, m.key),
    links: [...pageOf(m.key, id), ...(put ? pageOf('bookmeter', put) : [])]
  };
}
