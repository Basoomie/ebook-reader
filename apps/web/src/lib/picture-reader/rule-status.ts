/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The line under "Open picture books in the picture reader" (Settings › Reader › Picture
 * books): how far the server is with looking at the library's books, in words. "Automatic"
 * can only follow the rule for a book the server has looked at, so a switch that is on while
 * the server is not looking says exactly that.
 */

export interface PagesPassStatus {
  /** Books with a file the server can look at. */
  total: number;
  /** Of those, books it has looked at (their file as the library last saw it). */
  read: number;
  /** Books whose file could not be read. */
  failed: number;
  running: boolean;
  /** Whether the server looks at books by itself; missing from a server before stop 3. */
  background?: boolean;
}

export interface RuleStatusLine {
  text: string;
  /** Something keeps the switch from doing its work. */
  problem: boolean;
}

const count = (n: number) => n.toLocaleString('en-US');

export function ruleStatusLine(status: PagesPassStatus | null): RuleStatusLine {
  if (!status) {
    return {
      text: 'How many books the server has looked at could not be read now. A book it has not looked at stays in the text reader.',
      problem: false
    };
  }
  const left = Math.max(0, status.total - status.read);
  const looked = `The server has looked at the pages of ${count(status.read)} of ${count(status.total)} books`;
  const failed = status.failed
    ? ` (${count(status.failed)} could not be read and stay in the text reader)`
    : '';
  if (left === 0) return { text: `${looked}${failed}.`, problem: false };
  if (status.running || status.background === true) {
    return {
      text: `${looked}${failed}; it is working through the other ${count(left)}. Until it has looked at a book, that book stays in the text reader.`,
      problem: false
    };
  }
  return {
    text: `${looked}${failed}, and it is not looking at the other ${count(left)}: its pages pass is off (PAGES_BACKGROUND=true in the server’s container settings switches it on). Those books stay in the text reader.`,
    problem: true
  };
}
