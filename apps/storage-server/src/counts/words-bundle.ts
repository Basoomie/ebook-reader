/**
 * English books part C: the words bundle, vendor/epub-words.cjs, built by
 * `pnpm build:server-words` in apps/web from the reader's own EPUB import and word rule. Stage
 * 3's reader processes of a word library are started with it (they compare books by their
 * words). Apart from the counter bundle, whose build id the Japanese libraries' stored text
 * facts carry: nothing of theirs is read again because of it. A web test fails when the
 * committed file is out of date.
 */
import { closeSync, openSync, readSync } from 'fs';
import path from 'path';

export const WORDS_BUNDLE = path.resolve(__dirname, '..', '..', 'vendor', 'epub-words.cjs');

/** The bundle's build id from its header (never loads it: loading pulls in jsdom). */
export function readWordsBuild(file: string = WORDS_BUNDLE): string {
  const fd = openSync(file, 'r');
  let header: string;
  try {
    const buffer = Buffer.alloc(2048);
    const n = readSync(fd, buffer, 0, buffer.length, 0);
    header = buffer.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
  const build = /build: ([0-9a-f]+)/.exec(header);
  if (!build) throw new Error(`${file} has no words header (rebuild it)`);
  // Never the counter bundle's id by accident: the two builds are told apart by their prefix.
  return `w${build[1]}`;
}
