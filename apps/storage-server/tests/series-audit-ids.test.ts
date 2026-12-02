/**
 * The series audit's id rules (2026-12-01, docs/design/series-audit-fixes.md): C (ids on books of
 * very different length are not one book's) and D (ISBNs of another book, another part or volume,
 * another subtitle). Every case is a book from the labeled samples (`.tmp-e2e/sdc/audit`).
 */
import { describe, expect, it } from 'vitest';
import {
  anotherBook,
  ownEntryIsbn,
  judgeIsbn,
  otherSubtitle,
  partVolume,
} from '../src/cleanup/wrong-volume/rules';
import {
  decideGroup,
  lengthsApart,
  sameBook,
  splitEdition,
  type SidBook,
} from '../src/cleanup/shared-ids/rules';

describe('D: the record is another book', () => {
  it('finds a record with no words of the title', () => {
    expect(anotherBook('わが闘争（上）', 'ヒトラーはなぜユダヤ人を憎悪したか')).toMatch(
      /another book/,
    );
    expect(
      anotherBook(
        'アリアンロッド・リプレイ・セカンドウィンド（4） 樹海と秘密と冒険者',
        'ヴィジョンコネクト = VISION CONNECT',
      ),
    ).toMatch(/another book/);
    expect(
      anotherBook(
        '再会まであと何歩？',
        '真の仲間じゃないと勇者のパーティーを追い出されたので、辺境でスローライフすることにしました. 10',
      ),
    ).toMatch(/another book/);
  });
  it('finds a companion book the title does not name', () => {
    expect(anotherBook('化物語 （上）', 'アニメ化物語副音声副読本. 上')).toMatch(/副/);
    expect(
      anotherBook(
        'ようこそ実力至上主義の教室へ 公式ガイドブック',
        'ようこそ実力至上主義の教室へ公式ガイドブック',
      ),
    ).toBeNull();
  });
  it('leaves short titles, readings and Latin titles alone', () => {
    expect(anotherBook('雪国', '雪国')).toBeNull();
    expect(anotherBook('結婚', '結婚')).toBeNull();
    expect(anotherBook('寸法武者', '寸法（ずんぽう）武者')).toBeNull();
    expect(anotherBook('星虫（ほしむし）', '星虫')).toBeNull();
    expect(anotherBook('自選恐怖小説集 跫音', '跫音')).toBeNull();
    expect(anotherBook('T.R.Y.', 'トライ')).toBeNull();
    expect(anotherBook('三体Ⅲ 死神永生 上', '三体. 3[上]')).toBeNull();
    expect(anotherBook('C3 -シーキューブ- IV', 'C[3]. 4')).toBeNull();
  });
  it('reads parallel titles, edition brackets, variant kanji and placeholders (the live measurement)', () => {
    expect(
      anotherBook(
        'Nostalgia world online3～首狩り姫の突撃！ あなたを晩ご飯！～',
        'ノスタルジア・ワールド・オンライン = Nostalgia world online : 首狩り姫の突撃!あなたを晩ご飯! 3',
      ),
    ).toBeNull();
    expect(
      anotherBook(
        'Dジェネシス ダンジョンが出来て3年 09',
        'D GENESIS = Dジェネシス : ダンジョンが出来て3年. 09',
      ),
    ).toBeNull();
    expect(anotherBook('雪〔新訳版〕（下）', '雪 下')).toBeNull();
    expect(anotherBook('“空蝉”ヒカルが地球にいたころ……(7)', '空蟬')).toBeNull();
    expect(
      anotherBook(
        '暗殺者とターゲットの性欲ラブコメ ～超絶テクと巨根童貞のエッチな攻防戦!?～',
        'タイトル未定',
      ),
    ).toBeNull();
    expect(
      anotherBook('六歳の王女ですが、嫌われ竜騎士に嫁ぐことになりました', '幼女転生（仮）'),
    ).toBeNull();
    expect(anotherBook('謀略の夜に抱かれ 2巻・番外編集', '“複雑なタイトルをここに”')).toBeNull();
  });
  it('a companion book: another book for a text-length book, or when the title is not inside it', () => {
    expect(
      anotherBook(
        '死亡遊戯で飯を食う。',
        '死亡遊戯で飯を食う。 = The Phantom girl in games of death. : ねこめたるアートワークス',
        150000,
      ),
    ).toMatch(/アートワークス/);
    expect(
      anotherBook(
        'この素晴らしい世界に祝福を！ ファンタスティックデイズ',
        'この素晴らしい世界に祝福を!ファンタスティックデイズ公式ビジュアルブック',
        3000,
      ),
    ).toBeNull();
    expect(anotherBook('惑 まどう', '惑 : まどう : アンソロジー', 120000)).toBeNull();
    expect(
      anotherBook('メイドインアビス（12）', 'Made in Abyss = メイドインアビス. 12'),
    ).toBeNull();
    expect(anotherBook('妹さえいればいい。5', '妹さえいればいい。カントクART WORKS')).toMatch(
      /ART WORKS/i,
    );
  });
});

