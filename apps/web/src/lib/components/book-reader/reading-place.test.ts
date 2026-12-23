/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { installNodeDom } from '$lib/server/epub/node-dom';
import type { Geometry } from './on-screen';
import {
  boxOfPlace,
  findPlace,
  pagePosOf,
  placeOfPoint,
  ReadingPlaceKeeper
} from './reading-place';

const PAGE = 100;

/** A stand-in browser: `perPage` characters a page, pages below each other, scrolled by `y`. */
const layout = { perPage: 10, y: 0 };

let doc: Document;

function boxAt(index: number) {
  const line = PAGE / layout.perPage;
  const top = index * line - layout.y;
  return { left: 0, right: 10, top, bottom: top + line } as DOMRect;
}

/** A character takes one step, a picture a whole page of its own. */
function offsetOf(target: Node, root: Node) {
  let at = 0;
  let found = -1;
  const walk = (n: Node) => {
    if (found >= 0) return;
    if (n === target) {
      if (n.nodeName === 'IMG') at = Math.ceil(at / layout.perPage) * layout.perPage;
      found = at;
      return;
    }
    if (n.nodeName === 'IMG') at = (Math.ceil(at / layout.perPage) + 1) * layout.perPage;
    if (n.nodeType === 3) at += (n.nodeValue ?? '').length;
    n.childNodes.forEach(walk);
  };
  walk(root);
  return found;
}

let root: HTMLElement;

const geo: Geometry = { box: { left: 0, top: 0, right: 10, bottom: PAGE }, axis: 'y', sign: 1 };

function open(html: string) {
  root = doc.createElement('div');
  root.innerHTML = html;
  layout.y = 0;
}

beforeAll(() => {
  doc = installNodeDom();
  const win = doc.defaultView as unknown as { Range: typeof Range; Element: typeof Element };
  win.Range.prototype.getClientRects = function rects(this: Range) {
    const start = offsetOf(this.startContainer, root) + this.startOffset;
    const end = offsetOf(this.endContainer, root) + this.endOffset;
    return Array.from({ length: end - start }, (_, i) =>
      boxAt(start + i)
    ) as unknown as DOMRectList;
  };
  win.Element.prototype.getClientRects = function rects(this: Element) {
    const box = boxAt(offsetOf(this, root));
    return [{ ...box, bottom: box.top + PAGE }] as unknown as DOMRectList;
  };
});

/** Lays the text out again and shows the page of the place, as pages mode does. */
function relayout(perPage: number, keeper: ReadingPlaceKeeper) {
  const page = () => String(layout.y);
  keeper.hold(page(), () => findPlace(root, geo));
  layout.perPage = perPage;
  const place = keeper.take(page(), () => findPlace(root, geo));
  layout.y = 0;
  layout.y = pagePosOf(boxOfPlace(root, place!)!.box, geo.box, true, PAGE);
  keeper.shown(page(), place);
}

const firstOnScreen = () => (layout.y / PAGE) * layout.perPage;

describe('reading place', () => {
  it('is the first character on the screen, also inside a long paragraph', () => {
    open(`<p>${'あ'.repeat(5)}</p><p>${'い'.repeat(95)}</p>`);
    layout.perPage = 10;
    layout.y = 3 * PAGE;
    expect(findPlace(root, geo)).toEqual({ kind: 'text', at: 30 });
  });

  it('does not drift over repeated changes, with and without page turns between', () => {
    open(`<p>${'あ'.repeat(200)}</p>`);
    const keeper = new ReadingPlaceKeeper();
    layout.perPage = 7;
    layout.y = 9 * PAGE;

    for (let i = 0; i < 6; i += 1) {
      relayout(i % 2 ? 7 : 20, keeper);
      expect(firstOnScreen()).toBeLessThanOrEqual(63);
      expect(firstOnScreen() + layout.perPage).toBeGreaterThan(63);

      if (i > 2) {
        layout.y += PAGE;
        layout.y -= PAGE;
      }
    }

    expect(firstOnScreen()).toBe(63);
  });

  it('takes the new page once the reader has moved on', () => {
    open(`<p>${'あ'.repeat(200)}</p>`);
    const keeper = new ReadingPlaceKeeper();
    layout.perPage = 7;
    layout.y = 9 * PAGE;
    relayout(20, keeper);
    layout.y += PAGE;
    relayout(7, keeper);
    expect(firstOnScreen()).toBe(77);
  });

  it('keeps the place of the first of several quick changes', () => {
    open(`<p>${'あ'.repeat(200)}</p>`);
    const keeper = new ReadingPlaceKeeper();
    layout.perPage = 10;
    layout.y = 5 * PAGE;
    keeper.hold('a', () => findPlace(root, geo));
    layout.perPage = 4;
    keeper.hold('a', () => findPlace(root, geo));
    expect(keeper.holding).toBe(true);
    expect(keeper.take('a', () => undefined)).toEqual({ kind: 'text', at: 50 });
    expect(keeper.holding).toBe(false);
  });

  it('lets go of a place no relayout came for, but waits for a slow font', () => {
    let now = 0;
    const keeper = new ReadingPlaceKeeper(() => now);
    const at = (n: number) => () => ({ kind: 'text', at: n }) as const;
    keeper.hold('a', at(1));
    now = 6000;
    expect(keeper.holding).toBe(false);
    keeper.hold('b', at(2));
    expect(keeper.take('b', at(3))).toEqual({ kind: 'text', at: 2 });

    keeper.hold('c', at(4));
    keeper.settling();
    now += 20000;
    expect(keeper.holding).toBe(true);
    expect(keeper.take('c', at(5))).toEqual({ kind: 'text', at: 4 });
  });

  it('finds the same character after its text was wrapped in new elements', () => {
    open(`<p>${'あ'.repeat(12)}\n <b>いう</b>え</p>`);
    layout.perPage = 1;
    const at = placeOfPoint(root, root.querySelector('b')!.firstChild!, 1)!;
    expect(at).toEqual({ kind: 'text', at: 13 });
    open(`<p><span>${'あ'.repeat(12)}</span><b><i>い</i><i>う</i></b>え</p>`);
    expect(boxOfPlace(root, at)?.node.nodeValue).toBe('う');
  });

  it('keeps a page that shows only a picture, and uses the text before an empty page', () => {
    open(`<p>${'あ'.repeat(10)}</p><img>`);
    layout.perPage = 10;
    layout.y = PAGE;
    expect(findPlace(root, geo)).toEqual({ kind: 'picture', index: 0 });

    open(`<p>${'あ'.repeat(10)}</p>`);
    layout.y = 2 * PAGE;
    expect(findPlace(root, geo)).toEqual({ kind: 'text', at: 9 });
  });
});
