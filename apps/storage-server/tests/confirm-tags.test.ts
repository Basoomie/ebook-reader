/** Stage 5's check of the tags the models suggest (stage5/confirm.ts): words that stand in the text, or no tag. */
import { describe, expect, it } from 'vitest';
import {
  confirmedOf,
  confirmEvidence,
  confirmSpec,
  confirmTags,
  shownBy,
  type ConfirmAnswer,
} from '../src/cleanup/stage5/confirm';
import { DEFAULT_TAG_LIST, type TagListSetting } from '../src/cleanup/stage5/tag-list';

const list: TagListSetting = {
  ...DEFAULT_TAG_LIST,
  added: [{ group: 'tag', label: '猫', en: 'Cats', hint: 'a cat is a main character' }],
};
const book = {
  title: '黒猫亭の夜 2',
  description: '小さな村の食堂で、黒猫クロと少女が店を切り盛りする。',
};
const e = confirmEvidence(book, confirmTags(list, 'ja', ['猫', 'fantasy']))!;
const spec = confirmSpec('ja');
const answer = (tags: [string, string, boolean][]) =>
  spec.parseAnswer({
    tags: tags.map(([tag, words, shows]) => ({ tag, words, shows })),
  }) as ConfirmAnswer;

describe('the check of suggested tags', () => {
  it('asks with the names and meanings of Settings, for tags of any list', () => {
    const text = spec.userText(e);
    expect(text).toContain('猫: a cat is a main character');
    expect(text).toContain('ファンタジー');
    expect(confirmTags(list, 'en', ['猫'])[0].name).toBe('Cats');
    // A tag taken off the list is not asked about; nothing to ask = no question.
    expect(confirmEvidence(book, confirmTags(DEFAULT_TAG_LIST, 'ja', ['猫']))).toBeNull();
  });

  it('takes a tag only for words that stand in the title or description', () => {
    const ok = (words: string, shows = true) =>
      shownBy(answer([['猫', words, shows]]), e).has('猫');
    expect(ok('黒猫クロと少女が店を切り盛りする')).toBe(true);
    expect(ok('「黒猫クロ」')).toBe(true); // punctuation aside
    expect(ok('猫のクロは主人公')).toBe(false); // not in the text
    expect(ok('黒猫クロ', false)).toBe(false);
    expect(ok('猫')).toBe(false); // one letter shows nothing
    expect(ok('')).toBe(false);
    expect(ok('亭の夜2小さな村')).toBe(false); // the title's end joined to the text
    // Named with its meaning, as the question lists it (the models do so more often than not).
    expect(
      shownBy(answer([['猫: a cat is a main character', '黒猫クロ', true]]), e).has('猫'),
    ).toBe(true);
    expect(shownBy(answer([['猫: another meaning', '黒猫クロ', true]]), e).size).toBe(0);
    expect(shownBy(answer([['犬', '黒猫クロ', true]]), e).size).toBe(0);
  });

  it('needs both models; one without an answer decides nothing', () => {
    const yes = answer([
      ['猫', '黒猫クロ', true],
      ['ファンタジー', '小さな村', true],
    ]);
    const no = answer([
      ['猫', '黒猫クロ', true],
      ['ファンタジー', '', false],
    ]);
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
        e,
      );
    expect(got(yes, no)).toEqual(new Set(['猫']));
    expect(got(yes, null)).toBeNull();
  });
});
