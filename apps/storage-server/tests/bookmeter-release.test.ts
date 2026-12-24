/**
 * Another release of the work with an id the book holds (stage4/bookmeter-release.ts): every case
 * is a book of the two libraries that the two-proof rule matched (2026-12-23, the first whole-library
 * look with it), the held ones each read against the file's own pages.
 */
import { describe, expect, it } from 'vitest';
import { isbnAlone, otherRelease } from '../src/cleanup/stage4/bookmeter-release';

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
    expect(otherRelease({ titles: [title], text: '' }, listing)).toMatch(why);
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
    expect(otherRelease({ titles: [title], text: '' }, listing)).toBeNull();
  });

  it('a title of the file that agrees with the listing is enough', () => {
    const listing = '竜の本 赤い空と青い海 (MF文庫J)';
    const book = (titles: string[]) => ({ titles, text: '' });
    expect(otherRelease(book(['竜の本 白き山の王の物語']), listing)).toMatch(/differ/);
    expect(
      otherRelease(book(['竜の本 白き山の王の物語', '竜の本 赤い空と青い海']), listing),
    ).toBeNull();
  });

  it('holds a listing of another title', () => {
    const at = (title: string, listing: string) =>
      otherRelease({ titles: [title], text: '' }, listing);
    // A free chapter holding a volume's ISBN.
    expect(at('涼宮ハルヒ×カクヨムネクスト特別企画', '涼宮ハルヒの溜息 (角川文庫)')).toMatch(
      /differ/,
    );
    expect(
      at(
        '阿波の踊り子（新入社員編）: 男子総合職はOL？',
        '踊り子（錦糸町編）: 男子総合職の誤算 (性転のへきれきTS文庫)',
      ),
    ).toMatch(/differ/);
    expect(
      at(
        'ヘリックス・ザ・キャット【猫は宇宙で丸くなる収録作】',
        '猫SF傑作選 猫は宇宙で丸くなる (竹書房文庫)',
      ),
    ).toMatch(/one story/);
    expect(
      at(
        'エンダーズ・デッドリードライヴ 東京蹴球旅団2029',
        '【Amazon.co.jp限定】エンダーズ・デッドリードライヴ 東京蹴球旅団2029 ポストカード付き',
      ),
    ).toMatch(/one shop/);
    // A novel's extra pictures are no colour edition.
    expect(
      at(
        'アウトブレイク・カンパニー 萌える侵略者11 カラーイラスト増量版',
        'アウトブレイク・カンパニー 萌える侵略者11 (講談社ラノベ文庫 さ 1-1-11)',
      ),
    ).toBeNull();
  });

  it('holds the label the file was not issued as', () => {
    const text =
      '本作品は、二〇一二年四月、小社より講談社ノベルスとして刊行されたものを電子書籍化したものです。';
    const at = (listing: string, t = text) =>
      otherRelease({ titles: ['悲鳴伝'], text: t }, listing);
    expect(at('悲鳴伝 (講談社文庫)')).toMatch(/issued as .*講談社ノベルス/);
    expect(at('悲鳴伝 (講談社ノベルス)')).toBeNull();
    expect(at('悲鳴伝')).toBeNull();
    expect(at('悲鳴伝 (徳間文庫 あ 19-4)', 'この作品は徳間文庫として刊行された。')).toBeNull();
    // Both named: 「一九九五年七月…刊行された。一九九八年三月、ちくま文庫として刊行された」.
    expect(
      at('悲鳴伝 (ちくま文庫 み 18-1)', '一九九八年三月、ちくま文庫として刊行された。'),
    ).toBeNull();
  });
});

describe('an ISBN that agrees alone', () => {
  const at = (title: string, listing: string, others: string[] = []) =>
    isbnAlone(
      { titles: [title], text: '' },
      { id: '1', title: listing },
      others.map((t, i) => ({ id: String(i + 2), title: t })),
    );

  it('needs titles that begin alike', () => {
    // インド神話 (岩波少年文庫) held マハーバーラタ入門's ISBN.
    expect(at('インド神話', 'マハーバーラタ入門―インド神話の世界')).toMatch(/titles differ/);
    expect(
      at(
        '前世で一目惚れされた魔王に、しつこく愛されています',
        '堅物な聖騎士ですが、前世で一目惚れされた魔王にしつこく愛されています (ムーンドロップス文庫 MD 030)',
      ),
    ).toMatch(/titles differ/);
    expect(at('ねぇねぇ姉', 'ねぇねぇ姉 (ぷちぱら文庫 412)')).toBeNull();
  });

  it('is not enough when the title is listed twice', () => {
    // The first edition's file, the 文庫版's ISBN.
    expect(
      at(
        '心配事の9割は起こらない――減らす、手放す、忘れる「禅の教え」',
        '心配事の9割は起こらない: 減らす、手放す、忘れる――禅の教え (知的生きかた文庫 ま 41-7)',
        ['心配事の9割は起こらない――減らす、手放す、忘れる「禅の教え」 (単行本)'],
      ),
    ).toMatch(/twice/);
    // Another volume of the series is no second listing, nor is the series' own title.
    expect(
      at(
        '俺、ツインテールになります。21 ～メモリアル・ツインテール～',
        '俺、ツインテールになります。: ~メモリアル・ツインテール~ (21) (ガガガ文庫 ガみ 7-29)',
        [
          '俺、ツインテールになります。 (21) (ガガガ文庫)',
          '俺、ツインテールになります。: ~ツインテール大戦~ (20) (ガガガ文庫 み 7-25)',
        ],
      ),
    ).toBeNull();
    expect(
      at(
        'グランクレスト戦記 3 白亜の公子',
        'グランクレスト戦記 (3) 白亜の公子 (富士見ファンタジア文庫)',
        ['グランクレスト戦記 (4) 漆黒の公女 (富士見ファンタジア文庫)'],
      ),
    ).toBeNull();
  });
});
