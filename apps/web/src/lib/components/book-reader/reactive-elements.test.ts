/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { JSDOM } from 'jsdom';
import type { Subscription } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FuriganaStyle } from '../../data/furigana-style';
import { nextChapter$ } from './book-toc/book-toc';
import { reactiveElements } from './reactive-elements';

// The Molecule of More: <a id="page_1"/> before a paragraph, as the browser reads it.
const BOOK =
  '<div id="ttu-ch01"><a id="page_1"/><p><span class="ttu-whispersync-line-highlight-222">And, ' +
  'it turns out, so are you.</span></p></a><p><a href="#ttu-notes">1</a></p></div>';

let open: Subscription | undefined;
afterEach(() => open?.unsubscribe());

function reader(html: string) {
  const { document } = new JSDOM(`<div class="book-content">${html}</div>`, {
    url: 'http://nas:3080/b?id=1'
  }).window;
  const content = document.querySelector<HTMLElement>('.book-content')!;
  open = reactiveElements(document, FuriganaStyle.Partial, false, false)(content).subscribe();
  const tapped = vi.fn();
  content.addEventListener('click', tapped);
  const jumps: string[] = [];
  open.add(nextChapter$.subscribe((id) => jumps.push(id)));
  return { content, tapped, jumps };
}

describe('taps on the book', () => {
  it('a tap on text inside a page marker is a tap on the text', () => {
    const { content, tapped, jumps } = reader(BOOK);
    const line = content.querySelector<HTMLElement>('span')!;
    expect(line.closest('a')?.id).toBe('page_1');
    line.click();
    expect(tapped).toHaveBeenCalledTimes(1);
    expect(jumps).toEqual([]);
    expect(line.closest('a')?.hasAttribute('href')).toBe(false);
  });

  it('a real link still jumps to its place and nothing else', () => {
    const { content, tapped, jumps } = reader(BOOK);
    content.querySelector<HTMLElement>('a[href]')!.click();
    expect(jumps).toEqual(['ttu-notes']);
    expect(tapped).not.toHaveBeenCalled();
  });
});
