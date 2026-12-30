/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The audiobook pages' questions and list rows in the page's words (the cleanup pages' redesign,
 * 2026-12-27; the prototype's `DEC.aarrive`, `DEC.achange`, `DEC.adup`, `DEC.aebook` and `ROWS`):
 * each of the server's rows as the card or row the panel draws. Words only: every value is the
 * row's own, and a part the row does not carry is left out.
 */
import { fieldLabel, fieldValue } from './audio-arrivals-text';
import { copyFacts, damageLine } from './audio-dup-text';
import { durationText, plainWords, wherePlain } from './audio-text';
import type { AudioDupCopy, AudioDupGroup, LibraryChangeItem } from './cleanup-api';
import { n } from './cleanup-text';

type Row = Record<string, unknown>;
const str = (v: unknown) =>
  typeof v === 'string' ? v : v === null || v === undefined ? '' : `${v}`;

/** A row's "Open in Audiobookshelf", when the server found its book there (`absItemUrl`). */
export const absLink = (row: unknown): { href: string | null; linkLabel: string } => ({
  href: str((row as Row | null | undefined)?.absItemUrl) || null,
  linkLabel: 'Open in Audiobookshelf'
});

export interface AskChoice {
  id: string;
  label: string;
}

/** The questions' sentences under each panel's title (the prototype's `q`). */
export const ASK_HINT: Record<string, string> = {
  a3: 'Two recordings look like the same book but could not be proven identical.',
  a8: 'The cleanup found more than one ebook this audiobook could be.',
  a_sort: 'New recordings the run could not decide by itself.',
  a_chg:
    'These are values of books already in the library that the cleanup will not change by itself.'
};
export const ASK_CARRIED = 'A choice is carried out by the next run and can be changed until then.';

// ------------------------------------------------------------ New audiobooks to look at

/** The chips of "New audiobooks to look at": the server's kinds, then the choices already made. */
export const ARRIVAL_CHIPS: { id: string; label: string }[] = [
  { id: 'review', label: 'All' },
  { id: 'review:better_copy', label: 'A better copy' },
  { id: 'review:archive', label: 'An archive' },
  { id: 'review:held', label: 'Held' },
  { id: 'review:abs_missing', label: 'Not shown by Audiobookshelf' },
  { id: 'reviewed', label: 'Your choices' }
];

const ARRIVAL_CHOICES: Record<string, AskChoice[]> = {
  better_copy: [
    { id: 'use_new', label: 'Use the new copy' },
    { id: 'keep_current', label: 'Keep the library’s copy' },
    { id: 'keep_both', label: 'Keep both' }
  ],
  held: [{ id: 'add_anyway', label: 'Add anyway (next run)' }],
  archive: [{ id: 'dismiss', label: 'Dismiss' }],
  abs_missing: [{ id: 'dismiss', label: 'Dismiss' }]
};

const PUT_BACK: AskChoice = { id: 'put_back', label: 'Put the old one back' };
const chosenLabel = (id: string) =>
  [PUT_BACK, ...Object.values(ARRIVAL_CHOICES).flat()].find((c) => c.id === id)?.label;

const ARRIVAL_LEAD: Record<string, [lead: string, why: string]> = {
  better_copy: ['A better copy', 'of a book in the library. Nothing changes until you choose.'],
  held: ['Held:', 'the start or the end of a file doesn’t play, so it is not added.'],
  archive: ['An archive', 'that could not be unpacked.'],
  abs_missing: [
    'Audiobookshelf doesn’t show it.',
    'The book is in the library, but Audiobookshelf has not picked it up.'
  ]
};

export interface ArrivalCard {
  id: number;
  kind: string;
  /** The recording's or the archive's name. */
  title: string;
  /** A file path (an archive), not a recording's name. */
  path: boolean;
  /** The book's folder in the library, when the item is a book of the library. */
  folder: string | null;
  side: string;
  lead: string;
  why: string;
  choices: AskChoice[];
  /** What the library's recordings are called on the card. */
  haveSide: string;
  /** The choice already made, in the button's words (null: none). */
  chosen: string | null;
  /** A better copy's recordings: the new one and the library's (empty when not known). */
  recordings: { new: AudioDupCopy[]; have: AudioDupCopy[] };
}

/** A recording's facts in one line: "m4b · 8 h 12 min · with chapters". */
export function recordingLine(c: AudioDupCopy): string {
  const ext = /\.([a-z0-9]{2,4})$/i.exec(c.paths[0] ?? '')?.[1].toLowerCase() ?? c.codec ?? '';
  return [ext, durationText(c.seconds), c.chapters ? 'with chapters' : 'no chapters']
    .filter(Boolean)
    .join(' · ');
}

/** One item of "New audiobooks to look at" as its card. */
export function arrivalCard(item: Row): ArrivalCard {
  const kind = str(item.kind);
  const detail = (item.detail && typeof item.detail === 'object' ? item.detail : {}) as Row;
  const [lead, why] = ARRIVAL_LEAD[kind] ?? ['', ''];
  const reason = str(detail.reason) || str(detail.detail);
  const swapped = kind === 'better_copy' && !!detail.swapped;
  const choices = swapped ? [PUT_BACK] : (ARRIVAL_CHOICES[kind] ?? []);
  // A new copy already in the library asks only whether to put the old one back.
  const decision = swapped && item.decision === 'use_new' ? '' : str(item.decision);
  const waits = str(detail.waits);
  const recordings = item.recordings as Partial<ArrivalCard['recordings']> | undefined;
  return {
    id: Number(item.id) || 0,
    kind,
    title: str(item.title),
    path: kind === 'archive',
    folder: kind === 'abs_missing' ? str(detail.folder) || str(item.title) : null,
    haveSide: swapped ? 'The one it replaced' : 'The book you have',
    side: swapped
      ? 'In the library now'
      : kind === 'better_copy' || kind === 'held'
        ? 'New recording'
        : kind === 'archive'
          ? ''
          : 'In the library',
    lead: swapped ? 'The new copy is in the library.' : lead,
    why: swapped
      ? 'The old one is still in your downloads.'
      : [why, plainWords(reason), waits && `${waits}.`].filter(Boolean).join(' '),
    choices,
    chosen: decision ? (chosenLabel(decision) ?? decision) : null,
    recordings: { new: recordings?.new ?? [], have: recordings?.have ?? [] }
  };
}

// ------------------------------------------------------------ Your edit or the cleanup's?

export interface ChangeAsk {
  /** `<book>:<field>`: one question of one book. */
  key: string;
  bookId: number;
  /** What the choice is sent as: the field, or `rename` / `move`. */
  field: string;
  lead: string;
  why: string;
  choices: AskChoice[];
  /** Whether another choice can replace one made (a rename or a move "now" has no other). */
  changeable: boolean;
  /** The stored choice's words, when one was made before. */
  chosen?: string | null;
}

const quote = (v: unknown) => {
  const text = fieldValue(v);
  return text === '—' ? '“(none)”' : `“${text}”`;
};

/** The questions one book of "Your edit or the cleanup's?" asks: exactly the choices the server takes. */
export function changeAsks(it: LibraryChangeItem): ChangeAsk[] {
  const out: ChangeAsk[] = [];
  for (const c of it.conflicts ?? [])
    out.push({
      key: `${it.bookId}:${c.field}`,
      bookId: it.bookId,
      field: c.field,
      lead: `${fieldLabel(c.field)}:`,
      why: `you edited it in Audiobookshelf to ${quote(c.mine)}, and the cleanup now decides ${quote(c.to)}.`,
      choices: [
        { id: 'mine', label: 'Keep yours' },
        { id: 'ours', label: 'Use the cleanup’s' }
      ],
      changeable: true
    });
  for (const c of it.absKept ?? [])
    out.push({
      key: `${it.bookId}:${c.field}`,
      bookId: it.bookId,
      field: c.field,
      lead: `${fieldLabel(c.field)}:`,
      why: `Audiobookshelf kept its older value ${quote(c.mine)} when it read the cleanup’s details; the cleanup’s is ${quote(c.to)}.`,
      choices: [
        { id: 'mine', label: 'Keep Audiobookshelf’s' },
        { id: 'ours', label: 'Use the cleanup’s' }
      ],
      changeable: true
    });
  if (it.renamesHeld)
    out.push({
      key: `${it.bookId}:rename`,
      bookId: it.bookId,
      field: 'rename',
      lead: 'Its files would be renamed',
      why: 'into story order, but someone has listening progress on this book. Renaming moves the listening place, so the rename waits.',
      choices: [{ id: 'now', label: 'Rename now (the place moves)' }],
      changeable: false
    });
  if ((it.reviews ?? []).some((r) => r.kind === 'ebook_series_listening'))
    out.push({
      key: `${it.bookId}:move`,
      bookId: it.bookId,
      field: 'move',
      lead: 'It would move into its series folder',
      why: '(it gains its ebook’s series), but someone has listening progress on it, so the move waits.',
      choices: [{ id: 'now', label: 'Move now (into its series folder)' }],
      changeable: false
    });
  for (const a of out) {
    const made = it.choices?.[a.field];
    a.chosen = made ? (a.choices.find((c) => c.id === made)?.label ?? made) : null;
  }
  return out;
}

/** What else the row says that none of its questions covers (the server's own sentences). */
export function changeNotes(it: LibraryChangeItem): string[] {
  return (
    (it.reviews ?? [])
      // A conflict or a value Audiobookshelf kept is already the card's question: not said twice.
      .filter(
        (r) =>
          !['ebook_series_listening', 'conflict', 'abs_kept'].includes(r.kind) &&
          !(r.kind === 'rename_progress' && it.renamesHeld)
      )
      .map((r) => plainWords(r.text))
      .filter(Boolean)
  );
}

/** A book of the library by its folder: the last part is its name, the rest where it is. */
export function folderBook(folder: string): { title: string; where: string } {
  const parts = folder.split('/').filter(Boolean);
  return { title: parts[parts.length - 1] ?? folder, where: parts.slice(0, -1).join(' / ') };
}

// ------------------------------------------------------------ Same recording twice?

/** A copy's name: its file, or its folder when it is several files. */
export function copyTitle(c: AudioDupCopy): string {
  if (c.name) return c.name;
  const first = c.paths[0] ?? '';
  return first.split('/').pop() ?? first;
}

/** A copy's small lines: where it is, then its facts, then what is wrong with it. */
export function copyLines(c: AudioDupCopy): string[] {
  const where = wherePlain(c.paths[0] ?? '');
  return [
    c.paths.length > 1 ? `${where} and ${n(c.paths.length - 1)} more` : where,
    copyFacts(c),
    plainWords(damageLine(c) ?? '')
  ].filter(Boolean);
}

const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
/** "the first", "the second", … "copy 7". */
export const ordinal = (i: number) => (ORDINAL[i] ? `the ${ORDINAL[i]}` : `copy ${i + 1}`);

/** The choices of one group: keep only one of its copies, or all of them. */
export function dupChoices(g: AudioDupGroup): AskChoice[] {
  return [
    ...g.copies.map((c, i) => ({ id: `keep:${c.key}`, label: `Keep only ${ordinal(i)}` })),
    { id: 'keep_all', label: g.copies.length === 2 ? 'Keep both' : 'Keep all' }
  ];
}

/** The choice the user made for a group, in its button's words (null: none). */
export function dupChosen(g: AudioDupGroup): string | null {
  const d = g.decision?.decision;
  if (!d) return null;
  return dupChoices(g).find((c) => c.id === d)?.label ?? d;
}

/** The small heading over each copy of a group. */
export function dupSide(g: AudioDupGroup, c: AudioDupCopy, i: number): string {
  if (g.outcome === 'review') {
    const name = `${ordinal(i).replace(/^the /, 'The ')}`;
    return c.id === g.bestCopyId ? `${name} · the best guess` : name;
  }
  return c.role === 'keep' ? 'Stays' : 'Not needed';
}

// ------------------------------------------------------------ Daily runs

const RUN_WHY: Record<string, string> = { schedule: 'on schedule', now: 'Run now' };
/** Why a run ran, as the table says it. */
export const runWhy = (trigger: unknown) => RUN_WHY[str(trigger)] ?? str(trigger);

interface RunReport {
  mode?: string;
  added?: number;
  planned?: number;
  outcomes?: Record<string, number>;
  newReview?: number;
  aiCostUsd?: number;
  changes?: {
    mode?: string;
    counts?: { changes?: number; kept?: number; reviews?: number };
  } | null;
}

/** A run's report as the list of runs carries it (a JSON text), or null. */
export function runReport(row: Row): RunReport | null {
  try {
    const r = typeof row.report_json === 'string' ? JSON.parse(row.report_json) : row.report;
    return r && typeof r === 'object' ? (r as RunReport) : null;
  } catch {
    return null;
  }
}

const many = (count: number, one: string, more = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : more}`;

/** What a run did, for the table: "3 added · 12 copies", "nothing new", "running", "stopped: …". */
export function runDid(row: Row): string {
  const state = str(row.state);
  if (state === 'running') return 'running';
  const r = runReport(row);
  // Stopped on the page or by switching it Off, not by a fault: Books' words.
  const cut = state === 'stopped' ? 'was stopped' : '';
  if (!r && cut) return cut;
  if (!r) return row.error ? `stopped: ${str(row.error)}` : state === 'done' ? 'no report' : state;
  const o = r.outcomes ?? {};
  const copies = (o.identical ?? 0) + (o.duplicate ?? 0);
  const parts = [
    r.mode === 'on'
      ? r.added
        ? `${n(r.added)} added`
        : ''
      : r.planned
        ? `${n(r.planned)} would be added (Preview)`
        : '',
    copies ? many(copies, 'copy', 'copies') : '',
    o.better ? many(o.better, 'better copy', 'better copies') : '',
    o.held ? `${n(o.held)} held` : '',
    r.changes?.counts?.changes
      ? `${many(r.changes.counts.changes, 'change')}${r.changes.mode === 'on' ? '' : ' listed'}`
      : ''
  ].filter(Boolean);
  const did = parts.join(' · ') || 'nothing new';
  if (cut) return `${did} · ${cut}`;
  return row.error ? `${did} · stopped: ${str(row.error)}` : did;
}

export interface RunReportView {
  /** The new recordings by what happened to them. */
  happened: { n: string; label: string }[];
  /** Books already in the library. */
  changed: { n: string; label: string }[];
  aiCost: string;
}

/** One run's report as its panel draws it: only the parts the run has something to say in. */
export function runReportView(r: RunReport): RunReportView {
  const o = r.outcomes ?? {};
  const stat = (count: number | undefined, label: string) =>
    count ? [{ n: n(count), label }] : [];
  const k = r.changes?.counts;
  return {
    happened: [
      ...(r.mode === 'on'
        ? stat(r.added, 'added to the library')
        : stat(r.planned, 'would be added (Preview)')),
      ...stat((o.identical ?? 0) + (o.duplicate ?? 0), 'copies of books you have, not added'),
      ...stat(o.better, 'better copies, left for you'),
      ...stat(o.held, 'held: the start or end won’t play'),
      ...stat(o.waiting, 'waiting: still changing'),
      ...stat(o.removed, 'removed from the library by hand, not added again'),
      ...stat(r.newReview, 'new for you to look at')
    ],
    changed: [
      ...stat(k?.changes, r.changes?.mode === 'on' ? 'changes made' : 'changes listed (Preview)'),
      ...stat(k?.kept, 'kept as built'),
      ...stat(k?.reviews, 'wait for your choice')
    ],
    aiCost: r.aiCostUsd ? `$${r.aiCostUsd.toFixed(r.aiCostUsd < 0.01 ? 4 : 2)}` : ''
  };
}
