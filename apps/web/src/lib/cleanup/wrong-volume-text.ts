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

export type WvMode = 'off' | 'analyse' | 'on';
export type WvPhase = 'select' | 'ask' | 'decide' | 'propose' | 'spot' | 'write' | 'done';

export interface WvStatus {
  mode: WvMode;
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
    };
    write: { waiting: string | null; finishedAt: number | null };
  };
  bar: { phase: WvPhase; done: number; total: number | null; leftMs: number | null } | null;
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number; passed: boolean };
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
    'Preview: reads openBD’s record of each ISBN (the publisher’s registration) and lists the books whose ISBN is another volume of their series or the other kind of edition (a manga’s on a novel, a novel’s on a manga), with the ids that came with it. Nothing is written.',
  on: 'On: those ids are taken off the books in Calibre, in batches through stage 4 (Undo per batch). Nothing is added; the book’s own ISBN comes back from its 読書メーター listing through Store links in a series.'
};

export const WV_PHASES: Record<WvPhase, string> = {
  select: 'Step 1 of 4: Finding books whose ISBN can be checked',
  ask: 'Step 2 of 4: Reading openBD’s records',
  decide: 'Step 3 of 4: Checking each ISBN against its record',
  propose: 'Step 4 of 4: Making the changes',
  spot: 'The spot check waits for you',
  write: 'Taking the ids off in Calibre',
  done: 'Done'
};

/** The ids as the card names them. */
export const KEY_LABELS: Record<string, string> = {
  isbn: 'ISBN',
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
      `Books whose ISBN can be checked (a series and a number their title prints): ${n(p.select.judgeable)} of ${n(p.select.total)}.`
    );
  const v = p.verdicts;
  if (Object.keys(v).length)
    out.push(
      `ISBNs: ${n(v.right ?? 0)} the book’s own, ${n(v.wrong ?? 0)} another volume’s or the other kind of edition’s, ${n(v.unknown ?? 0)} can’t be told (openBD has no record, or a record without a number or kind).`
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
  return out;
}

/** The spot check's line. */
export function wvSpotLine(s: WvStatus | null): string {
  if (!s || s.spot.size === 0) return '';
  const marked = s.spot.size - s.spot.open;
  const base = `Spot check: ${n(marked)} of ${n(s.spot.size)} marked, ${n(s.spot.wrong)} wrong.`;
  if (s.spot.passed) return `${base} Passed: On can be switched on.`;
  return `${base} On needs every one marked and none wrong.`;
}
