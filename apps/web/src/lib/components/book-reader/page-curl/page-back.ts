/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The back of a turning page: the characters on the screen, drawn faintly on a canvas the
 * size of the screen. It only READS where the text stands; the book's own text is never
 * copied, moved or marked. Pictures stay blank, so a hidden spoiler can't show through.
 */

/** Characters vertical text turns on their side (a canvas only writes horizontally). */
const TURNED = /[\p{Ps}\p{Pe}\p{Pd}ー〜～…‥：；＝:;=]|[A-Za-z0-9]/u;

const TEXT_STRENGTH = 0.2;

export interface PageBackLook {
  paper: string;
  /** Laid thinly over the paper, so the back is a little apart from the front. */
  tint: string;
  ink: string;
  verticalMode: boolean;
}

/** Furigana the reader hides (or shows only as a hint) isn't on the page, so not on its back. */
function isHiddenText(element: Element, style: CSSStyleDeclaration) {
  if (style.visibility !== 'visible') return true;

  const ruby = element.closest('rt') && element.closest('ruby');
  return !!ruby && getComputedStyle(ruby).color !== style.color;
}

export function drawPageBack(
  text: HTMLElement,
  width: number,
  height: number,
  look: PageBackLook
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);

  const context = canvas.getContext('2d');
  if (!context) return canvas;

  context.scale(scale, scale);
  context.fillStyle = look.paper;
  context.fillRect(0, 0, width, height);
  context.fillStyle = look.tint;
  context.fillRect(0, 0, width, height);
  context.fillStyle = look.ink;
  context.globalAlpha = TEXT_STRENGTH;
  context.textAlign = 'center';
  context.textBaseline = 'middle';

  const screen = text.getBoundingClientRect();
  const isOff = (box: DOMRect) =>
    !(box.width || box.height) ||
    box.right <= screen.left ||
    box.left >= screen.right ||
    box.bottom <= screen.top ||
    box.top >= screen.bottom;

  const walker = document.createTreeWalker(text, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    // A part of the chapter on another page is passed over whole. The element with the
    // columns is always looked into: its own box is only the chapter's first page.
    acceptNode: (node) =>
      node instanceof Element && node.parentElement !== text && isOff(node.getBoundingClientRect())
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  });
  const range = document.createRange();

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;

    if (!(node instanceof Text) || !parent || !node.data.trim()) continue;

    range.selectNodeContents(node);
    if (isOff(range.getBoundingClientRect())) continue;

    const style = getComputedStyle(parent);
    if (isHiddenText(parent, style)) continue;

    const size = parseFloat(style.fontSize);
    context.font = `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`;

    let index = 0;
    for (const character of node.data) {
      range.setStart(node, index);
      index += character.length;
      range.setEnd(node, index);

      if (!character.trim()) continue;

      const box = range.getBoundingClientRect();
      if (isOff(box)) continue;

      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;

      if (look.verticalMode && TURNED.test(character)) {
        context.save();
        context.translate(x, y);
        context.rotate(Math.PI / 2);
        context.fillText(character, 0, 0);
        context.restore();
      } else if (look.verticalMode && '、。，．'.includes(character)) {
        // These stand in the top right of their box in vertical text.
        context.fillText(character, x + size * 0.6, y - size * 0.6);
      } else {
        context.fillText(character, x, y);
      }
    }
  }

  return canvas;
}
