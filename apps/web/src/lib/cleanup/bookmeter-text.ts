/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * More Bookmeter coverage (step 2): the card's types and words on /cleanup. The server's pass is
 * stage4/bookmeter-more.ts (GET /cleanup/bookmeter, its lists and the spot check).
 */
import { LABELED_BOOKS, NEW_BOOKS, WAITS_FOR_STORES } from './daily-ids-text';
import { NONE, dots, rowBook, seriesLine, type ChangeRow, type RowBook } from './link-steps';
import { STEP } from './run-steps';
import { etaText, n, type ProgressBar } from './cleanup-text';

export type BookmeterMode = 'off' | 'analyse' | 'on';
export type BookmeterPhase =
  | 'match'
  | 'proof'
  | 'ai'
  | 'second'
  | 'stores'
  | 'propose'
  | 'spot'
  | 'write'
  | 'done';
export type BookmeterSource = 'rules' | 'ai' | 'second' | 'proof' | 'plain';

export interface BookmeterStatus {
  mode: BookmeterMode;
  pausedReason: string | null;
  pausedDetail: string | null;
  /** Stage 4's analysis and AI check are done (the pass waits for them). */
  stage4Done: boolean;
  progress: {
    run: number;
    /** A "Look again from the start": only proven and same-title matches are written. */
    again?: boolean;
    phase: BookmeterPhase;
    books: number;
    counts: {
      looked: number;
      before: number;
      yours: number;
      hasId: number;
      /** A look again: books this step wrote a match to before, or whose match was undone. */
      earlier?: number;
      notSearched: number;
      leftOut: number;
      rules: number;
      near: number;
      second: number;
      none: number;
    };
    ai: {
      items: number;
      accepted: number;
      notAccepted: number;
      wait: string | null;
      costUsd: number;
    };
    second: { books: number; asked: number; found: number };
    stores: { asked: number; answered: number; failed: number };
    propose: {
      proposed: number;
      held: number;
      nothing: number;
      yours: number;
      /** Not listed: the listing is another edition's volume by its page count. */
      otherCut?: number;
      /** A look again: matches listed, not written (neither proven nor of the same title). */
      listed?: number;
      /** Not written: a review found that listing wrong, or has not judged it yet. */
      reviewed?: number;
    };
    spot: { drawnAt: number | null; size: number };
    write: { waiting: string | null; batches: string[]; finishedAt: number | null };
    labeled: { matches: number; flagged: { calibreId: number; why: string[] }[] } | null;
    finishedAt: number | null;
  };
  bar: {
    phase: BookmeterPhase;
    done: number;
    total: number | null;
    leftMs: number | null;
    measured: boolean;
  } | null;
  books: Record<string, number>;
  proposals: Record<string, number>;
  spot: { size: number; right: number; wrong: number; open: number };
  spotPassed: boolean;
  /** Wrong marks the spot check allows (missing on an older server: 1). */
  spotMaxWrong?: number;
  /** A look again that listed nothing to write: On needs no spot check. */
  emptyLook?: boolean;
  /** Why Bookmeter can't be asked now (paused, backing off), else null. */
  siteWait: string | null;
  /** The AI check's batches still at a provider (missing on an older server). */
  aiBatches?: {
    model: string;
    provider: string;
    requests: number;
    submittedAt: number;
    providerStatus: string | null;
    stalled: boolean;
  }[];
  batchStallMinutes?: number;
  /** OpenAI's batches' own stall limit (min). */
  batchStallMinutesOpenai?: number;
  /** The daily pass over new books (missing on a server from before it). */
  daily?: BookmeterDaily | null;
}

/**
 * The card's daily pass: it looks at each day's new books, writes the matches proven twice (while
 * the card is On) and lists the others.
 */
export interface BookmeterDaily {
  /** Its own count of passes (null: none started yet). */
  run: number | null;
  phase: BookmeterPhase | 'idle';
  books: number;
  /** Books the last finished pass looked at (missing while one works, and on an older server). */
  lastBooks?: number;
  queued: number;
  /** Books stage 4 has not finished with (the next pass takes them up again). */
  pending: number;
  /**
   * proof: the matches proven twice; plain: those of the same title, number and author (each
   * missing on a server from before it).
   */
  listed: { rules: number; ai: number; second: number; proof?: number; plain?: number };
  /** Same-title matches left listed: two of the library's books match the one listing. */
  shared?: number;
  /** The matches of those two kinds that were written to Calibre. */
  written?: number;
  /** Whether those are written now, and why not. */
  writes?: 'on' | 'card-not-on' | 'rules-not-approved';
  none: number;
  costUsd: number;
  waiting: string | null;
  finishedAt: number | null;
}

