/**
 * Another release of the work with an id the book holds (stage4/bookmeter-release.ts): every case
 * is a book of the two libraries that the two-proof rule matched (2026-12-23, the first whole-library
 * look with it), the held ones each read against the file's own pages.
 */
import { describe, expect, it } from 'vitest';
import { otherRelease } from '../src/cleanup/stage4/bookmeter-release';

describe('a listing that is another release than the book', () => {
  it.each([
    // The volume's ISBN saved on its first chapter.
    ['ガチ恋症候群1【単話売】', 'ガチ恋症候群 (G-Lish Comics)', /single chapter/],
    // Volume 1's Amazon id on the collected edition.
    [
      '【全2巻合本版】捨てられ勇者は帰宅中〜隠しスキルで異世界を駆け抜ける〜',
      '捨てられ勇者は帰宅中～隠しスキルで異世界を駆け抜ける～ (TOブックスラノベ)',
      /collected/,
    ],
    [
      'To LOVEる―とらぶる―ダークネス カラー版 6',
      'To LOVEる―とらぶる― ダークネス 6 (ジャンプコミックス)',
      /colour/,
    ],
    // More pages coloured than in print.
    [
      'うちの会社の小さい先輩の話【カラーページ増量版】 (1)',
      'うちの会社の小さい先輩の話 (1) (バンブー・コミックス)',
      /colour/,
    ],
    // The pocket edition (「キングノベルスレーベルからの文庫化」) with the first edition's ISBN.
    [
      '落ち目の貴族に転生したので伯爵令嬢とやりまくってハーレム復興 ～愛妻お嬢様たちと子作り計画～',
      '落ち目の貴族に転生したので伯爵令嬢とやりまくってハーレム復興 〜メロメロになったお嬢様は俺の言いなり〜(キングノベルス 78)',
      /other words/,
    ],
    [
      '俺の病気を治してください イケメンすぎる幼なじみが私以外●●しなくなった件',
      '俺の病気を治してください イケメンすぎる幼なじみは私にだけ●●する (蜜夢文庫 61)',
      /other words/,
    ],
  ])('holds %s', (title, listing, why) => {
    expect(otherRelease([title], listing)).toMatch(why);
  });

  it.each([
    ['新装版 細雪 上', '細雪 上 (角川文庫)'],
    [
      'タクティカル・ジャッジメント2 きまぐれなサスペクト！',
      'タクティカル・ジャッジメント 2 (富士見ミステリー文庫 47-2)',
    ],
    ['バカとテストと召喚獣11 電子DX版', 'バカとテストと召喚獣11 (ファミ通文庫)'],
    [
      'ぬらりひょんの棲む家: フルカラー',
      'ぬらりひょんの棲む家: 【縦書き版】フルカラー (peep Books)',
    ],
    // The same words in another order, or one word written otherwise.
    [
      'ヒロインが最後に死ぬラブコメ～夢の彼女編～ 1',
      'ヒロインが最後に死ぬラブコメ 1~夢の彼女編~ (PASH!文庫 Mか 2-1)',
    ],
    [
      '山田正紀・超絶ミステリコレクション＃2 囮捜査官 北見志穂1 山手線連続通り魔',
      '山田正紀・超絶ミステリコレクション#2 山手線連続通り魔 囮捜査官 北見志穂1 (徳間文庫)',
    ],
    [
      'ゲート―SEASON2 自衛隊 彼の海にて、斯く戦えり 5.回天編',
      'ゲート SEASON2 回天編: 自衛隊 彼の海にて、斯く戦えり (5)',
    ],
    [
      '法月綸太郎ミステリー塾 日本編 名探偵はなぜ時代から逃れられないのか',
      '法月綸太郎ミステリー塾 国内編 名探偵はなぜ時代から逃れられないのか',
    ],
  ])('takes %s', (title, listing) => {
    expect(otherRelease([title], listing)).toBeNull();
  });

  it('a title of the file that agrees with the listing is enough', () => {
    const listing = '竜の本 赤い空と青い海 (MF文庫J)';
    expect(otherRelease(['竜の本 白き山の王の物語'], listing)).toMatch(/other words/);
    expect(otherRelease(['竜の本 白き山の王の物語', '竜の本 赤い空と青い海'], listing)).toBeNull();
  });
});
