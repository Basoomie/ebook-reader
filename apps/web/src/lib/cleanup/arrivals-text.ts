/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The words of the Calibre library's new arrivals card on /cleanup (WP20g): the run's steps,
 * its bar with the time left, the summary, the last run's report and the lists' outcomes.
 */
import { etaText, n, type ProgressBar } from './cleanup-text';

export type ArrivalsMode = 'off' | 'analyse' | 'on';

export interface ArrivalsBar {
  phase: string;
  index: number;
  phases: number;
  done: number;
  total: number;
  bytesDone: number | null;
  bytesTotal: number | null;
  secondsLeft: number | null;
  /** The compare step's part (six in turn, each counted on its own); null in other steps. */
  part?: { index: number; count: number; stage: string } | null;
}

export interface AudienceReport {
  books: {
    bookId: string;
    title: string;
    libraryId: string;
    calibreId: number | null;
    waiting: boolean;
    /** M = male readers, F = female; null = not known, or still being looked up. */
    value: 'M' | 'F' | null;
    /** The answer is in the library (in Preview it is only shown here). */
    saved: boolean;
    why: string;
  }[];
  filled: number;
  preview: number;
  notKnown: number;
  waiting: number;
  costUsd: number;
}

export interface ArrivalsReport {
  mode: 'analyse' | 'on';
  outcomes: Record<string, number>;
  formats: Record<string, number>;
  added: number;
  hand: number;
  written: Record<string, number>;
  /** Proposed but not written: a field paused by its gate. */
  held?: Record<string, number>;
  /** English books part I: an English run's changes still proposed per stage. */
  proposed?: Record<string, { auto: number; review: number }>;
  reviews: number;
  newReview: number;
  bestGuesses: number;
  existingSeriesChanges: number;
  aiCost: number;
  check: { fields: number; same: number; differ: { calibreId: number; field: string }[] } | null;
  /** Copies the run was to remove and kept, because a file changed meanwhile (first 100 named). */
  keptChanged?: {
    total: number;
    /** `readerBookId`: the reader's book, when the server names it (older reports: absent). */
    books: { calibreId: number; title: string; why: string; readerBookId?: string | null }[];
  };
  estimate: { books: number; aiUsd: number; seconds: number } | null;
  /** Whom the run's new light novels are for, as looked up since (absent when none was). */
  audience?: AudienceReport;
  /** Move books by language: the run's books read, to move (moved in an On run), for review. */
  language?: {
    checked: number;
    toMove: number;
    moved: number;
    review: number;
    note: string | null;
  };
}

export interface ArrivalsPair {
  key: string;
  id: string;
  source: string;
  libraryId: string;
  firstRunId: number | null;
  firstDoneAt: number | null;
  wouldAdd: number;
  added: number;
  /** Books and archives not looked at yet (waiting to settle); older servers leave it out. */
  waiting?: number;
  settleMinutes?: number;
  /** Manga part D1: the folder's files not imported now, whichever run found them. */
  notImported?: number;
  /** Manga part C: the folder's picture books are converted on import. */
  convert?: boolean;
  pictures?: PictureCounts | null;
}

/** Manga part C: a folder's picture books by where they are. */
export interface PictureCounts {
  waiting: number;
  queued: number;
  converting: number;
  converted: number;
  listed: number;
  held: number;
  failed: number;
  archives: number;
  wouldAdd: number;
  notIdentified: number;
  copies: number;
  added: number;
}

export interface ArrivalsStatus {
  mode: ArrivalsMode;
  pause: { reason: string; detail: string | null; at: number | null } | null;
  nextRunAt: number | null;
  /** The library this answer is about. */
  libraryId?: string;
  /** Another library's run is working now: this library's run waits for it. */
  otherRun?: { id: number; libraryId: string | null } | null;
  timeZone: string;
  importProblem: string | null;
  design: 'E' | 'F' | 'J';
  pairs: ArrivalsPair[];
  reviews: number;
  run: {
    id: number;
    trigger: string;
    mode: 'analyse' | 'on';
    phase: string;
    startedAt: number;
    waiting: string | null;
    bar: ArrivalsBar;
    scope: { import: number; hand: number };
    cost: number;
    jGate: { passed: boolean; below: string[]; design: string; books?: number } | null;
    times: Record<string, number>;
  } | null;
  last: {
    id: number;
    trigger: string;
    mode: string;
    state: string;
    startedAt: number;
    finishedAt: number | null;
    error: string | null;
    report: ArrivalsReport | null;
  } | null;
}

export const ARRIVALS_MODE_LABELS: Record<ArrivalsMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

/** The steps of a run as the card names them. */
export const PHASE_LABELS: Record<string, string> = {
  scan: 'Looking through the source folders',
  archives: 'Unpacking archives',
  convert: 'Converting picture books to EPUB',
  identify: 'Reading the new files',
  compare: 'Comparing them with the library',
  plan: 'Planning what to add',
  add: 'Adding books to Calibre',
  index: "Waiting for the reader's index",
  stage1: 'Identical files',
  stage3: 'Same text in other files',
  removals: 'Removing copies',
  language: 'Reading the new books’ language',
  stage2: 'Details from the book’s own file: reading the files',
  write2: 'Details from the book’s own file: writing the changes',
  stage4: 'Details from the stores: looking the books up',
  ai: 'Details from the stores: the AI models check the answers',
  write4: 'Details from the stores: writing the changes',
  stage5: 'Genres and tags: the AI models read each book',
  write5: 'Genres and tags: writing the tags',
  check: 'Checking what was written against Calibre',
  move: 'Moving manga to the manga library',
  langmove: 'Moving books in English to the English library',
  ids: 'Checking the new books’ ids against their own records',
  report: 'Writing the report',
  done: 'Done'
};

