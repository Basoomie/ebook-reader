/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { CleanupApi } from './cleanup-api';
import { findCount, newestOnly, nothingFound } from './list-find';

describe("a list's search box", () => {
  it('says what it found', () => {
    expect(findCount(false, false, 300)).toBe('');
    expect(findCount(false, true, 300)).toBe('Searching…');
    expect(findCount(true, false, 1265)).toBe('1,265 found');
    expect(findCount(true, false, 0)).toBe('none found');
    expect(findCount(true, false, null)).toBe('Searching…');
  });

  it('names the search and only the filters that are not on their first chip', () => {
    const chips = [
      [
        { id: '', label: 'All' },
        { id: 'title', label: 'Title' }
      ],
      [
        { id: 'new', label: 'New' },
        { id: 'old', label: 'Old' }
      ]
    ];
    expect(nothingFound('books', ' 転生 ', chips, ['', 'new'])).toBe(
      'No title, author or series in this list matches “転生”.'
    );
    expect(nothingFound('files', 'x', chips, ['title', 'old'])).toBe(
      'No file name in this list matches “x” with the filter “Title” and “Old”.'
    );
  });

  it('shows only the newest answer of each list', () => {
    const newest = newestOnly();
    const first = newest('a');
    const other = newest('b');
    const second = newest('a');
    expect([first(), second(), other()]).toEqual([false, true, true]);
  });
});

describe('CleanupApi.finding', () => {
  function client(answer: object) {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }) as unknown as typeof fetch;
    return { urls, api: new CleanupApi('http://nas', 't', 5, fetchImpl).withLibrary('manga') };
  }

  it('asks the server for the rows that match, in the same library', async () => {
    const { api, urls } = client({ total: 0, items: [], q: 'a&b' });
    await api.finding(' a&b ').sharedIdsEditions(20, 20);
    const q = new URL(urls[0]).searchParams;
    expect([q.get('q'), q.get('offset'), q.get('library')]).toEqual(['a&b', '20', 'manga']);
  });

  it('asks as before without a search', async () => {
    const { api, urls } = client({ total: 0, items: [] });
    await api.finding('  ').sharedIdsEditions(0, 20);
    expect(urls[0]).not.toContain('q=');
  });

  it('never takes the whole list of an older server for what was found', async () => {
    const { api } = client({ total: 900, items: [] });
    await expect(api.finding('a').sharedIdsEditions(0, 20)).rejects.toThrow('older than this page');
  });
});
