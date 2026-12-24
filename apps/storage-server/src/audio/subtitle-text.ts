/**
 * Subtitles of a book that is not Japanese (docs/design/audiobook-languages.md section 4g):
 * what language the book's own text proves, and the book's words put into a file made by
 * speech recognition. Both by the reader's own code (vendor/epub-subtitles.cjs, built by
 * `pnpm build:server-subtitles` in apps/web), in a short-lived child process.
 */
import { fork } from 'child_process';
import os from 'os';
import path from 'path';
import { ownCode } from '../own-code';

export const SUBTITLES_BUNDLE = path.resolve(__dirname, '..', '..', 'vendor', 'epub-subtitles.cjs');
const CHILD = ownCode(__filename, 'subtitle-text-child');
const SERVER_ROOT = path.resolve(__dirname, '..', '..');

export interface BookTextRead {
  /** What the book's own text proves; null: nothing. */
  language: string | null;
  text: string;
}

export interface BookWordsPut {
  srt: string;
  lines: number;
  /** Lines that now read as the book does. */
  inBook: number;
}

/** One request to a child process of its own, stopped after `timeoutMs`. */
function ask<T>(request: unknown, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = fork(CHILD.file, [SUBTITLES_BUNDLE], {
      cwd: SERVER_ROOT,
      execArgv: [...CHILD.execArgv, '--max-old-space-size=2048'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    try {
      if (child.pid) os.setPriority(child.pid, 10);
    } catch {
      // Lower priority is a nicety only.
    }
    let stderr = '';
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf8')).slice(-2000);
    });
    let settled = false;
    const done = (err: Error | null, result?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill('SIGKILL');
      if (err) reject(err);
      else resolve(result!);
    };
    const timer = setTimeout(
      () => done(new Error(`Reading the book took longer than ${Math.round(timeoutMs / 1000)} s`)),
      timeoutMs,
    );
    child.on('message', (m: { ok: boolean; result?: T; message?: string }) => {
      if (m.ok && m.result) done(null, m.result);
      else done(new Error(`The book could not be read: ${m.message ?? 'unknown error'}`));
    });
    child.on('error', (err) => done(err));
    child.on('exit', (code) => {
      const last = stderr.trim().split(/\r?\n/).pop();
      done(new Error(`The book could not be read (exit ${code}${last ? `: ${last}` : ''})`));
    });
    child.send(request as object);
  });
}

/** The book's own text and the language it proves. */
export const readBookText = (book: { file: string; options: unknown }, timeoutMs: number) =>
  ask<BookTextRead>({ read: book }, timeoutMs);

/** The book's words in a recognised subtitle file. */
export const putBookWords = (given: { text: string; srt: string }, timeoutMs: number) =>
  ask<BookWordsPut>({ put: given }, timeoutMs);