describe('D: parts and volumes', () => {
  it('reads a title’s part and its volume', () => {
    expect(partVolume('本好きの下剋上 第一部 兵士の娘1')).toEqual({ part: 1, volume: 1 });
    expect(
      partVolume(
        '本好きの下剋上～司書になるためには手段を選んでいられません～第五部「女神の化身IV」',
      ),
    ).toEqual({
      part: 5,
      volume: 4,
    });
    expect(
      partVolume(
        '本好きの下剋上 〜司書になるためには手段を選んでいられません〜 第四部 貴族院の自称図書委員Ⅷ',
      ),
    ).toEqual({
      part: 4,
      volume: 8,
    });
    expect(
      partVolume(
        '本好きの下剋上 〜司書になるためには手段を選んでいられません〜 第三部 領主の養女Ⅴ',
      ),
    ).toEqual({
      part: 3,
      volume: 5,
    });
    expect(partVolume('キノの旅IV the Beautiful World')).toBeNull();
  });
  const S = '本好きの下剋上 〜司書になるためには手段を選んでいられません〜';
  it('takes off a record of another part or volume', () => {
    expect(
      judgeIsbn(
        { title: '本好きの下剋上 第一部 兵士の娘1', series: '本好きの下剋上' },
        { title: '本好きの下剋上 : 司書になるためには手段を選んでいられません 第5部[2]' },
      ).verdict,
    ).toBe('wrong');
    expect(
      judgeIsbn(
        {
          title:
            '本好きの下剋上～司書になるためには手段を選んでいられません～第五部「女神の化身IX」',
          series: S,
        },
        { title: '本好きの下剋上 : 司書になるためには手段を選んでいられません 第5部[8]' },
      ).verdict,
    ).toBe('wrong');
    expect(
      judgeIsbn(
        {
          title:
            '本好きの下剋上 〜司書になるためには手段を選んでいられません〜 第四部 貴族院の自称図書委員Ⅷ',
          series: S,
        },
        { title: '本好きの下剋上 : 司書になるためには手段を選んでいられません 第4部[1]' },
      ).verdict,
    ).toBe('wrong');
  });
  it('keeps the same part and volume, and never reads 「[1]」 set records as a volume', () => {
    expect(
      judgeIsbn(
        {
          title:
            '本好きの下剋上 〜司書になるためには手段を選んでいられません〜 第四部 貴族院の自称図書委員Ⅷ',
          series: S,
        },
        { title: '本好きの下剋上 : 司書になるためには手段を選んでいられません 第4部[8]' },
      ).verdict,
    ).toBe('right');
    expect(
      judgeIsbn(
        { title: 'キノの旅IV the Beautiful World', series: 'キノの旅' },
        { title: 'キノの旅 : the beautiful world [1]' },
      ).verdict,
    ).toBe('unknown');
    expect(
      judgeIsbn(
        { title: '文豪ストレイドッグス 55Minutes', series: '文豪ストレイドッグス' },
        { title: '文豪ストレイドッグス. [4]' },
      ).verdict,
    ).not.toBe('wrong');
  });
});

describe('D: a record numbered with another volume’s subtitle', () => {
  const series = '(仮)花嫁のやんごとなき事情';
  const rec = '〈仮〉花嫁のやんごとなき事情. [10] (離婚しちゃうと絶体絶命!?)';
  it('takes it off a book with a subtitle of its own', () => {
    expect(
      otherSubtitle('(仮)花嫁のやんごとなき事情7.5 ～すべての道は離婚に通ず?～', series, rec),
    ).toMatch(/volume 10/);
    expect(
      judgeIsbn(
        { title: '(仮)花嫁のやんごとなき事情7.5 ～すべての道は離婚に通ず?～', series },
        { title: rec },
      ).verdict,
    ).toBe('wrong');
  });
  it('keeps it on the volume it names', () => {
    expect(
      otherSubtitle('(仮)花嫁のやんごとなき事情10～離婚しちゃうと絶体絶命!?～', series, rec),
    ).toBeNull();
  });
});

