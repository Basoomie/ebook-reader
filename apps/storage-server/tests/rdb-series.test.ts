/**
 * Books follow RanobeDB's series (rule A, docs/design/series-audit-fixes.md). Every case is a
 * book of the 2026-12-01 measurement (`.tmp-e2e/sdc/audit/ma3-1.txt`) or of 本好き.
 */
import { describe, expect, it } from 'vitest';
import {
  EditionTally,
  RdbTally,
  groupKey,
  buildIndex,
  decide,
  entryPlace,
  fullWidthName,
  listSeriesName,
  amazonSeriesName,
  matchTitle,
  parseSeriesAnswer,
  shareStart,
  type RdbBook,
  type RdbList,
} from '../src/cleanup/rdb-series/rules';

const HB = '本好きの下剋上 〜司書になるためには手段を選んでいられません〜';
const lists: RdbList[] = [
  {
    sid: '4239',
    title: '本好きの下剋上 ～司書になるためには手段を選んでいられません～',
    books: [
      { id: '14185', title: `${HB} 第一部 兵士の娘I`, sort: 1 },
      { id: '14359', title: `${HB} 第一部 兵士の娘II`, sort: 2 },
      { id: '15173', title: `${HB} 第一部 兵士の娘III`, sort: 3 },
    ],
  },
  {
    sid: '6581',
    title: '本好きの下剋上(ふぁんぶっく)',
    books: [
      { id: '9001', title: `${HB} ふぁんぶっく`, sort: 1 },
      { id: '9002', title: `${HB} ふぁんぶっく2`, sort: 2 },
      { id: '9003', title: `${HB} ふぁんぶっく3`, sort: 3 },
    ],
  },
  {
    sid: '3336',
    title: '無職転生 ~異世界行ったら本気だす~',
    books: [
      { id: '36950', title: '無職転生 ~異世界行ったら本気だす~ 26', sort: 26 },
      { id: '33293', title: '無職転生 ~異世界行ったら本気だす~ 25', sort: 25 },
    ],
  },
  {
    sid: '14199',
    title: '無職転生 ~異世界行ったら本気だす~ スペシャルブック',
    books: [{ id: '36953', title: '無職転生 ~異世界行ったら本気だす~ スペシャルブック', sort: 1 }],
  },
  {
    sid: '777',
    title: '人喰い',
    books: [
      { id: '1', title: 'MAMA', sort: 1 },
      { id: '2', title: '雪蟷螂', sort: 2 },
    ],
  },
];
const index = buildIndex(lists);
const list = (sid: string) => lists.find((l) => l.sid === sid)!;
const book = (uuid: string, title: string, series: string | null, n: number | null): RdbBook => ({
  uuid,
  title,
  series,
  index: n,
  hit: matchTitle(index, title),
});

describe('matching by the book’s own title', () => {
  it('finds the entry the title is, whatever stage 4 picked', () => {
    expect(matchTitle(index, `${HB} ふぁんぶっく2`)?.sid).toBe('6581');
    expect(matchTitle(index, '無職転生 ～異世界行ったら本気だす～ 26')?.bid).toBe('36950');
    expect(matchTitle(index, '本好きの下剋上 第一部 兵士の娘1')).toBeNull();
  });
  it('sets a wave-dash subtitle aside when nothing reads as written (本好き’s fanbooks)', () => {
    const idx = buildIndex([
      {
        sid: '6581',
        title: '本好きの下剋上(ふぁんぶっく)',
        books: [{ id: '22233', title: '本好きの下剋上ふぁんぶっく2', sort: 2 }],
      },
      {
        sid: '9',
        title: '魔王と勇者の戦いの裏で',
        books: [{ id: '5', title: '魔王と勇者の戦いの裏で 1 ～ゲーム世界に転生した～', sort: 1 }],
      },
    ]);
    expect(matchTitle(idx, `${HB} ふぁんぶっく2`)?.bid).toBe('22233');
    // A title without the subtitle never matches an entry that has one (the junior edition).
    expect(matchTitle(idx, '魔王と勇者の戦いの裏で 1')).toBeNull();
    expect(matchTitle(idx, `${HB} ふぁんぶっく3`)).toBeNull();
  });
  it('a title of two series’ entries matches neither; same-titled series are one', () => {
    const two = buildIndex([
      { sid: 'a', title: 'A', books: [{ id: '1', title: '同じ題名', sort: 1 }] },
      { sid: 'b', title: 'B', books: [{ id: '2', title: '同じ題名', sort: 1 }] },
    ]);
    expect(matchTitle(two, '同じ題名')).toBeNull();
    const same = buildIndex([
      { sid: 'a', title: 'ひとつ', books: [{ id: '1', title: '同じ題名', sort: 1 }] },
      { sid: 'b', title: 'ひとつ', books: [{ id: '2', title: '同じ題名', sort: 1 }] },
    ]);
    expect(matchTitle(same, '同じ題名')?.sid).toBe('a');
  });
});

