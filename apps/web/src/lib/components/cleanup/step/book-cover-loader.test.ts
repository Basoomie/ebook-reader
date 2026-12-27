/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it, vi } from 'vitest';
import { audioCoverKey, createAudioCoverLoader, createCoverBatcher } from './book-cover-loader';

/** A batcher whose "moment" ends when the test says so. */
function batcher(answer: (library: string, ids: number[]) => Record<number, string | null>) {
  const calls: { library: string; ids: number[] }[] = [];
  let flush: (() => void) | null = null;
  const b = createCoverBatcher(
    async (library, ids) => {
      calls.push({ library, ids });
      return answer(library, ids);
    },
    { max: 3, schedule: (f) => (flush = f) }
  );
  return { b, calls, tick: () => flush?.() };
}

describe('the covers of Calibre books, asked together', () => {
  it('sends the asks of one moment as one request per library', async () => {
    const { b, calls, tick } = batcher((library, ids) =>
      Object.fromEntries(ids.map((id) => [id, id === 2 ? null : `/${library}/${id}`]))
    );
    const all = [b.load('jp', 1), b.load('jp', 2), b.load('en', 1), b.load('jp', 1)];
    expect(calls).toEqual([]);
    tick();
    expect(await Promise.all(all)).toEqual(['/jp/1', null, '/en/1', '/jp/1']);
    expect(calls).toEqual([
      { library: 'jp', ids: [1, 2] },
      { library: 'en', ids: [1] }
    ]);
  });

  it('cuts a long list into requests of at most the limit', async () => {
    const { b, calls, tick } = batcher((_l, ids) => Object.fromEntries(ids.map((id) => [id, 'u'])));
    const all = [1, 2, 3, 4, 5, 6, 7].map((id) => b.load('jp', id));
    tick();
    await Promise.all(all);
    expect(calls.map((c) => c.ids)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
  });

  it('keeps an answer for the page’s life', async () => {
    const { b, calls, tick } = batcher((_l, ids) => Object.fromEntries(ids.map((id) => [id, 'u'])));
    const first = b.load('jp', 1);
    tick();
    await first;
    expect(await b.load('jp', 1)).toBe('u');
    expect(calls).toHaveLength(1);
  });

  it('answers null when the request fails, and asks again the next time', async () => {
    let fail = true;
    let flush: (() => void) | null = null;
    const fetchCovers = vi.fn(async (_l: string, ids: number[]) => {
      if (fail) throw new Error('offline');
      return Object.fromEntries(ids.map((id) => [id, 'u']));
    });
    const b = createCoverBatcher(fetchCovers, { schedule: (f) => (flush = f) });
    const first = b.load('jp', 1);
    flush!();
    expect(await first).toBeNull();
    fail = false;
    const second = b.load('jp', 1);
    flush!();
    expect(await second).toBe('u');
    expect(fetchCovers).toHaveBeenCalledTimes(2);
  });

  it('asks nothing for a book without a library or an id', async () => {
    const { b, calls, tick } = batcher(() => ({}));
    expect(await b.load('', 1)).toBeNull();
    expect(await b.load('jp', 0)).toBeNull();
    tick();
    expect(calls).toEqual([]);
  });
});

describe('the covers of audiobooks', () => {
  it('names a book by its item, else its folder, else its recording', () => {
    expect(audioCoverKey({ library: 'japanese', absItemId: 'i', folder: 'f', unitKey: 'u' })).toBe(
      'japanese\u0000i:i'
    );
    expect(audioCoverKey({ library: 'japanese', folder: 'f', unitKey: 'u' })).toBe(
      'japanese\u0000f:f'
    );
    expect(audioCoverKey({ library: 'english', unitKey: 'u' })).toBe('english\u0000u:u');
    expect(audioCoverKey({ library: 'english' })).toBeNull();
  });

  it('fetches a book once for every row that shows it, and gives it back after the last', async () => {
    const revoked: string[] = [];
    const laters: (() => void)[] = [];
    const fetchCover = vi.fn(async (ref: { unitKey?: string | null }) => `blob:${ref.unitKey}`);
    const loader = createAudioCoverLoader(fetchCover, {
      revoke: (u) => revoked.push(u),
      later: (fn) => laters.push(fn)
    });
    const ref = { library: 'japanese', unitKey: 'a' };
    expect(await loader.acquire(ref)).toBe('blob:a');
    expect(await loader.acquire({ ...ref })).toBe('blob:a');
    expect(fetchCover).toHaveBeenCalledTimes(1);
    loader.release(ref);
    expect(laters).toHaveLength(0);
    loader.release(ref);
    // Shown again before the moment is over: kept.
    expect(await loader.acquire(ref)).toBe('blob:a');
    laters.shift()!();
    expect(revoked).toEqual([]);
    loader.release(ref);
    laters.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(revoked).toEqual(['blob:a']);
    // Asked again afterwards: fetched again.
    await loader.acquire(ref);
    expect(fetchCover).toHaveBeenCalledTimes(2);
  });

  it('fetches a few at a time and answers null for one that fails', async () => {
    let running = 0;
    let most = 0;
    const gates: (() => void)[] = [];
    const loader = createAudioCoverLoader(
      async (ref) => {
        running++;
        most = Math.max(most, running);
        await new Promise<void>((r) => gates.push(r));
        running--;
        if (ref.unitKey === 'bad') throw new Error('no');
        return `blob:${ref.unitKey}`;
      },
      { concurrency: 2, revoke: () => undefined, later: () => undefined }
    );
    const all = ['a', 'bad', 'c', 'd'].map((unitKey) =>
      loader.acquire({ library: 'japanese', unitKey })
    );
    // Two are being fetched; the other two start as those end.
    expect(gates).toHaveLength(2);
    gates.shift()!();
    gates.shift()!();
    expect([await all[0], await all[1]]).toEqual(['blob:a', null]);
    expect(gates).toHaveLength(2);
    gates.shift()!();
    gates.shift()!();
    expect(await Promise.all(all)).toEqual(['blob:a', null, 'blob:c', 'blob:d']);
    expect(most).toBe(2);
  });
});