/** The compare step's parts as the card names them. */
export const COMPARE_PART_LABELS: Record<string, string> = {
  library: 'reading library books not read before',
  identical: 'looking for identical files',
  text: 'reading the new books and measuring them against the library',
  pairs: 'finding books with the same text',
  measure: 'measuring the pairs with the same text',
  decide: 'deciding each book'
};

/** The parts of the other steps that run in parts (stage 1, the AI check). */
export const STEP_PART_LABELS: Record<string, string> = {
  stat: 'reading the new books’ file sizes',
  match: 'hashing the library’s books of the same sizes',
  cheap: 'the first pair of models answering',
  strong: 'the stronger pair answering',
  read: 'reading the new books’ files',
  lookups: 'the online lookups'
};

/** Outcomes of a file in plain words (the lists' names and the summary). */
export const OUTCOME_LABELS: Record<string, string> = {
  new: 'Would add',
  better: 'Better copies (the older copy goes)',
  better_review: 'Better copies to look at (the library’s copy has reading data)',
  added: 'Added',
  identical: 'Identical to a library book',
  duplicate: 'Same text as a library book',
  not_imported: 'Not imported',
  unreadable: 'Not imported (the reader can’t open it)',
  too_long: 'Too long for a folder name in Calibre',
  waiting: 'Waiting (changed lately)',
  downloading: 'Still downloading',
  skipped: 'Passed over (not a book)',
  removed_by_you: 'Removed by you (never added again)',
  undone: 'Taken out by Undo',
  failed: 'Failed',
  pending: 'Not looked at yet'
};

/** The run's bar: its step, how far, the time left (from the step's own pace). */
export function arrivalsBar(s: ArrivalsStatus | null): ProgressBar | null {
  const run = s?.run;
  if (!run) return null;
  const b = run.bar;
  const step = `Step ${b.index + 1} of ${b.phases}: ${PHASE_LABELS[b.phase] ?? b.phase}`;
  // The compare step runs six parts, each counted from its own start: say which one this is.
  const part = b.part ?? null;
  const label = part
    ? `${step}, part ${part.index + 1} of ${part.count}: ${COMPARE_PART_LABELS[part.stage] ?? STEP_PART_LABELS[part.stage] ?? part.stage}`
    : step;
  const total = b.bytesTotal ?? b.total;
  const done = b.bytesTotal !== null ? (b.bytesDone ?? 0) : b.done;
  // With nothing counted yet the bar shows how far the run is through its steps.
  const fraction =
    total > 0 ? Math.min(1, done / total) : Math.min(1, b.index / Math.max(1, b.phases));
  return {
    label: total > 0 && b.bytesTotal === null ? `${label} (${n(b.done)} of ${n(b.total)})` : label,
    fraction,
    // After measuring, only deciding is left (minutes): the time left is the whole step's. Before
    // it, the later parts' size is not known yet, so it is this part's.
    eta:
      b.secondsLeft === null
        ? null
        : part &&
            (part.stage in COMPARE_PART_LABELS
              ? part.stage !== 'measure' && part.stage !== 'decide'
              : part.index < part.count - 1)
          ? `${etaText(b.secondsLeft * 1000)} in this part`
          : etaText(b.secondsLeft * 1000)
  };
}

function sum(o: Record<string, number> | undefined, keys: string[]): number {
  return keys.reduce((a, k) => a + (o?.[k] ?? 0), 0);
}

/** The card's one-line summary of the last finished run. */
export function arrivalsSummary(s: ArrivalsStatus | null): string {
  if (!s) return '';
  const r = s.last?.report;
  if (!s.last) return 'No run yet.';
  if (s.last.state === 'failed') return `The last run stopped: ${s.last.error ?? 'an error'}`;
  if (s.last.state === 'stopped') return 'The last run was stopped.';
  if (!r) return 'The last run is done.';
  const o = r.outcomes;
  const parts = [
    r.mode === 'on'
      ? `${n(r.added)} added`
      : `${n(r.estimate?.books ?? sum(o, ['new', 'better']))} would be added (Preview)`,
    r.hand ? `${n(r.hand)} added in Calibre checked` : null,
    sum(o, ['identical', 'duplicate'])
      ? `${n(sum(o, ['identical', 'duplicate']))} copies of library books`
      : null,
    sum(o, ['waiting', 'downloading']) ? `${n(sum(o, ['waiting', 'downloading']))} waiting` : null,
    r.newReview ? `${n(r.newReview)} to look at` : null
  ].filter((x): x is string => x !== null);
  // Manga part D1: the folders' files not imported now, whichever run found them (the last
  // run's own count showed 4 where the list had 31: the other 27 were found by the run before).
  const notImported = (s.pairs ?? []).reduce((a, p) => a + (p.notImported ?? 0), 0);
  return `Last run: ${parts.join(', ')}.${notImported ? ` Not imported: ${n(notImported)} files (the list below).` : ''}`;
}

function seconds(s: number): string {
  if (s < 3600) return `about ${Math.max(1, Math.round(s / 60))} min`;
  const h = Math.round(s / 3600);
  return h < 48 ? `about ${h} h` : `about ${Math.round(h / 24)} days`;
}

