/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  buildServerWords,
  sameWordsCode,
  serverWordsOutput
} from '../../scripts/server-words/build';
import {
  buildServerCounter,
  sameCounterCode,
  serverCounterOutput
} from '../../scripts/server-counter/build';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { countEpubBlob } from '$lib/server/epub/count-epub-node';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { wordsInText, countWordsInText } from '$lib/functions/get-word-count';

/**
 * English books part C: the storage server reads a book's words with a bundle of this app's
 * import code and word rule (apps/storage-server/vendor/epub-words.cjs), apart from the
 * character counter's bundle. These tests prove the bundle is current, that its words are the
 * words the reader counts, and that the counter's bundle is still what it was.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(here, '..', 'fixtures');
const books = ['synthetic-epub2-ncx.epub', 'synthetic-epub3-navonly.epub', 'synthetic-epub3.epub'];

const RUNNER = `
const fs = require('node:fs');
const reader = require(process.argv[1]);
const files = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
(async () => {
  const results = [];
  for (const file of files) {
    const r = await reader.bookWordsForServer(await fs.openAsBlob(file));
    results.push({ words: r.words, chapters: r.chapters, importCharacters: r.importCharacters });
  }
  process.stdout.write(JSON.stringify(results));
})();
`;

describe('server word reader bundle', () => {
  it('is up to date with the web import code (run `pnpm build:server-words`)', async () => {
    const { code } = await buildServerWords();
    const committed = readFileSync(serverWordsOutput, 'utf8');

    expect(
      sameWordsCode(committed, code),
      'apps/storage-server/vendor/epub-words.cjs is stale: run `pnpm build:server-words` in apps/web'
    ).toBe(true);
  });

  it('leaves the character counter bundle as it was', async () => {
    const { code } = await buildServerCounter();

    expect(sameCounterCode(readFileSync(serverCounterOutput, 'utf8'), code)).toBe(true);
  });

  it('lists exactly the words the word rule counts', () => {
    const text = "Don't stop — the well-known 1990s end.\nStart re‑read naïve";

    expect(wordsInText(text)).toEqual([
      "Don't",
      'stop',
      'the',
      'well-known',
      '1990s',
      'end',
      'Start',
      're‑read',
      'naïve'
    ]);
    expect(wordsInText(text).length).toBe(countWordsInText(text));
  });

  it('gives the reader’s word count when run by plain Node from the committed file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ttu-server-words-'));

    try {
      const jobs = path.join(dir, 'jobs.json');

      writeFileSync(jobs, JSON.stringify(books.map((b) => path.join(fixturesDir, b))));

      const output = JSON.parse(
        execFileSync(process.execPath, ['-e', RUNNER, serverWordsOutput, jobs], {
          encoding: 'utf8'
        })
      ) as {
        words: string[];
        chapters: { start: number; label: string }[];
        importCharacters: number;
      }[];

      for (const [i, book] of books.entries()) {
        const bytes = readFileSync(path.join(fixturesDir, book));
        const counted = await countEpubBlob(
          new Blob([bytes]),
          undefined,
          { imageData: false },
          { words: true }
        );

        expect(output[i].words.length, book).toBe(counted.words);
        expect(output[i].importCharacters, book).toBe(counted.characters);
        expect(output[i].chapters.length, book).toBeGreaterThan(0);
        expect(output[i].chapters[0].start, book).toBe(0);
        for (const c of output[i].chapters) {
          expect(c.start, book).toBeLessThanOrEqual(output[i].words.length);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
