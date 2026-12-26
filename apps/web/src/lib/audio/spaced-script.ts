/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The sentences and the dialogue of a book in a language with spaces between its words, for the
 * voices on the PC (docs/design/audiobook-languages.md section 7b; measured for English). Japanese
 * books never come here: book-script.ts keeps its own rules.
 *
 * Sentences: a full stop ends one by the rule Anki's sentence uses (`isFullStop`: not after an
 * abbreviation or an initial); ! ? … end one only when no small letter follows, so
 * “Are you coming?” she asked. stays one sentence. A sentence over the limit is cut after a
 * comma, semicolon, colon or dash, else between two words, never inside one.
 *
 * Dialogue (a voice of its own when the user chooses one): a quote in “ ” or " " is speech when it
 * opens its paragraph or follows punctuation (He said, “…”), and it ends with punctuation inside
 * or runs on to the paragraph's end. Anything else in quotes is a title or a word quoted (the song
 * “Yesterday”), read by the narrator. In a paragraph without those marks ‘ ’ counts the same way,
 * and without those ' ': the closing mark is also the apostrophe, so it closes only after
 * punctuation. Two things look like speech and aren't (measured on real books, 2026-12-26): an
 * article's title in a list of references, and words taken over inside a sentence (for us, “the
 * part we like,” is…), which start with a small letter with no speech before them.
 *
 * A change here raises the number of the rule (`dialogueRule`, voice-map.ts on the server), so
 * speakers found before are matched to the new quotes by their text.
 */

import { isFullStop } from '$lib/anki/sentence';
import { BLOCK_BREAK, SENTENCE_END } from '$lib/components/book-reader/book-search';

export interface SpacedRange {
  start: number;
  end: number;
  paragraphEnd: boolean;
}

const CLOSERS = /^[)\]"'”’»]$/u;
const SPACE = /\s/u;

/** The index after the sentence that ends at `i`, or -1 when none ends there. */
function endAt(display: string[], i: number): number {
  const mark = SENTENCE_END.has(display[i]);

  if (!mark && !isFullStop(display, i)) return -1;

  let j = i + 1;

  while (j < display.length && (SENTENCE_END.has(display[j]) || display[j] === '.')) j += 1;
  while (j < display.length && CLOSERS.test(display[j])) j += 1;

  if (j >= display.length || display[j] === BLOCK_BREAK) return j;
  if (!SPACE.test(display[j])) return -1;

  let next = j;

  while (next < display.length && SPACE.test(display[next])) next += 1;

  return mark && /\p{Ll}/u.test(display[next] ?? '') ? -1 : j;
}

function cutLong(range: SpacedRange, display: string[], max: number): SpacedRange[] {
  const out: SpacedRange[] = [];
  let a = range.start;

  while (range.end - a > max) {
    let pause = -1;
    let space = -1;

    for (let k = a + max - 1; k > a + Math.floor(max / 3) && pause < 0; k -= 1) {
      if (!SPACE.test(display[k])) continue;
      if (space < 0) space = k + 1;
      if (/[,;:—–]/u.test(display[k - 1])) pause = k + 1;
    }

    const cut = pause > 0 ? pause : space > 0 ? space : a + max;

    out.push({ start: a, end: cut, paragraphEnd: false });
    a = cut;
  }

  out.push({ start: a, end: range.end, paragraphEnd: range.paragraphEnd });

  return out;
}

/** The sentences of one text index's display characters. */
export function spacedRanges(display: string[], max: number): SpacedRange[] {
  const out: SpacedRange[] = [];
  let start = 0;
  let i = 0;

  while (i < display.length) {
    if (display[i] === BLOCK_BREAK) {
      out.push(...cutLong({ start, end: i, paragraphEnd: true }, display, max));
      i += 1;
      start = i;
      continue;
    }

    const end = endAt(display, i);

    if (end < 0) {
      i += 1;
      continue;
    }

    const last = end >= display.length || display[end] === BLOCK_BREAK;

    out.push(...cutLong({ start, end, paragraphEnd: last }, display, max));
    i = last ? end + 1 : end;
    start = i;
  }

  if (start < display.length) {
    out.push(...cutLong({ start, end: display.length, paragraphEnd: true }, display, max));
  }

  return out;
}

const ENDS_SPEECH = /[.,!?…—–\-;:]/u;
const BEFORE_SPEECH = /[.,!?…—–\-;:)”"’]/u;