/** The last run's report, line by line (Details). */
export function arrivalsReportLines(s: ArrivalsStatus | null): string[] {
  const r = s?.last?.report;
  if (!r) return [];
  const lines: string[] = [];
  const fmt = Object.entries(r.formats)
    .sort((a, b) => b[1] - a[1])
    .map(([f, k]) => `${f} ${n(k)}`)
    .join(', ');
  if (fmt) lines.push(`Files looked at by format: ${fmt}.`);
  const o = r.outcomes;
  const outs = Object.entries(o)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${OUTCOME_LABELS[k] ?? k}: ${n(v)}`);
  if (outs.length) lines.push(outs.join(' · '));
  if (r.estimate)
    lines.push(
      `On would add ${n(r.estimate.books)} ${r.estimate.books === 1 ? 'book' : 'books'}: AI about $${r.estimate.aiUsd.toFixed(2)}, ${seconds(r.estimate.seconds)} (the online lookups decide the time).`
    );
  const w = Object.entries(r.written).filter(([, v]) => v > 0);
  if (w.length)
    lines.push(
      `Written: ${w.map(([k, v]) => `stage ${k.replace('s', '')} ${n(v)} changes`).join(', ')}.`
    );
  const h = Object.entries(r.held ?? {}).filter(([, v]) => v > 0);
  if (h.length)
    lines.push(
      `Held (a field is paused by its check): ${h.map(([k, v]) => `stage ${k.replace('s', '')} ${n(v)} changes`).join(', ')}; a later run writes them once the field is resumed.`
    );
  const pr = Object.entries(r.proposed ?? {}).filter(([, v]) => v.auto + v.review > 0);
  if (pr.length)
    lines.push(
      `${r.mode === 'on' ? 'Still proposed' : 'Proposed (Preview: nothing is written)'}: ${pr
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(
          ([k, v]) =>
            `stage ${k.replace('s', '')} ${n(v.auto + v.review)} changes (${n(v.auto)} automatic, ${n(v.review)} to review)`
        )
        .join(', ')}.`
    );
  if (r.check && r.check.fields > 0)
    lines.push(
      r.check.differ.length
        ? `Checked against Calibre: ${n(r.check.same)} of ${n(r.check.fields)} as written; ${n(r.check.differ.length)} differ (listed in the run).`
        : `Checked against Calibre: all ${n(r.check.fields)} written fields as written.`
    );
  const kept = r.keptChanged;
  if (kept?.total) {
    lines.push(
      `Kept, not removed: ${n(kept.total)} ${kept.total === 1 ? 'copy that' : 'copies that'} changed after the run looked at ${kept.total === 1 ? 'it' : 'them'}.`
    );
    for (const b of kept.books) lines.push(`${b.title} (Calibre #${b.calibreId}): ${b.why}.`);
    if (kept.total > kept.books.length)
      lines.push(`And ${n(kept.total - kept.books.length)} more.`);
  }
  if (r.bestGuesses)
    lines.push(
      `${n(r.bestGuesses)} series numbers are best guesses (the list “Best guesses you can check”).`
    );
  if (r.existingSeriesChanges)
    lines.push(
      `${r.existingSeriesChanges === 1 ? '1 book already in Calibre would get another number in its series' : `${n(r.existingSeriesChanges)} books already in Calibre would get another number in their series`}: listed under “Best guesses you can check”, written only by the On of “Details from the stores”.`
    );
  if (r.aiCost) lines.push(`AI this run: $${r.aiCost.toFixed(2)}.`);
  return lines;
}

/** A source folder's first-run state in words. */
export function pairLine(p: ArrivalsPair, mode: ArrivalsMode = 'analyse'): string {
  if (p.firstDoneAt === null) {
    if (p.waiting)
      return `First run not done yet: ${n(p.waiting)} files wait until they have been unchanged for ${n(p.settleMinutes ?? 30)} minutes; a run looks at them then by itself (a Preview).`;
    return 'First run not done yet: it checks every file (a Preview).';
  }
  // No "Add these" (user, 2026-11-23): On is the go-ahead; runs after the first one add.
  if (mode !== 'on')
    return `First run done: ${n(p.wouldAdd)} books would be added once New arrivals is On${p.added ? ` (${n(p.added)} added so far)` : ''}.`;
  return `${n(p.added)} added so far; ${n(p.wouldAdd)} to be added at the next run.`;
}

/** Manga part C: a folder's picture books in one line (null when it converts none). */
export function picturesLine(p: ArrivalsPair): string | null {
  const c = p.pictures;
  if (!p.convert || !c) return null;
  const parts: string[] = [];
  const open = c.waiting + c.queued + c.converting;
  if (open) parts.push(`${n(open)} to convert`);
  if (c.converted) parts.push(`${n(c.converted)} converted`);
  if (c.copies) parts.push(`${n(c.copies)} copies of library books`);
  if (c.wouldAdd) parts.push(`${n(c.wouldAdd)} would be added`);
  if (c.notIdentified) parts.push(`${n(c.notIdentified)} not identified (to look at)`);
  if (c.held) parts.push(`${n(c.held)} held (to look at)`);
  if (c.listed) parts.push(`${n(c.listed)} not books`);
  if (c.failed) parts.push(`${n(c.failed)} failed`);
  if (c.added) parts.push(`${n(c.added)} added`);
  return parts.length ? `Picture books: ${parts.join(', ')}.` : 'Picture books: none found yet.';
}

