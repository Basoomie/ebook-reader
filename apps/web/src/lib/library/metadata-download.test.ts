/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { ZipStatus } from './bulk-download';
import { formatChoices, libraryLine, progressText } from './metadata-download';
import { whenReady } from './zip-job';

describe('Calibre metadata download', () => {
  it('offers Calibre’s database only for whole libraries', () => {
    expect(formatChoices(false).map((c) => c.id)).toEqual(['xlsx', 'csv', 'calibre']);
    expect(formatChoices(true).map((c) => c.id)).toEqual(['xlsx', 'csv']);
  });

  it('says how old the server’s copy is, and when Calibre is ahead of it', () => {
    const library = { id: 'a', name: 'a', books: 55885, bytes: 1, copiedAt: 5, behind: false };
    const time = (ms: number) => `at ${ms}`;
    expect(libraryLine(library, time)).toBe('55,885 books · read from Calibre at 5');
    expect(libraryLine({ ...library, behind: true }, time)).toBe(
      '55,885 books · read from Calibre at 5. Calibre has newer changes.'
    );
    expect(libraryLine({ ...library, books: null }, time)).toBe('Not read from Calibre yet');
    expect(progressText('xlsx', 500, 7476)).toBe('500 of 7,476 books');
    expect(progressText('calibre', 0, 1)).toBe('0 of 1 library');
  });

  it('follows a file to its address, and passes on the reason of a failure', async () => {
    const ready: ZipStatus = {
      state: 'ready',
      url: '/x',
      fileName: 'x.csv',
      size: 1,
      count: 1,
      skipped: []
    };
    const follow = async (answers: ZipStatus[], signal = new AbortController().signal) => {
      const seen: number[] = [];
      const api = { zipStatus: async () => answers.shift() as ZipStatus };
      const file = await whenReady(api, 't', signal, (done) => seen.push(done), 0);
      return { file, seen };
    };
    expect(await follow([{ state: 'preparing', done: 3, total: 9 }, ready])).toEqual({
      file: ready,
      seen: [3]
    });
    await expect(
      follow([{ state: 'failed', done: 0, total: 0, error: 'No copy yet.' }])
    ).rejects.toThrow('No copy yet.');
    const stopped = new AbortController();
    stopped.abort();
    expect((await follow([ready], stopped.signal)).file).toBeNull();
  });
});
