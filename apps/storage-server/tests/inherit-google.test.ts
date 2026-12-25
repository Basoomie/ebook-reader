/**
 * Replaced books' Google check (inherit/google.ts): an old record's Google id is given only when
 * Google's own page is the book's volume. Every case is a real id the pass had copied unchecked
 * (japanese-library, read 2026-12-24).
 */
import { describe, expect, it } from 'vitest';
import {
  judgeGoogle,
  readGooglePage,
  type GoogleBook,
  type GooglePage,
} from '../src/cleanup/inherit/google';

const page = (p: Partial<GooglePage>): GooglePage => ({
  titles: [],
  volume: null,
  authors: [],
  isbns: [],
  ...p,
});
const book = (
  title: string,
  authors: string[],
  series: [string, number] | null,
  isbn: string | null = null,
  record: string | null | undefined = undefined,
): GoogleBook => ({
  title,
  authors,
  series: { name: series?.[0] ?? null, index: series?.[1] ?? null },
  isbn,
  isbnRecord: record === undefined || record === null ? record : { title: record },
});

const RIGHT: [string, GooglePage, GoogleBook][] = [
  [
    'the title and its number, the author',
    page({ titles: ['安達としまむら4'], authors: ['入間　人間'], isbns: ['9784048651158'] }),
    book('安達としまむら4', ['入間人間'], ['安達としまむら', 4]),
  ],
  [
    'a Roman volume whose place in the series is another number',
    page({ titles: ['リビルドワールドVI〈下〉　望みの果て'], authors: ['ナフセ'] }),
    book('リビルドワールドVI〈下〉 望みの果て', ['ナフセ'], ['リビルドワールド', 10]),
  ],
  [
    'a volume titled by its own name',
    page({ titles: ['青春ブタ野郎はおるすばん妹の夢を見ない'], authors: ['鴨志田　一'] }),
    book('青春ブタ野郎はおるすばん妹の夢を見ない', ['鴨志田一'], ['青春ブタ野郎', 5]),
  ],
  [
    'a bare title beside the volume Google prints apart',
    page({
      titles: ['魔法科高校の劣等生'],
      volume: 7,
      authors: ['佐島勤'],
      isbns: ['9784048867016'],
    }),
    book(
      '魔法科高校の劣等生(7) 横浜騒乱編〈下〉',
      ['佐島勤'],
      ['魔法科高校の劣等生', 7],
      '9784048867016',
      '魔法科高校の劣等生 = The irregular at magic high school. 7 (横浜騒乱編 下)',
    ),
  ],
  [
    'a bare title whose shared ISBN is the volume by openBD',
    page({ titles: ['ささみさん@がんばらない'], authors: ['日日日'], isbns: ['9784094512809'] }),
    book(
      'ささみさん＠がんばらない5',
      ['日日日'],
      ['ささみさん@がんばらない', 5],
      '9784094512809',
      'ささみさん@がんばらない 5',
    ),
  ],
  [
    'the title’s own number before a wrong volume beside it',
    page({
      titles: ['弱キャラ友崎くん Lv.6'],
      volume: 6,
      authors: ['屋久ユウキ'],
      isbns: ['9784094517101'],
    }),
    book(
      '弱キャラ友崎くん Lv.6',
      ['屋久ユウキ'],
      ['弱キャラ友崎くん', 6],
      '9784094517101',
      '弱キャラ友崎くん = The Low Tier Character"TOMOZAKI-kun". Lv.6',
    ),
  ],
  [
    'a shared ISBN whose record is the volume, the series’ name before the title',
    page({
      titles: ['境界線上のホライゾン GENESISシリーズ', '境界線上のホライゾン'],
      authors: ['川上稔'],
      isbns: ['9784048938747'],
    }),
    book(
      'GENESISシリーズ 境界線上のホライゾンXI＜上＞',
      ['川上稔'],
      ['GENESISシリーズ 境界線上のホライゾン', 27],
      '9784048938747',
      '境界線上のホライゾン = Horizon on the Middle of Nowhere. 11上',
    ),
  ],
];