/** Manga part C: a picture book's kind in words (the list's rows). */
export const PICTURE_KIND_LABELS: Record<string, string> = {
  folder: 'folder of pictures',
  mokuro: 'mokuro volume',
  webpage: 'saved web page',
  epub_folder: 'unpacked EPUB',
  archive: 'archive',
  archive_part: 'volume of an archive',
  kindle: 'Kindle file'
};

/**
 * Manga part C: a volume's extras (its 単ページ / (+color) / 特典… subfolder), in words: before
 * they are compared with its pages, and after (the book gets the new ones; the original kept
 * beside the EPUB has them all).
 */
export function extrasLine(
  extras: { total: number; added: number | null; coloured?: number | null } | null
): string {
  if (!extras || !extras.total) return '';
  const k = (x: number) => x.toLocaleString('en-US');
  const pages = (x: number) => `${k(x)} extra page${x === 1 ? '' : 's'}`;
  if (extras.added === null) return ` · ${pages(extras.total)}, to compare with its pages`;
  const coloured = extras.coloured ?? 0;
  const same = extras.total - extras.added - coloured;
  const parts = [
    extras.added ? `${k(extras.added)} added` : '',
    coloured
      ? `${k(coloured)} in colour in place of ${coloured === 1 ? 'its' : 'their'} black-and-white page${coloured === 1 ? '' : 's'}`
      : '',
    same ? `${k(same)} already among its pages` : ''
  ].filter(Boolean);
  if (!extras.added && !coloured)
    return ` · ${pages(extras.total)}, all already among its pages (kept in the original)`;
  return ` · ${pages(extras.total)}: ${parts.join(', ')}${same || coloured ? ' (kept in the original)' : ''}`;
}

/** Manga part C: where a picture book is, in words. */
export const PICTURE_STATE_LABELS: Record<string, string> = {
  waiting: 'waits to settle',
  queued: 'to convert',
  converting: 'being converted',
  converted: 'converted',
  listed: 'not a book',
  held: 'held for you',
  failed: 'failed'
};

/** The next scheduled run in the schedule's own time zone. */
export function nextRunText(s: ArrivalsStatus | null, now = Date.now()): string | null {
  if (!s || s.nextRunAt === null) return null;
  const t = new Date(s.nextRunAt);
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: s.timeZone || undefined,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
  const mins = Math.round((s.nextRunAt - now) / 60_000);
  return `Next run ${fmt.format(t)} (${s.timeZone})${mins >= 0 && mins < 120 ? `, in ${mins} min` : ''}.`;
}

// ---------------------------------------------------------------------------------------------
// The redesigned page (2026-12-27): the words of the daily run's own panels. Every figure is the
// server's; a value it does not send is left out, never guessed.
// ---------------------------------------------------------------------------------------------

type Item = Record<string, unknown>;
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const numberOf = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);

/** The switch panel "The daily run’s switch": what each choice does. */
export const RUN_SWITCH_WHAT: Record<ArrivalsMode, string> = {
  off: 'New books are not looked at.',
  analyse:
    'Once a day the download folder is checked and every new book is compared with the library. Nothing is added.',
  on: 'Once a day the new books that are not copies are added to Calibre and taken through every stage.'
};

/** One list of a step's panel. `more`: under "More lists, for checking the cleanup’s work". */
export interface StepListDef {
  /** The server's list. */
  id: string;
  title: string;
  more?: boolean;
}

export interface StepListShape {
  /** The library's picture books are converted: its copies are told by their pictures. */
  pictures: boolean;
  /** Minutes a file must be unchanged before it is taken (the server's setting); null: unknown. */
  settleMinutes: number | null;
}

/** "Its lists" of each of the daily run's own steps, in the page's order. */
export function stepLists(step: string, shape: StepListShape): StepListDef[] {
  switch (step) {
    case 'scan':
      return [
        { id: 'not_imported', title: 'Files that are not books, or could not be read' },
        {
          id: 'waiting',
          title: shape.settleMinutes
            ? `Still downloading, or changed in the last ${n(shape.settleMinutes)} minutes`
            : 'Still downloading, or changed a short while ago'
        }
      ];
    case 'archives':
      return [{ id: 'archives', title: 'Archives found' }];
    case 'convert':
      return shape.pictures
        ? [{ id: 'pictures', title: 'Picture books, converted when they are added' }]
        : [];
    case 'compare':
      return [
        { id: 'identical', title: 'Identical to a book you have' },
        {
          id: 'duplicate',
          title: shape.pictures
            ? 'Same pictures as a book you have'
            : 'Same text as a book you have'
        },
        { id: 'better', title: 'Better copies' },
        { id: 'chosen', title: 'Your choices, not carried out yet' }
      ];
    case 'add':
      return [
        { id: 'added', title: 'Added' },
        { id: 'hand', title: 'Books added in Calibre, not by the daily run' },
        { id: 'too_long', title: 'Too long for a folder name' },
        { id: 'removed', title: 'Removed by you or by Undo, never added again' },
        { id: 'new', title: 'Would be added at the next run' },
        { id: 'batches', title: 'Batches of added books' }
      ];
    default:
      return [];
  }
}

/** The steps of the daily run that are its own (no switch): what the page opens for them. */
export const RUN_ONLY_STEPS = [
  'scan',
  'archives',
  'convert',
  'identify',
  'compare',
  'add',
  'language',
  'check'
];