export interface BookmeterMatch {
  uuid: string;
  calibreId: number;
  labeled: boolean;
  source: BookmeterSource | null;
  book: {
    calibreTitle: string | null;
    calibreAuthors: string[];
    title: string | null;
    authors: string[];
    series: string | null;
    number: number | null;
    format: string | null;
  };
  result: {
    id: string;
    title: string;
    listTitle: string | null;
    authors: string[];
    pages: number | null;
    url: string;
    query: string;
  };
  reason: string | null;
  ai: { model: string | null; answer: string | null; reason: string | null }[] | null;
  storesFailed: boolean;
  proposal: { state: string; added: Record<string, string>; reason: string | null } | null;
  verdict?: 'right' | 'wrong' | null;
}

export const BOOKMETER_MODE_LABELS: Record<BookmeterMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const BOOKMETER_HINTS: Record<BookmeterMode, string> = {
  off: 'Nothing runs.',
  analyse:
    'Preview: finds the new matches, asks the AI check, searches again and reads the store lists. Nothing is changed in Calibre.',
  on: 'Writes the new store links to Calibre in batches (Undo per batch in the batches list).'
};

export const BOOKMETER_PHASES: Record<BookmeterPhase, string> = {
  match: 'Deciding the stored search answers again',
  proof: 'Reading the store lists of the near misses’ listings',
  ai: 'The AI check on the near misses',
  second: 'Searching again for books with no results',
  stores: 'Reading the store lists',
  propose: 'Proposing the store links',
  spot: 'Your check',
  write: 'Writing to Calibre',
  done: 'Done'
};

export const SOURCE_LABELS: Record<BookmeterSource, string> = {
  rules: 'the rules',
  ai: 'the AI check',
  second: 'the second search',
  proof: 'two proofs',
  plain: 'same title and author'
};

/** The phase's bar: done of total, and the time left (counted at most until measured). */
export function bookmeterBar(s: BookmeterStatus | null): ProgressBar | null {
  const b = s?.bar;
  if (!s || !b || s.mode === 'off') return null;
  const order: BookmeterPhase[] = s.progress.again
    ? ['match', 'proof', 'ai', 'second', 'stores', 'propose']
    : ['match', 'ai', 'second', 'stores', 'propose'];
  const step = order.indexOf(b.phase);
  // The write (On) is no step of the Preview: its own bar.
  const label =
    (step < 0
      ? BOOKMETER_PHASES[b.phase]
      : `Step ${step + 1} of ${order.length}: ${BOOKMETER_PHASES[b.phase]}`) +
    (b.total ? ` (${n(b.done)} of ${n(b.total)})` : b.done ? ` (${n(b.done)})` : '');
  const fraction = b.total ? Math.min(1, b.done / b.total) : 0;
  const eta =
    b.leftMs === null
      ? null
      : b.measured
        ? etaText(b.leftMs)
        : `${etaText(b.leftMs)} (counted at Bookmeter's pace until measured)`;
  return { label, fraction, eta };
}