const YEAR = '(?:1[5-9]|20)\\d\\d';
/** What stands before a title in a list of references: an author's name, a year or a bracket. */
const AUTHOR_BEFORE = new RegExp(`(?:\\p{Lu}[\\p{L}.’'-]*|${YEAR}[a-z]?|[)\\]])[.,:]\\s*$`, 'u');
const YEAR_BEFORE = new RegExp(`\\(${YEAR}[a-z]?\\)[.,:]\\s*$`, 'u');
/** What follows it: where it was printed. */
const SOURCE_AFTER = new RegExp(
  `\\([^()]*\\b${YEAR}\\b[^()]*\\)|, ${YEAR}\\b|https?:|www\\.|\\bvol\\.|\\bno\\. ?\\d|\\bpp?\\. ?\\d|\\d ?\\(\\d|\\d: ?\\d`,
  'iu'
);
/** Words that tell a story, so no list of references. */
const NARRATION = /\b(?:I|he|she|it|we|they|you|his|her|their|was|were|had|is|are|has|did)\b/iu;
const SAID =
  /\b(?:said|says?|saying|asked|whispered|shouted|muttered|replied|cried|murmured)[,:]?\s*$/iu;

/** Whether a quote is the title of an article in a list of references. */
function isReference(before: string, quote: string, after: string): boolean {
  if (!/[.,]$/u.test(quote) || /\bI\b/u.test(quote)) return false;
  if (!/^\s*(?:in\b|[\p{Lu}(*\d])/u.test(after)) return false;
  if (YEAR_BEFORE.test(before)) return true;

  const source = SOURCE_AFTER.exec(after.slice(0, 200));

  if (!source || NARRATION.test(after.slice(0, source.index))) return false;

  const titled = quote.split(/\s+/u).every((w) => w.length < 5 || !/^\p{Ll}/u.test(w));

  return AUTHOR_BEFORE.test(before) || (titled && !/\p{L}/u.test(before));
}

/** The dialogue of one paragraph [p0, p1): spans of display characters, quote marks included. */
function paragraphQuotes(display: string[], p0: number, p1: number) {
  const out: { start: number; end: number }[] = [];
  let curly = false;
  let straight = false;
  let single = false;

  for (let k = p0; k < p1; k += 1) {
    if (display[k] === '“') curly = true;
    else if (display[k] === '"') straight = true;
    else if (display[k] === '‘') single = true;
  }

  const open = curly ? '“' : straight ? '"' : single ? '‘' : "'";
  const close = curly ? '”' : straight ? '"' : single ? '’' : "'";
  // ‘ ’ and ' ' are apostrophes too.
  const apostrophe = open === '‘' || open === "'";
  const text = (from: number, to: number) => display.slice(from, to).join('');
  let k = p0;

  while (k < p1) {
    // An opening ' stands right before a word, never inside or after one.
    if (
      display[k] !== open ||
      (open === "'" &&
        ((k > p0 && !/[\s([—–“-]/u.test(display[k - 1])) || SPACE.test(display[k + 1] ?? ' ')))
    ) {
      k += 1;
      continue;
    }

    let c = k + 1;

    while (
      c < p1 &&
      !(display[c] === close && (!apostrophe || ENDS_SPEECH.test(display[c - 1] ?? '')))
    ) {
      c += 1;
    }

    const closed = c < p1;

    // ’Tis and the like, or a quoted word: no closing mark after punctuation.
    if (!closed && apostrophe) {
      k += 1;
      continue;
    }

    let b = k - 1;

    while (b >= p0 && SPACE.test(display[b])) b -= 1;

    const before = text(p0, k);
    // Words taken over inside a sentence, not the rest of a speech (“Come,” he said, “and sit.”).
    const takenOver =
      b >= p0 && !out.length && /\p{Ll}/u.test(display[k + 1] ?? '') && !SAID.test(before);

    if (
      (b < p0 || BEFORE_SPEECH.test(display[b])) &&
      (!closed || ENDS_SPEECH.test(display[c - 1])) &&
      !takenOver &&
      !(closed && isReference(before, text(k + 1, c), text(c + 1, p1)))
    ) {
      out.push({ start: k, end: closed ? c + 1 : p1 });
    }

    k = c + 1;
  }

  return out;
}

/** The dialogue in one text index's display characters, paragraph by paragraph. */
export function spacedDialogue(display: string[]): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let p0 = 0;

  for (let i = 0; i <= display.length; i += 1) {
    if (i === display.length || display[i] === BLOCK_BREAK) {
      out.push(...paragraphQuotes(display, p0, i));
      p0 = i + 1;
    }
  }

  return out;
}
