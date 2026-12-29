/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type {
  BookName,
  CleanupBatch,
  CleanupStage,
  CopyProposalEvidence,
  Proposal,
  StageMode
} from './cleanup-api';

/** Stage 1's evidence of a proposal (a removed copy beside the kept one), or null. */
export function copyEvidence(p: Proposal): CopyProposalEvidence | null {
  const ev = p.evidence;
  return ev && 'removed' in ev && 'kept' in ev ? ev : null;
}

/** Plain wording for the /cleanup page (WP20a). Everyday words, no design-doc terms. */

export function n(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : '0';
}

export function bytesText(value: unknown): string {
  const b = typeof value === 'number' ? value : 0;
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`;
  if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(b / 1024)} KB`;
}

export const MODE_LABELS: Record<StageMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const MODE_HINTS: Record<StageMode, string> = {
  off: 'Nothing runs.',
  analyse: 'Finds the copies and lists them here; nothing in Calibre is changed.',
  on: 'Finds the copies and removes them in batches on its own, behind the safety checks.'
};

const PAUSE_TEXT: Record<string, string> = {
  not_identical: 'A copy is no longer identical to the copy it was matched with',
  batch_failed: 'Some items of the last batch failed',
  library_changed: 'Calibre changed since this step last looked over the library',
  mass_missing: "The reader's library index refused to mark many books as gone",
  ingest_mismatch: "The reader's library index doesn't show the last batch",
  ai: 'The AI can’t be asked'
};

export function pauseTitle(reason: string): string {
  return PAUSE_TEXT[reason] ?? reason;
}

/** Pauses that only a new analysis clears (resuming alone would pause again). */
export function pauseNeedsAnalysis(reason: string | null): boolean {
  return reason === 'library_changed' || reason === 'not_identical';
}

/** A progress bar: what is being done, how far, and roughly how long is left. */
export interface ProgressBar {
  label: string;
  /** 0-1. */
  fraction: number;
  /** "about 25 min left", or null while there is too little to go on. */
  eta: string | null;
}

/**
 * "less than a minute left", "about 25 min left", "about 2 h 10 min left", and from 48 hours
 * "about 3 days 4 h left" (as stage 4's lines count: 1,961 h is not a time anyone reads).
 */
