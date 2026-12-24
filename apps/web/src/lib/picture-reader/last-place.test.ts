/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { LAST_PLACES_KEY, placeAfterReturn, readLastPlace, writeLastPlace } from './last-place';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v)
  };
}

describe('the page a book left the picture reader at', () => {
  it('is kept per book, forgotten when asked, and survives what it cannot read', () => {
    const storage = memory();
    expect(readLastPlace(storage, 'a')).toBeNull();
    writeLastPlace(storage, 'a', { page: 4, pageCount: 10, savedAt: 100, textFraction: null });
    writeLastPlace(storage, 'b', { page: 7, pageCount: 90, savedAt: 200, textFraction: 0.08 });
    expect(readLastPlace(storage, 'a')).toEqual({
      page: 4,
      pageCount: 10,
      savedAt: 100,
      textFraction: null
    });
    expect(readLastPlace(storage, 'b')?.textFraction).toBe(0.08);
    writeLastPlace(storage, 'a', null);
    expect(readLastPlace(storage, 'a')).toBeNull();
    expect(readLastPlace(storage, 'b')?.page).toBe(7);

    storage.setItem(LAST_PLACES_KEY, 'not json');
    expect(readLastPlace(storage, 'b')).toBeNull();
    storage.setItem(
      LAST_PLACES_KEY,
      JSON.stringify({
        b: { page: -1, pageCount: 5, savedAt: 1, textFraction: null },
        c: { page: 1, pageCount: 5, savedAt: 1, textFraction: 'x' },
        d: [1]
      })
    );
    expect(readLastPlace(storage, 'b')).toBeNull();
    expect(readLastPlace(storage, 'c')).toBeNull();
    expect(readLastPlace(storage, 'd')).toBeNull();
    // No storage, or one that refuses: nothing kept, nothing thrown.
    expect(readLastPlace(undefined, 'a')).toBeNull();
    writeLastPlace(undefined, 'a', { page: 1, pageCount: 2, savedAt: 1, textFraction: null });
    writeLastPlace(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error('full');
        }
      },
      'a',
      { page: 1, pageCount: 2, savedAt: 1, textFraction: null }
    );
  });

  it('keeps the newest 200 books', () => {
    const storage = memory();
    for (let n = 0; n < 205; n += 1) {
      writeLastPlace(storage, `book-${n}`, {
        page: n,
        pageCount: 500,
        savedAt: 1000 + n,
        textFraction: null
      });
    }
    expect(readLastPlace(storage, 'book-0')).toBeNull();
    expect(readLastPlace(storage, 'book-4')).toBeNull();
    expect(readLastPlace(storage, 'book-5')?.page).toBe(5);
    expect(readLastPlace(storage, 'book-204')?.page).toBe(204);
  });

  it('is where the book opens again while the text reader’s place has not moved', () => {
    const none = { page: 56, pageCount: 200, savedAt: 900, textFraction: null };
    expect(placeAfterReturn(none, null, 200)).toEqual({ page: 56, savedAt: 900 });
    expect(placeAfterReturn(none, { fraction: 0, savedAt: 2000 }, 200)).toEqual({
      page: 56,
      savedAt: 900
    });
    expect(placeAfterReturn(none, { fraction: 0.4, savedAt: 2000 }, 200)).toBeNull();

    const put = { page: 56, pageCount: 200, savedAt: 900, textFraction: 0.2814 };
    expect(placeAfterReturn(put, { fraction: 0.2814, savedAt: 950 }, 200)).toEqual({
      page: 56,
      savedAt: 900
    });
    expect(placeAfterReturn(put, { fraction: 0.285, savedAt: 2000 }, 200)).toEqual({
      page: 56,
      savedAt: 900
    });
    expect(placeAfterReturn(put, { fraction: 0.29, savedAt: 2000 }, 200)).toBeNull();
    expect(placeAfterReturn(put, null, 200)).toBeNull();

    // The file has other pages now: the same way into the book.
    expect(placeAfterReturn(none, null, 399)).toEqual({ page: 112, savedAt: 900 });
    expect(placeAfterReturn(null, null, 200)).toBeNull();
    expect(placeAfterReturn(none, null, 0)).toBeNull();
  });
});