const WRONG: [string, GooglePage, GoogleBook][] = [
  [
    'another volume (volumes 1-4 all held volume 7’s)',
    page({ titles: ['29歳独身は異世界で自由に生きた......かった。7'], authors: ['リュート'] }),
    book(
      '29歳独身は異世界で自由に生きた……かった。3',
      ['リュート'],
      ['29歳独身は異世界で自由に生きた……かった。', 3],
    ),
  ],
  [
    'the manga of the same number, by its ISBN',
    page({
      titles: ['薬屋のひとりごと(5)'],
      authors: ['日向夏', 'ねこクラゲ'],
      isbns: ['9784757561816'],
    }),
    book(
      '薬屋のひとりごと 5',
      ['日向夏'],
      ['薬屋のひとりごと', 5],
      '9784074256273',
      '薬屋のひとりごと 5',
    ),
  ],
  [
    'the manga of the same number, by its people',
    page({ titles: ['僕は友達が少ない 4'], authors: ['いたち'] }),
    book('僕は友達が少ない 4', ['平坂読'], ['僕は友達が少ない', 4]),
  ],
  [
    'the same number of an edition cut into parts',
    page({
      titles: ['無職転生 〜異世界行ったら本気だす〜【ノベル分冊版】　5'],
      authors: ['理不尽な孫の手'],
    }),
    book(
      '無職転生 ～異世界行ったら本気だす～ 5',
      ['理不尽な孫の手'],
      ['無職転生 ~異世界行ったら本気だす~', 5],
    ),
  ],
  [
    'a bare title says no volume',
    page({ titles: ['いもうとがかり'], authors: ['月見草平'] }),
    book('いもうとがかり 3', ['月見草平'], ['いもうとがかり', 3]),
  ],
  [
    'an ISBN both took from another volume',
    page({
      titles: ['転生したら皇帝でした'],
      volume: 6,
      authors: ['魔石の硬さ'],
      isbns: ['9784866997544'],
    }),
    book(
      '転生したら皇帝でした1～生まれながらの皇帝はこの先生き残れるか～',
      ['魔石の硬さ'],
      ['転生したら皇帝でした', 1],
      '9784866997544',
      '転生したら皇帝でした6～生まれながらの皇帝はこの先生き残れるか～ 6',
    ),
  ],
  [
    'an ISBN both took from volume 1, whose record prints no number',
    page({ titles: ['ささみさん@がんばらない'], authors: ['日日日'], isbns: ['9784094511802'] }),
    book(
      'ささみさん＠がんばらない3',
      ['日日日'],
      ['ささみさん@がんばらない', 3],
      '9784094511802',
      'ささみさん@がんばらない',
    ),
  ],
  [
    'an ISBN both took from another book',
    page({
      titles: ['生徒会の二心 碧陽学園生徒会議事録'],
      authors: ['葵せきな'],
      isbns: ['9784829132845'],
    }),
    book(
      '生徒会の一存×僕は友達が少ない 特別編『コラボする生徒会』',
      ['葵せきな'],
      null,
      '9784829132845',
      '生徒会の二心',
    ),
  ],
  [
    'the first edition of a book in its seventh, both on one ISBN',
    page({
      titles: ['伊藤真の憲法入門 講義再現版', '伊藤真の憲法入門'],
      authors: ['伊藤真'],
      isbns: ['9784535512177'],
    }),
    book(
      '伊藤真の憲法入門---講義再現版（第7版） 伊藤真の法律入門シリーズ',
      ['伊藤真'],
      ['伊藤真の法律入門シリーズ', 1],
      '9784535512177',
      '伊藤真の憲法入門 : 講義再現版',
    ),
  ],
  [
    'the book its retitled edition names in its subtitle, the ISBN without a record',
    page({
      titles: ['推しの素晴らしさを語りたいのに「やばい!」しかでてこない'],
      authors: ['三宅香帆'],
      isbns: ['9784799329504'],
    }),
    book(
      '「好き」を言語化する技術 推しの素晴らしさを語りたいのに「やばい！」しかでてこない',
      ['三宅香帆'],
      null,
      '9784799329504',
      null,
    ),
  ],
];

describe('replaced books: the Google check', () => {
  it.each(RIGHT)('gives the book’s own: %s', (_n, p, b) => {
    expect(judgeGoogle(p, b)).toMatchObject({ proven: true });
  });
  it.each(WRONG)('never gives: %s', (_n, p, b) => {
    expect(judgeGoogle(p, b)).toMatchObject({ proven: false });
  });
  it('asks openBD before it trusts a shared ISBN', () => {
    const p = page({ titles: ['物語 5'], authors: ['作者'], isbns: ['9784094512809'] });
    expect(judgeGoogle(p, book('物語 5', ['作者'], ['物語', 5], '9784094512809'))).toMatchObject({
      proven: false,
      wait: 'openbd',
    });
  });
  it('reads the title, volume, authors and ISBN-13s of Google’s page', () => {
    const row = (l: string, v: string) =>
      `<tr class="metadata_row"><td class="metadata_label">${l}</td><td class="metadata_value">${v}</td></tr>`;
    const html = `<title>魔法科高校の劣等生 - 佐島勤 - Google ブックス</title><table id="metadata_content_table">${row('<span dir=ltr>書籍名</span>', '<span dir=ltr>魔法科高校の劣等生, 第 7 巻</span>')}${row('<span dir=ltr>著者</span>', '<a href="#"><span dir=ltr>佐島勤</span></a>')}${row('ISBN', '<span dir=ltr>4048867016, 9784048867016</span>')}</table>`;
    expect(readGooglePage(html)).toEqual({
      titles: ['魔法科高校の劣等生'],
      volume: 7,
      authors: ['佐島勤'],
      isbns: ['9784048867016'],
    });
    expect(readGooglePage('<html></html>')).toBeNull();
  });
});