export function etaText(ms: number): string {
  if (ms < 60_000) return 'less than a minute left';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `about ${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h >= 48) {
    const d = Math.floor(h / 24);
    return h % 24 === 0 ? `about ${d} days left` : `about ${d} days ${h % 24} h left`;
  }
  return m === 0 ? `about ${h} h left` : `about ${h} h ${m} min left`;
}

/**
 * Time left from the speed since `startedAt` (when the step began, at `startDone`). Shown only
 * after 30 seconds and some progress, so the first guess isn't wild.
 */
export function eta(
  done: number,
  total: number,
  startedAt: number | null,
  startDone: number,
  now: number
): string | null {
  if (startedAt === null || total <= 0 || done >= total) return null;
  const elapsed = now - startedAt;
  const progressed = done - startDone;
  if (elapsed < 30_000 || progressed <= 0 || done / total < 0.005) return null;
  return etaText(((total - done) * elapsed) / progressed);
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** The analysis' progress bar (reading file sizes, then comparing same-size files). */
export function stage1Progress(stage: CleanupStage, now = Date.now()): ProgressBar | null {
  const p = stage.progress as Record<string, unknown>;
  if (!p || stage.mode === 'off') return null;
  const phaseStart = typeof p.phaseStartedAt === 'number' ? p.phaseStartedAt : null;
  if (p.phase === 'stat') {
    const done = num(p.statDone);
    const total = num(p.statTotal);
    if (total <= 0) return null;
    // Analyses started before the bar existed have no phaseStartedAt: they began with this step.
    const started = phaseStart ?? (typeof p.startedAt === 'number' ? p.startedAt : null);
    return {
      label: `Step 1 of 2 · Reading file sizes: ${n(done)} of ${n(total)} books`,
      fraction: Math.min(1, done / total),
      eta: eta(done, total, started, num(p.phaseStartDone), now)
    };
  }
  if (p.phase === 'hash') {
    const totalBytes = num(p.hashBytesTotal);
    if (totalBytes > 0) {
      const done = num(p.bytesHashed);
      return {
        label: `Step 2 of 2 · Comparing files of the same size: ${bytesText(done)} of ${bytesText(totalBytes)}`,
        fraction: Math.min(1, done / totalBytes),
        eta: eta(done, totalBytes, phaseStart, num(p.phaseStartDone), now)
      };
    }
    const total = num(p.hashTotal);
    if (total <= 0) return null;
    return {
      label: `Step 2 of 2 · Comparing files of the same size: ${n(p.hashDone)} of ${n(total)} files`,
      fraction: Math.min(1, num(p.hashDone) / total),
      eta: null
    };
  }
  return null;
}

/** Removing the copies once stage 1 is on: removed of all to remove, time left from the pace. */
export function applyProgress(
  counts: Record<string, number>,
  pace: { removed: number; firstAt: number | null } | undefined,
  now = Date.now()
): ProgressBar | null {
  const done = counts.applied ?? 0;
  const total = done + (counts.proposed ?? 0) + (counts.queued ?? 0);
  if (total <= 0 || done >= total || (done === 0 && (counts.queued ?? 0) === 0)) return null;
  return {
    label: `Removing copies: ${n(done)} of ${n(total)}`,
    fraction: done / total,
    eta: paceEta(total - done, pace, now)
  };
}

/**
 * Time left from the recent pace (the server's count of copies removed in the last 20
 * minutes). Shown once at least 5 copies and 2 minutes went into the pace, so the first guess
 * isn't wild; the pace of a slow start or of an earlier run doesn't count.
 */
export function paceEta(
  left: number,
  pace: { removed: number; firstAt: number | null } | undefined,
  now: number
): string | null {
  if (!pace || pace.firstAt === null || pace.removed < 5 || left <= 0) return null;
  const span = now - pace.firstAt;
  if (span < 2 * 60_000) return null;
  return etaText((left * span) / pace.removed);
}

/**
 * Stage 1's copies in one line, leaving out what is zero: "Removed: 3,699 · skipped: 1"
 * ("" when there is nothing yet).
 */
export function countsLine(counts: Record<string, number>): string {
  const parts: string[] = [];
  if (counts.applied) parts.push(`Removed: ${n(counts.applied)}`);
  const waiting = (counts.proposed ?? 0) + (counts.queued ?? 0);
  if (waiting) parts.push(`to remove: ${n(waiting)}`);
  if (counts.undone) parts.push(`brought back: ${n(counts.undone)}`);
  if (counts.skipped) parts.push(`skipped: ${n(counts.skipped)}`);
  const line = parts.join(' · ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The lines under stage 1's name: where the analysis is, and what it found. */
export function stage1Lines(stage: CleanupStage): string[] {
  const p = stage.progress as Record<string, unknown>;
  if (!p || typeof p.phase !== 'string') {
    return stage.mode === 'off' ? [] : ['Waiting to start.'];
  }
  const lines: string[] = [];
  if (p.phase === 'stat' || p.phase === 'hash') {
    // Shown as a progress bar (stage1Progress).
  } else if (p.phase === 'group') {
    lines.push('Grouping identical files…');
  } else if (p.phase === 'done') {
    if (p.error) {
      lines.push(`The look over every book stopped: ${String(p.error)}`);
    } else {
      lines.push(
        `Found ${n(p.duplicateSets)} sets of identical files: ${n(p.toRemove)} copies to remove ` +
          `(the copy kept: by your tags ${n(p.keptByTags)}, the older record ${n(p.keptByDate)}).`
      );
      const extras: string[] = [];
      const has = (count: unknown) => (Number(count) === 1 ? 'has' : 'have');
      if (Number(p.extraFormat) > 0) {
        extras.push(`${n(p.extraFormat)} also ${has(p.extraFormat)} another format`);
      }
      if (Number(p.tagsCopied) > 0) {
        extras.push(
          `${n(p.tagsCopied)} ${has(p.tagsCopied)} your own tags, which are added to the copy that stays`
        );
      }
      if (Number(p.removedWithData) > 0) {
        extras.push(
          `${n(p.removedWithData)} ${has(p.removedWithData)} reading data, which goes to the kept copy`
        );
      }
      if (Number(p.bothWithData) > 0) {
        extras.push(
          `${n(p.bothWithData)} where both copies have reading data (each keeps its own)`
        );
      }
      if (extras.length) lines.push(`Of these, ${extras.join('; ')}.`);
    }
    if (Number(p.statErrors) > 0 || Number(p.hashErrors) > 0) {
      lines.push(
        `${n(Number(p.statErrors) + Number(p.hashErrors))} files couldn't be read and were left out.`
      );
    }
  }
  return lines;
}

/** "N of N checked pairs were still identical" (stage 1's measured precision). */
export function precisionLine(stage: CleanupStage): string | null {
  const p = stage.precision as { checked?: number; identical?: number };
  if (!p || !p.checked) return null;
  const pct = ((100 * (p.identical ?? 0)) / p.checked).toFixed(1);
  return `Checked again just before removing: ${n(p.identical)} of ${n(p.checked)} pairs still identical (${pct} %).`;
}

