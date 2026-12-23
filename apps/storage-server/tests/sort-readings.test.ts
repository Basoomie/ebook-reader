/**
 * Sort readings kept by the cleanup's own title and authors writes (2026-12-23,
 * sort-readings.ts): only a reading proven right for the new value stays.
 */
import { describe, expect, it } from 'vitest';
import {
  isReading,
  kanaInOrder,
  keptReadingForAuthors,
  keptReadingForTitle,
  numbersAgree,
} from '../src/cleanup/sort-readings';

describe('sort readings', () => {
  it('a reading is katakana, not a file-name sort', () => {
    expect(isReading('トナリノセキノモトアイドル002')).toBe(true);
    expect(isReading('アキヤママサト & フセヤスカズ')).toBe(true);
    expect(isReading('判断力」の磨き方 (PHPビジネス新書) - 和田秀樹')).toBe(false);
    expect(isReading('Michael Fogus')).toBe(false);
    expect(isReading('')).toBe(false);
  });

  it("keeps a title's reading over a cosmetic change only, and only one that reads its kana", () => {
    const r = 'ダークエルフノモリトナレ003ゲンダイテンセイセンソウ';
    expect(
      keptReadingForTitle(
        'ダークエルフの森となれ３ -現代転生戦争-',
        r,
        'ダークエルフの森となれ3 -現代転生戦争-',
      ),
    ).toBe(r);
    // The title really changed (a label dropped): the reading reads text it no longer has.
    expect(
      keptReadingForTitle(
        '終焉ノ花嫁2【電子特典付き】',
        'シュウエンノハナヨメ002デンシトクテンツキ',
        '終焉ノ花嫁2',
      ),
    ).toBeNull();
    // Another book's reading: the title's own kana are missing.
    expect(
      keptReadingForTitle(
        '楽園殺し 2 最後の弾丸（ラスト・バレット）',
        'ラクエンゴロシ002ラクエンゴロシ',
        '楽園殺し 2 最後の弾丸 (ラスト・バレット)',
      ),
    ).toBeNull();
    expect(keptReadingForTitle('題名１', '題名１', '題名1')).toBeNull();
    // Particles read as they sound.
    expect(
      kanaInOrder(
        '隣の席の元アイドルは、俺のプロデュースがないと生きていけない',
        'トナリノセキノモトアイドルワオレノプロデュースガナイトイキテイケナイ',
      ),
    ).toBe(true);
  });

  it("keeps a title's reading only when its numbers are the title's", () => {
    // Live dry run, 2026-12-23: the series place in the reading, or no number at all.
    const konosuba = 'この素晴らしい世界に祝福を！5 爆裂紅魔にレッツ＆ゴー!!';
    expect(
      keptReadingForTitle(
        konosuba,
        'コノスバラシイセカイニシュクフクヲ06バクレツコウマニレッツアンドゴー',
        konosuba,
      ),
    ).toBeNull();
    const killer = '殺し屋のはじめての殺意（5巻）';
    expect(keptReadingForTitle(killer, 'コロシヤノハジメテノサツイ', killer)).toBeNull();
    const angel = 'お隣の天使様にいつの間にか駄目人間にされていた件7';
    expect(
      keptReadingForTitle(
        angel,
        'オトナリノテンシサマニイツノマニカダメニンゲンニサレテイタケン007',
        angel,
      ),
    ).toBe('オトナリノテンシサマニイツノマニカダメニンゲンニサレテイタケン007');
    expect(numbersAgree('魔王学院の不適合者7', 'マオウガクインノフテキゴウシャ008')).toBe(false);
  });

  it('keeps an author reading for the same people in order', () => {
    expect(keptReadingForAuthors(['ＫＫ', 'ゆき哉'], 'ケーケー & ユキカナ', ['KK', 'ゆき哉'])).toBe(
      'ケーケー & ユキカナ',
    );
    // One person dropped, or the order changed: Calibre computes one for the new authors.
    expect(
      keptReadingForAuthors(['秋山眞人', '布施泰和'], 'アキヤママサト & フセヤスカズ', [
        '秋山眞人',
      ]),
    ).toBeNull();
    expect(keptReadingForAuthors(['A', 'B'], 'エー & ビー', ['B', 'A'])).toBeNull();
    // A name whose kana its part doesn't read (a role word in the name).
    expect(
      keptReadingForAuthors(['冬野由姫（著）'], 'トウノユキ', ['冬野由姫(イラスト)']),
    ).toBeNull();
  });
});
