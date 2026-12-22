/**
 * More Bookmeter matches' same-title rule (bookmeter-plain.ts): each case is a match of the live
 * list of 2026-12-20 (japanese-library), named by its Calibre id.
 */
import { describe, expect, it } from 'vitest';
import {
  plainFails,
  plainKey,
  trailingLabel,
  withoutImprint,
  type PlainBook,
} from '../src/cleanup/stage4/bookmeter-plain';

const book = (
  title: string,
  authors: string[],
  tags: string[],
  identifiers: Record<string, string> = {},
): PlainBook => ({ title, authors, tags, identifiers });
const hit = (title: string, ...authors: string[]) => ({ title, authors });

describe('the same-title rule: its parts', () => {
  it('folds width, case, spaces and punctuation; a kanji number stays a kanji number', () => {
    expect(plainKey('ＮＥＥＤＬＥＳＳ　４')).toBe('needless4');
    expect(plainKey('史上最強の魔法剣士、Ｆランク冒険者に転生する 5 ～剣聖と魔帝～')).toBe(
      plainKey('史上最強の魔法剣士,Fランク冒険者に転生する5剣聖と魔帝'),
    );
    expect(plainKey('三国志（八）')).not.toBe(plainKey('三国志 (8)'));
  });
  it('sets only a trailing imprint label aside, two at most', () => {
    expect(withoutImprint('NEEDLESS 4 (ヤングジャンプコミックス)')).toBe('NEEDLESS 4');
    expect(withoutImprint('狼と香辛料 (2) (電撃文庫) (Kindle版)')).toBe('狼と香辛料 (2)');
    expect(withoutImprint('エロマンガ先生 (9)')).toBe('エロマンガ先生 (9)');
    expect(withoutImprint('【推しの子】 3 (ヤングジャンプコミックス)')).toBe('【推しの子】 3');
    expect(trailingLabel('NEEDLESS 4 (ヤングジャンプコミックス)')).toBe('ヤングジャンプコミックス');
    expect(trailingLabel('NEEDLESS 4')).toBe('');
  });
});

describe('the same-title rule', () => {
  const needless = book('NEEDLESS 4', ['今井神'], ['マンガ']);
  it('a manga takes its comics-label listing of the same title, number and author (72223)', () => {
    expect(
      plainFails(needless, hit('NEEDLESS 4 (ヤングジャンプコミックス)', '今井 神'), {}),
    ).toBeNull();
  });
  it('another number, another author, or a title with more words is not written', () => {
    expect(plainFails(needless, hit('NEEDLESS 5 (ヤングジャンプコミックス)', '今井 神'), {})).toBe(
      'title',
    );
    expect(plainFails(needless, hit('NEEDLESS 4 (ヤングジャンプコミックス)', '別人'), {})).toBe(
      'author',
    );
    expect(plainFails(needless, hit('NEEDLESS 4 (ヤングジャンプコミックス)'), {})).toBe('author');
    expect(
      plainFails(needless, hit('NEEDLESS 4 特装版 (ヤングジャンプコミックス)', '今井 神'), {}),
    ).toBe('title');
  });
  it('a manga never takes a listing without a comics label; a text book never one with it', () => {
    expect(plainFails(needless, hit('NEEDLESS 4', '今井 神'), {})).toBe('form');
    expect(plainFails(needless, hit('NEEDLESS 4 (集英社文庫)', '今井 神'), {})).toBe('form');
    // 77650: the novel's volume 5 against the manga's (the same title, number and author).
    const novel = book(
      '史上最強の魔法剣士、Fランク冒険者に転生する 5',
      ['柑橘ゆすら'],
      ['ライトノベル'],
    );
    expect(
      plainFails(
        novel,
        hit(
          '史上最強の魔法剣士、Fランク冒険者に転生する 5 (ヤングジャンプコミックス)',
          '柑橘 ゆすら',
        ),
        {},
      ),
    ).toBe('form');
    expect(
      plainFails(
        novel,
        hit('史上最強の魔法剣士、Fランク冒険者に転生する 5 (ダッシュエックス文庫)', '柑橘 ゆすら'),
        {},
      ),
    ).toBeNull();
  });
  it('a book tagged neither way, or both ways, is never written', () => {
    const h = hit('NEEDLESS 4 (ヤングジャンプコミックス)', '今井 神');
    expect(plainFails(book('NEEDLESS 4', ['今井神'], []), h, {})).toBe('form');
    expect(plainFails(book('NEEDLESS 4', ['今井神'], ['画像のみ']), h, {})).toBe('form');
    expect(
      plainFails(
        book('NEEDLESS 4', ['今井神'], ['マンガ', '小説']),
        hit('NEEDLESS 4 (集英社文庫)', '今井 神'),
        {},
      ),
    ).toBe('form');
  });
  it('another split of the work is another title (77010 三国志（八） against 新潮文庫’s (8))', () => {
    const b = book('三国志（八）', ['吉川英治'], ['小説']);
    expect(plainFails(b, hit('三国志(8)(新潮文庫)', '吉川 英治'), {})).toBe('title');
  });
  it('a listing whose store list names another ISBN or BOOK☆WALKER id than the book’s is held', () => {
    const h = hit('NEEDLESS 4 (ヤングジャンプコミックス)', '今井 神');
    const own = book('NEEDLESS 4', ['今井神'], ['マンガ'], { isbn: '9784088770598' });
    expect(plainFails(own, h, { isbn: '9784088770598' })).toBeNull();
    expect(plainFails(own, h, { isbn: '9784088770000' })).toBe('ids');
    const bw = book('NEEDLESS 4', ['今井神'], ['マンガ'], { bookwalker: 'aaa' });
    expect(plainFails(bw, h, { bookwalker: 'bbb' })).toBe('ids');
    expect(plainFails(bw, h, null)).toBeNull();
  });
});
