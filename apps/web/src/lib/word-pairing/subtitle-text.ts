/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * A subtitle file made by speech recognition, with the book's own words put in: each line that
 * is in the book reads as the book does, any other keeps what was heard. Times, numbers and
 * order stay (docs/design/audiobook-languages.md section 4g).
 */
import { placeLines } from './pair-words';

const TIMES = /^\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/;

export interface BookWordsInSubtitles {
  srt: string;
  lines: number;
  /** Lines that now read as the book does. */
  inBook: number;
}

export function putBookWordsIn(srt: string, bookText: string): BookWordsInSubtitles {
  const rows = srt.replace(/^\uFEFF/, '').split(/\r?\n/);
  // A line's words run from its times to the next empty row.
  const cues: { from: number; to: number; text: string }[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (!TIMES.test(rows[i])) continue;
    let to = i + 1;
    while (to < rows.length && rows[to].trim() && !TIMES.test(rows[to])) to += 1;
    cues.push({ from: i + 1, to, text: rows.slice(i + 1, to).join(' ') });
    i = to - 1;
  }
  const places = placeLines(
    cues.map((c) => c.text),
    bookText
  );
  let inBook = 0;
  for (let n = cues.length - 1; n >= 0; n -= 1) {
    const place = places[n];
    if (!place) continue;
    inBook += 1;
    const words = bookText.slice(place.start, place.end).replace(/\s+/g, ' ').trim();
    rows.splice(cues[n].from, cues[n].to - cues[n].from, words);
  }
  return { srt: rows.join('\n'), lines: cues.length, inBook };
}
