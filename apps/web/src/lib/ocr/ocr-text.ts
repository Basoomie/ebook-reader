/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** Manga part E: the words of the "Text from the pages" card and the book page's control. */

export type OcrKind = 'manga' | 'scan' | 'art';
export type OcrBulkMode = 'off' | 'analyse' | 'on';

export interface OcrBulkBook {
  id: string;
  title: string;
  kind: OcrKind;
}

export interface OcrBulkStatus {
  libraryId: string;
  mode: OcrBulkMode;
  paused: boolean;
  window: { from: string; to: string; open: boolean };
  waiting: string | null;
  counts: { toRead: number; manga: number; other: number; done: number; failed: number };
  running: {
    jobId: number;
    bookId: string;
    title: string;
    progress: number | null;
    stage: string | null;
  } | null;
  /** A book of text pages read beside the manga (PC program 1.5.4; older servers: none). */
  beside?: {
    jobId: number;
    bookId: string;
    title: string;
    progress: number | null;
    stage: string | null;
  } | null;
  secondsLeft: number;
  next: OcrBulkBook[];
  failedBooks: (OcrBulkBook & { error: string | null })[];
}

export interface OcrSettings {
  resultMaxMb: number;
  maxPages: number;
  pictureBookMaxChars: number;
  windowFrom: string;
  windowTo: string;
  mangaSecondsEach: number;
  mangaBesideSecondsEach: number;
  otherSecondsEach: number;
  otherBesideSecondsEach: number;
  /** Read a book of text pages beside each manga (PC program 1.5.4). */
  scansBesideManga?: boolean;
}

export const OCR_KIND_LABELS: Record<OcrKind, string> = {
  manga: 'Manga',
  scan: 'Text pages',
  art: 'Art book'
};

export const OCR_KIND_HINTS: Record<OcrKind, string> = {
  manga: 'Speech bubbles, read three ways and the best reading kept (uses the PC’s graphics card)',
  scan: 'Pages of running text, picture books, slides',
  art: 'Art and photo books: leaves out lettering in the pictures'
};

export const OCR_MODE_LABELS: Record<OcrBulkMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

/** "about 3 days 4 hours", "about 5 hours", "about 20 minutes", "" for nothing left. */
export function timeLeftText(seconds: number): string {
  if (seconds <= 0) return '';
  const h = Math.round(seconds / 3600);
  if (h >= 48) {
    const d = Math.floor(h / 24);
    const r = h % 24;
    return `about ${d} days${r ? ` ${r} hour${r === 1 ? '' : 's'}` : ''}`;
  }
  if (h >= 1) return `about ${h} hour${h === 1 ? '' : 's'}`;
  const m = Math.max(1, Math.round(seconds / 60));
  return `about ${m} minute${m === 1 ? '' : 's'}`;
}

/** The share of the library's picture books read so far (0-1), or null with none. */
export function doneShare(s: Pick<OcrBulkStatus, 'counts'>): number | null {
  const total = s.counts.done + s.counts.toRead + s.counts.failed;
  return total === 0 ? null : s.counts.done / total;
}

/** GET /books/:id/ocr. */
export interface BookOcr {
  enabled: boolean;
  pcCanRun?: boolean | null;
  current: {
    kind: OcrKind;
    pages: number;
    charCount: number;
    createdAt: number;
  } | null;
  job: {
    id: number;
    state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
    progress: number | null;
    error: string | null;
    params?: { kind?: OcrKind } | null;
  } | null;
}

/** The book page's line about its text: "Read as manga on 2026-12-02: 180 pages, 12,040 characters". */
export function currentLine(c: NonNullable<BookOcr['current']>): string {
  const d = new Date(c.createdAt);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `Read as ${OCR_KIND_LABELS[c.kind].toLowerCase()} on ${day}: ${c.pages.toLocaleString('en')} pages, ${c.charCount.toLocaleString('en')} characters`;
}