describe('decisions', () => {
  const books = [
    book('m1', `${HB} 第一部 兵士の娘I`, HB, 1),
    book('m2', `${HB} 第一部 兵士の娘II`, '本好きの下剋上', 2),
    book('m3', `${HB} 第一部 兵士の娘Ⅲ`, HB, 3),
    book('f1', `${HB} ふぁんぶっく`, HB, 1),
    book('f2', `${HB} ふぁんぶっく2`, null, null),
    book('f3', `${HB} ふぁんぶっく3`, null, null),
    book('j1', '本好きの下剋上 第一部 兵士の娘1', '本好きの下剋上', 1),
    book('u25', '無職転生 ～異世界行ったら本気だす～ 25', '無職転生 ~異世界行ったら本気だす~', 25),
    book('u26b', '無職転生 ~異世界行ったら本気だす~ 26', null, null),
    book(
      'sb',
      '無職転生 ～異世界行ったら本気だす～ スペシャルブック',
      '無職転生 ~異世界行ったら本気だす~',
      1,
    ),
    book('mama', 'MAMA', '人喰い三部作', 3),
    book('yuki', '雪蟷螂', '人喰い三部作', 4),
  ];
  const t = new RdbTally();
  for (const b of books) t.add(b);
  const lib = t.library();
  const d = (uuid: string) => {
    const b = books.find((x) => x.uuid === uuid)!;
    return decide(b, lib, b.hit ? list(b.hit.sid) : null);
  };
  it('a fanbook leaves the main series for RanobeDB’s own title (decision 1)', () => {
    expect(d('f1')).toMatchObject({
      outcome: 'move',
      name: '本好きの下剋上(ふぁんぶっく)',
      index: 1,
    });
    expect(d('f2')).toMatchObject({
      outcome: 'join',
      name: '本好きの下剋上(ふぁんぶっく)',
      index: 2,
    });
  });
  it('a main volume under the short spelling takes the series’ library name, its number kept', () => {
    expect(d('m2')).toMatchObject({ outcome: 'onename', name: HB, index: 2 });
    expect(d('m1').outcome).toBe('same');
  });
  it('a book no entry is (the junior edition) is left', () => {
    expect(d('j1').outcome).toBe('none');
  });
  it('a second copy with no series joins at its printed number; a special book moves', () => {
    expect(d('u26b')).toMatchObject({
      outcome: 'join',
      name: '無職転生 ~異世界行ったら本気だす~',
      index: 26,
    });
    expect(d('sb')).toMatchObject({
      outcome: 'move',
      name: '無職転生 ~異世界行ったら本気だす~ スペシャルブック',
    });
  });
  it('the user’s own grouping under an unrelated name is left', () => {
    expect(d('mama').outcome).toBe('same');
    const other = new RdbTally();
    const lone = book('x', 'MAMA', '別の名前', 1);
    other.add(lone);
    other.add(book('y', 'ほかの本', '別の名前', 2));
    expect(decide(lone, other.library(), list('777')).outcome).toBe('same');
  });
  it('a number another book of the series holds under another title is review', () => {
    const tt = new RdbTally();
    const a = book('a', '無職転生 ~異世界行ったら本気だす~ 26', null, null);
    tt.add(a);
    tt.add(
      book('b', '無職転生 ~異世界行ったら本気だす~ 25', '無職転生 ~異世界行ったら本気だす~', 26),
    );
    expect(decide(a, tt.library(), list('3336'))).toMatchObject({ outcome: 'review' });
  });
});

describe('a series being formed takes RanobeDB’s title (decision 1)', () => {
  it('ten fanbooks coming in, one under another name: all under 「本好きの下剋上(ふぁんぶっく)」', () => {
    // As in the library: ふぁんぶっく 1 under the main series' name (with its main volumes), 2 with
    // no series, 3 alone under a name of its own.
    const one = book('a', `${HB} ふぁんぶっく`, HB, 1);
    const two = book('b', `${HB} ふぁんぶっく2`, null, null);
    const three = book('t', `${HB} ふぁんぶっく3`, '本好きの下剋上 ふぁんぶっく', 3);
    const t = new RdbTally();
    for (const x of [
      one,
      two,
      three,
      book('m1', `${HB} 第一部 兵士の娘I`, HB, 1),
      book('m2', `${HB} 第一部 兵士の娘II`, HB, 2),
    ])
      t.add(x);
    const lib = t.library();
    expect(decide(one, lib, list('6581'))).toMatchObject({
      outcome: 'move',
      name: '本好きの下剋上(ふぁんぶっく)',
      index: 1,
    });
    expect(decide(two, lib, list('6581'))).toMatchObject({
      outcome: 'join',
      name: '本好きの下剋上(ふぁんぶっく)',
    });
    expect(decide(three, lib, list('6581'))).toMatchObject({
      outcome: 'onename',
      name: '本好きの下剋上(ふぁんぶっく)',
      index: 3,
    });
  });
});

