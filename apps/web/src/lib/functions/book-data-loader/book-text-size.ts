/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The Size setting is the size of a book's main text (the user, 2026-12-24). Two things kept
 * it from that: a fixed size in the book's own styles (`font-size: small`, `12pt`) ignores the
 * setting, and a main text at `0.75em` stays smaller than it. Fixed sizes are rewritten to
 * follow the reader's size, then the book's main text is measured and the whole book scaled so
 * that the main text lands on the setting; everything else keeps its proportion to it.
 */

/** Set on `.book-content`: the size the book's fixed sizes are counted from, in px. */
export const TEXT_SIZE_VAR = '--ttu-text-size';

// Against the browser's default of 16px.
const KEYWORDS: Record<string, number> = {
  'xx-small': 9 / 16,
  'x-small': 10 / 16,
  small: 13 / 16,
  medium: 1,
  large: 18 / 16,
  'x-large': 24 / 16,
  'xx-large': 2,
  'xxx-large': 3
};
const UNITS: Record<string, number> = {
  px: 1 / 16,
  pt: 1 / 12,
  pc: 1,
  in: 6,
  cm: 6 / 2.54,
  mm: 6 / 25.4,
  q: 6 / 101.6,
  rem: 1
};
const SIZE = `(?:(?:\\d*\\.)?\\d+(?:${Object.keys(UNITS).join('|')})|(?:xxx?-|x-)?(?:small|large)|medium)`;
const WHOLE = new RegExp(`^${SIZE}$`, 'i');
// The size in a `font` shorthand stands before the family, with a `/line-height` or a space.
const IN_SHORTHAND = new RegExp(`(?:^|\\s)(${SIZE})(?=[\\s/])`, 'i');
const IMPORTANT = /\s*!\s*important\s*$/i;

/** The `font-size` that follows the reader's size, or nothing where the book's own already does. */
export function followingFontSize(property: string, value: string): string | undefined {
  const name = property.trim().toLowerCase();
  const important = IMPORTANT.test(value) ? '!important' : '';
  const plain = value.replace(IMPORTANT, '').trim();
  let size: string | undefined;
  if (name === 'font-size') size = WHOLE.test(plain) ? plain : undefined;
  else if (name === 'font') size = IN_SHORTHAND.exec(plain)?.[1];
  if (!size) return undefined;

  const lower = size.toLowerCase();
  const unit = /[a-z]+$/.exec(lower)?.[0] ?? '';
  const ratio = KEYWORDS[lower] ?? parseFloat(lower) * UNITS[unit];
  return `calc(var(${TEXT_SIZE_VAR}, 1rem) * ${Math.round(ratio * 10000) / 10000})${important}`;
}

/** A `style` attribute with its fixed sizes made to follow, or nothing if it has none. */
export function followingStyle(style: string): string | undefined {
  const last = style
    .split(';')
    .map((part) => /^\s*(font(?:-size)?)\s*:(.*)$/is.exec(part))
    .filter((match) => !!match)
    .pop();
  const size = last && followingFontSize(last[1], last[2]);
  return size ? `${style.replace(/;\s*$/, '')};font-size:${size}` : undefined;
}

/** Less text than this says nothing about a book's main size (picture books). */
const MIN_LETTERS = 500;
const SAMPLES = 600;

/**
 * What to multiply the Size setting by so that the book's main text, the size most of its
 * letters have, is shown at it. 1 where nothing can be measured.
 */
export function bookTextScale(
  htmlContent: string,
  styleSheet: string,
  parentClass: string,
  document: Document
): number {
  // Parsed apart from the page, so no picture loads.
  const { body } = new DOMParser().parseFromString(htmlContent, 'text/html');
  body
    .querySelectorAll('img,svg,video,audio,iframe,style,script,link')
    .forEach((el) => el.remove());

  const texts: { element: Element; letters: number }[] = [];
  const walker = body.ownerDocument.createTreeWalker(body, 4 /* text */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const letters = node.textContent?.trim().length ?? 0;
    const element = node.parentElement;
    if (letters && element && !element.closest('rt,rp')) texts.push({ element, letters });
  }
  if (texts.reduce((sum, text) => sum + text.letters, 0) < MIN_LETTERS) return 1;

  // Under `display: none` the browser works out the styles that are asked for and lays
  // nothing out. Removed again before anything is painted.
  const base = 100;
  const host = document.createElement('div');
  host.className = parentClass;
  host.style.cssText = `display:none;font-size:${base}px;${TEXT_SIZE_VAR}:${base}px`;
  const style = document.createElement('style');
  style.textContent = styleSheet;
  host.append(style, ...Array.from(body.childNodes));
  document.body.append(host);

  const sizes = new Map<number, number>();
  const step = Math.max(1, texts.length / SAMPLES);
  try {
    for (let i = 0; i < texts.length; i += step) {
      const { element, letters } = texts[Math.floor(i)];
      const px = parseFloat(document.defaultView!.getComputedStyle(element).fontSize);
      if (px > 0) sizes.set(px, (sizes.get(px) ?? 0) + letters);
    }
  } finally {
    host.remove();
  }

  const main = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0];
  return main ? Math.min(5, Math.max(0.2, base / main)) : 1;
}
