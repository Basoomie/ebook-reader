/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Lines up what a recording says with a book's text, word by word (audiobooks in several
 * languages, docs/design/audiobook-languages.md sections 4e and 4g). For languages written with
 * spaces between words; Japanese keeps SubPlz and whispersync's own matcher.
 *
 * 1. Runs of words that occur once in both texts are fixed points; the longest chain of them
 *    in the same order in both is kept. Between two fixed points the same is done again with
 *    shorter runs.
 * 2. The short stretches left are lined up word by word, a misheard word against the word that
 *    looks most like it.
 * 3. A line is placed when enough of its words sit together in the book; a few badly heard
 *    lines between two placed ones take the book's words between them when these sound alike.
 *
 * Pure: no DOM, no files. Time grows with the length of the texts, not with their product.
 */

export interface Word {
  /** The word as compared: lower case, no accents, no apostrophes. */
  key: string;
  start: number;
  end: number;
}

/** A line's place in the book's text, [start, end) in characters. */
export interface Place {
  start: number;
  end: number;
}

/** Runs tried for fixed points, longest first. */
const RUNS = [5, 3, 2, 1];
/** A stretch is lined up word by word up to this many word pairs. */
const MAX_CELLS = 2_000_000;
/** Words less alike than this are never lined up with each other. */
const MIN_ALIKE = 0.5;
/** At least this share of a line's words has to be found (a word half alike counts half). */
export const MIN_FOUND = 0.6;
/** Badly heard lines between two placed ones: at most this many words, and letters this alike. */
const MAX_BETWEEN = 25;
const MIN_BETWEEN_ALIKE = 0.6;

const WORD = /[\p{L}\p{N}\p{M}]+(?:['’ʼ][\p{L}\p{N}\p{M}]+)*/gu;

export function wordsOf(text: string): Word[] {
  const out: Word[] = [];
  for (const m of text.matchAll(WORD)) {
    const key = m[0]
      .normalize('NFKD')
      .replace(/[\p{M}'’ʼ]/gu, '')
      .toLowerCase();
    if (key) out.push({ key, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** How alike two words are, 0-1 (1 minus the letters to change, over the longer word). */
export function alike(a: string, b: string): number {
  if (a === b) return 1;
  const longer = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) / longer < MIN_ALIKE) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1)
      );
    }
    row = next;
  }
  return 1 - row[b.length] / longer;
}

/** Where each run of `n` words starts, or -1 when it occurs more than once. */
function onceOnly(words: string[], from: number, to: number, n: number): Map<string, number> {
  const at = new Map<string, number>();
  for (let i = from; i + n <= to; i += 1) {
    const run = words.slice(i, i + n).join(' ');
    at.set(run, at.has(run) ? -1 : i);
  }
  return at;
}

/** The longest chain of pairs rising on both sides (`pairs` rises on the first). */
function longestChain(pairs: [number, number][]): [number, number][] {
  const tails: number[] = [];
  const before = new Array<number>(pairs.length).fill(-1);
  pairs.forEach(([, b], n) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[tails[mid]][1] < b) low = mid + 1;
      else high = mid;
    }
    if (low) before[n] = tails[low - 1];
    tails[low] = n;
  });
  const chain: [number, number][] = [];
  for (let n = tails.length ? tails[tails.length - 1] : -1; n >= 0; n = before[n]) {
    chain.push(pairs[n]);
  }
  return chain.reverse();
}