describe('C: ids on books of very different length', () => {
  const book = (
    uuid: string,
    title: string,
    chars: number | null,
    index: number | null = null,
  ): SidBook => ({
    uuid,
    calibreId: 1,
    titles: [title],
    series: index === null ? null : '物語',
    index,
    evidence: {},
    printedIsbns: [],
    chars,
  });
  const none = () => null;
  it('two editions of one title, split differently, are two books', () => {
    const box = book('a', '化物語（上）', 243640, 1);
    const digital = book('b', '化物語 （上）', 126546, 1);
    expect(lengthsApart(box, digital)).toBe(true);
    expect(sameBook(box, digital, none)).toBe(false);
  });
  it('a collection and a story of one title are two books', () => {
    expect(sameBook(book('a', '葬列', 225413), book('b', '葬列', 19627), none)).toBe(false);
  });
  it('a broken file of the same title is the book, a short bonus story is not (the Preview)', () => {
    const z = (uuid: string, chars: number) =>
      ({
        ...book(uuid, 'ゼロの使い魔 11 追憶の二重奏', chars, 11),
        series: 'ゼロの使い魔',
      }) as SidBook;
    expect(sameBook(z('a', 88233), z('b', 105), none)).toBe(true);
    const r = (uuid: string, title: string, chars: number) =>
      ({ ...book(uuid, title, chars, 1), series: 'りゅうおうのおしごと! 盤外編' }) as SidBook;
    expect(
      sameBook(
        r('a', 'りゅうおうのおしごと！ 盤外編1', 112198),
        r('b', 'りゅうおうのおしごと！盤外編1 書き下ろしショートストーリー', 842),
        none,
      ),
    ).toBe(false);
  });
  it('a split edition never keeps the whole volume’s id on its own evidence (run 4)', () => {
    const t = (uuid: string, title: string, chars: number, nat: string | null) =>
      ({
        ...book(uuid, title, chars, 1),
        series: 'えっ、転移失敗!? ......成功?',
        evidence: nat ? { natively: [nat] } : {},
      }) as SidBook;
    const whole = t('a', 'えっ、転移失敗!? ……成功？', 151748, null);
    const part = t('b', 'えっ、転移失敗!? ……成功？(1)', 34938, '1b88a8e25b');
    expect(splitEdition(part, whole)).toBe(true);
    expect(decideGroup('natively', '1b88a8e25b', [whole, part], none)).toMatchObject({
      kind: 'review',
    });
    // Another edition with a subtitle of its own is not a split edition (八犬伝 一 運命の仲間).
    const h = (uuid: string, title: string, chars: number) =>
      ({ ...book(uuid, title, chars, 1), series: '南総里見八犬伝' }) as SidBook;
    expect(
      splitEdition(
        h('a', '南総里見八犬伝（一） 運命の仲間', 67293),
        h('b', '南総里見八犬伝 一', 200253),
      ),
    ).toBe(false);
  });
  it('one text by stage 3 stays one book, whatever the lengths', () => {
    expect(sameBook(book('a', '葬列', 225413), book('b', '葬列', 19627), () => 'same')).toBe(true);
  });
  it('lengths close or not counted: as before', () => {
    expect(
      sameBook(book('a', '時をかける少女', 79254), book('b', '時をかける少女', 70000), none),
    ).toBe(true);
    expect(
      sameBook(book('a', '時をかける少女', null), book('b', '時をかける少女', 48353), none),
    ).toBe(true);
  });
});

