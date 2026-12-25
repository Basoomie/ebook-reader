/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The words of one matched line of a book written with spaces, from the pieces Match left of it:
 * the spaces around italics are inside the pieces, and a line that runs on into the next
 * paragraph gets a space there.
 */
export function spacedLineText(pieces: Element[]): string {
  const block = (piece: Element) => piece.closest('p,div,li,h1,h2,h3,h4,h5,h6,blockquote,td,dd,dt');
  let text = '';
  pieces.forEach((piece, n) => {
    if (n && block(pieces[n - 1]) !== block(piece)) text += ' ';
    text += piece.textContent ?? '';
  });
  return text.replace(/\s+/g, ' ').trim();
}