describe('a series of one book', () => {
  const side: RdbList = {
    sid: '8813',
    title: '本好きの下剋上~司書になるためには手段を選んでいられません~貴族院外伝 一年生',
    books: [{ id: '24737', title: `${HB}貴族院外伝 一年生`, sort: 1 }],
  };
  const lone: RdbList = {
    sid: '1',
    title: 'ひとりの本',
    books: [{ id: '2', title: 'ひとりの本', sort: 1 }],
  };
  it('is a series as part of a work (related to another), never alone', () => {
    const idx = buildIndex([side, lone]);
    const a = {
      uuid: 'a',
      title: `${HB}貴族院外伝 一年生`,
      series: null,
      index: null,
      hit: matchTitle(idx, `${HB}貴族院外伝 一年生`),
    };
    const b = {
      uuid: 'b',
      title: 'ひとりの本',
      series: null,
      index: null,
      hit: matchTitle(idx, 'ひとりの本'),
    };
    const t = new RdbTally();
    t.add(a);
    t.add(b);
    expect(decide(a, t.library(), { ...side, related: true })).toMatchObject({
      outcome: 'join',
      name: side.title,
      index: 1,
    });
    expect(decide(b, t.library(), lone).outcome).toBe('none');
  });
});

describe('helpers', () => {
  it('names of one work share a start', () => {
    expect(shareStart(HB, '本好きの下剋上')).toBe(true);
    expect(shareStart(HB, '本好きの下剋上(ふぁんぶっく)')).toBe(true);
    expect(shareStart('人喰い三部作', 'MAMA')).toBe(false);
    // Spellings of one name (the rehearsal's "left alone" list).
    expect(shareStart('86─エイティシックス─', '86―エイティシックス―')).toBe(true);
    expect(
      shareStart('さて、異世界を攻略しようか。', 'さて、異世界（ゲームガルド）を攻略しようか。'),
    ).toBe(true);
    // Another edition's series stays apart.
    expect(shareStart('新装版 ロードス島戦記', 'ロードス島戦記')).toBe(false);
    expect(
      shareStart(
        '君に恋をするなんて、ありえないはずだった',
        '君に恋をしただけじゃ、何も変わらないはずだった',
      ),
    ).toBe(false);
  });
  it('an entry’s place in its list', () => {
    expect(entryPlace(list('6581'), '9003')).toBe(3);
  });
  it('reads a RanobeDB series answer with its related series', () => {
    const r = parseSeriesAnswer('4239', {
      series: {
        title_orig: 'X',
        books: [{ id: 1, title_orig: 'X 1', sort_order: 1 }],
        child_series: [{ id: 6581, relation_type: 'side story' }],
      },
    });
    expect(r?.list.books[0]).toEqual({ id: '1', title: 'X 1', sort: 1 });
    expect(r?.related).toEqual(['6581']);
  });
});

describe('the spot list’s three findings (rehearsal of 2026-12-01)', () => {
  it('an edition RanobeDB doesn’t list matches no entry (魔王様、リトライ！【完全版】)', () => {
    const idx = buildIndex([
      {
        sid: '8702',
        title: '魔王様、リトライ!',
        books: [{ id: '28601', title: '魔王様、リトライ! : 5', sort: 5 }],
      },
    ]);
    expect(matchTitle(idx, '魔王様、リトライ！【完全版】 ： 5')).toBeNull();
    expect(matchTitle(idx, '魔王様、リトライ！ ： 5')?.bid).toBe('28601');
  });
  it('a book joins the library’s name, never one apart from it (りすか)', () => {
    const risu: RdbList = {
      sid: '17989',
      title: '新本格魔法少女りすか',
      books: [
        { id: '1', title: '新本格魔法少女りすか', sort: 1 },
        { id: '2', title: '新本格魔法少女りすか2', sort: 2 },
        { id: '3', title: '新本格魔法少女りすか3', sort: 3 },
        { id: '4', title: '新本格魔法少女りすか4', sort: 4 },
      ],
    };
    const idx = buildIndex([risu]);
    const mk = (u: string, t: string, s: string | null, i: number | null): RdbBook => ({
      uuid: u,
      title: t,
      series: s,
      index: i,
      hit: matchTitle(idx, t),
    });
    const one = mk('a', '新本格魔法少女りすか', null, null);
    const others = [
      mk('b', '新本格魔法少女りすか2', null, null),
      mk('c', '新本格魔法少女りすか3', null, null),
      mk('d', '新本格魔法少女りすか4', 'りすかシリーズ', 4),
    ];
    const t = new RdbTally();
    for (const x of [one, ...others]) t.add(x);
    expect(decide(one, t.library(), risu)).toMatchObject({
      outcome: 'join',
      name: 'りすかシリーズ',
    });
  });
  it('a number only from the list place, where the series’ numbers don’t follow the list: review', () => {
    const boogie: RdbList = {
      sid: '180',
      title: 'ブギーポップ',
      books: [
        { id: 'a', title: 'ブギーポップは笑わない', sort: 1 },
        { id: 'b', title: 'ビートのディシプリン SIDE1', sort: 2 },
        { id: 'c', title: 'ブギーポップ・リターンズ', sort: 3 },
      ],
    };
    const idx = buildIndex([boogie]);
    const mk = (u: string, t: string, s: string | null, i: number | null): RdbBook => ({
      uuid: u,
      title: t,
      series: s,
      index: i,
      hit: matchTitle(idx, t),
    });
    const beat = mk('x', 'ビートのディシプリン SIDE1', null, null);
    const t = new RdbTally();
    t.add(beat);
    t.add(mk('y', 'ブギーポップは笑わない', 'ブギーポップ', 1));
    t.add(mk('z', 'ブギーポップ・リターンズ', 'ブギーポップ', 2));
    expect(decide(beat, t.library(), boogie)).toMatchObject({ outcome: 'review' });
  });
});