describe('D3: a book printing no number, settled by its own RanobeDB entry', () => {
  const witch = { title: '魔女と猟犬', series: '魔女と猟犬', index: 1 };
  const rec = { title: '魔女と猟犬 = Witch and Hound. 3' };
  it('takes off another volume’s ISBN and puts in the one RanobeDB lists', () => {
    expect(
      ownEntryIsbn(witch, '9784094530704', rec, { place: 1, isbns: ['9784094518641'] }),
    ).toMatchObject({ recordNumber: 3, add: '9784094518641' });
  });
  it('keeps an ISBN RanobeDB lists for the book (虚構推理短編集 [2] at #4)', () => {
    expect(
      ownEntryIsbn(
        { title: '虚構推理短編集 岩永琴子の純真', series: '虚構推理', index: 4 },
        '9784065245972',
        { title: '虚構推理短編集. [2]' },
        { place: 4, isbns: ['9784065245972', '9786263562264'] },
      ),
    ).toBeNull();
  });
  it('leaves a book with no RanobeDB entry or ISBNs (下町ロケット ヤタガラス)', () => {
    expect(
      ownEntryIsbn(
        { title: '下町ロケット ヤタガラス', series: '下町ロケット', index: 1 },
        '9784093865234',
        { title: '下町ロケット. [4]' },
        null,
      ),
    ).toBeNull();
  });
  it('leaves it where the entry is not at the book’s series number, or is the record’s volume', () => {
    expect(
      ownEntryIsbn(witch, '9784094530704', rec, { place: 2, isbns: ['9784094518641'] }),
    ).toBeNull();
    expect(
      ownEntryIsbn({ ...witch, index: 3 }, '9784094530704', rec, { place: 3, isbns: ['x'] }),
    ).toBeNull();
  });
  it('puts in nothing where RanobeDB lists no single Japanese ISBN', () => {
    expect(
      ownEntryIsbn(witch, '9784094530704', rec, {
        place: 1,
        isbns: ['9781975393915', '9786260207977'],
      }),
    ).toMatchObject({ add: null });
  });
});

describe('D3: record numbers as openBD prints them', () => {
  it('reads a plain 「 2」 at the end (a ruby reading in the series name)', () => {
    expect(
      ownEntryIsbn(
        { title: '軋む楽園の葬花少女', series: '軋む楽園の葬花少女', index: 1 },
        '9784048667296',
        { title: '軋む楽園(エデン)の葬花少女(グリムリーパー) 2' },
        { place: 1, isbns: ['9784048664134'] },
      ),
    ).toMatchObject({ recordNumber: 2, add: '9784048664134' });
  });
  it('leaves a record that prints no number at all', () => {
    expect(
      ownEntryIsbn(
        { title: '負けヒロインが多すぎる！', series: '負けヒロインが多すぎる!', index: 1 },
        '9784094530643',
        { title: '負けヒロインが多すぎる! = Too Many LOSING Heroines!' },
        { place: 1, isbns: ['9784094530179'] },
      ),
    ).toBeNull();
  });
});

describe('D3: a record numbered as a part of something else', () => {
  const entry = { place: 6, isbns: ['9784864720984'] };
  it('leaves seasons, episodes, parts and #N (the record is the book itself)', () => {
    expect(
      ownEntryIsbn(
        {
          title: '魔術士オーフェンはぐれ旅 約束の地で',
          series: '魔術士オーフェンはぐれ旅',
          index: 6,
        },
        '9784864726405',
        { title: '魔術士オーフェンはぐれ旅 : 約束の地で : Season 4:The Prelude' },
        entry,
      ),
    ).toBeNull();
    expect(
      ownEntryIsbn(
        { title: 'トリックスターズC PART1', series: 'トリックスターズ', index: 6 },
        '9784048656672',
        { title: 'トリックスターズC. pt.1' },
        entry,
      ),
    ).toBeNull();
    expect(
      ownEntryIsbn(
        {
          title: 'ニンジャスレイヤー第2部-1 ザイバツ強襲！',
          series: 'ニンジャスレイヤー',
          index: 6,
        },
        '9784047289451',
        { title: 'ニンジャスレイヤー : KYOTO:HELL ON EARTH #1 (ザイバツ強襲!)' },
        entry,
      ),
    ).toBeNull();
  });
  it('leaves a number that is only a digit of the series’ own name (D9)', () => {
    expect(
      ownEntryIsbn(
        { title: 'D9─聖櫃の悪魔操者─', series: 'D9―聖櫃の悪魔操者―', index: 1 },
        '9784048670000',
        { title: 'D9-聖櫃の悪魔操者- = Daemon Master of Lost Ark.' },
        { place: 1, isbns: ['9784048660000'] },
      ),
    ).toBeNull();
  });
});