/** For each spoken word, the book word it is lined up with, or -1. */
export function lineUp(spoken: string[], book: string[]): Int32Array {
  const to = new Int32Array(spoken.length).fill(-1);
  const work: [number, number, number, number, number][] = [[0, spoken.length, 0, book.length, 0]];

  while (work.length) {
    const stretch = work.pop()!;
    let [s0, s1, b0, b1] = stretch;
    const level = stretch[4];
    // Equal words at both edges need no search (only beside a fixed point or an edge).
    if (level > 0) {
      while (s0 < s1 && b0 < b1 && spoken[s0] === book[b0]) to[s0++] = b0++;
      while (s1 > s0 && b1 > b0 && spoken[s1 - 1] === book[b1 - 1]) to[--s1] = --b1;
    }
    if (s0 >= s1 || b0 >= b1) continue;
    // Short stretches: word by word, which also places the misheard words.
    if (level > 0 && (s1 - s0) * (b1 - b0) <= 40_000) {
      wordByWord(spoken, book, s0, s1, b0, b1, to);
      continue;
    }
    let next = level;
    let chain: [number, number][] = [];
    while (next < RUNS.length && !chain.length) {
      const n = RUNS[next];
      const a = onceOnly(spoken, s0, s1, n);
      const b = onceOnly(book, b0, b1, n);
      const pairs: [number, number][] = [];
      for (const [run, i] of a) {
        const j = b.get(run);
        if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j]);
      }
      chain = longestChain(pairs.sort((x, y) => x[0] - y[0]));
      if (!chain.length) next += 1;
    }
    if (!chain.length) {
      if ((s1 - s0) * (b1 - b0) <= MAX_CELLS) wordByWord(spoken, book, s0, s1, b0, b1, to);
      continue;
    }
    const n = RUNS[next];
    let s = s0;
    let b = b0;
    for (const [i, j] of chain) {
      if (i < s || j < b) {
        // Runs that overlap the one before go on with it only on the same diagonal.
        if (i - s !== j - b) continue;
      } else if (i > s && j > b) work.push([s, i, b, j, next + 1]);
      for (let k = 0; k < n; k += 1) to[i + k] = j + k;
      s = i + n;
      b = j + n;
    }
    if (s < s1 && b < b1) work.push([s, s1, b, b1, next + 1]);
  }
  return to;
}

/** Lines up two short stretches: the most alike words in order, neighbours preferred. */
function wordByWord(
  spoken: string[],
  book: string[],
  s0: number,
  s1: number,
  b0: number,
  b1: number,
  to: Int32Array
): void {
  const rows = s1 - s0;
  const cols = b1 - b0;
  const width = cols + 1;
  const step = new Uint8Array((rows + 1) * width); // 1 = pair, 2 = skip spoken, 3 = skip book
  let above = new Float32Array(width);
  let abovePaired = new Uint8Array(width);
  for (let i = 1; i <= rows; i += 1) {
    const here = new Float32Array(width);
    const herePaired = new Uint8Array(width);
    for (let j = 1; j <= cols; j += 1) {
      const like = alike(spoken[s0 + i - 1], book[b0 + j - 1]);
      let best = above[j];
      let how = 2;
      if (here[j - 1] > best) {
        best = here[j - 1];
        how = 3;
      }
      if (like >= MIN_ALIKE) {
        const score = above[j - 1] + like + (abovePaired[j - 1] ? 0.3 : 0);
        if (score >= best) {
          best = score;
          how = 1;
        }
      }
      here[j] = best;
      herePaired[j] = how === 1 ? 1 : 0;
      step[i * width + j] = how;
    }
    above = here;
    abovePaired = herePaired;
  }
  for (let i = rows, j = cols; i > 0 && j > 0; ) {
    const how = step[i * width + j];
    if (how === 1) {
      to[s0 + i - 1] = b0 + j - 1;
      i -= 1;
      j -= 1;
    } else if (how === 2) i -= 1;
    else j -= 1;
  }
}

interface Range {
  /** Book words [first, last]. */
  first: number;
  last: number;
  /** The line's spoken words before the first and after the last word found. */
  before: number;
  after: number;
}

/** The largest group of a line's found words that sits together in the book, or null. */
function rangeOf(
  line: string[],
  places: Int32Array,
  from: number,
  book: string[],
  minFound: number
): Range | null {
  const n = line.length;
  const room = Math.ceil(n * 1.5) + 3;
  let best: { score: number; i: number; k: number } | null = null;
  for (let i = 0; i < n; i += 1) {
    if (places[from + i] < 0) continue;
    let score = 0;
    let last = i;
    for (let k = i; k < n; k += 1) {
      const at = places[from + k];
      if (at < 0) continue;
      if (at - places[from + i] >= room) break;
      const like = alike(line[k], book[at]);
      score += like === 1 ? 1 : 0.5;
      last = k;
    }
    if (!best || score > best.score) best = { score, i, k: last };
    if (score >= n - i - 1) break;
  }
  if (!best || best.score < minFound * n) return null;
  return {
    first: places[from + best.i],
    last: places[from + best.k],
    before: best.i,
    after: n - 1 - best.k
  };
}