describe('a bonus story is no volume', () => {
  it('a title printing 掌編 / SS its entry lacks matches no entry', () => {
    const idx = buildIndex([
      {
        sid: '1',
        title: 'わたし、二番目の彼女でいいから。',
        books: [
          { id: '1', title: 'わたし、二番目の彼女でいいから。', sort: 1 },
          { id: '9', title: 'わたし、二番目の彼女でいいから。 SS集', sort: 9 },
        ],
      },
    ]);
    expect(
      matchTitle(idx, 'わたし、二番目の彼女でいいから。【バレンタイン特別賞編掌編2022】'),
    ).toBeNull();
    expect(matchTitle(idx, 'わたし、二番目の彼女でいいから。 SS集')?.bid).toBe('9');
  });
});

describe('rule B: an edition RanobeDB does not list is its own series', () => {
  const b = (
    uuid: string,
    title: string,
    series: string,
    index: number | null,
    label: string | null,
  ) => ({
    uuid,
    title,
    series,
    index,
    label,
  });
  const run = (books: ReturnType<typeof b>[]) => {
    const t = new EditionTally();
    for (const x of books) t.add(x);
    return t.decide();
  };

  it('moves the children’s imprint beside the same work on its numbers (本好き)', () => {
    const S = '本好きの下剋上';
    const d = run([
      b('m3', `${S} 第一部 兵士の娘3`, S, 3, null),
      b('m5', `${S} 第一部 兵士の娘5`, S, 5, null),
      b('j3', `${S} 第一部 兵士の娘3`, S, 3, 'TOジュニア文庫'),
      b('j5', `${S} 第一部 兵士の娘5`, S, 5, 'TOジュニア文庫'),
      b('js', `${S} 第一部 兵士の娘 短編集`, S, 1, 'TOジュニア文庫'),
    ]);
    expect(d.get('j3')).toMatchObject({
      outcome: 'edition',
      name: `${S}(TOジュニア文庫)`,
      index: 3,
    });
    expect(d.get('j5')).toMatchObject({ outcome: 'edition', index: 5 });
    expect(d.get('js')).toMatchObject({ outcome: 'review', index: null });
    expect(d.has('m3')).toBe(false);
  });

  it('moves it beside another imprint of the work (バッテリー), the imprint read from the label', () => {
    const d = run([
      b('a', 'バッテリー', 'バッテリー', 1, '角川文庫'),
      b('b', 'バッテリーII', 'バッテリー', 2, '角川文庫'),
      b('j', 'バッテリーIII', 'バッテリー', 3, '角川つばさ文庫 = Kadokawa Tsubasa Bunko'),
    ]);
    expect(d.get('j')).toMatchObject({
      outcome: 'edition',
      name: 'バッテリー(角川つばさ文庫)',
      index: 3,
    });
  });

  it('leaves a series first published by a children’s imprint, and another work', () => {
    expect(
      run([
        b('1', '夜カフェ（3）', '夜カフェ', 3, '講談社青い鳥文庫'),
        b('2', '夜カフェ（8）', '夜カフェ', 8, null),
      ]).size,
    ).toBe(0);
    const S = '海に願いを 風に祈りを そして君に誓いを';
    expect(
      run([
        b('1', S, S, 1, '野いちごジュニア文庫'),
        b('2', '明日の世界が君に優しくありますように', S, 2, 'スターツ出版文庫'),
      ]).size,
    ).toBe(0);
  });

  it('two books on one number of the new series go to review', () => {
    const S = 'カラダ探し';
    const d = run([
      b('o', `${S} 前夜`, S, 1, 'JUMP j BOOKS'),
      b('a', `${S} 第三夜①`, S, 1, '双葉社ジュニア文庫'),
      b('c', `${S}①`, S, 1, '双葉社ジュニア文庫'),
    ]);
    expect(d.get('a')?.outcome).toBe('review');
    expect(d.get('c')?.outcome).toBe('review');
  });
});