/** Whether a run-only step has anything to open (a list, a question, numbers); else its row is flat. */
export function stepOpens(step: string, shape: StepListShape): boolean {
  return stepLists(step, shape).length > 0;
}

/** A converting library's picture books, all folders together, as the step's tiles. */
export function pictureStats(pairs: ArrivalsPair[]): { n: string; label: string }[] {
  const sumOf = (pick: (c: PictureCounts) => number) =>
    pairs.reduce((a, p) => a + (p.convert && p.pictures ? pick(p.pictures) : 0), 0);
  if (!pairs.some((p) => p.convert && p.pictures)) return [];
  return [
    { n: n(sumOf((c) => c.converted)), label: 'picture books converted' },
    { n: n(sumOf((c) => c.notIdentified)), label: 'not identified' },
    { n: n(sumOf((c) => c.listed)), label: 'not books' },
    { n: n(sumOf((c) => c.failed)), label: 'failed' }
  ];
}

/** "Every number of this step" of the steps that have folders: one line per folder, then the rest. */
export function stepTechLines(step: string, s: ArrivalsStatus): string[] {
  if (step === 'scan') {
    const lines = s.pairs.map(
      (p) =>
        `${p.source}: ${pairLine(p, s.mode).replace('once New arrivals is On', 'once adding new books is On')}`
    );
    const notImported = s.pairs.reduce((a, p) => a + (p.notImported ?? 0), 0);
    if (notImported) lines.push(`Not imported: ${n(notImported)} files.`);
    if (!s.pairs.length)
      lines.push('No download folder is set. Books added in Calibre are still checked.');
    return lines;
  }
  if (step === 'convert')
    return s.pairs
      .map((p) => (picturesLine(p) ? `${p.source}: ${picturesLine(p)}` : ''))
      .filter(Boolean);
  return [];
}

/** A path's last part and what comes before it. */
export function splitPath(rel: string): { name: string; folder: string } {
  const parts = rel.split(/[\\/]/).filter(Boolean);
  return { name: parts[parts.length - 1] ?? rel, folder: parts.slice(0, -1).join('/') };
}

/** The download folder a file is in (its pair's source). */
function sourceOf(item: Item): string {
  const k = text(item.pair_key);
  return k ? k.slice(k.indexOf('|') + 1) : '';
}