/** The card's lines: what was found, by source, and what is left alone. */
export function bookmeterLines(s: BookmeterStatus | null): string[] {
  if (!s) return [];
  const p = s.progress;
  const c = p.counts;
  const out: string[] = [];
  if (!s.stage4Done && s.mode !== 'off') out.push(WAITS_FOR_STORES);
  if (c.looked > 0)
    out.push(
      `Looked at ${n(c.looked)} of ${n(p.books)} books: ${n(c.before)} already matched (kept), ` +
        `${n(c.rules)} new by the rules, ${n(c.near)} near misses for the AI check, ` +
        `${n(c.second)} with no results to search again, ${n(c.none)} without a match.`
    );
  const left = [
    c.yours ? `${n(c.yours)} with store links you edited` : null,
    c.hasId ? `${n(c.hasId)} with a Bookmeter id already` : null,
    c.earlier ? `${n(c.earlier)} this step wrote a match to before (or you undid it)` : null,
    c.leftOut ? `${n(c.leftOut)} bonus stories or omnibus editions (not searched again)` : null,
    c.notSearched ? `${n(c.notSearched)} never searched` : null
  ].filter((x): x is string => x !== null);
  if (left.length) out.push(`Left alone: ${left.join(', ')}.`);
  if (p.ai.items > 0)
    out.push(
      `AI check: ${n(p.ai.accepted)} of ${n(p.ai.items)} accepted (both models said yes)` +
        (p.ai.costUsd ? `, $${p.ai.costUsd.toFixed(2)} so far` : '') +
        '.'
    );
  if (p.second.asked > 0)
    out.push(`Second search: ${n(p.second.found)} found with ${n(p.second.asked)} searches.`);
  if (p.stores.asked > 0)
    out.push(
      `Store lists: ${n(p.stores.answered)} of ${n(p.stores.asked)} read` +
        (p.stores.failed ? ` (${n(p.stores.failed)} failed: the Bookmeter id alone)` : '') +
        '.'
    );
  const pr = s.proposals;
  if ((pr.proposed ?? 0) + (pr.applied ?? 0) + (pr.queued ?? 0) > 0)
    out.push(
      `Store links: ${n((pr.proposed ?? 0) + (pr.queued ?? 0))} books to write, ${n(pr.applied ?? 0)} written` +
        ((pr.skipped ?? 0) ? `, ${n(pr.skipped)} set aside` : '') +
        ((pr.undone ?? 0) ? `, ${n(pr.undone)} undone` : '') +
        '.'
    );
  if (p.propose.held)
    out.push(`${n(p.propose.held)} wait: another change of their store links is still open.`);
  if (p.propose.otherCut)
    out.push(
      `${n(p.propose.otherCut)} not listed: the listing's page count is far from the book's file (another edition's volume), or it gives none in a series where that happened.`
    );
  if (p.propose.listed)
    out.push(
      `${n(p.propose.listed)} listed, not written: a look again writes only a match proven twice or of the book's own title, number and author, and never one that may be another edition's.`
    );
  if (p.propose.reviewed)
    out.push(
      `${n(p.propose.reviewed)} not written: a review found that listing wrong for the book, or has not judged it yet.`
    );
  if (p.labeled)
    out.push(
      `${LABELED_BOOKS}${n(p.labeled.matches)} new matches; ${n(p.labeled.flagged.length)} flagged by the checker for a look.`
    );
  return out;
}

const PROVIDERS: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };

/**
 * What the AI check waits for while questions sit in a batch at a provider: a batch answers all
 * at once, and one that answers nothing in the set time is cancelled and its questions asked one
 * call each. The bar shows no time left for them (the rate of the other answers says nothing).
 */
export function aiBatchLines(s: BookmeterStatus | null, now = Date.now()): string[] {
  if (!s || s.progress.phase !== 'ai') return [];
  const stall = s.batchStallMinutes ?? 30;
  return (s.aiBatches ?? []).map((b) => {
    const who = PROVIDERS[b.provider] ?? b.provider;
    const limit = b.provider === 'openai' ? (s.batchStallMinutesOpenai ?? stall) : stall;
    const since = new Date(b.submittedAt).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit'
    });
    const min = Math.max(0, Math.round((now - b.submittedAt) / 60_000));
    const head = `${b.model}'s batch of ${n(b.requests)} questions at ${who}, sent at ${since} (${n(min)} min ago)`;
    return b.stalled
      ? `${head}: nothing answered in ${n(limit)} min, so it is being cancelled; once ${who} confirms, its questions are asked one call each.`
      : `${head}: waiting for its answers. If it answers nothing in ${n(limit)} min, it is cancelled and its questions are asked one call each.`;
  });
}

/** "at most 1", or "none" for a look again. */
export function spotMaxText(s: BookmeterStatus | null): string {
  const max = s?.spotMaxWrong ?? 1;
  return max ? `at most ${max}` : 'none';
}

/** The spot check's line. */
export function spotLine(s: BookmeterStatus | null): string {
  if (!s || s.spot.size === 0) return '';
  const marked = s.spot.size - s.spot.open;
  const base = `Your check: ${n(marked)} of ${n(s.spot.size)} marked, ${n(s.spot.wrong)} wrong.`;
  if (s.spot.open > 0) return `${base} On needs every book marked and ${spotMaxText(s)} wrong.`;
  return s.spotPassed
    ? s.mode === 'on'
      ? `${base} Passed.`
      : `${base} Passed: On can be switched on.`
    : `${base} ${s.spotMaxWrong === 0 ? 'One was wrong' : 'More than 1 wrong'}: On stays off (the rules are looked at again).`;
}

const count = (c: number, one: string, many: string) =>
  `${c.toLocaleString('en-US')} ${c === 1 ? one : many}`;

/** What the daily pass is doing, mid-sentence. */
const DAILY_STEPS: Partial<Record<BookmeterPhase, string>> = {
  match: 'comparing them with the search answers already stored',
  ai: 'the AI check on the near misses',
  second: 'searching Bookmeter again for books with no results',
  proof: 'reading the store lists of the near misses’ listings',
  stores: 'reading the store lists',
  write: 'writing the matches that are written by themselves'
};

