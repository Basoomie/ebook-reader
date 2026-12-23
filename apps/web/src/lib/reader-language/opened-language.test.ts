/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import type { BookLanguageNote } from './book-language-db';
import { openedLanguage, type LanguageBook, type OpenedLanguageDeps } from './opened-language';

// The text reader looks for pictures, which Node has no class for.
vi.stubGlobal('HTMLImageElement', new JSDOM('').window.HTMLImageElement);

const ENGLISH = `<p>${'It was the best of times and the worst of times. '.repeat(200)}</p>`;
const book = (over: Partial<LanguageBook> = {}): LanguageBook => ({
  id: 7,
  title: 'A book',
  elementHtml: '<p>短い。</p>',
  language: 'ja',
  ...over
});

function setup(over: Partial<OpenedLanguageDeps> = {}) {
  let note: BookLanguageNote | undefined;
  const parsed: string[] = [];
  const deps: OpenedLanguageDeps = {
    notes: {
      get: async () => note,
      note: async (localId, change) => {
        note = { ...note, ...change, localId };
      }
    },
    bookId: async () => 'server-id',
    calibreLanguages: async () => undefined,
    showWith: async () => null,
    unknown: () => 'ja',
    parse: (html) => {
      parsed.push(html);
      return new JSDOM(html).window.document.body;
    },
    warn: () => {},
    ...over
  };
  return { deps, parsed, note: () => note };
}

describe('the open book’s language', () => {
  it('reads the text once per copy', async () => {
    const t = setup();
    const english = book({ elementHtml: ENGLISH });
    const first = await openedLanguage(english, t.deps);
    expect(first).toMatchObject({ language: 'en', from: 'text', lang: 'en', bookId: 'server-id' });
    expect(await openedLanguage(english, t.deps)).toEqual(first);
    expect(t.parsed).toHaveLength(1);
    // Another copy under the same id.
    await openedLanguage(book({ elementHtml: '<p>別の本。</p>' }), t.deps);
    expect(t.parsed).toHaveLength(2);
  });

  it('knows a missing tag from Japanese', async () => {
    const t = setup({ unknown: () => 'en' });
    expect(await openedLanguage(book(), t.deps)).toMatchObject({ language: 'ja', from: 'file' });
    expect(await openedLanguage(book({ languageMissing: true }), t.deps)).toMatchObject({
      language: 'en',
      from: 'setting',
      lang: 'en'
    });
  });

  it('opens by the stored tag when everything else fails', async () => {
    const fail = async () => {
      throw new Error('no');
    };
    const t = setup({
      notes: { get: fail, note: fail },
      bookId: fail,
      calibreLanguages: fail,
      showWith: fail,
      parse: () => {
        throw new Error('no');
      }
    });
    expect(await openedLanguage(book({ language: 'en-GB' }), t.deps)).toEqual({
      language: 'en',
      from: 'file',
      lang: 'en-GB',
      showWith: null,
      bookId: null
    });
  });

  it('takes “Show with” from the synced record, or this device’s for a book of its own', async () => {
    expect(await openedLanguage(book(), setup({ showWith: async () => 'en' }).deps)).toMatchObject({
      language: 'ja',
      showWith: 'en'
    });
    const t = setup({ bookId: async () => null, showWith: async () => 'de' });
    await t.deps.notes.note(7, { showWith: 'en' });
    expect((await openedLanguage(book(), t.deps)).showWith).toBe('en');
  });
});
