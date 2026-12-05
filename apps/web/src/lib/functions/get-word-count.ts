/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { isNodeGaiji } from './is-node-gaiji';

/**
 * Word counts for books that count in words (English library, part G; english-library-plan.md
 * section 5, Q14a). A word is what a word processor counts: a run of letters and digits, where
 * an apostrophe or a hyphen between two such runs keeps them one word ("don't", "well-known",
 * "1990s"). Dashes, slashes and other punctuation split words; numbers count as words.
 *
 * The text is the text the reader counts characters in (the same import, the same nodes: no
 * furigana in <rt>, nothing hidden), with a break at every block element and line break so
 * "end</p><p>Start" is two words while "<span>T</span>his" stays one.
 *
 * Version of these rules: the server stores it with every word count and counts every word book
 * again when it changes. Bump it whenever a change here (or to the import) can change a count.
 * It is apart from EPUB_COUNT_VERSION, so a change here never recounts characters.
 */
export const WORD_COUNT_VERSION = 1;

const WORD_RE = /[\p{L}\p{N}\p{M}]+(?:['’ʼ\-‐‑][\p{L}\p{N}\p{M}]+)*/gu;

/** Words in plain text, by the rule above. */
export function countWordsInText(text: string): number {
  let n = 0;
  WORD_RE.lastIndex = 0;
  while (WORD_RE.exec(text)) n++;
  return n;
}

/**
 * The words of plain text, in order, by the rule above (English books part C: stage 3 compares
 * English books by their words). `countWordsInText(text)` is this list's length.
 */
export function wordsInText(text: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  WORD_RE.lastIndex = 0;
  while ((m = WORD_RE.exec(text))) out.push(m[0]);
  return out;
}

/** Elements that start a new line of text (no layout in Node, so by name). */
const BREAKS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'CAPTION',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'IMG',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SVG',
  'TABLE',
  'TD',
  'TH',
  'TR',
  'UL'
]);

function isHidden(node: Node) {
  const el = node as Element;
  return (
    !!el.attributes &&
    !!(el.attributes.getNamedItem('aria-hidden') || el.attributes.getNamedItem('hidden'))
  );
}

/**
 * The text words are counted in: the same nodes getParagraphNodes keeps (no <rt>, nothing hidden),
 * with a line break at every block element, line break and image (a gaiji image too).
 */
export function wordText(root: Node): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        parts.push(child.textContent ?? '');
        continue;
      }
      if (child.nodeType !== 1) continue;
      const name = child.nodeName.toUpperCase();
      if (name === 'RT' || isHidden(child)) continue;
      if (isNodeGaiji(child) || BREAKS.has(name)) {
        parts.push('\n');
        walk(child);
        parts.push('\n');
        continue;
      }
      walk(child);
    }
  };
  walk(root);
  return parts.join('');
}

/** The words of imported book HTML (a container element of the import's output). */
export function countWords(root: Node): number {
  return countWordsInText(wordText(root));
}