function sizeOf(value: unknown): string {
  const b = numberOf(value);
  if (!b) return '';
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(b / 1024))} KB`;
}

/** A book as a row shows it (the step pieces' BookRef, kept free of the components). */
export interface RowBook {
  title: string;
  lines: string[];
  library: string | null;
  calibreId: number | null;
  href: string | null;
}

/** Where "Open in the library" goes, when the server names the reader's book. */
export function readerBookHref(item: Item): string | null {
  const id = text(item.reader_book_id ?? item.readerBookId);
  return id ? `/library/book?id=${encodeURIComponent(id)}` : null;
}

/** A file format as shown: its name in capitals, a note after it as written ("EPUB (converted from pictures)"). */
export function formatWord(format: string): string {
  return format.replace(/^[^\s(]+/, (m) => m.toUpperCase());
}

/** A new file that is in no library: no cover, its name, and where it is. */
export function fileBook(item: Item, extra = ''): RowBook {
  const { name, folder } = splitPath(text(item.rel_path));
  const what = [formatWord(text(item.format)), sizeOf(item.size), extra].filter(Boolean);
  return {
    title: text(item.title) || name,
    lines: [
      text(item.title) ? text(item.rel_path) : folder,
      [...what, sourceOf(item) ? `in ${sourceOf(item)}` : ''].filter(Boolean).join(' · ')
    ].filter(Boolean),
    library: null,
    calibreId: null,
    href: null
  };
}

/** The library book a file equals or became: its cover, under the file's own title. */
export function libraryBook(item: Item, libraryId: string | null, extra = ''): RowBook | null {
  const id = numberOf(item.added_as) || numberOf(item.calibre_id);
  if (!id) return null;
  return {
    title: text(item.library_title) || text(item.title) || splitPath(text(item.rel_path)).name,
    lines: [extra].filter(Boolean),
    library: text(item.calibre_library_id) || libraryId,
    calibreId: id,
    href: readerBookHref(item)
  };
}

/** The other library's name when a file's match is a book of another library; '' in its own. */
export function otherLibrary(item: Item, libraryId: string | null): string {
  const lib = text(item.calibre_library_id);
  return lib && lib !== libraryId ? text(item.calibre_library_name) || lib : '';
}

/** Why a file is a copy: the server's own reason, else what its list says. */
export function copyReason(item: Item, pictures: boolean): string {
  const detail = text(item.detail);
  if (detail) return /[.!?]$/.test(detail) ? detail : `${detail}.`;
  if (text(item.outcome) === 'identical') return 'Identical files, byte for byte.';
  return pictures ? 'The same pictures as a book you have.' : 'The same text as a book you have.';
}

/** Why a new file was left for the user. */
export const REVIEW_KINDS: Record<string, string> = {
  better_copy: 'A better copy of a book you have',
  cross_copy: 'A copy of a book in another library',
  convert: 'Pictures held before they are converted',
  identify: 'Not identified',
  add_failed: 'Could not be added',
  too_long: 'Too long for a folder name',
  archive: 'An archive'
};

/** A choice made on the books to look at, in words. */
export const CHOICE_LABELS: Record<string, string> = {
  add: 'Add it',
  leave: 'Leave it',
  convert: 'Convert it',
  keep_library: 'Keep the library’s',
  add_new: 'Use the new copy',
  keep_both: 'Keep both',
  seen: 'Seen',
  retry: 'Add it again'
};

function detailOf(item: Item): Record<string, unknown> {
  if (item.detail_json && typeof item.detail_json === 'object')
    return item.detail_json as Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(text(item.detail_json) || '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const sentence = (s: string) => (s && !/[.!?]$/.test(s) ? `${s}.` : s);

/** One question of "New books to look at": the books, the reason and the choices. */
export interface ReviewCard {
  id: number;
  kind: string;
  /** The new file (no cover) and, where there is one, the library book beside it. */
  sides: (RowBook & { side?: string })[];
  /** The reason's bold first words, and the rest. */
  lead: string;
  why: string;
  choices: { id: string; label: string }[];
  /** The choice already made (its words); null: to decide. */
  chosen: string | null;
}

/** @param libraryId the library the page is of (a library book's cover is asked for there) */
export function reviewCard(item: Item, libraryId: string | null): ReviewCard {
  const kind = text(item.kind);
  const d = detailOf(item);
  const pair = (d.pair && typeof d.pair === 'object' ? d.pair : {}) as Record<string, unknown>;
  const file = fileBook(item);
  const bookTitle = text(d.title);
  const other = text(d.libraryName) || text(item.calibre_library_name);
  const book = (side: string, library: string | null): RowBook & { side: string } => ({
    side,
    title: bookTitle || file.title,
    lines: [],
    library,
    calibreId: numberOf(item.calibre_id) || null,
    href: readerBookHref(item)
  });
  const decision = text(item.decision);
  const base = {
    id: numberOf(item.id),
    kind,
    chosen: decision
      ? kind === 'cross_copy' && decision === 'keep_library'
        ? 'Keep only the other library’s'
        : kind === 'identify' && decision === 'add' && bookTitle
          ? `Add it as “${bookTitle}”`
          : (CHOICE_LABELS[decision] ?? decision)
      : null
  };
  const seen = { id: 'seen', label: 'Seen' };
  switch (kind) {
    case 'better_copy': {
      const reason = text(item.reasonLabel) || text(pair.reason);
      // The filter's words name both sides where neither copy is simply better.
      const each = /Yours:|in each/.test(text(item.reasonLabel));
      return {
        ...base,
        sides: item.calibre_id
          ? [{ ...file, side: 'New file' }, book('The book you have', libraryId)]
          : [file],
        lead: each ? 'Each is better at something.' : 'A better copy',
        // The server's words for what each copy is better at, where it knows the sides.
        why: each
          ? sentence(reason)
          : `of a book you have${reason ? `: ${sentence(reason)}` : '.'}`,
        choices: [
          { id: 'add_new', label: 'Use the new copy' },
          { id: 'keep_library', label: 'Keep the library’s' },
          { id: 'keep_both', label: 'Keep both' }
        ]
      };
    }
    case 'identify':
      return {
        ...base,
        sides: [file],
        lead: 'Not identified:',
        why: sentence(text(d.why)) || 'the file names no title the stores know.',
        choices: [
          { id: 'add', label: bookTitle ? `Add it as “${bookTitle}”` : 'Add it as named' },
          { id: 'leave', label: 'Leave it' }
        ]
      };
    case 'cross_copy':
      return {
        ...base,
        sides: item.calibre_id
          ? [
              { ...file, side: 'New file' },
              book(
                other ? `In ${other}` : 'In another library',
                text(item.calibre_library_id) || text(d.library) || null
              )
            ]
          : [file],
        lead: 'A copy of a book in another library:',
        why: [other ? `${other} has it.` : '', sentence(text(d.reason) || text(pair.reason))]
          .filter(Boolean)
          .join(' '),
        choices: [
          { id: 'keep_library', label: 'Keep only the other library’s' },
          { id: 'keep_both', label: 'Keep both' },
          seen
        ]
      };
    case 'add_failed':
      return {
        ...base,
        sides: [file],
        lead: 'Could not be added:',
        why: sentence(text(d.detail)) || 'Calibre did not take it.',
        choices: [{ id: 'retry', label: 'Add it again' }, seen]
      };
    case 'convert':
      return {
        ...base,
        sides: [file],
        lead: 'Pictures held before they are converted:',
        why:
          sentence(text(d.why) || text(d.reason) || text(d.detail)) ||
          'it was not turned into an EPUB.',
        choices: [
          { id: 'convert', label: 'Convert it' },
          { id: 'leave', label: 'Leave it' }
        ]
      };
    default:
      return {
        ...base,
        sides: [file],
        lead: `${REVIEW_KINDS[kind] ?? kind.replace(/_/g, ' ')}.`,
        why: sentence(text(d.why) || text(d.reason) || text(d.detail)),
        choices: [seen]
      };
  }
}

/** The four tiles' panels (the prototype's TILE): title, the lists it shows, its sentence. */
export const TILE_PANELS: Record<
  string,
  { title: string; lists: string[]; what: string; empty: string }
> = {
  added: {
    title: 'Added to Calibre',
    lists: ['added'],
    what: 'Each went through every stage below.',
    empty: 'This run added nothing.'
  },
  copies: {
    title: 'Copies of books you have',
    lists: ['identical', 'duplicate'],
    what: 'A new file that is a book you already have. The new file is left in your download folder; nothing was added or removed.',
    empty: 'This run added nothing.'
  },
  look: {
    title: 'Left for you to decide',
    lists: ['reviews'],
    what: 'The run could not decide these by itself.',
    empty: 'Nothing was left over.'
  },
  failed: {
    title: 'Failed',
    lists: ['failed'],
    what: 'Files the run tried to add and could not.',
    empty: 'Nothing was left over.'
  }
};

/** "18 in the last run" / "1 in this run so far". */
export function tileSub(count: number, running: boolean): string {
  return `${n(count)} in ${running ? 'this run so far' : 'the last run'}`;
}

/**
 * Reads one page across several lists as if they were one (the copies tile shows the identical
 * files, then the files with the same text): `ask` reads a page of one list.
 */
export async function pageAcross(
  lists: string[],
  offset: number,
  limit: number,
  ask: (list: string, offset: number, limit: number) => Promise<{ total: number; items: Item[] }>
): Promise<{ total: number; items: Item[] }> {
  let total = 0;
  const items: Item[] = [];
  let skip = offset;
  for (const list of lists) {
    const want = limit - items.length;
    const r = await ask(list, want > 0 ? skip : 0, Math.max(1, want));
    total += r.total;
    if (want > 0) items.push(...r.items.slice(0, want).map((it) => ({ ...it, list })));
    skip = Math.max(0, skip - r.total);
  }
  return { total, items };
}

/** A batch of added books as its row says it. */
export function addBatchRow(item: Item): {
  title: string;
  state: string;
  tone: '' | 'ok' | 'warn' | 'bad' | 'run';
  canUndo: boolean;
} {
  const done = numberOf(item.done);
  const failed = numberOf(item.failed);
  const add = text(item.kind) === 'add';
  const st = text(item.state);
  const working = st !== 'done' && st !== 'failed' && st !== 'stopped';
  const state = item.undone
    ? 'Undone'
    : st === 'failed'
      ? 'Failed'
      : working
        ? done
          ? 'Being written'
          : 'Waiting to be written'
        : failed
          ? 'Partly done'
          : 'Done';
  return {
    title: add
      ? `${n(done)} ${done === 1 ? 'book' : 'books'} added${working ? ` of ${n(numberOf(item.item_count))}` : ''}`
      : `${n(done)} ${done === 1 ? 'book' : 'books'} taken out again by Undo`,
    state: failed && state !== 'Partly done' ? `${state} · ${n(failed)} failed` : state,
    tone:
      state === 'Done'
        ? 'ok'
        : state === 'Partly done'
          ? 'warn'
          : state === 'Failed'
            ? 'bad'
            : state === 'Undone'
              ? ''
              : 'run',
    canUndo: add && st === 'done' && !item.undone && done > 0
  };
}

/** Why a run started. */
export const RUN_TRIGGERS: Record<string, string> = {
  schedule: 'on schedule',
  now: 'Run now',
  hand: 'a book you added in Calibre',
  'files settled': 'after new files settled'
};

/** What a run did, for the Daily runs table: "31 added · 36 copies", "nothing new", "running". */
export function runDidText(item: Item): string {
  const state = text(item.state);
  if (state === 'running') return 'running';
  if (state === 'failed') return `stopped: ${text(item.error) || 'an error'}`;
  if (state === 'stopped') return 'was stopped';
  const r = item.report && typeof item.report === 'object' ? (item.report as ArrivalsReport) : null;
  if (!r) return state === 'done' ? 'finished' : state;
  const o = r.outcomes ?? {};
  const copies = sum(o, ['identical', 'duplicate']);
  const added = r.mode === 'on' ? (r.added ?? 0) : (r.estimate?.books ?? sum(o, ['new', 'better']));
  const failed = sum(o, ['failed']);
  const parts = [
    added ? `${n(added)} ${r.mode === 'on' ? 'added' : 'would be added'}` : 'nothing new',
    copies ? `${n(copies)} ${copies === 1 ? 'copy' : 'copies'}` : '',
    r.newReview ? `${n(r.newReview)} left for you` : '',
    failed ? `${n(failed)} failed` : ''
  ];
  return parts.filter(Boolean).join(' · ');
}

/** The steps a run writes for, by the names the page gives them. */
const WRITTEN_STEPS: Record<string, string> = {
  s1: 'Identical files',
  s3: 'Same text in other files',
  s2: 'Details from the book’s own file',
  s4: 'Details from the stores',
  s5: 'Genres and tags'
};
const stepWord = (k: string) => WRITTEN_STEPS[k] ?? k;

/** One run's report, in the blocks its panel shows; a block is there only when it has something to say. */
export interface RunReportView {
  /** No new book file: the run added and wrote nothing. */
  quiet: boolean;
  /** Files of the download folder that are not books (they are passed over), in a quiet run. */
  passedOver: number;
  files: { n: string; label: string }[];
  happened: { n: string; label: string }[];
  written: { step: string; count: string }[];
  /** The read-back from Calibre: whether it agrees, and the sentence. */
  check: { ok: boolean; text: string } | null;
  held: { step: string; count: string }[];
  listed: { step: string; count: string }[];
  kept: {
    total: number;
    books: { calibreId: number; title: string; why: string; readerBookId?: string | null }[];
  } | null;
  guesses: string[];
  /** Preview: what On would add. */
  estimate: string;
  aiCost: string;
}

/** Whom the run's new light novels are for: the numbers, and each book with its answer and why. */
export function audienceView(a: AudienceReport | undefined) {
  if (!a?.books.length) return null;
  const items = [
    { k: a.filled, label: 'filled' },
    { k: a.preview, label: 'would be filled (Preview)' },
    { k: a.notKnown, label: 'stay not known' },
    { k: a.waiting, label: 'still being looked up' }
  ];
  const answer = { M: '男性向け Male', F: '女性向け Female' };
  return {
    items: items.filter((x) => x.k).map((x) => ({ n: n(x.k), label: x.label })),
    cost: a.costUsd ? `$${a.costUsd.toFixed(a.costUsd < 0.01 ? 4 : 2)}` : '',
    books: a.books.map((b) => ({
      id: b.bookId,
      title: b.title,
      library: b.libraryId,
      calibreId: b.calibreId,
      line: b.waiting
        ? `Still being looked up: ${b.why}`
        : `${b.value ? answer[b.value] : 'Not known'}: ${b.why}`
    }))
  };
}

export function runReportView(r: ArrivalsReport): RunReportView {
  const o = r.outcomes ?? {};
  const formats = Object.entries(r.formats ?? {}).sort((a, b) => b[1] - a[1]);
  const looked = formats.reduce((a, [, k]) => a + k, 0);
  const outs = Object.entries(o).filter(([, v]) => v > 0);
  const changes = (v: number) => `${n(v)} ${v === 1 ? 'change' : 'changes'}`;
  const rows = (rec: Record<string, number> | undefined) =>
    Object.entries(rec ?? {})
      .filter(([, v]) => v > 0)
      .map(([k, v]) => ({ step: stepWord(k), count: changes(v) }));
  const guesses: string[] = [];
  if (r.bestGuesses)
    guesses.push(
      `${n(r.bestGuesses)} series numbers are best guesses (the list “Best guesses you can check”).`
    );
  if (r.existingSeriesChanges)
    guesses.push(
      `${r.existingSeriesChanges === 1 ? '1 book already in Calibre would get another number in its series' : `${n(r.existingSeriesChanges)} books already in Calibre would get another number in their series`}: listed under “Best guesses you can check”, written only by the On of “Details from the stores”.`
    );
  return {
    quiet: !outs.some(([k]) => k !== 'skipped') && !r.added && !r.hand,
    passedOver: o.skipped ?? 0,
    files: looked
      ? [
          { n: n(looked), label: looked === 1 ? 'file looked at' : 'files looked at' },
          ...formats.map(([f, k]) => ({ n: n(k), label: formatWord(f) }))
        ]
      : [],
    happened: [
      ...outs.map(([k, v]) => ({ n: n(v), label: (OUTCOME_LABELS[k] ?? k).toLowerCase() })),
      ...(r.hand ? [{ n: n(r.hand), label: 'added in Calibre, checked' }] : [])
    ],
    written: rows(r.written),
    check:
      r.check && r.check.fields > 0
        ? r.check.differ.length
          ? {
              ok: false,
              text: `Read back from Calibre: ${n(r.check.same)} of ${n(r.check.fields)} written values are as written; ${n(r.check.differ.length)} differ.`
            }
          : {
              ok: true,
              text: `Read back from Calibre: all ${n(r.check.fields)} written values are as written.`
            }
        : null,
    held: rows(r.held),
    listed: Object.entries(r.proposed ?? {})
      .filter(([, v]) => v.auto + v.review > 0)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => ({
        step: stepWord(k),
        count: `${changes(v.auto + v.review)} (${n(v.auto)} automatic, ${n(v.review)} to review)`
      })),
    kept: r.keptChanged?.total ? r.keptChanged : null,
    guesses,
    estimate: r.estimate
      ? `On would add ${n(r.estimate.books)} ${r.estimate.books === 1 ? 'book' : 'books'}: AI about $${r.estimate.aiUsd.toFixed(2)}, ${seconds(r.estimate.seconds)} (the online lookups decide the time).`
      : '',
    aiCost: r.aiCost ? `$${r.aiCost.toFixed(2)}` : ''
  };
}

/** A picture book's row: its name and the line saying what it is and where it stands. */
export function pictureRow(item: Item): { title: string; lines: string[] } {
  const { name } = splitPath(text(item.rel_path));
  const extras = item.extras
    ? (item.extras as { total: number; added: number | null; coloured: number | null })
    : null;
  const kind = PICTURE_KIND_LABELS[text(item.kind)] ?? text(item.kind);
  const state = `${PICTURE_STATE_LABELS[text(item.state)] ?? text(item.state)}${item.split ? ` into ${n(numberOf(item.split))} volumes` : ''}`;
  // "converted and added" is one fact of the row, as the agreed page words it.
  const addedToo = text(item.state) === 'converted' && text(item.outcome) === 'added';
  const what = [
    `${kind ? `${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}` : ''}${item.mokuro ? ' (with its .mokuro)' : ''}`,
    item.pages ? `${n(numberOf(item.pages))} pages` : '',
    addedToo ? `${state} and added` : state,
    item.outcome && !addedToo
      ? (OUTCOME_LABELS[text(item.outcome)] ?? text(item.outcome)).toLowerCase()
      : ''
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title: text(item.title) || text(item.titleHint) || name,
    lines: [
      `${item.parent_id ? '↳ ' : ''}${text(item.rel_path)}${item.entry_prefix ? ` › ${text(item.entry_prefix)}` : ''}`,
      `${what}${extrasLine(extras)}`,
      text(item.detail || item.file_detail)
    ].filter(Boolean)
  };
}
