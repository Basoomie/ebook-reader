/**
 * Anki cards from a book, the measuring step only: one passage of a book as a chapter of its own.
 *
 * A test of a new book needs a few cards from every step, not a chapter's worth. The passage is
 * drawn by the book file's own hash, so nobody chooses it and the same file always gives the same
 * one. The rest of its chapter stays in the book as the chapters before and after it: the steps
 * that look through the whole book still see all of it.
 */
import type { BookScript, ScriptChapter, ScriptSentence } from '../audio/book-script';

/** The characters of a paragraph as the draw counts them. */
const length = (p: ScriptSentence[]) => p.reduce((n, s) => n + s.text.length, 0);

function paragraphs(c: ScriptChapter): ScriptSentence[][] {
  const out: ScriptSentence[][] = [];
  let open = true;
  for (const s of c.sentences) {
    if (open) out.push([]);
    out[out.length - 1].push(s);
    open = s.paragraphEnd;
  }
  return out;
}

export interface CutPassage {
  script: BookScript;
  /** The passage's place among the new script's chapters. */
  index: number;
  /** The chapter it was drawn from, in the book's own order. */
  from: number;
  title: string;
  characters: number;
  paragraphs: number;
}

/**
 * `draw` (any whole number, from the file's hash) picks one character of the pool's chapters put
 * end to end. The passage starts at the paragraph holding it and takes whole paragraphs until it
 * has `atLeast` characters; where the chapter ends first, the paragraphs before it are added.
 */
export function cutPassage(
  script: BookScript,
  pool: number[],
  draw: number,
  atLeast: number,
): CutPassage {
  const chapters = pool.map((i) => ({ i, ps: paragraphs(script.chapters[i]) }));
  const total = chapters.reduce((n, c) => n + c.ps.reduce((m, p) => m + length(p), 0), 0);
  if (!total) throw new Error('the chapters to draw from have no text');
  let at = draw % total;
  for (const { i, ps } of chapters) {
    for (let k = 0; k < ps.length; k++) {
      if (at >= length(ps[k])) {
        at -= length(ps[k]);
        continue;
      }
      let first = k;
      let end = k;
      let size = 0;
      while (size < atLeast && end < ps.length) size += length(ps[end++]);
      while (size < atLeast && first > 0) size += length(ps[--first]);
      const c = script.chapters[i];
      const piece = (part: ScriptSentence[][]): ScriptChapter | null =>
        part.length
          ? {
              ...c,
              startCharacter: part[0][0].position,
              characters: length(part.flat()),
              sentences: part.flat(),
            }
          : null;
      const before = piece(ps.slice(0, first));
      const passage = piece(ps.slice(first, end))!;
      const after = piece(ps.slice(end));
      const all = [
        ...script.chapters.slice(0, i),
        ...(before ? [before] : []),
        passage,
        ...(after ? [after] : []),
        ...script.chapters.slice(i + 1),
      ];
      return {
        script: { ...script, chapters: all.map((x, index) => ({ ...x, index })) },
        index: i + (before ? 1 : 0),
        from: i,
        title: c.title,
        characters: size,
        paragraphs: end - first,
      };
    }
  }
  throw new Error('the draw is outside the chapters');
}
