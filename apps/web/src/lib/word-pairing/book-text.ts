/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * A book's text for word pairing, with where each piece of it stands in the page: the text
 * whispersync matches (no <rt>, no <rp>), with a line break where a new block starts so
 * "end</p><p>Start" is two words while "<b>T</b>his" stays one.
 */

/** Elements inside a line of text; any other element starts and ends one. */
const INLINE = new Set(
  (
    'A ABBR ACRONYM B BDI BDO BIG CITE CODE DFN EM FONT I INS KBD MARK Q RB RUBY S SAMP SMALL ' +
    'SPAN STRIKE STRONG TIME TT U VAR WBR'
  ).split(' ')
);
const NOT_TEXT = new Set(['RT', 'RP', 'SCRIPT', 'STYLE', 'TEMPLATE']);

export interface TextPiece {
  node: Text;
  /** Where the piece starts in the whole text. */
  at: number;
}

export interface BookText {
  text: string;
  pieces: TextPiece[];
}

/** `startsAt` leaves out everything before the first text it accepts (Match's start point). */
export function bookTextOf(root: Node, startsAt?: (node: Text) => boolean): BookText {
  const pieces: TextPiece[] = [];
  const parts: string[] = [];
  let at = 0;
  let started = !startsAt;
  let atBreak = true;

  const breakLine = () => {
    if (atBreak) return;
    parts.push('\n');
    at += 1;
    atBreak = true;
  };
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      if (!started) started = startsAt!(node as Text);
      const text = node.nodeValue ?? '';
      if (!started || !text) return;
      pieces.push({ node: node as Text, at });
      parts.push(text);
      at += text.length;
      atBreak = false;
      return;
    }
    if (node.nodeType !== 1 && node !== root) return;
    const name = node.nodeName.toUpperCase();
    if (NOT_TEXT.has(name)) return;
    const block = !INLINE.has(name);
    if (block) breakLine();
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    if (block) breakLine();
  };
  visit(root);
  return { text: parts.join(''), pieces };
}