describe('rule B: numbers and imprints from the title', () => {
  it('reads the imprint a title prints and never takes a date for a number', () => {
    const t = new EditionTally();
    t.add({ uuid: 'o', title: '復讐教室', series: '復讐教室', index: 1, label: '双葉文庫' });
    t.add({
      uuid: 'a',
      title: '復讐教室①',
      series: '復讐教室',
      index: 1,
      label: '双葉社ジュニア文庫',
    });
    t.add({
      uuid: 'b',
      title: '双葉社ジュニア文庫 復讐教室 ： 2',
      series: '復讐教室',
      index: 2,
      label: null,
    });
    t.add({
      uuid: 'g',
      title: '復讐教室 起源8.08',
      series: '復讐教室',
      index: 3,
      label: '双葉社ジュニア文庫',
    });
    const d = t.decide();
    expect(d.get('b')).toMatchObject({
      outcome: 'edition',
      name: '復讐教室(双葉社ジュニア文庫)',
      index: 2,
    });
    expect(d.get('g')).toMatchObject({ outcome: 'review', index: null });
    expect(d.has('o')).toBe(false);
  });
});

describe('rule A never moves a book out of an edition’s own series (2026-12-02)', () => {
  it('leaves 最弱テイマー’s TOジュニア文庫 volume in its edition series', () => {
    const S = '最弱テイマーはゴミ拾いの旅を始めました。';
    const list = { sid: '1', title: S, books: [{ id: 'b2', title: `${S}2`, sort: 2 }] };
    const t = new RdbTally();
    const book = {
      uuid: 'u',
      title: `${S}2`,
      series: `${S}(TOジュニア文庫)`,
      index: 2,
      hit: { sid: '1', bid: 'b2', group: groupKey(S) },
    };
    t.add(book);
    t.add({
      uuid: 'm',
      title: `${S}3`,
      series: S,
      index: 3,
      hit: { sid: '1', bid: 'b3', group: groupKey(S) },
    });
    expect(decide(book, t.library(), list).outcome).toBe('leave');
  });
});

describe('a full-width space in a series name (2026-12-02)', () => {
  it('a series written with one counts as Calibre’s plain-space name after the write', async () => {
    const { fieldEquals } = await import('../src/cleanup/stage2-batches');
    const cur = {
      series: '異世界賢者の転生無双 ～ゲームの知識で異世界最強～',
      seriesIndex: 3,
    } as never;
    expect(
      fieldEquals(
        'series',
        cur,
        { name: '異世界賢者の転生無双　～ゲームの知識で異世界最強～', index: 3 },
        false,
      ),
    ).toBe(true);
    expect(fieldEquals('series', cur, { name: '異世界賢者の転生無双', index: 3 }, false)).toBe(
      false,
    );
  });
});

describe('a series under its plain and its 「」-wrapped spelling (2026-12-04 Preview)', () => {
  // japanese-library: 災難Ⅰ/Ⅱ under あるゾンビ少女, 入学Ⅰ/Ⅱ under 「あるゾンビ少女」, two each; the
  // tie went to 「 by sorting first and the plain spelling's books were to take the brackets.
  const S = 'あるゾンビ少女';
  const zl: RdbList = {
    sid: 'z',
    title: 'あるゾンビ少女の災難',
    books: [
      { id: 'b1', title: 'あるゾンビ少女の災難Ⅰ', sort: 1 },
      { id: 'b2', title: 'あるゾンビ少女の災難Ⅱ', sort: 2 },
      { id: 'b3', title: 'あるゾンビ少女の入学Ⅰ', sort: 3 },
      { id: 'b4', title: 'あるゾンビ少女の入学Ⅱ', sort: 4 },
    ],
  };
  const zb = (uuid: string, n: number, series: string): RdbBook => ({
    uuid,
    title: zl.books[n - 1].title,
    series,
    index: n,
    hit: { sid: 'z', bid: `b${n}`, group: groupKey(S) },
  });
  const run = (books: RdbBook[]) => {
    const t = new RdbTally();
    for (const b of books) t.add(b);
    const lib = t.library();
    return books.map((b) => decide(b, lib, zl));
  };
  it('the plain spelling is the name: the wrapped books lose the brackets, numbers kept', () => {
    const d = run([
      zb('s1', 1, S),
      zb('s2', 2, S),
      zb('n1', 3, `「${S}」`),
      zb('n2', 4, `「${S}」`),
    ]);
    expect(d[0].outcome).toBe('same');
    expect(d[1].outcome).toBe('same');
    expect(d[2]).toMatchObject({ outcome: 'onename', name: S, index: 3 });
    expect(d[3]).toMatchObject({ outcome: 'onename', name: S, index: 4 });
  });
  it('also when more books carry the wrapped one', () => {
    const d = run([zb('s1', 1, S), zb('n0', 2, `「${S}」`), zb('n1', 3, `「${S}」`)]);
    expect(d[0].outcome).toBe('same');
    expect(d[1]).toMatchObject({ outcome: 'onename', name: S, index: 2 });
  });
  it('a wrapped name with no plain spelling beside it is the name as before', () => {
    const d = run([zb('n1', 1, `「${S}」`), zb('n2', 2, `「${S}」`)]);
    expect(d.map((x) => x.outcome)).toEqual(['same', 'same']);
  });
});

