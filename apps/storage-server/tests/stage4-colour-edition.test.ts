import { describe, expect, it } from 'vitest';
import {
  colourEditionsOf,
  holdOtherColourEdition,
  OTHER_COLOUR_EDITION_REASON,
  type Stage4Proposal,
} from '../src/cleanup/stage4/proposals';

const p = (field: Stage4Proposal['field'], old: unknown, nu: unknown): Stage4Proposal => ({
  field,
  old,
  new: nu,
  class: 'auto',
  source: 'ai:both_models',
  reason: null,
});

describe('stage 4: a record of another colour edition', () => {
  it('reads colour and black-and-white edition marks, not words that only contain カラー', () => {
    expect([...colourEditionsOf('To LOVEる―とらぶる―ダークネス カラー版 1')]).toEqual(['colour']);
    expect([...colourEditionsOf('ノ・ゾ・キ・ア・ナ フルカラー')]).toEqual(['colour']);
    expect([...colourEditionsOf('桜色キャンバス【フルカラー】')]).toEqual(['colour']);
    expect([...colourEditionsOf('天上天下 モノクロ版')]).toEqual(['mono']);
    expect([...colourEditionsOf('三ツ星カラーズ 1')]).toEqual([]);
    expect([...colourEditionsOf('カラーズ')]).toEqual([]);
  });

  it('holds the title, series, description, cover and ids of the カラー版 for an ordinary volume (the live case)', () => {
    const out = [
      p('title', 'To LOVEる ダークネス 1', 'To LOVEる―とらぶる―ダークネス カラー版 1'),
      p('authors', ['矢吹健太朗'], ['矢吹健太朗', '長谷見沙貴']),
      p(
        'series',
        { name: 'To LOVEる ダークネス', index: 1 },
        { name: 'To LOVEる―とらぶる―ダークネス カラー版', index: 1 },
      ),
      p('description', null, '【デジタル着色によるフルカラー版！】リトのトラブルな日常が…'),
      p('identifiers', {}, { bookwalker: 'x' }),
    ];
    holdOtherColourEdition(out, ['To LOVEる ダークネス 1', null]);
    const by = Object.fromEntries(out.map((x) => [x.field, x]));
    for (const f of ['title', 'series', 'description', 'identifiers']) {
      expect(by[f].class).toBe('review');
      expect(by[f].reason).toBe(OTHER_COLOUR_EDITION_REASON);
    }
    // The people are the same in both editions.
    expect(by.authors.class).toBe('auto');
  });

  it('holds a title that alone adds the mark (volume 9: its series kept the ordinary name)', () => {
    const out = [p('title', 'To LOVEる ダークネス 9', 'To LOVEる―とらぶる―ダークネス カラー版 9')];
    holdOtherColourEdition(out, ['To LOVEる ダークネス 9', null]);
    expect(out[0].class).toBe('review');
  });

  it('keeps the カラー版 automatic when the book’s own names carry it (the colour volumes)', () => {
    const out = [
      p('title', 'To LOVEる ダークネス カラー版 3', 'To LOVEる―とらぶる―ダークネス カラー版 3'),
      p(
        'series',
        { name: 'To LOVEる ダークネス', index: 3 },
        { name: 'To LOVEる―とらぶる―ダークネス カラー版', index: 3 },
      ),
    ];
    holdOtherColourEdition(out, ['To LOVEる ダークネス カラー版 3', null]);
    expect(out.every((x) => x.class === 'auto')).toBe(true);
  });

  it('keeps a series mark the file’s own title carries, and a series Calibre already names so', () => {
    const a = [p('series', null, { name: '義妹がどうやらヤンデレだった話(カラー版)', index: 2 })];
    holdOtherColourEdition(a, [
      '義妹がどうやらヤンデレだった話 2',
      '義妹がどうやらヤンデレだった話(カラー版) 2',
    ]);
    expect(a[0].class).toBe('auto');
    const b = [
      p('title', 'ノゾキアナ 3', 'ノ・ゾ・キ・ア・ナ フルカラー 3'),
      p(
        'series',
        { name: 'ノ・ゾ・キ・ア・ナ フルカラー', index: 3 },
        { name: 'ノ・ゾ・キ・ア・ナ フルカラー', index: 3 },
      ),
    ];
    holdOtherColourEdition(b, ['ノゾキアナ 3', null]);
    expect(b[0].class).toBe('auto');
  });

  it('holds a black-and-white mark for a book named as the colour edition', () => {
    const out = [
      p('title', 'To LOVEる ダークネス 11', 'To LOVEる―とらぶる―ダークネス モノクロ版 11'),
    ];
    holdOtherColourEdition(out, ['To LOVEる ダークネス 11', null]);
    expect(out[0].class).toBe('review');
  });

  it('changes nothing without a new edition mark, and leaves proposals already in review', () => {
    const out = [
      p('title', 'ドラえもん 9', 'ドラえもん（9）'),
      { ...p('description', null, 'x'), class: 'review' as const, reason: 'other' },
    ];
    holdOtherColourEdition(out, ['ドラえもん 9', null]);
    expect(out[0].class).toBe('auto');
    expect(out[1].reason).toBe('other');
  });
});
