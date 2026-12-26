/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// The app's components only notice a new object (compilerOptions.immutable in svelte.config.js):
// a list changed in place left the bookmark, merge and edit buttons without any effect.
import { JSDOM } from 'jsdom';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Action, executeAction } from './actions';
import type { Subtitle } from './general';
import {
  bookData$,
  bookMatched$,
  bookmarkedSubtitles$,
  currentSubtitles$,
  dialogs$,
  subtitlesForMerge$
} from './stores';

const language = vi.hoisted(() => ({ is: 'en' }));
vi.mock('$lib/reader-language/open-book-language', () => ({
  openBookLanguage: async () => ({ language: language.is })
}));

const line = (id: string, text: string): Subtitle => ({
  id,
  originalStartSeconds: 1,
  startSeconds: 1,
  startTime: '00:00:01,000',
  originalEndSeconds: 2,
  endSeconds: 2,
  endTime: '00:00:02,000',
  originalText: text,
  text,
  subIndex: Number(id) - 1
});

const stops: (() => void)[] = [];
const seen = <T>(store: { subscribe: (run: (value: T) => void) => () => void }) => {
  const values: T[] = [];
  stops.push(store.subscribe((value) => values.push(value)));
  return values;
};

beforeEach(() => {
  vi.stubGlobal('window', new JSDOM('').window);
  vi.stubGlobal('DOMParser', window.DOMParser);
  vi.stubGlobal('document', window.document);
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  vi.unstubAllGlobals();
});

describe('copying a line', () => {
  it('works over plain http, where the browser has no Clipboard API', async () => {
    const dom = new JSDOM('<body></body>');
    let copied = '';
    Object.assign(dom.window.document, {
      execCommand: () => {
        copied = (dom.window.document.activeElement as HTMLTextAreaElement)?.value ?? '';
        copied ||= dom.window.document.querySelector('textarea')?.value ?? '';
        return true;
      }
    });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('navigator', {});
    try {
      await executeAction(Action.COPY_SUBTITLE, line('1', 'for you already know'));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(copied).toBe('for you already know');
  });
});

describe('what a button changes is a new object, so the page shows it', () => {
  it.each([
    [Action.TOGGLE_BOOKMARK, bookmarkedSubtitles$],
    [Action.TOGGLE_MERGE, subtitlesForMerge$]
  ])('%s', async (action, store) => {
    const values = seen(store);
    await executeAction(action, line('7', 'x'));
    await executeAction(action, line('7', 'x'));
    expect(values.map((v) => [...v])).toEqual([[], ['7'], []]);
    expect(new Set(values).size).toBe(3);
  });

  it('Edit subtitle asks for its dialog', () => {
    const values = seen(dialogs$);
    void executeAction(Action.EDIT_SUBTITLE, line('7', 'x'));
    expect(values.map((v) => v.length)).toEqual([0, 1]);
    expect(values[0]).not.toBe(values[1]);
  });
});

describe('Align with book text', () => {
  const align = async (html: string, heard: string) => {
    const values = seen(currentSubtitles$);
    seen(bookMatched$);
    seen(bookData$);
    bookMatched$.set({ matchedBy: 'a.srt', matchedOn: 1 });
    bookData$.set({ id: 1, title: 't', elementHtml: html, lastBookModified: 0 });
    currentSubtitles$.set(new Map([['1', line('1', heard)]]));
    await executeAction(Action.ALIGN_SUBTITLE, line('1', heard), { persistAlignment: false });
    expect(values.at(-1)).not.toBe(values.at(-2));
    return get(currentSubtitles$).get('1')?.text;
  };
  const s = (text: string) => `<span class="ttu-whispersync-line-highlight-1">${text}</span>`;

  it('keeps the spaces of an English line around italics and between paragraphs', async () => {
    language.is = 'en';
    expect(
      await align(`<div><p>${s('It was ')}<i>${s('very')}</i>${s(' late.')}</p><p>${s('He left.')}</p></div>`, 'x')
    ).toBe('It was very late. He left.');
  });

  it('joins a Japanese line without furigana or spaces, as before', async () => {
    language.is = 'ja';
    expect(
      await align(`<p>${s(' もう')}<ruby>${s('遅')}<rt>${s('おそ')}</rt></ruby>${s('い。')}</p>`, 'x')
    ).toBe('もう遅い。');
  });
});