describe('a title that is only the series’ name (run 7’s spot check, 2026-12-06)', () => {
  // 今日から俺はロリのヒモ!: volume 1 is titled as the series; five unnumbered scans carry that
  // title too (5991's text is volume 5's). Volume 1 (22794) is in the series on #1.
  const S = '今日から俺はロリのヒモ!';
  const loli: RdbList = {
    sid: '5909',
    title: S,
    books: [
      { id: '18214', title: S, sort: 1 },
      { id: '18215', title: `${S}2`, sort: 2 },
      { id: '18216', title: `${S}3`, sort: 3 },
    ],
  };
  const idx = buildIndex([loli]);
  const mk = (u: string, t: string, s: string | null, i: number | null, rdbId?: string) =>
    ({ uuid: u, title: t, series: s, index: i, hit: matchTitle(idx, t), rdbId }) as RdbBook;
  const lib = (...extra: RdbBook[]) => {
    const t = new RdbTally();
    for (const b of [
      mk('v1', '今日から俺はロリのヒモ！', S, 1),
      mk('v2', '今日から俺はロリのヒモ！ 2', S, 2),
      mk('v3', '今日から俺はロリのヒモ！ 3', S, 3),
      ...extra,
    ])
      t.add(b);
    return t.library();
  };
  it('a copy printing no number is review, not volume 1', () => {
    const scan = mk('scan', S, null, null);
    expect(decide(scan, lib(scan), loli)).toMatchObject({
      outcome: 'review',
      why: 'Its title is only the series’ name and prints no number: nothing says which volume it is',
    });
  });
  it('its own RanobeDB id being volume 1’s, it joins on 1', () => {
    const own = mk('own', S, null, null, '18214');
    expect(decide(own, lib(own), loli)).toMatchObject({ outcome: 'join', name: S, index: 1 });
  });
  it('a title printing its number joins as before', () => {
    const two = mk('two', `${S}2`, null, null);
    expect(decide(two, lib(two), loli)).toMatchObject({ outcome: 'join', name: S, index: 2 });
  });
});

describe('a title alone is no work: authors (2026-12-06 audit)', () => {
  const S = 'リア王!';
  const lear: RdbList = {
    sid: '9000',
    title: S,
    books: [
      { id: '9505', title: 'リア王!', sort: 1 },
      { id: '9506', title: 'リア王!2', sort: 2 },
    ],
  };
  const idx = buildIndex([lear]);
  const mk = (u: string, t: string, s: string | null, i: number | null, authors: string[]) =>
    ({ uuid: u, title: t, series: s, index: i, hit: matchTitle(idx, t), authors }) as RdbBook;
  const ln = mk('ln', 'リア王!2', S, 2, ['若桜拓海']);
  it('Shakespeare’s 「リア王」 does not join the light novel 「リア王!」', () => {
    const play = mk('play', 'リア王', null, null, ['シェイクスピア']);
    const t = new RdbTally();
    for (const b of [ln, play]) t.add(b);
    expect(decide(play, t.library(), lear)).toMatchObject({
      outcome: 'review',
      why: 'None of its authors is an author of the series’ books',
    });
  });
  it('the first volume by the same author joins; a spelling of the name with a space and a reading is the same', () => {
    const one = mk('one', 'リア王!', null, null, ['若桜 拓海(わかさたくみ)']);
    const t = new RdbTally();
    for (const b of [ln, one]) t.add(b);
    expect(decide(one, t.library(), lear)).toMatchObject({ outcome: 'join', name: S, index: 1 });
  });
});

describe('full-width names (2026-12-06, the no-regression check)', () => {
  const K = '記憶喪失の君と、君だけを忘れてしまった僕';
  const KH = '記憶喪失の君と､君だけを忘れてしまった僕';
  const kl: RdbList = {
    sid: '9100',
    title: `${KH}。`,
    books: [
      { id: '91', title: `${KH}。`, sort: 1 },
      { id: '92', title: `${KH}。2～夢を編む世界～`, sort: 2 },
    ],
  };
  const ki = buildIndex([kl]);
  const kb = (uuid: string, title: string, series: string | null, n: number | null): RdbBook => ({
    uuid,
    title,
    series,
    index: n,
    hit: matchTitle(ki, title),
  });
  it('fullWidthName folds only the half-width katakana range', () => {
    expect(fullWidthName(KH)).toBe(K);
    expect(fullWidthName('ｿｰﾄﾞｱｰﾄ･ｵﾝﾗｲﾝ｡')).toBe('ソードアート・オンライン。');
    expect(fullWidthName('Re:ゼロ ABC 123!')).toBe('Re:ゼロ ABC 123!');
  });
  it('a series RanobeDB names with 「､」 is written with 「、」; one written with 「､」 is written again', () => {
    const books = [kb('a', `${K}。`, null, null), kb('b', `${K}。2～夢を編む世界～`, null, null)];
    const t = new RdbTally();
    for (const b of books) t.add(b);
    expect(decide(books[0], t.library(), kl)).toMatchObject({ outcome: 'join', name: `${K}。` });
    const held = [kb('c', `${K}。`, KH, 1), kb('d', `${K}。2～夢を編む世界～`, KH, 2)];
    const t2 = new RdbTally();
    for (const b of held) t2.add(b);
    expect(decide(held[1], t2.library(), kl)).toMatchObject({
      outcome: 'onename',
      name: K,
      index: 2,
    });
  });
});

