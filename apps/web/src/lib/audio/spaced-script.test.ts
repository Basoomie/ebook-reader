/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { BLOCK_BREAK } from '$lib/components/book-reader/book-search';
import { spacedDialogue, spacedRanges } from './spaced-script';

const cut = (text: string, max = 400) => {
  const d = [...text.replace(/\n/g, BLOCK_BREAK)];
  return spacedRanges(d, max).map((r) => d.slice(r.start, r.end).join('').trim());
};
const speech = (text: string) => {
  const d = [...text.replace(/\n/g, BLOCK_BREAK)];
  return spacedDialogue(d).map((r) => d.slice(r.start, r.end).join(''));
};

describe('sentences in a language with spaces', () => {
  it.each([
    ['Mr. Smith left. He was late.', ['Mr. Smith left.', 'He was late.']],
    ['“Are you coming?” she asked. “No!”', ['“Are you coming?” she asked.', '“No!”']],
    ['Well… maybe. Really?! Yes.', ['Well… maybe.', 'Really?!', 'Yes.']],
    ['It cost 3.50 at J. R. Hill.', ['It cost 3.50 at J. R. Hill.']],
    ['Chapter One\nIt began', ['Chapter One', 'It began']]
  ])('%s', (text, expected) => {
    expect(cut(text)).toEqual(expected);
  });

  it('cuts a long one after a comma, else between words, and loses nothing', () => {
    expect(cut('one two three, four five six seven', 24)).toEqual([
      'one two three,',
      'four five six seven'
    ]);
    const long = 'word '.repeat(300).trim();
    const parts = cut(long, 100);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join(' ')).toBe(long);
  });
});

describe('dialogue in a language with spaces', () => {
  it.each([
    ['“Come in,” he said. “Sit down.”', ['“Come in,”', '“Sit down.”']],
    ['He said, “Go.”', ['“Go.”']],
    ['She sang the song “Yesterday” for him.', []],
    ['He read the “Times.”', []],
    ['“I began,\n“and I went on.”', ['“I began,', '“and I went on.”']],
    ['"Yes," he said.', ['"Yes,"']],
    ['‘I don’t know,’ she said. It’s the boys’ dog.', ['‘I don’t know,’']],
    ['It’s ‘art’ to him.', []],
    [
      "So I said, 'Call him back. I'd like that.' He was gone.",
      ["'Call him back. I'd like that.'"]
    ],
    ["' That's true. It is 'in thought only,' he knew.", []],
    ["'Cause the twins, Sam 'n Eric, saw 'em.", []],
    ['Bono and Ilies, “Charisma and Mood Contagion,” Science Direct, vol. 17 (2006), 317.', []],
    ['“The Audit.” Columbia Journalism Review. http://www.cjr.org/x.php', []],
    ['Kennedy and Ehrenberg (2000), “Brand users seldom differ,” Report 7.', []],
    ['Meet Bob Smith. “I loved it.” He left Ohio (in 1998).', ['“I loved it.”']],
    ['“Yes, Mr. Darcy.” She left (it was 1998).', ['“Yes, Mr. Darcy.”']],
    ['So said Bob Smith. “It was fun.” Then he left on May 5, 1998.', ['“It was fun.”']],
    ['When we wash our hair, “the part we like,” we think.', []],
    ['“Come,” he said, “and sit.”', ['“Come,”', '“and sit.”']],
    ['“The mine”—his eyes darted—“took me along once.”', ['“took me along once.”']],
    ['He gave me a warm smile—“shall we be off?”', ['“shall we be off?”']],
    [
      'Perhaps,” she ended hopefully, “despair has driven him dotty.”',
      ['“despair has driven him dotty.”']
    ],
    ['"One. "Two." He asked: "Three?" The end.', ['"One. ', '"Two."', '"Three?"']],
    ['ourselves." He rose. "Go," he said.', ['"Go,"']],
    ['"Wait—" he said—"no."', ['"Wait—"', '"no."']],
    ['«Okay boys, hang on to him!»', ['«Okay boys, hang on to him!»']],
    ['Eric Klopack et al., “Social stressors in adults,” Proceedings 119, no. 25 (June 2022).', []],
    ['See Chapter 4, “Wu-wei,” above, pp. 74–98.', []],
    ['His speech: “Kendall—Biographical,” in Tore Frängsmyr, ed., The Nobel Prizes.', []],
    ['She said to him softly, “no.”', ['“no.”']],
    ['It is identified as, e.g., “tr. Watson.”', []],
    ['She whispered, “no.”', ['“no.”']],
    ['They exclaimed “Oh, how lovely!” and left.', ['“Oh, how lovely!”']],
    [
      'The first would say, “I can’t drink now” and the other, “I don’t.”',
      ['“I can’t drink now”', '“I don’t.”']
    ],
    [
      'He recalled him saying, “I asked them. ‘Is there honey nearby.’”',
      ['“I asked them. ‘Is there honey nearby.’”']
    ],
    ['The picture hangs in the alcove.4 “Kyūichi!”', ['“Kyūichi!”']],
    ['It is what he said “in the bank” that matters.', []],
    [
      '11. Maurie Backman, “Work-Related Stress: Is Your Job Making You Sick?” USA Today, February 10, 2018.',
      []
    ],
    [
      'Damian Reeves, et al.: “The Quantcast File System ,” Proceedings of the VLDB , volume 6, pages 1092–1101.',
      []
    ]
  ])('%s', (text, expected) => {
    expect(speech(text)).toEqual(expected);
  });

  it('reads a chapter in one paragraph once, not again for every quote', () => {
    // Counts the characters read: a book like this took minutes when each quote read them all.
    const reads = (times: number) => {
      let n = 0;
      const text = [
        ...'It is, “so called,” and he said, “Go on.” Then, “the rest,” went. '.repeat(times)
      ];

      spacedDialogue(
        new Proxy(text, {
          get(target, key) {
            n += 1;

            return Reflect.get(target, key);
          }
        })
      );

      return n;
    };

    expect(reads(400)).toBeLessThan(reads(200) * 2.2);
  });
});
