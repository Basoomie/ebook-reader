/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { logger } from '$lib/data/logger';
import { getParagraphNodes } from './get-paragraph-nodes';
import { firstTrue, placeOf, span, type Box, type Geometry } from './on-screen';

/**
 * The reading place across a font, size, line height or indentation change.
 *
 * The reader's own count (`exploredCharCount`) can't carry it: it only moves at the end of a
 * paragraph (text node), so a page starting inside a long paragraph has the count of the
 * paragraph's start, pages earlier with a larger font. The place here is the exact first
 * character on the screen, read from the boxes the browser drew while the old layout is
 * still there, and found again in the new one.
 *
 * A place is a number, not a DOM node: pages mode draws a section again each time it is
 * entered, and whispersync wraps text in elements of its own.
 */
export type ReadingPlace =
  /** Characters (not spaces) before it in the text on the page: a section, or the book. */
  | { kind: 'text'; at: number }
  /** A page without text: the picture's number in the section. */
  | { kind: 'picture'; index: number };

const PICTURES = 'img, svg';

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

const isText = (node: Node) => node.nodeType === 3;

const lengthOf = (node: Node) =>
  isText(node) ? (node.nodeValue ?? '').replace(/\s/g, '').length : 1;

function rectsOf(node: Node, offset?: number): Box[] {
  if (!isText(node)) {
    return Array.from((node as Element).getClientRects());
  }

  const range = (node.ownerDocument as Document).createRange();

  if (offset === undefined) {
    range.selectNodeContents(node);
  } else {
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
  }

  return Array.from(range.getClientRects());
}

/** The offset of the first character that is no space, from `offset` on. */
function skipSpaces(text: string, offset: number) {
  let i = offset;
  while (i < text.length && isSpace(text[i])) i += 1;
  return i;
}

function charsBefore(nodes: Node[], index: number) {
  let at = 0;
  for (let i = 0; i < index; i += 1) at += lengthOf(nodes[i]);
  return at;
}

function textPlace(nodes: Node[], index: number, offset: number): ReadingPlace {
  const text = isText(nodes[index]) ? (nodes[index].nodeValue ?? '') : '';
  const inNode = text.slice(0, offset).replace(/\s/g, '').length;
  return { kind: 'text', at: charsBefore(nodes, index) + inNode };
}

/** The place of a DOM position (the start of a custom reading point). */
export function placeOfPoint(root: Element, node: Node, offset: number): ReadingPlace | undefined {
  const nodes = getParagraphNodes(root);
  const index = nodes.indexOf(node as ChildNode);
  return index < 0 ? undefined : textPlace(nodes, index, offset);
}

/**
 * What starts the screen: the first character on it; on a page without text its picture;
 * on an empty page the last character before it. Undefined when there is none of these.
 */
export function findPlace(root: Element, geo: Geometry): ReadingPlace | undefined {
  const nodes = getParagraphNodes(root);
  const notBefore = (rects: Box[]) => {
    const p = placeOf(rects, geo);
    return p === null ? null : p !== -1;
  };
  const first = firstTrue(0, nodes.length, (i) => notBefore(rectsOf(nodes[i])));

  if (first < nodes.length && placeOf(rectsOf(nodes[first]), geo) === 0) {
    const node = nodes[first];

    if (!isText(node)) {
      return textPlace(nodes, first, 0);
    }

    const text = node.nodeValue ?? '';
    const offset = firstTrue(0, text.length, (i) =>
      isSpace(text[i]) ? null : notBefore(rectsOf(node, i))
    );
    return textPlace(nodes, first, skipSpaces(text, offset));
  }

  const picture = Array.from(root.querySelectorAll(PICTURES)).findIndex(
    (el) => placeOf(rectsOf(el), geo) === 0
  );

  if (picture >= 0) {
    return { kind: 'picture', index: picture };
  }

  if (first > 0) {
    return { kind: 'text', at: Math.max(0, charsBefore(nodes, first) - 1) };
  }

  return undefined;
}