describe('a store’s series stays the series (2026-12-06, the no-regression check)', () => {
  const S = '左遷先は女性都市!';
  const TB = '左遷先は女性都市!TB ~バニーの街でいちゃラブハーレム~';
  const tbl: RdbList = { sid: '15947', title: TB, books: [{ id: '40714', title: TB, sort: 1 }] };
  const R = '左遷先は女性都市!R ~今度は聖女達といちゃラブハーレム~';
  const main: RdbList = { sid: '9000', title: S, books: [{ id: '9002', title: R, sort: 2 }] };
  const ti = buildIndex([tbl, main]);
  const mate: RdbBook = {
    uuid: 'r',
    title: '左遷先は女性都市！R ～今度は聖女達といちゃラブハーレム～',
    series: S,
    index: 2,
    hit: matchTitle(ti, '左遷先は女性都市！R ～今度は聖女達といちゃラブハーレム～'),
  };
  const tb = (series: string, n: number, extra: Partial<RdbBook>): RdbBook => ({
    uuid: 'tb',
    title: '左遷先は女性都市！TB ～バニーの街でいちゃラブハーレム～',
    series,
    index: n,
    hit: matchTitle(ti, '左遷先は女性都市！TB ～バニーの街でいちゃラブハーレム～'),
    ...extra,
  });
  const libOf = (b: RdbBook) => {
    const t = new RdbTally();
    t.add(mate);
    t.add(b);
    return t.library();
  };
  it('reads the series name of an Amazon series line', () => {
    expect(amazonSeriesName('全6冊中4番目の本   左遷先は女性都市!')).toBe(S);
    expect(amazonSeriesName('全24冊中3番目の本   【TOジュニア文庫】本好きの下剋上')).toBe(
      '【TOジュニア文庫】本好きの下剋上',
    );
    expect(amazonSeriesName(null)).toBeNull();
  });
  it('never moves a book out of the series its own Amazon record lists it in, into a one-book series', () => {
    const b = tb(S, 4, { amazonSeries: S });
    expect(decide(b, libOf(b), tbl)).toMatchObject({ outcome: 'leave' });
    // Without the store's word the move stands as before.
    const c = tb(S, 4, { amazonSeries: null });
    expect(decide(c, libOf(c), tbl)).toMatchObject({ outcome: 'move', name: TB, index: 1 });
  });
  it('puts its own move of such a book back, as it was before the write', () => {
    const b = tb(TB, 1, {
      amazonSeries: S,
      wrote: { name: TB, index: 1, fromName: S, fromIndex: 4 },
    });
    expect(decide(b, libOf(b), tbl)).toMatchObject({ outcome: 'move', name: S, index: 4 });
    // Changed in Calibre since the write (the user's or another pass's value): left.
    const moved = tb(TB, 2, {
      amazonSeries: S,
      wrote: { name: TB, index: 1, fromName: S, fromIndex: 4 },
    });
    expect(decide(moved, libOf(moved), tbl).outcome).not.toBe('move');
    // The put-back written: the next run leaves it (no move back and forth).
    const back = tb(S, 4, {
      amazonSeries: S,
      wrote: { name: S, index: 4, fromName: TB, fromIndex: 1 },
    });
    expect(decide(back, libOf(back), tbl)).toMatchObject({ outcome: 'leave' });
  });
});

