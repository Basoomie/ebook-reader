/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The line under "Open picture books in the picture reader" (Settings › Reader › Picture
 * books), in words: what "Automatic" goes by (the user's option C, 2026-12-24). Books the
 * cleanup labelled as manga need nothing from the server. For the others the server looks at
 * each new book once as it arrives, and at the books listed for it; when that is switched off
 * the line says so.
 */

export interface PagesPassStatus {
  /** Books with a file the server can look at. */
  total: number;
  /** Of those, books it has looked at (their file as the library last saw it). */
  read: number;
  /** Books whose file could not be read. */
  failed: number;
  running: boolean;
  /** Whether the server looks at new books by itself; missing from a server before stop 3. */
  background?: boolean;
}

export interface RuleStatusLine {
  text: string;
  /** Something keeps the switch from doing all of its work. */
  problem: boolean;
}

const count = (n: number) => n.toLocaleString('en-US');
const books = (n: number) => `${count(n)} ${n === 1 ? 'book' : 'books'}`;

const LABELLED = 'Books the cleanup labelled as manga open in the picture reader.';

export function ruleStatusLine(status: PagesPassStatus | null): RuleStatusLine {
  if (!status) {
    return {
      text: `${LABELLED} How many other books the server has looked at could not be read now.`,
      problem: false
    };
  }
  const failed = status.failed
    ? ` (${count(status.failed)} could not be read and stay in the text reader)`
    : '';
  const looked = `${LABELLED} The server has looked at the pages of ${books(status.read)}${failed}`;
  if (status.background === false) {
    return {
      text: `${looked}, and it is not looking at new books (PAGES_BACKGROUND=false in the server’s container settings). A new picture book the cleanup has not labelled stays in the text reader until you set it yourself.`,
      problem: true
    };
  }
  return { text: `${looked}; it looks at each new book as it arrives.`, problem: false };
}