/** Where the place is drawn now, in window coordinates. */
export function boxOfPlace(
  root: Element,
  place: ReadingPlace
): { box: Box; node: Node } | undefined {
  const drawn = (rects: Box[]) => rects.find((r) => r.right - r.left > 0 || r.bottom - r.top > 0);

  if (place.kind === 'picture') {
    const node = root.querySelectorAll(PICTURES)[place.index];
    const box = node && drawn(rectsOf(node));
    return box ? { box, node } : undefined;
  }

  let left = place.at;

  for (const node of getParagraphNodes(root)) {
    const length = lengthOf(node);

    if (left < length) {
      if (!isText(node)) {
        const box = drawn(rectsOf(node));
        return box ? { box, node } : undefined;
      }

      const text = node.nodeValue ?? '';
      let offset = skipSpaces(text, 0);

      while (left > 0) {
        offset = skipSpaces(text, offset + 1);
        left -= 1;
      }

      const box = drawn(rectsOf(node, offset));
      return box ? { box, node } : undefined;
    }

    left -= length;
  }

  return undefined;
}

/** Whether a box is wholly on the screen, along the reading direction. */
export function isWhollyOn(box: Box, geo: Geometry) {
  const [start, end] = span(box, geo);
  const [from, to] = span(geo.box, geo);
  return start >= from - 1 && end <= to + 1;
}

/** Pages mode: the scroll position of the page a box is on, measured from the first page. */
export function pagePosOf(box: Box, firstPage: Box, vertical: boolean, pageStep: number) {
  const center = vertical
    ? (box.top + box.bottom) / 2 - firstPage.top
    : (box.left + box.right) / 2 - firstPage.left;
  return Math.max(0, Math.floor(center / pageStep)) * pageStep;
}

/** The page starts the relayout 350 ms after the last change. */
const RELAYOUT_STARTS_MS = 5000;

/** Longest wait for a font's file, as when a book opens. */
const FONT_LOADS_MS = 30000;

/**
 * Keeps the place from the moment a new look arrives (before it is drawn) until the page is
 * laid out again, and afterwards for as long as that page shows: changing the look again,
 * also after turning pages and coming back, keeps the place the reader chose, not the start
 * of a page the last change happened to make. So switching back and forth can't drift.
 */
export class ReadingPlaceKeeper {
  private held: { place: ReadingPlace | undefined; until: number } | undefined;

  private last: { page: string; place: ReadingPlace } | undefined;

  constructor(private now: () => number = Date.now) {}

  /**
   * A new look is on its way or not laid out yet: positions measured before are stale. Ends
   * by itself when no relayout follows, so the reader's counter can never stay stopped.
   */
  get holding() {
    return !!this.held && this.now() < this.held.until;
  }

  /** `page` names what the screen shows (section, scroll position, size). */
  hold(page: string, find: () => ReadingPlace | undefined) {
    if (!this.holding) {
      this.held = { place: this.placeOn(page, find), until: this.now() + RELAYOUT_STARTS_MS };
    }
  }

  /** The relayout has started: it may still wait for the font's file. */
  settling() {
    if (this.held && this.holding) {
      this.held.until = this.now() + FONT_LOADS_MS;
    }
  }

  /** The reader turned the page meanwhile: the page now showing counts. */
  release() {
    this.held = undefined;
  }

  /** The place to show, once the new look is laid out. */
  take(page: string, find: () => ReadingPlace | undefined) {
    const place = this.held && this.holding ? this.held.place : this.placeOn(page, find);
    this.held = undefined;
    return place;
  }

  shown(page: string, place: ReadingPlace | undefined) {
    this.last = place && { page, place };
  }

  /** The place on a page: the one the last change kept, while its page still shows. */
  placeOn(page: string, find: () => ReadingPlace | undefined) {
    if (this.last?.page === page) {
      return this.last.place;
    }

    try {
      return find();
    } catch (error) {
      // Without a place the reader falls back to its own count.
      logger.warn(`Reading place: ${(error as Error)?.message ?? error}`);
      return undefined;
    }
  }
}