/** How many matches the daily pass has listed. */
export function dailyListed(s: BookmeterStatus | null): number {
  const l = s?.daily?.listed;
  return l ? l.rules + l.ai + l.second + (l.proof ?? 0) + (l.plain ?? 0) : 0;
}

/** The card's lines about new books; none for a server from before the daily pass. */
export function bookmeterDailyLines(s: BookmeterStatus | null): string[] {
  if (!s || s.daily === undefined) return [];
  if (s.mode === 'off') return [`${NEW_BOOKS}not looked at while this step is Off.`];
  const d = s.daily;
  const proofWord =
    'A match proven twice (a listing’s own store list names an id the book already holds, and the authors and volume agree)';
  const out = [
    d?.writes === undefined
      ? `${NEW_BOOKS}each daily run hands its books to this step. Their matches are listed in “New books’ matches” and none is written: no rule has been shown yet to write none wrong.`
      : `${NEW_BOOKS}each daily run hands its books to this step. ${proofWord}${
          d.listed.plain === undefined
            ? ''
            : ', or one whose listing has the book’s own title, number and one of its authors (a comic’s listing for a manga, a text book’s for a text book),'
        } ${
          d.writes === 'on'
            ? 'is written by itself'
            : d.writes === 'card-not-on'
              ? 'is written by itself only while this step is On; now it is listed'
              : 'is listed: that rule changed since it was checked, and writes again once checked'
        }. Every other match, and one whose listing may be another edition’s, is listed in “New books’ matches” and not written.`
  ];
  if (!d) return out;
  const listed = d.listed.rules + d.listed.ai + d.listed.second;
  if (d.run !== null) {
    const parts = [
      `${count(listed, 'match', 'matches')} listed, not written` +
        (listed
          ? ` (${d.listed.rules.toLocaleString('en-US')} by the rules, ${d.listed.ai.toLocaleString('en-US')} by the AI check, ${d.listed.second.toLocaleString('en-US')} by the second search)`
          : ''),
      `${count(d.none, 'book', 'books')} looked at with no match`
    ];
    if (d.listed.proof !== undefined)
      parts.unshift(
        d.listed.plain === undefined
          ? `${count(d.listed.proof, 'match', 'matches')} proven twice, ${(d.written ?? 0).toLocaleString('en-US')} of them written`
          : `${count(d.listed.proof, 'match', 'matches')} proven twice and ${d.listed.plain.toLocaleString('en-US')} of the same title, number and author, ${(d.written ?? 0).toLocaleString('en-US')} of them written`
      );
    if (d.costUsd > 0) parts.push(`AI check so far $${d.costUsd.toFixed(2)}`);
    out.push(`New books so far: ${parts.join('; ')}.`);
    if (d.shared)
      out.push(
        `${count(d.shared, 'match of', 'matches of')} the same title, number and author ${d.shared === 1 ? 'stays' : 'stay'} listed: two of your books match the one listing (two copies of a volume), and a listing is given to one book only.`
      );
  }
  if (d.run !== null && d.phase === 'done' && d.lastBooks !== undefined)
    out.push(`Its last look went through ${count(d.lastBooks, 'new book', 'new books')}.`);
  if (d.run !== null && d.phase !== 'done' && d.phase !== 'idle')
    out.push(
      `Looking at ${count(d.books, 'new book', 'new books')} now: ${DAILY_STEPS[d.phase] ?? 'working'}${d.waiting ? ` (${d.waiting})` : ''}.`
    );
  const waits: string[] = [];
  if (d.queued) waits.push(`${count(d.queued, 'book waits', 'books wait')} for the next look`);
  if (d.pending)
    waits.push(
      `${count(d.pending, 'book waits', 'books wait')} until “${STEP.s4.n}” has finished with ${d.pending === 1 ? 'it' : 'them'}`
    );
  if (waits.length) out.push(`${waits.join('; ')}.`);
  return out;
}

/** "the rules", "the AI check (both models said yes)", "the second search (Q2)". */
export function sourceText(m: BookmeterMatch): string {
  if (!m.source) return '';
  if (m.source === 'proof')
    return `${SOURCE_LABELS.proof} (its own store list and the same-book check)`;
  if (m.source === 'plain')
    return `${SOURCE_LABELS.plain} (the listing’s title, number and an author are the book’s own)`;
  if (m.source === 'second')
    return `${SOURCE_LABELS.second} (${m.result.query === 'q2' ? 'title and author' : 'title without its subtitle'})`;
  return SOURCE_LABELS[m.source];
}

