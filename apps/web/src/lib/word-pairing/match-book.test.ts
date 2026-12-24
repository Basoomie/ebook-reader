/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { matchedByWords } from './match-book';

// Subtitles the PC only recognised hold the book's words in the recording's lines: whispersync's
// matcher loses its place in them. So both lists must name the same languages.
it('matches by words exactly the languages whose subtitles the server has recognised', () => {
  const server = readFileSync(
    new URL('../../../../storage-server/src/audio/book-language.ts', import.meta.url),
    'utf8'
  );
  const list = /AUDIO_LANGUAGES[^=]*= \{(.*?)\n\};/s.exec(server)?.[1] ?? '';
  const entries = [...list.matchAll(/^\s+(\w+): \{ subtitles: \{ language: (null|'\w+') \}/gm)];

  expect(entries.length).toBeGreaterThan(1);
  for (const [, code, recognised] of entries)
    expect([code, matchedByWords(code)]).toEqual([code, recognised !== 'null']);
});
