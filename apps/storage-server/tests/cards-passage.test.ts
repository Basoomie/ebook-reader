import { describe, expect, it } from 'vitest';
import type { BookScript, ScriptSentence } from '../src/audio/book-script';
import { CardBook } from '../src/cards/book';
import { cutPassage } from '../src/cards/passage';

/** Chapters of paragraphs, each paragraph a list of sentences. */
function script(chapters: string[][][]): BookScript {
  let position = 0;
  return {
    version: 3,
    characters: 0,
    chapters: chapters.map((ps, index) => ({
      index,
      title: `Chapter ${index}`,
      startCharacter: position,
      characters: 0,
      sentences: ps.flatMap((p) =>
        p.map((text, i): ScriptSentence => {
          const s = { text, reading: text, position, paragraphEnd: i === p.length - 1 };
          position += text.length;
          return s;
        }),
      ),
    })),
  };
}

const book = script([
  [['front matter']],
  [['aaaa', 'aa'], ['bbbbbb'], ['cccccc'], ['dddddd']],
  [['eeeeee'], ['ffffff']],
]);
const texts = (s: BookScript) => new CardBook(s, 'en').chapters.map((c) => c.text);

describe('one passage of a book as a chapter of its own', () => {
  it('starts at the paragraph drawn and keeps the rest of the book around it', () => {
    // Character 7 of the pool's 36 is in the second paragraph of chapter 1.
    const cut = cutPassage(book, [1, 2], 7, 10);
    expect(texts(cut.script)).toEqual([
      'front matter',
      'aaaa aa',
      'bbbbbb\ncccccc',
      'dddddd',
      'eeeeee\nffffff',
    ]);
    expect(cut).toMatchObject({ index: 2, from: 1, characters: 12, paragraphs: 2 });
    // Positions in the book stay what they were.
    expect(new CardBook(cut.script, 'en').find('cccccc', 1)?.position).toBe(
      new CardBook(book, 'en').find('cccccc', 1)?.position,
    );
  });

  it('is filled up from before where the chapter ends, and never runs into the next one', () => {
    expect(texts(cutPassage(book, [1, 2], 23, 10).script)[2]).toBe('cccccc\ndddddd');
    expect(cutPassage(book, [2], 11, 999)).toMatchObject({ index: 2, characters: 12 });
    expect(texts(cutPassage(book, [2], 11, 999).script)).toHaveLength(3);
  });

  it('reaches every paragraph of the pool, wrapping round its length', () => {
    const drawn = Array.from({ length: 36 }, (_, d) => cutPassage(book, [1, 2], d, 1));
    expect(new Set(drawn.map((c) => texts(c.script)[c.index]))).toEqual(
      new Set(['aaaa aa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee', 'ffffff']),
    );
    expect(cutPassage(book, [1, 2], 36, 1).index).toBe(drawn[0].index);
  });
});