describe('run 9’s two proposals (2026-12-07)', () => {
  it('a series RanobeDB names after its first volume loses that volume’s number', () => {
    const V = 'クラスメイトをプロデュースして、世界一かわいい人気VTuberに育て上げるまで';
    const vt: RdbList = {
      sid: '22045',
      title: `${V} 1`,
      books: [
        { id: '55000', title: `${V} 1`, sort: 1 },
        { id: '55807', title: `${V} 2`, sort: 2 },
      ],
    };
    expect(listSeriesName(vt)).toBe(V);
    const two: RdbBook = {
      uuid: 'v2',
      title: `${V} 2`,
      series: null,
      index: null,
      authors: ['井坂つくる'],
      hit: matchTitle(buildIndex([vt]), `${V} 2`),
    };
    const t = new RdbTally();
    t.add(two);
    expect(decide(two, t.library(), vt)).toMatchObject({ outcome: 'join', name: V, index: 2 });
    // A name that is no entry's title, or whose entries don't all start with the rest, stays.
    expect(listSeriesName({ ...vt, title: '86―エイティシックス― 2' })).toBe(
      '86―エイティシックス― 2',
    );
    expect(
      listSeriesName({
        sid: '1',
        title: '探偵はもう、死んでいる。 12',
        books: [
          { id: 'a', title: '探偵はもう、死んでいる。 12', sort: 1 },
          { id: 'b', title: '別の本 13', sort: 2 },
        ],
      }),
    ).toBe('探偵はもう、死んでいる。 12');
    // The whole number goes, never only its last digit.
    expect(
      listSeriesName({
        sid: '2',
        title: 'あの本 12',
        books: [
          { id: 'a', title: 'あの本 12', sort: 1 },
          { id: 'b', title: 'あの本 13', sort: 2 },
        ],
      }),
    ).toBe('あの本');
  });
  it('a printed number is no number where the series’ books don’t sit at their printed ones', () => {
    const S = '男女の友情は成立する?(いや、しないっ!!)';
    const T = '男女の友情は成立する？（いや、しないっ!!）';
    const titles = [
      'Flag 1. じゃあ、30になっても独身だったらアタシにしときなよ？',
      'Flag 2. じゃあ、ほんとにアタシと付き合っちゃう？',
      'Flag 3. じゃあ、ずっとアタシだけ見てくれる？',
      'Flag 4. でも、わたしたち親友だよね？〈上〉',
      'Flag 4. でも、わたしたち親友だよね？〈下〉',
      'Flag 5. じゃあ、まだ30になってないけどアタシにしとこ？',
      'Flag 12. それでも、ずっとずぅ～っと一緒にいようねっ！',
    ].map((x) => `${T} ${x}`);
    const dl: RdbList = {
      sid: '11760',
      title: S,
      books: titles.map((x, k) => ({ id: `d${k}`, title: x, sort: k + 1 })),
    };
    const ix = buildIndex([dl]);
    const book = (k: number, index: number | null): RdbBook => ({
      uuid: `u${k}`,
      title: titles[k],
      series: index === null ? null : S,
      index,
      authors: ['七菜なな'],
      hit: matchTitle(ix, titles[k]),
    });
    const flag12 = book(6, null);
    const lib = (fifth: number) => {
      const t = new RdbTally();
      [book(0, 1), book(1, 2), book(2, 3), book(3, 4), book(4, 5), book(5, fifth), flag12].forEach(
        (b) => t.add(b),
      );
      return t.library();
    };
    // Flag 5 on 6 (counted straight through): 12 is not its number.
    expect(decide(flag12, lib(6), dl)).toMatchObject({ outcome: 'review', index: 12 });
    // Every book on the number it prints (the 〈下〉 prints 4 too, so none such): the number stands.
    const plain = new RdbTally();
    [book(0, 1), book(1, 2), book(2, 3), book(5, 5), flag12].forEach((b) => plain.add(b));
    expect(decide(flag12, plain.library(), dl)).toMatchObject({ outcome: 'join', index: 12 });
    // A split after the book's own number moves nothing before it: Flag 3 joins on 3.
    const flag3 = book(2, null);
    const t3 = new RdbTally();
    [book(0, 1), book(1, 2), book(3, 4), book(4, 5), book(5, 6), flag3].forEach((b) => t3.add(b));
    expect(decide(flag3, t3.library(), dl)).toMatchObject({ outcome: 'join', index: 3 });
  });
});

describe('books new arrivals have not finished with (2026-12-07, run 10)', () => {
  it('are pending until their run finishes; a book the cleanup does not know is pending', async () => {
    const { default: Database } = await import('better-sqlite3');
    const { migrateCleanup } = await import('../src/cleanup/cleanup-db');
    const { arrivalsPending } = await import('../src/cleanup/rdb-series/pass');
    const d = new Database(':memory:');
    migrateCleanup(d);
    // A library the arrivals never recorded holds none.
    expect(arrivalsPending(d, 'J')('x')).toBe(false);
    const run = (id: number, finished: number | null) =>
      d
        .prepare(
          `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, progress_json, library_id)
           VALUES (?, 'now', 'on', ?, ?, 1, ?, '{}', 'J')`,
        )
        .run(id, finished ? 'done' : 'running', finished ? 'done' : 'add', finished);
    run(54, 5);
    run(58, null);
    const known = (id: number, uuid: string, origin: string, runId: number | null) =>
      d
        .prepare(
          `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, run_id)
           VALUES ('J', ?, ?, ?, 1, ?)`,
        )
        .run(id, uuid, origin, runId);
    known(1, 'base', 'baseline', null);
    known(2, 'done', 'import', 54);
    known(3, 'running', 'import', 58);
    known(4, 'hand', 'hand', null);
    const pending = arrivalsPending(d, 'J');
    expect(pending('base')).toBe(false);
    expect(pending('done')).toBe(false);
    expect(pending('running')).toBe(true);
    expect(pending('hand')).toBe(true);
    expect(pending('not-yet-recorded')).toBe(true);
  });
});
