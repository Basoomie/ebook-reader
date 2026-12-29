/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The words of the "Safety and history" panels of /cleanup (the prototype's `SAFE`): the safety
 * checks' rows, a batch of written changes (its name, state and what it did), what the safety
 * folder and Calibre's trash hold, and how a title was shortened.
 */
import { dayTime } from '$lib/cleanup/run-view';
import { confirmDestructive } from '$lib/confirm/confirm';
import type { CleanupBatch, CleanupCheck, CleanupStatus, TitleFit } from './cleanup-api';
import { checkName, checkNote } from './check-names';
import { EDIT_STAGE, STAGE_NAMES, bytesText, listsFields, n, writesFields } from './cleanup-text';
import { money } from './tag-look-text';
import type { QuarantineStatus } from './quarantine-text';
import { dueTotal, type TrashFolder, type TrashStatus } from './trash-text';

type Tone = '' | 'ok' | 'warn' | 'bad' | 'run';
const DAY = 86_400_000;

// --------------------------------------------------------------------------- safety checks

export interface CheckRow {
  key: string;
  ok: boolean;
  /** ✓ passes, ✗ fails and holds every write, ! an optional check that fails. */
  mark: '✓' | '✗' | '!';
  tone: 'ok' | 'bad' | 'warn';
  name: string;
  detail: string;
}

/** The line under the panel's title: how the checks stand. */
export function checksSubtitle(checks: CleanupCheck[]): string {
  const failing = checks.filter((c) => !c.ok);
  const needed = failing.filter((c) => c.required).length;
  if (needed)
    return `${n(needed)} of ${n(checks.length)} ${needed === 1 ? 'fails' : 'fail'} · nothing is written to Calibre until ${needed === 1 ? 'it passes' : 'they pass'}`;
  if (!failing.length)
    return `All ${n(checks.length)} pass · checked before every batch of changes`;
  return `${n(checks.length - failing.length)} of ${n(checks.length)} pass · checked before every batch of changes`;
}

/** What is known of the helper that writes to Calibre, for its check's small line. */
function helperLine(ok: boolean, sidecar: CleanupStatus['sidecar'] | null | undefined): string {
  if (!sidecar) return '';
  // "4:34 PM" today, else with its day ("yesterday 4:34 PM", "Dec 20, 4:34 PM"): never the year.
  const seen = sidecar.lastSeenAt ? dayTime(sidecar.lastSeenAt).replace(/^today /, '') : '';
  const program = sidecar.calibredb
    ? /^calibredb/i.test(sidecar.calibredb)
      ? sidecar.calibredb
      : `calibredb ${sidecar.calibredb}`
    : '';
  return [
    ok ? '' : 'not running',
    seen ? `last seen ${seen}` : '',
    ok ? program : '',
    sidecar.problem ? checkNote(sidecar.problem) : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

/** One row per check: its mark, its name, and its note ("optional" first on an optional one). */
export function checkRows(
  checks: CleanupCheck[],
  sidecar?: CleanupStatus['sidecar'] | null
): CheckRow[] {
  return checks.map((c) => {
    const note =
      c.name === 'sidecar_online'
        ? helperLine(c.ok, sidecar) || (c.detail ? checkNote(c.detail) : '')
        : c.name === 'content_server' && c.ok && !c.detail && sidecar?.serverVersion
          ? `Calibre ${sidecar.serverVersion}`
          : c.detail
            ? checkNote(c.detail)
            : '';
    return {
      key: c.name,
      ok: c.ok,
      mark: c.ok ? '✓' : c.required ? '✗' : '!',
      tone: c.ok ? 'ok' : c.required ? 'bad' : 'warn',
      name: checkName(c),
      detail: [c.required ? '' : 'optional', note].filter(Boolean).join(' · ')
    };
  });
}

// --------------------------------------------------------------------------- changes made

/** The names of the libraries books are moved to, for a move's batch. */
export interface MoveNames {
  manga?: string | null;
  english?: string | null;
}

/** What a batch is, in the words of what it does ("Undo: …" for the batch that took one back). */
export function batchName(batch: CleanupBatch, names: MoveNames = {}): string {
  const what = batch.look
    ? `Look for tags: ${batch.look.tags.join(', ')}`
    : batch.stage === EDIT_STAGE
      ? 'Your own changes'
      : batch.stage === 11
        ? batch.moveKind === 'language'
          ? `Move to ${names.english || 'the English library'}`
          : batch.moveKind === 'manga'
            ? `Move to ${names.manga || 'the manga library'}`
            : 'Move to another library'
        : batch.stage === 12
          ? 'Books without an EPUB'
          : batch.stage === 1
            ? 'Remove identical copies'
            : batch.stage === 3
              ? 'Remove copies with the same text'
              : (STAGE_NAMES[batch.stage] ?? 'Remove identical copies');
  return batch.kind === 'undo' ? `Undo: ${what}` : what;
}

const BATCH_STATE: Record<string, { text: string; tone: Tone }> = {
  planned: { text: 'Waiting to be written', tone: 'run' },
  claimed: { text: 'Being written', tone: 'run' },
  applied: { text: 'Done', tone: 'ok' },
  partial: { text: 'Partly done', tone: 'warn' },
  failed: { text: 'Failed', tone: 'bad' },
  undone: { text: 'Undone', tone: '' }
};

/** A batch's state and its pill's colour. */
export function batchState(batch: CleanupBatch): { text: string; tone: Tone } {
  return BATCH_STATE[batch.state] ?? { text: batch.state, tone: '' };
}

/** A batch that is waiting or being written: nothing to undo yet. */
export const batchWorking = (batch: CleanupBatch) =>
  batch.state === 'planned' || batch.state === 'claimed';

/** What a batch holds: changes of fields, removed copies, or books (moved, given an EPUB). */
export function batchItemKind(batch: CleanupBatch): 'changes' | 'copies' | 'books' {
  if (listsFields(batch)) return 'changes';
  return batch.stage === 11 || batch.stage === 12 ? 'books' : 'copies';
}

/** How many things a batch changed (the count Undo names and puts back). */
export function batchDone(batch: CleanupBatch): number {
  const c = batch.counts ?? {};
  if (batch.kind === 'undo') return c.restored ?? 0;
  if (batch.stage === 12) return (c.written ?? 0) + (c.removed ?? 0);
  return (listsFields(batch) || writesFields(batch) ? c.written : c.removed) ?? 0;
}

/** What a batch did: "7 copies removed", "14 changes written", "755 moved · 4 failed". */
export function batchDid(batch: CleanupBatch): string {
  const c = batch.counts ?? {};
  const kind = batchItemKind(batch);
  const done = batchDone(batch);
  const one = done === 1;
  const word =
    batch.look && batch.kind === 'apply'
      ? `${one ? 'book' : 'books'} got a tag`
      : batch.kind === 'undo'
        ? kind === 'changes'
          ? `${one ? 'change' : 'changes'} put back`
          : 'brought back'
        : kind === 'changes'
          ? `${one ? 'change' : 'changes'} written`
          : batch.stage === 11
            ? 'moved'
            : batch.stage === 12
              ? 'written'
              : `${one ? 'copy' : 'copies'} removed`;
  const parts: string[] = [];
  if (done) parts.push(`${n(done)} ${word}`);
  if (c.skipped) parts.push(`${n(c.skipped)} skipped`);
  if (c.failed) parts.push(`${n(c.failed)} failed`);
  const waiting = (c.pending ?? 0) + (c.verified ?? 0) + (c.exported ?? 0) + (c.tagged ?? 0);
  // A batch that has ended won't get to them any more.
  if (waiting) parts.push(`${n(waiting)} ${batch.finishedAt ? 'not finished' : 'to go'}`);
  // A large look is several lines; its cost is the whole look's.
  if (batch.look && batch.kind === 'apply')
    parts.push(
      batch.look.cost === 0
        ? 'free'
        : `cost ${money(batch.look.cost)}${batch.look.batches > 1 ? ` for all ${n(batch.look.batches)} batches` : ''}`
    );
  return parts.length
    ? parts.join(' · ')
    : `${n(batch.itemCount)} ${batch.itemCount === 1 ? 'entry' : 'entries'}`;
}

/** The line under the "Changes made" panel's title. */
export function batchesSubtitle(total: number | null): string {
  if (total === null) return '';
  if (total === 0) return 'No batch yet';
  return `${n(total)} ${total === 1 ? 'batch' : 'batches'} in all · each one can be opened, and undone while its safety copy is kept`;
}

/** The line under an opened batch's title: how many it holds and where its safety copy is. */
export function batchItemsSubtitle(batch: CleanupBatch): string {
  return [
    `${n(batch.itemCount)} ${batch.itemCount === 1 ? 'entry' : 'entries'}`,
    batch.kind === 'apply' ? `its safety copy is in calibre-quarantine/${batch.id}/` : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A batch entry's own state, where it is not simply done. */
const ENTRY_STATE: Record<string, string> = {
  pending: 'waiting',
  verified: 'checked, waiting to be written',
  exported: 'safety copy saved, waiting',
  tagged: 'safety copy saved, waiting',
  restored: 'brought back',
  skipped: 'skipped',
  failed: 'failed'
};
export function batchEntryState(state: string): string {
  return ENTRY_STATE[state] ?? '';
}

// ------------------------------------------------------------- removed books, kept for a while

const days = (d: number) => (d === 1 ? '1 day' : `${n(d)} days`);

/** The safety folder's three figures (the prototype's stats). */
export function quarantineStats(
  s: QuarantineStatus,
  now = Date.now()
): { n: string; label: string }[] {
  const out = [{ n: n(s.folders), label: `batch folders kept (${bytesText(s.bytes)})` }];
  if (s.due.folders > 0)
    out.push({
      n: n(s.due.folders),
      label: `due for deleting now (${bytesText(s.due.bytes)})`
    });
  else if (s.nextDueAt !== null)
    out.push({
      n: `in ${days(Math.max(1, Math.ceil((s.nextDueAt - now) / DAY)))}`,
      label: 'the next one is deleted'
    });
  if (s.deleted.folders)
    out.push({
      n: n(s.deleted.folders),
      label: `folders deleted so far (${bytesText(s.deleted.freedBytes)} freed)`
    });
  return out;
}

/** The line under the panel's title in the library that has the safety folder. */
export function quarantineSubtitle(s: QuarantineStatus | null): string {
  if (!s) return '';
  if (s.listedAt === null) return 'The safety folder has not been listed yet';
  const holds = `${bytesText(s.bytes)} kept in ${n(s.folders)} ${s.folders === 1 ? 'folder' : 'folders'}`;
  return s.due.folders > 0
    ? `${holds} · ${n(s.due.folders)} ${s.due.folders === 1 ? 'folder is' : 'folders are'} due for deleting (${bytesText(s.due.bytes)})`
    : `${holds} · nothing is due for deleting yet`;
}

/** Calibre's own folders of its trash (removed books, removed formats), without the ones set aside. */
export const trashOwn = (s: TrashStatus | null): TrashFolder[] =>
  (s?.folders ?? []).filter((f) => !f.folder.startsWith('old-'));
/** The trash folders Calibre set aside (`old-…`): never read by Calibre again. */
export const trashAside = (s: TrashStatus | null): TrashFolder[] =>
  (s?.folders ?? []).filter((f) => f.folder.startsWith('old-'));

/** Calibre's trash in figures: what it holds, how old the oldest is, when one is deleted. */
export function trashStats(s: TrashStatus, now = Date.now()): { n: string; label: string }[] {
  const own = trashOwn(s);
  const out = own
    .filter((f) => f.entries > 0 || f.folder === 'b')
    .map((f) => ({
      n: n(f.entries),
      label: `${f.folder === 'b' ? 'removed books' : f.folder === 'f' ? 'removed formats' : f.folder} (${bytesText(f.bytes)})`
    }));
  const oldest = own.reduce<number | null>(
    (a, f) => (f.oldest !== null && (a === null || f.oldest < a) ? f.oldest : a),
    null
  );
  const due = dueTotal(s);
  if (oldest !== null) {
    const age = Math.max(0, Math.floor((now - oldest) / DAY));
    out.push({ n: days(age), label: 'since the oldest was removed' });
    if (!due.entries && age < s.keepDays)
      out.push({ n: days(s.keepDays - age), label: 'until a removed book is deleted' });
  }
  if (due.entries)
    out.push({
      n: n(due.entries),
      label: `older than ${days(s.keepDays)} (${bytesText(due.bytes)})`
    });
  const gone = own.reduce((a, f) => a + f.deleted, 0);
  if (gone)
    out.push({
      n: n(gone),
      label: `deleted so far (${bytesText(own.reduce((a, f) => a + f.freed, 0))} freed)`
    });
  return out;
}

/** A set-aside folder's small line: "1,204 books · 88.1 GB". */
export function asideLine(f: TrashFolder): string {
  return [
    `${n(f.entries)} ${f.entries === 1 ? 'book' : 'books'}`,
    bytesText(f.bytes),
    f.deleted ? `${n(f.deleted)} deleted so far (${bytesText(f.freed)} freed)` : '',
    f.failed ? `${n(f.failed)} could not be deleted` : '',
    f.removedAt ? 'folder removed' : f.confirmedAt ? 'to delete' : ''
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The disk's state as the panel's last line says it. */
export function diskHint(line: string | null): string {
  if (!line) return '';
  const at = line.indexOf(': ');
  const state = at >= 0 ? line.slice(at + 2) : line;
  const said = /^Disk state:/.test(line) ? line : `Disk: ${state}`;
  return `${said}. Deleting waits whenever the disk is slow or a parity check runs.`;
}

// --------------------------------------------------------------------------- switches

const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

/**
 * The question before a switch goes to Off or Preview (the prototype asks before every switch).
 * Switching to On keeps each switch's own question, with what it will delete or write.
 */
export function askSwitchTo(name: string, mode: string, what: string): Promise<boolean> {
  const word = MODE_WORD[mode] ?? mode;
  return confirmDestructive({
    title: `Switch to ${word}?`,
    message: [`${name}: ${what}`],
    confirmLabel: `Switch to ${word}`,
    irreversible: false,
    danger: false
  });
}

// --------------------------------------------------------------------------- shortened titles

/** How a title was made to fit: "Shortened: subtitle dropped", "Cut with …". */
export function titleFitHow(t: Pick<TitleFit, 'step' | 'rules'>): string {
  if (t.step === 'cut') return 'Cut with …';
  const rules = t.rules ?? [];
  const subtitle = rules.some((r) => r === 'colon-subtitle' || r === 'wave-subtitle');
  const label = rules.some((r) => r === 'label' || r === 'bonus-note');
  if (subtitle && label) return 'Shortened: subtitle and label dropped';
  if (subtitle) return 'Shortened: subtitle dropped';
  if (label) return 'Shortened: label dropped';
  return 'Shortened';
}

const FIT_BY: Record<number, string> = {
  0: 'when the book was added',
  2: 'by details from the book’s own file',
  4: 'by details from the stores',
  5: 'by genres and tags'
};
const FIT_STATE: Record<string, string> = {
  proposed: 'not written yet',
  queued: 'being written',
  undone: 'undone',
  skipped: 'not written',
  kept: 'kept as it was',
  new: 'not added yet',
  pending: 'not added yet',
  waiting: 'not added yet'
};

/** Which step shortened it, and where that change stands when it is not simply written. */
export function titleFitBy(t: Pick<TitleFit, 'stage' | 'state'>): string {
  return [FIT_BY[t.stage] ?? '', FIT_STATE[t.state] ?? ''].filter(Boolean).join(' · ');
}

// --------------------------------------------------------------------------- the page's rows

/**
 * The row "Removed books, kept for a while" of a library's page (the prototype's `safety` rows):
 * its sentence and the figure at its right. The library with the cleanup's safety folder names
 * the folder and its days; another library names its own Calibre trash.
 */
export function keptRow(
  primary: boolean,
  folder: QuarantineStatus | null,
  bin: TrashStatus | null
): { what: string; figure: string } {
  if (primary) {
    const forDays = folder ? `for ${days(folder.keepDays)}` : 'for a while';
    return {
      what: `A removed copy is kept in a safety folder ${forDays}, then deleted for good.`,
      figure: folder && folder.listedAt !== null ? `${bytesText(folder.bytes)} kept` : ''
    };
  }
  if (!bin || bin.listedAt === null)
    return { what: 'Calibre’s own trash for this library.', figure: '' };
  const own = trashOwn(bin);
  // The books folder alone holds whole books (the other holds single removed formats).
  const books = own.filter((f) => f.folder === 'b').reduce((a, f) => a + f.entries, 0);
  const bytes = own.reduce((a, f) => a + f.bytes, 0);
  if (!bytes && !books)
    return {
      what: 'Calibre’s own trash for this library: nothing in it now.',
      figure: 'Nothing kept'
    };
  return {
    what: `Calibre’s own trash for this library: ${n(books)} removed ${books === 1 ? 'book' : 'books'} (${bytesText(bytes)})${bin.mode === 'analyse' ? ', listed only' : ''}.`,
    figure: `${bytesText(bytes)} kept`
  };
}

const NO_ROW: Record<string, string> = {
  kept: 'No “Removed books”: nothing has been removed from this library.',
  titles: 'No “Shortened titles”: no title here had to be shortened.',
  once: 'No “Finished one-time jobs”: the repair of converted books had nothing to repair here.'
};

/**
 * The paragraph under "Safety and history" of a library that has fewer rows than the first one
 * (the prototype's `safetywhy`): its bold lead and one sentence per row it lacks; null when it
 * lacks none.
 */
export function fewerRowsWhy(
  firstLibrary: string,
  missing: string[]
): { lead: string; text: string } | null {
  const why = missing.map((k) => NO_ROW[k]).filter(Boolean);
  return why.length
    ? { lead: `Fewer rows than ${firstLibrary}, and why.`, text: why.join(' ') }
    : null;
}
