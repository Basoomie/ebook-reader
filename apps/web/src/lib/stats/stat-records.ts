/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Statistics records (WP12, server: `apps/storage-server/src/sync/kinds.ts`).
 *
 * - `stat-session`     id <bookId>:<deviceId>:<uuid>. One stretch of reading of one
 *                      book on one device. Only that device writes it (owner); it is
 *                      updated while open and sealed with `closed: true`. The only
 *                      source of reading time and characters from WP12 on.
 * - `stat-session-fix` id = the session's id. A correction any device may make:
 *                      `{excluded: true}` or replacement `seconds` / `chars`;
 *                      `{deleted: true}` hides the session everywhere (Delete).
 * - `stat-day`        id <bookId>:<YYYY-MM-DD>. Frozen: the per-day rows from
 *                      before device tracking. Read only; devices never write them.
 */

export const STAT_SESSION_KIND = 'stat-session';
export const STAT_SESSION_FIX_KIND = 'stat-session-fix';
export { STAT_DAY_KIND } from '$lib/sync/record-statistics';

export type StatSessionSource = 'tracker' | 'completion';

export interface StatSessionData {
  /** The day key under the day boundary in effect when it was written. */
  day: string;
  startedAt: number;
  endedAt: number;
  seconds: number;
  chars: number;
  /** Dictionary popups opened while it was open. */
  lookups: number;
  /** The book's current read-through when it started (null = the first). */
  readThroughId: string | null;
  source: StatSessionSource;
  closed: boolean;
  /**
   * Picture reader (docs/design/picture-reader.md section 7): pages turned. Only a session
   * read in the picture reader has it; it is then counted in pages, never in the characters
   * or the characters an hour of text books. `chars` is then the text of those pages, where
   * the book has any.
   */
  pages?: number;
  /**
   * Picture reader (package 5): the part of `seconds` read on pages whose text is known (page
   * text, or a page of words): the time the characters an hour of picture books go by.
   */
  textSeconds?: number;
}

export interface StatSessionFixData {
  excluded?: true;
  /** Deleted on the Stats page: shown nowhere and counted nowhere. */
  deleted?: true;
  seconds?: number;
  chars?: number;
  /** A picture reader session's pages, corrected. */
  pages?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function statSessionId(bookId: string, deviceId: string, sessionId: string): string {
  return `${bookId}:${deviceId}:${sessionId}`;
}

export function parseStatSessionId(
  id: string
): { bookId: string; deviceId: string; sessionId: string } | null {
  const parts = id.split(':');
  if (parts.length !== 3 || !parts.every((p) => UUID_RE.test(p))) return null;
  return { bookId: parts[0], deviceId: parts[1], sessionId: parts[2] };
}