/**
 * Each line's place in `text`, or null for a line that isn't in it. In order, never overlapping.
 * `minFound`: the share of a line's words that must sit together in the book.
 */
export function placeLines(lines: string[], text: string, minFound = MIN_FOUND): (Place | null)[] {
  const book = wordsOf(text);
  const bookKeys = book.map((w) => w.key);
  const lineKeys = lines.map((l) => wordsOf(l).map((w) => w.key));
  const spoken = lineKeys.flat();
  const to = lineUp(spoken, bookKeys);

  const ranges: (Range | null)[] = [];
  let from = 0;
  let reached = -1;
  for (const keys of lineKeys) {
    const range = keys.length ? rangeOf(keys, to, from, bookKeys, minFound) : null;
    from += keys.length;
    if (range && range.first > reached) {
      ranges.push(range);
      reached = range.last;
    } else ranges.push(null);
  }

  fillBetween(ranges, lineKeys, bookKeys);
  return ranges.map((r) => (r ? placeOf(r, book, text) : null));
}

/** The letters heard after the last word found of one placed line and before the first of the next. */
function heardBetween(
  lineKeys: string[][],
  from: number,
  to: number,
  left: Range,
  right: Range
): string {
  const words = lineKeys[from].slice(lineKeys[from].length - left.after);
  for (let k = from + 1; k < to; k += 1) words.push(...lineKeys[k]);
  words.push(...lineKeys[to].slice(0, right.before));
  return words.join('');
}

/** Gives the book's words between two placed lines to the words there that were misheard. */
function fillBetween(ranges: (Range | null)[], lineKeys: string[][], book: string[]): void {
  let previous = -1;
  for (let n = 0; n < ranges.length; n += 1) {
    const right = ranges[n];
    if (!right) continue;
    const left = previous >= 0 ? ranges[previous]! : null;
    let free = right.first - (left ? left.last : -1) - 1;
    if (left && free > 0) {
      const between = [];
      for (let k = previous + 1; k < n; k += 1) if (lineKeys[k].length) between.push(k);
      const missing = between.reduce((sum, k) => sum + lineKeys[k].length, 0);
      const heard = left.after + missing + right.before;
      if (
        missing > 0 &&
        missing <= MAX_BETWEEN &&
        free <= MAX_BETWEEN * 2 &&
        alike(
          heardBetween(lineKeys, previous, n, left, right),
          book.slice(left.last + 1, right.first).join('')
        ) >= MIN_BETWEEN_ALIKE
      ) {
        // As many words in the book as were said: the lines between are these words.
        let at = left.last + 1;
        const scale = free / heard;
        const take = (count: number) => Math.round(count * scale);
        const tail = Math.min(free, take(left.after));
        left.last += tail;
        at += tail;
        const head = Math.min(right.first - at, take(right.before));
        right.first -= head;
        const end = right.first;
        let rest = missing;
        for (const k of between) {
          const words = Math.min(
            end - at,
            k === between[between.length - 1]
              ? end - at
              : Math.max(1, Math.round(((end - at) * lineKeys[k].length) / rest))
          );
          rest -= lineKeys[k].length;
          if (words <= 0) continue;
          ranges[k] = { first: at, last: at + words - 1, before: 0, after: 0 };
          at += words;
        }
      } else {
        const tail = Math.min(free, left.after);
        left.last += tail;
        free -= tail;
        right.first -= Math.min(free, right.before);
      }
    }
    previous = n;
  }
}

const OPENING = /[\p{Ps}\p{Pi}"'¿¡]/u;

/** The words' characters, with the punctuation that belongs to them. */
function placeOf(range: Range, book: Word[], text: string): Place {
  let { start } = book[range.first];
  let { end } = book[range.last];
  const floor = range.first ? book[range.first - 1].end : 0;
  const ceiling = range.last + 1 < book.length ? book[range.last + 1].start : text.length;
  while (start > floor && OPENING.test(text[start - 1])) start -= 1;
  while (end < ceiling && /\S/.test(text[end])) end += 1;
  // An opening mark right before the next word is that word's ("He said, “Go").
  if (end === ceiling && ceiling < text.length) {
    while (end > book[range.last].end && OPENING.test(text[end - 1])) end -= 1;
  }
  return { start, end };
}