/** The words before the ids: what the match's change is now. */
export function addedVerb(m: BookmeterMatch): string {
  switch (m.proposal?.state) {
    case 'listed':
      return 'Would add';
    case 'applied':
      return 'Added';
    case 'undone':
      return 'Added, then undone';
    default:
      return 'Adds';
  }
}

/** The ids the match adds, as "bookmeter 123, isbn 978…". */
export function addedText(m: BookmeterMatch): string {
  const a = m.proposal?.added ?? {};
  const keys = Object.keys(a);
  if (keys.length) return keys.map((k) => `${k} ${a[k]}`).join(', ');
  return m.proposal
    ? 'nothing to add'
    : 'nothing (store links you edited, or nothing new for this book)';
}

/** The filter of "New matches": how a match was found (the list's own chips). */
export const MATCH_CHIPS: { id: string; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'rules', label: 'By the rules' },
  { id: 'ai', label: 'By the AI check' },
  { id: 'second', label: 'By the second search' }
];

/**
 * The filter of "New books’ matches". The two kinds that are written by themselves come first;
 * each is offered only by a server that tells them apart (`listed.proof`, `listed.plain`).
 */
export function dailyMatchChips(
  d: BookmeterDaily | null | undefined
): { id: string; label: string }[] {
  return [
    MATCH_CHIPS[0],
    ...(d?.listed.proof === undefined ? [] : [{ id: 'proof', label: 'Two proofs' }]),
    ...(d?.listed.plain === undefined
      ? []
      : [{ id: 'plain', label: 'Same title, number and author' }]),
    ...MATCH_CHIPS.slice(1)
  ];
}

/** What the step reads that its switch does not say (a line of "Every number of this step"). */
export const BOOKMETER_FACTS = [
  'For each new match the store list of its 読書メーター listing is read too: the new store links come from it.'
];

/** The library book of a match. */
export function matchBook(m: BookmeterMatch, library: string | null): RowBook {
  return rowBook(m, library, m.calibreId, m.book.calibreTitle ?? m.book.title, [
    dots([m.book.calibreAuthors.join(', '), `Calibre #${m.calibreId}`]),
    m.book.title
      ? `from the stores: ${dots([
          m.book.title,
          m.book.authors.join(', '),
          seriesLine(m.book.series, m.book.number),
          m.book.format
        ])}`
      : '',
    m.labeled ? 'a labeled book' : ''
  ]);
}

/** The 読書メーター listing a match found, and how it was found. */
export function matchEvidence(m: BookmeterMatch, withTitle = true): string {
  return dots([
    withTitle ? `読書メーター: ${m.result.title}` : '',
    m.result.authors.join(', ') || 'no author listed',
    m.result.pages ? `${m.result.pages} pages` : '',
    m.result.listTitle && m.result.listTitle !== m.result.title
      ? `its list shows: ${m.result.listTitle}`
      : '',
    m.source ? `found by ${sourceText(m)}${m.reason ? `: ${m.reason}` : ''}` : (m.reason ?? ''),
    ...(m.ai ?? []).map(
      (a) => `${a.model ?? 'model'}: ${a.answer ?? 'no answer'}${a.reason ? ` (${a.reason})` : ''}`
    )
  ]);
}

const MATCH_STATE: Record<string, string> = {
  listed: 'listed, not written',
  applied: 'written',
  undone: 'written, then undone'
};

/** A match as a change row: the store links it adds ("(none) → the ids"), and the listing they come from. */
export function matchChange(m: BookmeterMatch, library: string | null): ChangeRow {
  const added = Object.keys(m.proposal?.added ?? {}).length > 0;
  return {
    book: matchBook(m, library),
    field: 'Store links',
    old: added ? NONE : null,
    now: added ? addedText(m) : null,
    text: added ? '' : `${addedVerb(m)}: ${addedText(m)}`,
    source: dots([
      matchEvidence(m),
      m.proposal ? (MATCH_STATE[m.proposal.state] ?? 'to write') : '',
      m.storesFailed ? 'its store list could not be read' : ''
    ]),
    links: [{ label: `読書メーター ${m.result.id}`, url: m.result.url }]
  };
}

/** A match of the user's check: the listing the step decided is this book's, with its evidence. */
export function matchSpotRow(m: BookmeterMatch, library: string | null): ChangeRow {
  return {
    ...matchChange(m, library),
    field: '',
    old: null,
    now: null,
    text: `読書メーター ${m.result.id} is this book’s listing: ${m.result.title}`,
    source: dots([
      matchEvidence(m, false),
      `${addedVerb(m).toLowerCase()}: ${addedText(m)}`,
      m.storesFailed ? 'its store list could not be read' : ''
    ])
  };
}
