/** Stage 5's check of the tags the models suggest (stage5/confirm.ts, book-look.ts): shown in the book itself, or no tag. */
import { describe, expect, it } from 'vitest';
import { pickPages, sampleText, type BookLook } from '../src/cleanup/stage5/book-look';
import {
  confirmedOf,
  confirmSpec,
  confirmTags,
  shownBy,
  type ConfirmAnswer,
  type ConfirmEvidence,
} from '../src/cleanup/stage5/confirm';
import { DEFAULT_TAG_LIST, type TagListSetting } from '../src/cleanup/stage5/tag-list';

const list: TagListSetting = {
  ...DEFAULT_TAG_LIST,
  added: [{ group: 'tag', label: '猫', en: 'Cats', hint: 'a cat is a main character' }],
};
const book = (look: BookLook): ConfirmEvidence => ({
  title: '黒猫亭の夜 2',
  series: null,
  description: null,
  look,
  tags: confirmTags(list, 'ja', ['猫', 'fantasy']),
});
const text = book({
  kind: 'text',
  text: '黒猫クロと少女が、小さな村の食堂を切り盛りする。',
  words: 12,
  of: 12,
});
const pages = book({ kind: 'pages', sheets: ['a.jpg'], shown: [[1, 2, 40]], of: 180 });
const spec = confirmSpec('ja');
const answer = (tags: [string, number[], string, boolean][]) =>
  spec.parseAnswer({
    tags: tags.map(([tag, p, words, fits]) => ({ tag, pages: p, words, fits })),
  }) as ConfirmAnswer;

describe('the check of suggested tags', () => {
  it('asks with the names and meanings of Settings, for tags of any list', () => {
    expect(spec.userText(pages)).toContain('猫: a cat is a main character');
    expect(spec.userText(pages)).toContain('1, 2, 40');
    expect(confirmTags(list, 'en', ['猫'])[0].name).toBe('Cats');
    expect(confirmTags(DEFAULT_TAG_LIST, 'ja', ['猫'])).toEqual([]);
    expect(spec.pictures!(pages)).toEqual(['a.jpg']);
    expect(spec.pictures!(text)).toEqual([]);
  });

  it('takes a tag only for a page that was shown, or words that stand in the text shown', () => {
    const on = (e: ConfirmEvidence, p: number[], words: string, fits = true, tag = '猫') =>
      shownBy(answer([[tag, p, words, fits]]), e).has('猫');
    expect(on(pages, [40], 'a black cat')).toBe(true);
    expect(on(pages, [41], 'a black cat')).toBe(false);
    expect(on(pages, [], 'a black cat')).toBe(false);
    expect(on(pages, [40], 'a black cat', false)).toBe(false);
    expect(on(text, [], '「黒猫クロと少女が」')).toBe(true); // punctuation aside
    expect(on(text, [1], '猫のクロは主人公')).toBe(false);
    expect(on(text, [], '猫')).toBe(false); // one letter shows nothing
    expect(on(pages, [1], '', true, '猫: a cat is a main character')).toBe(true);
    expect(on(pages, [1], '', true, '犬')).toBe(false);
  });

  it('needs both models; one without an answer decides nothing', () => {
    const yes = answer([
      ['猫', [1], '', true],
      ['ファンタジー', [2], '', true],
    ]);
    const no = answer([['猫', [2], '', true]]);
    const got = (a: ConfirmAnswer | null, b: ConfirmAnswer | null) =>
      confirmedOf(
        {
          answerOf: ((_: unknown, r: string) => {
            const x = r === 'a' ? a : b;
            return x && { state: 'answered', answer: x };
          }) as never,
        },
        spec,
        ['a', 'b'],
        'k',
        pages,
      );
    expect(got(yes, no)).toEqual(new Set(['猫']));
    expect(got(yes, null)).toBeNull();
  });

  it('shows the start and the rest up to the end, and all of a short book', () => {
    expect(pickPages(5, 24)).toEqual([0, 1, 2, 3, 4]);
    const p = pickPages(200, 24);
    expect(p).toHaveLength(24);
    expect(p.slice(0, 11)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(p.at(-1)).toBe(199);
    const words = Array.from({ length: 1000 }, (_, n) => `w${n}`);
    const s = sampleText(words.join(' '), 160);
    expect(s).toMatchObject({ words: 160, of: 1000 });
    expect(s.text.startsWith('w0 w1 ')).toBe(true);
    expect(s.text.endsWith(' w999')).toBe(true);
    // A language that writes no spaces is cut the same way.
    expect(sampleText('猫が村の食堂で働く'.repeat(500), 160).words).toBe(160);
  });
});