/** Stages whose batches write fields (several per book) rather than remove copies. */
export function writesFields(batch: CleanupBatch): boolean {
  return batch.stage === 2 || batch.stage === 4 || batch.stage === 5;
}

/** The stage of the changes you make yourself on a book's page. */
export const EDIT_STAGE = 10;

/** Batches whose items are changes of a field: the field-writing stages and your own edits. */
export function listsFields(batch: CleanupBatch): boolean {
  return writesFields(batch) || batch.stage === EDIT_STAGE;
}

/** One name per step, the same on its card, in its lists and in the batches. */
export const STAGE_NAMES: Record<number, string> = {
  1: 'Identical files',
  2: 'Details from the book’s own file',
  3: 'Same text in other files',
  4: 'Details from the stores',
  5: 'Genres and tags'
};

/** What a batch did, by its step ("Undo: …" for the batch that took one back). */
export function batchKindText(batch: CleanupBatch): string {
  const what =
    batch.stage === EDIT_STAGE
      ? 'Your own changes'
      : batch.stage === 11
        ? batch.moveKind === 'language'
          ? 'Move by language'
          : batch.moveKind === 'manga'
            ? 'Move to the manga library'
            : 'Move to another library'
        : batch.stage === 12
          ? 'Books without an EPUB'
          : (STAGE_NAMES[batch.stage] ?? STAGE_NAMES[1]);
  return batch.kind === 'undo' ? `Undo: ${what}` : what;
}

/**
 * How a row of Review or of a batch is drawn: 'copy' (a removed copy beside the one that
 * stays), 'move' (a book moved to another library), 'format' (a book without an EPUB), 'field'
 * (one field's value before and after) or 'bare' (nothing but the book is known).
 */
export function rowKind(
  item: Proposal,
  stage: number | undefined
): 'copy' | 'move' | 'format' | 'field' | 'bare' {
  if (copyEvidence(item)) return 'copy';
  if (stage === 11) return 'move';
  if (stage === 12) return 'format';
  return item.field ? 'field' : 'bare';
}

/** A row's book title from what the step recorded, else the library's, else its Calibre number. */
export function rowTitle(item: Proposal): string {
  const t = (item.evidence as { title?: unknown } | null)?.title;
  if (typeof t === 'string' && t !== '') return t;
  return (
    item.book?.title ||
    (item.book === null ? unnamedBook(item.calibre_id) : `Calibre #${item.calibre_id}`)
  );
}

/** What a book is called when nobody knows its title any more: its number in Calibre. */
export function unnamedBook(calibreId: unknown): string {
  return `Book ${calibreId} in Calibre`;
}

/** The small line under a book's title: its authors and publisher; '' when neither is known. */
export function bookByLine(book: BookName | null | undefined): string {
  return [(book?.authors ?? []).join(' & '), book?.publisher ?? ''].filter(Boolean).join(' · ');
}

/**
 * Why a row shows a number for a title. `fresh`: the row is so new that the reader may simply not
 * have read the book yet, so it is not said to be gone.
 */
export function unnamedLine(fresh: boolean): string {
  return fresh
    ? 'The reader has not read this book yet, so its title is not known'
    : 'No longer in your library, so its title is not known';
}

/** The line under an opened batch's row: who made the book, or why its title is not known. */
export function batchByLine(item: Proposal, now = Date.now()): string {
  if (item.book || item.book === undefined) return bookByLine(item.book);
  if ((item.evidence as { title?: unknown } | null)?.title) return '';
  return unnamedLine(now - (item.updated_at ?? 0) < 24 * 3600_000);
}

/**
 * What a held move or a held book without an EPUB proposes, and what each answer in Review
 * does (the answers are the ones its own card gives).
 */
export function heldRowLines(item: Proposal, kind: 'move' | 'format'): string[] {
  const ev = (item.evidence ?? {}) as {
    targetLibraryId?: string;
    holdDetail?: string | null;
    kind?: string;
    sourceFormat?: string;
    twin?: { calibreId?: number; title?: string } | null;
    reason?: string | null;
  };
  const lines: string[] = [];
  if (kind === 'move') {
    const to = ev.targetLibraryId ? `the library “${ev.targetLibraryId}”` : 'another library';
    lines.push(`Proposed: move this book to ${to}.`);
    lines.push('Apply moves it there in a later batch; Keep as is leaves it in this library.');
    if (ev.holdDetail) lines.push(ev.holdDetail);
  } else {
    const format = ev.sourceFormat ? `${ev.sourceFormat.toUpperCase()} ` : '';
    if (ev.twin) {
      const twin = `“${ev.twin.title ?? ''}” (Calibre #${ev.twin.calibreId ?? '?'})`;
      lines.push(`Proposed: fold this ${format}copy into the EPUB book ${twin}.`);
      lines.push(
        'Apply gives its file and tags to that book and removes this copy in a later batch; Keep as is leaves both books as they are.'
      );
    } else {
      lines.push(`A ${format}book without an EPUB.`);
    }
    if (ev.reason) lines.push(ev.reason);
  }
  return lines;
}

