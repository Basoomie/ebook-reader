/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * What the panels of the "Check store links" steps and of "Series under two names" share (the
 * cleanup pages' redesign, 2026-12-27): the approved prototype's sentences for each switch and for
 * "Run it again", the questions asked before an action, and the small lines every one of these
 * panels words the same way. The panels themselves are cleanup-wrong-volume, -shared-ids, -links,
 * -series-links, -rdb-series, -listings, -bookmeter and -series-pairs.
 */
import { confirmDestructive } from '$lib/confirm/confirm';
import { cardStartOverCopy } from '$lib/confirm/confirm-copy';
import { formatWhen } from '$lib/notes/notes-format';
import type { CleanupApi } from './cleanup-api';
import { n } from './cleanup-text';
import { STEP } from './run-steps';
import type { StartOverCard } from './start-over';

export type LinkStepMode = 'off' | 'analyse' | 'on';
export type LinkStepId = 'wv' | 'sid' | 'links' | 'sl' | 'rdb' | 'bl' | 'bm' | 'sp';

export const MODE_WORDS: Record<LinkStepMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

/** What each choice of a step's switch does: [Off, Preview, On] (the prototype's `STEP[id].m`). */
export const LINK_STEP_SWITCH: Record<LinkStepId, [string, string, string]> = {
  wv: [
    'Those ids are not looked at.',
    'Lists the books whose id belongs to another book. Writes nothing.',
    'Takes those ids off the books. Each batch can be undone.'
  ],
  sid: [
    'Nothing is looked at.',
    'Works out whose each shared id is. Writes nothing.',
    'Takes the id off the books it does not belong to. Nothing is added; an id nobody can settle is only listed.'
  ],
  links: [
    'Nothing is looked at.',
    'Proposes the links. Nothing is fetched and nothing is written.',
    'Writes the links. An id Calibre already has is never replaced.'
  ],
  sl: [
    'Those books are not looked at.',
    'Works out the links. Writes nothing.',
    'Adds the new links. A link the book has is never changed. Each batch can be undone.'
  ],
  rdb: [
    'Nothing is looked at.',
    'Works out each book’s series. Writes nothing.',
    'Writes the series. Each batch can be undone.'
  ],
  bl: [
    'Nothing is looked at.',
    'Reads the authors’ listings and proposes the better listing. Writes nothing.',
    'Writes the changed links. Only the 読書メーター id changes.'
  ],
  bm: [
    'Nothing runs.',
    'Finds new matches and asks the AI check. Changes nothing in Calibre.',
    'Writes the new store links. Each batch can be undone.'
  ],
  sp: [
    'Nothing runs.',
    'Finds the pairs and lists the merges. Changes nothing in Calibre.',
    'Writes the merges. Each batch can be undone.'
  ]
};

/** "Run it again": the tool's title, which is also its button. */
export const AGAIN_TITLE = 'Run again over every book';
/** What it costs (the prototype's `STEP[id].again[1]`, the same for the seven steps). */
export const AGAIN_WHAT =
  'Checks every book again from the start. Asks first: it clears the check marks you made.';
/** The sentence that ends every "Run it again" tool. */
export const AGAIN_NEW_BOOKS = 'New books never need this: the daily run does it for them.';
/** The button while the step works over every book. */
export const AGAIN_WORKING = 'Working…';
/** Under the switch of a step whose On opens with the user's check. */
export const ON_HINT =
  'On can be chosen once your check of its sample (in the lists above) has passed, or when there is nothing to write.';
/** The row of the daily runs' own results in "Its lists". */
export const DAILY_LIST = 'From the daily run: new books';
/** A spot-check row's label over what the step decided. */
export const DECIDED = 'What the step decided';

export interface SwitchOption {
  value: LinkStepMode;
  label: string;
  what: string;
  disabled?: boolean;
  why?: string;
}

/** The three choices of a step's switch; `onReady` false closes On (its reason is the hint under the switch). */
export function switchOptions(step: LinkStepId, onReady = true): SwitchOption[] {
  const [off, preview, on] = LINK_STEP_SWITCH[step];
  return [
    { value: 'off', label: MODE_WORDS.off, what: off },
    { value: 'analyse', label: MODE_WORDS.analyse, what: preview },
    { value: 'on', label: MODE_WORDS.on, what: on, disabled: !onReady }
  ];
}

/** "Switch to Preview?" with the step's own sentence for that choice (Off and Preview; On keeps its own question). */
export function askSwitch(step: LinkStepId, mode: LinkStepMode): Promise<boolean> {
  const word = MODE_WORDS[mode];
  const what = LINK_STEP_SWITCH[step][mode === 'off' ? 0 : mode === 'analyse' ? 1 : 2];
  return confirmDestructive({
    title: `Switch to ${word}?`,
    message: [`${STEP[step]?.n ?? step}: ${what}`],
    confirmLabel: `Switch to ${word}`,
    irreversible: false
  });
}

/**
 * The question before "Run again over every book". With marks, choices or unwritten suggestions
 * to lose it says how many (as before the redesign); with nothing to lose it still asks, as every
 * acting button of the prototype does. A count that can't be read throws: nothing is started.
 */
export async function confirmRunAgain(
  api: Pick<CleanupApi, 'startOverLoss'>,
  card: StartOverCard
): Promise<boolean> {
  const loss = await api.startOverLoss(card);
  if (loss.marks + loss.open + loss.choices === 0)
    return confirmDestructive({
      title: `${AGAIN_TITLE}?`,
      message: [AGAIN_WHAT],
      confirmLabel: AGAIN_TITLE,
      irreversible: false
    });
  return confirmDestructive({
    ...cardStartOverCopy(AGAIN_TITLE, loss),
    testid: 'cleanup-start-over-confirm',
    confirmTestid: 'cleanup-start-over-yes'
  });
}

/**
 * The step is working over every book: it is switched on and its look is neither waiting for
 * the user's check nor finished (or it is writing and waits for something).
 */
export function isWorking(
  mode: LinkStepMode,
  phase: string,
  writeWaiting: string | null = null
): boolean {
  if (phase === 'write' && writeWaiting) return true;
  return mode !== 'off' && phase !== 'spot' && phase !== 'done';
}

/** "Run it again" can be pressed: the step is on and its look waits for the check or is finished. */
export function canRunAgain(mode: LinkStepMode, phase: string): boolean {
  return mode !== 'off' && (phase === 'spot' || phase === 'done');
}

/** The marks are final once the changes are being written or were written: the server takes no more. */
export function marksClosed(phase: string): boolean {
  return phase === 'write' || phase === 'done';
}

export interface SpotCounts {
  size: number;
  right: number;
  wrong: number;
  open: number;
}

/**
 * "Can it be trusted?": the user's check in one sentence, and whether it lets On be chosen.
 * `none`: the sentence for a look with nothing to check ('' = say nothing). `maxWrong`: how many
 * wrong marks still pass, as words ("none", "at most 1").
 */
export function yourCheck(
  spot: SpotCounts,
  passed: boolean,
  none: string,
  maxWrong = 'none'
): { ok: boolean; text: string } | null {
  if (spot.size === 0) return none ? { ok: passed, text: none } : null;
  if (maxWrong === 'none' && spot.wrong > 0)
    return {
      ok: false,
      text: `Your check: ${n(spot.wrong)} of ${n(spot.size)} marked wrong. On stays closed until none is wrong.`
    };
  if (spot.open > 0)
    return {
      ok: false,
      text: `Your check: ${n(spot.size - spot.open)} of ${n(spot.size)} marked so far. On opens when every one is marked and ${maxWrong === 'none' ? 'none is' : maxWrong} wrong.`
    };
  if (!passed)
    return {
      ok: false,
      text:
        maxWrong === 'none'
          ? `Your check: ${n(spot.wrong)} of ${n(spot.size)} marked wrong. On stays closed until none is wrong.`
          : `Your check: ${n(spot.wrong)} of ${n(spot.size)} marked wrong. On stays closed: ${maxWrong} may be wrong.`
    };
  return {
    ok: true,
    text:
      spot.wrong > 0
        ? `Your check: ${n(spot.right)} of ${n(spot.size)} marked right, ${n(spot.wrong)} wrong (${maxWrong} may be wrong).`
        : `Your check: ${n(spot.right)} of ${n(spot.size)} marked right.`
  };
}

/** The name of the user's check among a step's lists: "Your check of 8 ids". */
export function checkListName(size: number, one: string, many: string): string {
  return `Your check of ${n(size)} ${size === 1 ? one : many}`;
}

/** When the step's look over every book finished, as a line of "Every number of this step". */
export function finishedLine(phase: string, finishedAt: number | null | undefined): string {
  return phase === 'done' && finishedAt
    ? `This look over every book finished ${formatWhen(finishedAt)}.`
    : '';
}

/** What happened to a listed change, in a word ('' = nothing yet). */
export function proposalWord(proposal: string | null | undefined): string {
  if (!proposal) return '';
  if (proposal === 'applied') return 'written';
  if (proposal === 'undone') return 'undone';
  if (proposal === 'skipped') return 'set aside';
  if (proposal === 'listed') return 'listed, not written';
  return 'to write';
}

/**
 * Where "Open in the library" goes. The lists of these steps name a book by its Calibre id; the
 * link is drawn only when the server also names the reader's book.
 */
export function libraryHref(item: unknown): string | null {
  const it = item as { readerBookId?: unknown; reader_book_id?: unknown } | null;
  const id = it?.readerBookId ?? it?.reader_book_id;
  return typeof id === 'string' && id ? `/library/book?id=${encodeURIComponent(id)}` : null;
}

/** "Series 3", "Series" or "". */
export function seriesLine(series: string | null | undefined, number?: number | null): string {
  if (!series) return '';
  return number === null || number === undefined ? series : `${series} ${number}`;
}

/** One page of a list as a panel keeps it (total null: not read yet). */
export interface ListPage<T> {
  total: number | null;
  items: T[];
  offset: number;
  error: string;
}

export const emptyPage = <T>(): ListPage<T> => ({ total: null, items: [], offset: 0, error: '' });

/** A book as a row shows it (the step pieces' BookRef, kept free of the components). */
export interface RowBook {
  title: string;
  lines: string[];
  library: string | null;
  calibreId: number | null;
  href: string | null;
}

/** A page outside the app a row links to (a store's page of an id, a listing, a record). */
export interface RowLink {
  label: string;
  url: string;
}

/**
 * A change as a list row reads: the book, the field, the old value and the new one (or one
 * sentence in `text` where nothing changes), and where it came from.
 */
export interface ChangeRow {
  book: RowBook;
  field: string;
  old: string | null;
  now: string | null;
  text: string;
  source: string;
  links: RowLink[];
}

/** The value a change row shows where a book has none. */
export const NONE = '(none)';

/** A library book of a row: its cover is asked for by its Calibre id. */
export function rowBook(
  item: unknown,
  library: string | null,
  calibreId: number | null,
  title: string | null | undefined,
  lines: (string | null | undefined | false)[]
): RowBook {
  return {
    title: title || (calibreId ? `Calibre #${calibreId}` : '(not in the library now)'),
    lines: lines.filter((l): l is string => !!l),
    library,
    calibreId,
    href: libraryHref(item)
  };
}

/**
 * A row's author line, where the server sends the book's authors (`authors: string[]`); '' where
 * it does not. A book that has a title is never named by its Calibre id under it.
 */
export function authorsLine(item: unknown): string {
  const a = (item as { authors?: unknown } | null)?.authors;
  return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x).join(', ') : '';
}

/** "a · b · c" of the parts that say something. */
export function dots(parts: (string | null | undefined | false)[]): string {
  return parts.filter((p): p is string => !!p).join(' · ');
}

/**
 * How many rows "From the daily run: new books" holds: the totals of its parts, asked for one
 * row each. null: the server is older than the page and can't list the daily runs' own rows.
 */
export async function dailyTotal(
  parts: string[],
  load: (part: string) => Promise<{ total: number; run?: 'new' }>
): Promise<number | null> {
  const all = await Promise.all(parts.map((p) => load(p)));
  if (all.some((r) => r.run !== 'new')) return null;
  return all.reduce((sum, r) => sum + r.total, 0);
}

/** What a list says when the server can't list the daily runs' own rows yet. */
export const DAILY_OLD_SERVER =
  'The library server is older than this page and can’t list these yet.';