/** Stage 2's batch items are fields (several per book); stage 1's are copies. */
export function batchCountsText(batch: CleanupBatch): string {
  const c = batch.counts ?? {};
  const parts: string[] = [];
  const stage2 = listsFields(batch);
  const done =
    batch.kind === 'undo'
      ? c.restored
      : stage2
        ? c.written
        : batch.stage === 12
          ? (c.written ?? 0) + (c.removed ?? 0)
          : c.removed;
  const doneWord =
    batch.kind === 'undo'
      ? stage2
        ? 'changes put back'
        : 'brought back'
      : stage2
        ? 'changes written'
        : batch.stage === 12
          ? 'written'
          : 'removed';
  if (done) parts.push(`${n(done)} ${doneWord}`);
  if (c.skipped) parts.push(`${n(c.skipped)} skipped`);
  if (c.failed) parts.push(`${n(c.failed)} failed`);
  const waiting = (c.pending ?? 0) + (c.verified ?? 0) + (c.exported ?? 0) + (c.tagged ?? 0);
  // A batch that has ended won't get to them any more.
  if (waiting) parts.push(`${n(waiting)} ${batch.finishedAt ? 'not finished' : 'to go'}`);
  return parts.length ? parts.join(' · ') : `${n(batch.itemCount)} items`;
}

export function canUndo(batch: CleanupBatch, all: CleanupBatch[]): boolean {
  if (batch.kind !== 'apply') return false;
  if (!['applied', 'partial', 'failed'].includes(batch.state)) return false;
  const done =
    batch.stage === 12
      ? (batch.counts?.written ?? 0) + (batch.counts?.removed ?? 0)
      : writesFields(batch) || batch.look
        ? batch.counts?.written
        : batch.counts?.removed;
  if (!(done > 0)) return false;
  // One batch at a time.
  return !all.some((b) => b.state === 'planned' || b.state === 'claimed');
}

const ITEM_STATE: Record<string, string> = {
  pending: 'Waiting',
  verified: 'Checked',
  exported: 'Saved to the safety folder',
  tagged: 'Saved to the safety folder, your tags copied',
  removed: 'Removed (in Calibre’s trash)',
  written: 'Written in Calibre',
  restored: 'Brought back',
  failed: 'Failed',
  skipped: 'Skipped',
  proposed: 'To remove',
  queued: 'In a batch',
  applied: 'Removed',
  kept: 'Kept',
  undone: 'Brought back'
};

export function itemStateText(state: string): string {
  return ITEM_STATE[state] ?? state;
}

export function handoffText(p: Proposal): string | null {
  const kind = p.handoff?.kind;
  if (kind === 'swapped') return 'Its reading data now shows on the kept copy.';
  if (kind === 'both-have-data') return 'Both copies had reading data; each kept its own.';
  return null;
}

export function ruleText(p: Proposal): string {
  return copyEvidence(p)?.rule === 'tags' ? 'kept: more of your tags' : 'kept: the older record';
}

export function restoreText(method: string | null | undefined): string | null {
  if (!method) return null;
  if (method.startsWith('trash')) return 'Brought back from Calibre’s trash (same Calibre id).';
  if (method.startsWith('readd')) {
    return 'Added again from the safety folder (a new Calibre id; the reader kept its book).';
  }
  return null;
}

/**
 * The removed copy's own tags (PeepoHappyBooks, TMW-collection-*, …) that the kept copy
 * lacks: they are added to the kept copy (decided with the user 2026-11-13).
 */
export function tagsMoving(p: Proposal): string[] {
  const ev = copyEvidence(p);
  if (!ev) return [];
  const kept = new Set(ev.kept.tags.map((t) => t.toLowerCase()));
  return (ev.removed.customTags ?? []).filter((t) => !kept.has(t.toLowerCase()));
}

/** Tags as one line: the user's own tags first. */
export function tagsText(tags: string[] | undefined): string {
  return tags && tags.length ? tags.join(', ') : 'no tags';
}
