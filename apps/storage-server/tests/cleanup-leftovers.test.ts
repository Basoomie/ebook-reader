/**
 * Cleanup leftovers (2026-12-08, branch `cleanup-leftovers`): the pure rules of items 1-5.
 * Cases from japanese-library and manga-library (the measurements in .tmp-e2e/clo).
 */
import { describe, expect, it } from 'vitest';
import { proposeStage2, type CalibreFacts, type FileFacts } from '../src/cleanup/stage2-rules';
import {
  editionMarks,
  editionWordsLost,
  putEditionsBack,
  sameButEditions,
  withoutEditions,
} from '../src/cleanup/stage4/edition-words';
import {
  EPISODE_PLACE,
  ISSUE_PLACE,
  episodeOf,
  issueNumber,
  orderSeries,
  type SeriesBook,
} from '../src/cleanup/stage4/series-order';
import { anthologyAuthors, bookletOf } from '../src/cleanup/stage4/anthology';
import { textPageNotTheBook } from '../src/cleanup/stage4/record-judge';
import { proposeStage4, TEXT_ASIDE_HELD, TEXT_ASIDE_REASON } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

describe('item 1: a text book’s BOOK☆WALKER page that is another book', () => {
  const book = (title: string, text = '') => ({ title, text, textBook: true });
  it('sets aside a page that shares nothing with the book', () => {
    expect(
      textPageNotTheBook(
        book('永遠の手前'),
        '永遠の手前',
        { title: 'さいしょからはじめる' },
        { titles: ['永遠の手前'], authors: ['姫崎恋緒'] },
      ),
    ).toBe(true);
  });
  it('keeps a page that shares a run of the title or one of the authors', () => {
    expect(
      textPageNotTheBook(
        book('探偵ガリレオ'),
        '探偵ガリレオ',
        { title: '探偵ガリレオ 新装版の記録集' },
        { titles: ['探偵ガリレオ'], authors: ['東野圭吾'] },
      ),
    ).toBe(false);
    expect(
      textPageNotTheBook(
        book('てんのじ村'),
        'てんのじ村',
        { title: '難波利三' },
        { titles: ['てんのじ村'], authors: ['難波利三'] },
      ),
    ).toBe(false);
  });
});

describe('item 2: edition words the file prints', () => {
  it('finds the marks and the words a title lost', () => {
    expect(editionMarks('裏モノJAPAN 一般版').map((m) => m.word)).toEqual(['一般版']);
    expect(withoutEditions('姫様お忍び〈新装版〉').trim()).toBe('姫様お忍び');
    expect(editionWordsLost('裏モノJAPAN', '裏モノJAPAN 一般版')).toEqual(['一般版']);
    expect(sameButEditions('裏モノJAPAN', '裏モノJAPAN 一般版')).toBe(true);
    expect(sameButEditions('裏モノJAPAN', '表モノJAPAN 一般版')).toBe(false);
  });
  it('puts a lost word back where the file prints it', () => {
    expect(putEditionsBack('裏モノJAPAN', '裏モノJAPAN 一般版')).toBe('裏モノJAPAN 一般版');
    expect(putEditionsBack('姫様お忍び', '姫様お忍び〈新装版〉')).toBe('姫様お忍び〈新装版〉');
    // Never after a colon: the mark goes where the file has it.
    expect(putEditionsBack('穏やかな終末:1', '穏やかな終末【通常版】:1')).toBe(
      '穏やかな終末【通常版】:1',
    );
    // After the whole title: past its closing wave dash (live copy, 2026-12-08: 22022, 28117).
    expect(
      putEditionsBack(
        'またね。～もう会えなくても、君との恋を忘れない～',
        'またね。～もう会えなくても、君との恋を忘れない～【スターツ出版文庫版】',
      ),
    ).toBe('またね。～もう会えなくても、君との恋を忘れない～【スターツ出版文庫版】');
    expect(
      putEditionsBack(
        '世界で唯一の加護が開花するなんて聞いてません！～',
        '世界で唯一の加護が開花するなんて聞いてません！～【特別版】',
      ),
    ).toBe('世界で唯一の加護が開花するなんて聞いてません！～【特別版】');
    expect(putEditionsBack('大逆転 ～2', '大逆転 ～2【通常版】')).toBe('大逆転 ～2【通常版】');
    expect(putEditionsBack('賢者の書', '賢者の書（新装版）')).toBe('賢者の書（新装版）');
    // A space only where the file has one; a digital edition is a store note (manga-library).
    expect(
      putEditionsBack('スーパーの裏でヤニ吸うふたり 6巻', 'スーパーの裏でヤニ吸うふたり 6巻通常版'),
    ).toBe('スーパーの裏でヤニ吸うふたり 6巻通常版');
    expect(putEditionsBack('裏モノJAPAN1112', '裏モノJAPAN1112 一般版')).toBe(
      '裏モノJAPAN1112 一般版',
    );
    expect(
      putEditionsBack('年下わんこは噛みつかない', '年下わんこは噛みつかない【デジタル特装版】'),
    ).toBeNull();
    expect(putEditionsBack('バイク小説短編集 僕は', '新装版バイク小説短編集 僕は')).toBe(
      '新装版 バイク小説短編集 僕は',
    );
    // Another title is never touched.
    expect(putEditionsBack('別の本', '裏モノJAPAN 一般版')).toBeNull();
  });
});

describe('item 4a: episodes of a volume', () => {
  it('reads the volume and the episode', () => {
    expect(episodeOf('デッキひとつで異世界探訪1（分冊版）【第3話】')).toEqual({
      volume: 1,
      episode: 3,
    });
    expect(episodeOf('デッキひとつで異世界探訪1')).toBeNull();
  });
});

describe('item 4b: magazine issues', () => {
  it('numbers by the issue, zero-padded', () => {
    expect(issueNumber('週刊少年マガジン 2026年32号')).toBeCloseTo(2026.32, 6);
    expect(issueNumber('LaLa 2024年1月号')).toBeCloseTo(2024.01, 6);
  });
  it('leaves a printed running number to the store', () => {
    expect(issueNumber('Tarzan(ターザン) No.830')).toBeNull();
  });
});

describe('item 4d: anthology contributors', () => {
  const book = (title: string, authors: string[]) => ({ title, authors }) as never;
  const rec = (title: string, authors: { name: string; role: string }[]) =>
    ({ amazon: { product: { title, authors } }, bookwalker: null }) as never;
  const dec = { trace: { amazonIdentified: true, cleaned: {} } } as never;
  it("takes Amazon's list in place of a placeholder", () => {
    expect(
      anthologyAuthors(
        book('お兄ちゃんはおしまい！ 公式アンソロジー 5', ['アンソロジー']),
        rec('お兄ちゃんはおしまい！ 公式アンソロジー 5', [
          { name: 'ねことうふ', role: '著' },
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toEqual(['ねことうふ', '甲', '乙']);
  });
  it("never takes a store's shortened list over another record's fuller one", () => {
    const r = {
      amazon: {
        product: {
          title: 'お兄ちゃんはおしまい！ 公式アンソロジーコミック: 5',
          authors: ['今村 亮', '土居 真紀子', '北屋 けけ', 'なもり'].map((name) => ({
            name,
            role: '著',
          })),
        },
      },
      bookwalker: {
        detail: {
          title: 'お兄ちゃんはおしまい！ 公式アンソロジーコミック: 5',
          credits: [
            { role: '著者', name: '今村 亮' },
            { role: '著者', name: '土居 真紀子' },
          ],
        },
      },
      file: { creators: [] },
    } as never;
    const notIdentified = {
      trace: { amazonIdentified: false, cleaned: { bookwalker: true } },
    } as never;
    expect(
      anthologyAuthors(
        book('お兄ちゃんはおしまい！ 公式アンソロジーコミック: 5', ['アンソロジー']),
        r,
        notIdentified,
      ),
    ).toBeNull();
  });
  it('never drops a contributor Calibre holds, a joined name read as its people', () => {
    const bwOnly = (credits: { role: string; name: string }[]) =>
      ({
        amazon: null,
        bookwalker: { detail: { title: 'リコリス・リコイル 公式コミックアンソロジー', credits } },
        file: { creators: [] },
      }) as never;
    const bwDec = {
      ...dec,
      trace: { ...dec.trace, cleaned: { ...dec.trace.cleaned, bookwalker: true } },
    } as never;
    expect(
      anthologyAuthors(
        book('リコリス・リコイル 公式コミックアンソロジー', ['いみぎむる', 'ikra', 'たもりただぢ']),
        bwOnly([
          { role: '著者', name: 'いみぎむる' },
          { role: '原作', name: 'Spider Lily' },
        ]),
        bwDec,
      ),
    ).toBeNull();
    expect(
      anthologyAuthors(
        book('リコリス・リコイル 公式コミックアンソロジー', ['クロ/ホタテユウキ/いけ']),
        bwOnly([
          { role: '著', name: 'クロ' },
          { role: '著', name: 'ホタテユウキ' },
        ]),
        bwDec,
      ),
    ).toBeNull();
  });
  it("never takes as an author someone the book's own file credits as its illustrator", () => {
    const r = {
      amazon: {
        product: {
          title: 'VS.こち亀 ノベライズアンソロジー',
          authors: [
            { name: '秋本治', role: '著' },
            { name: '赤塚不二夫', role: '著' },
            { name: '浅野直之', role: '著' },
            { name: '朝井リョウ', role: '著' },
          ],
        },
      },
      bookwalker: null,
      file: {
        creators: [
          { name: '浅野直之', role: 'ill' },
          { name: '秋本治', role: 'aut' },
          { name: '赤塚不二夫', role: 'aut' },
          { name: '朝井リョウ', role: 'aut' },
        ],
      },
    } as never;
    expect(
      anthologyAuthors(book('VS.こち亀 ノベライズアンソロジー', ['秋本治', '朝井リョウ']), r, dec),
    ).toEqual(['秋本治', '赤塚不二夫', '朝井リョウ']);
  });
  it('never drops someone a record credits, nor takes a placeholder', () => {
    expect(
      anthologyAuthors(
        book('作品アンソロジー', ['渡航', '甲']),
        rec('作品アンソロジー', [
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
          { name: '渡航', role: '原作' },
        ]),
        dec,
      ),
    ).toBeNull();
    expect(
      anthologyAuthors(
        book('作品アンソロジー', ['甲']),
        rec('作品アンソロジー', [
          { name: '編集部', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toBeNull();
    // Another volume's record (2025 vs 2026) is no list of this book's.
    expect(
      anthologyAuthors(
        book('闇BLアンソロジー2025', ['甲']),
        rec('闇BLアンソロジー2026', [
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toBeNull();
  });
});

describe('item 4e: booklets', () => {
  it('reads the series and the volume', () => {
    expect(
      bookletOf('「お兄ちゃんはおやすみ！」お兄ちゃんはおしまい！7巻 特装版小冊子電子版'),
    ).toEqual({
      series: 'お兄ちゃんはおしまい!',
      volume: 7,
    });
    expect(bookletOf('きみが死ぬまで恋をしたい：5 「けんかのあとは」 特装版小冊子電子版')).toEqual({
      series: 'きみが死ぬまで恋をしたい',
      volume: 5,
    });
    expect(bookletOf('「古谷家」大室家 特装版小冊子電子版')).toEqual({
      series: '大室家',
      volume: null,
    });
    expect(bookletOf('大室家 1')).toBeNull();
  });
});

describe('item 5: an empty language on a Japanese text', () => {
  const JA =
    '終物語 上 西尾維新 講談社 本書は二〇一三年十月に講談社ＢＯＸより刊行されたものです。私立直江津高校の二年生、阿良々木暦は、ある日の放課後、後輩の忍野扇に呼び出された。';
  const file = (o: Partial<FileFacts> = {}): FileFacts => ({
    title: '終物語 上',
    creators: [],
    publishers: [],
    languages: ['en'],
    identifiers: [],
    asin: null,
    cover: null,
    frontText: JA,
    colophonText: JA,
    ...o,
  });
  const cal = (o: Partial<CalibreFacts> = {}): CalibreFacts => ({
    title: '終物語 上',
    titleSort: null,
    authors: ['西尾維新'],
    authorSort: null,
    tags: [],
    hasCover: false,
    cover: null,
    identifiers: {},
    publisher: null,
    languages: [],
    illustrators: null,
    ...o,
  });
  const lang = (c: CalibreFacts, f: FileFacts) =>
    proposeStage2(c, f).find((p) => p.field === 'languages');
  it("fills Japanese, not the file's declared English", () => {
    expect(lang(cal(), file())?.new).toEqual(['jpn']);
  });
  it("still fills a declared language that isn't contradicted", () => {
    const en =
      'The Doctor’s Wife. Translated from the Japanese by Wakako Hironaka and Ann Siller Kostant. Kodansha International, Tokyo and New York.';
    expect(lang(cal(), file({ frontText: en, colophonText: en }))?.new).toEqual(['eng']);
    expect(lang(cal(), file({ languages: ['ja'] }))?.new).toEqual(['jpn']);
  });
  it('leaves a language Calibre has', () => {
    expect(lang(cal({ languages: ['jpn'] }), file())).toBeUndefined();
  });
});

describe('items 4a and 4b through the series step', () => {
  let n = 0;
  const DECK = 'デッキひとつで異世界探訪';
  const sb = (p: Partial<SeriesBook> & { title: string }): SeriesBook => {
    n++;
    return {
      uuid: `b${n}`,
      calibreId: n,
      name: DECK,
      index: 1,
      indexFrom: 'store',
      nameFrom: 'store',
      kind: 'full',
      own: [p.title],
      titleFrom: 'file',
      authors: ['著者'],
      records: [],
      storeSeries: [DECK],
      pool: [],
      date: null,
      ...p,
    };
  };
  it('episodes of volume 1 go on 1.0N beside volume 1, automatically', () => {
    const books = [
      sb({ title: `${DECK} 1` }),
      sb({ title: `${DECK}1（分冊版）【第1話】` }),
      sb({ title: `${DECK}1（分冊版）【第2話】` }),
    ];
    const c = new Map(orderSeries(books).map((x) => [x.uuid, x]));
    expect(c.get(books[1].uuid)).toMatchObject({ index: 1.01, from: EPISODE_PLACE });
    expect(c.get(books[1].uuid)?.review).toBeUndefined();
    expect(c.get(books[2].uuid)).toMatchObject({ index: 1.02, from: EPISODE_PLACE });
    expect(c.get(books[2].uuid)?.review).toBeUndefined();
  });
  // As live (ドラゴンマガジン 2022年9月号: the models' running numbers 7 and 9, in review).
  it('magazine issues by the issue', () => {
    const MAG = 'ドラゴンマガジン';
    const books = [
      sb({
        name: MAG,
        storeSeries: [MAG],
        index: 7,
        indexFrom: 'models',
        title: `${MAG} 2022年9月号`,
      }),
      sb({
        name: MAG,
        storeSeries: [MAG],
        index: 9,
        indexFrom: 'models',
        title: `${MAG} 2023年5月号`,
      }),
    ];
    const c = new Map(orderSeries(books).map((x) => [x.uuid, x]));
    expect(c.get(books[0].uuid)).toMatchObject({ index: 2022.09, from: ISSUE_PLACE });
    expect(c.get(books[1].uuid)).toMatchObject({ index: 2023.05, from: ISSUE_PLACE });
    expect(c.get(books[0].uuid)?.review).toBeUndefined();
  });
});

describe('item 1, the live Preview: a book whose BOOK☆WALKER page was set aside', () => {
  const book: Stage2Book = {
    calibreId: 1,
    uuid: 'u1',
    title: '日記 15',
    titleSort: null,
    authors: ['作者'],
    authorSort: null,
    tags: [],
    hasCover: false,
    path: 'a/b (1)',
    filePath: 'a/b (1)/b.epub',
    lastModified: null,
    identifiers: {},
    publisher: null,
    languages: [],
    illustrators: [],
  };
  const record = (bookwalker: Record<string, unknown>) =>
    ({
      calibre: { cal_title: book.title },
      file: { opf_title: book.title },
      amazon: { product: { title: '日記 15 一九二九年' }, picked_from_search: false },
      ranobedb: {},
      bookwalker,
    }) as unknown as RefRecord;
  const decision = {
    values: {
      t: '日記 15 一九二九年',
      au: ['作者'],
      il: [],
      se: null,
      ix: null,
      fmt: 'novel',
      kind: 'full',
    },
    auto: { t: true, au: true, il: true, se: true, ix: true, fmt: true, kind: true },
    numberGuess: null,
    amazonRejected: null,
    kindMarker: null,
    trace: {
      amazonIdentified: true,
      amazonByAsin: true,
      ranobedbIdentified: false,
      amazon: {},
      cleaned: { file: '', amazon: null, ranobedb: null, bookwalker: null },
      colophonIllustrators: [],
      imprints: [],
    },
  } as unknown as Stage4Decision;
  const propose = (bookwalker: Record<string, unknown>) =>
    proposeStage4({
      book,
      extras: { comments: null, series: null, seriesIndex: null } as never,
      record: record(bookwalker),
      decision,
      bookmeter: null,
      natively: null,
      readings: new Map(),
      cover: null,
      applied: new Map(),
      sameDistance: 5,
      smallCoverPx: 800,
      ai: null,
      seriesSpelling: new Map(),
    } as Parameters<typeof proposeStage4>[0]);
  const classOf = (ps: ReturnType<typeof proposeStage4>, field: string) =>
    ps.find((p) => p.field === field)?.class;

  it('holds the format and the title in review', () => {
    const ps = propose({
      rejected: ['https://bookwalker.jp/x/'],
      text_aside: 'https://bookwalker.jp/x/',
    });
    expect(classOf(ps, 'format')).toBe('review');
    expect(classOf(ps, 'title')).toBe('review');
    expect(ps.find((p) => p.field === 'format')?.reason).toBe(TEXT_ASIDE_REASON);
    expect([...TEXT_ASIDE_HELD].sort()).toEqual([
      'description',
      'format',
      'illustrator',
      'series',
      'title',
    ]);
  });

  it('keeps a format whose tag Calibre already holds (never takes a written tag off)', () => {
    const tagged = { ...book, tags: ['小説'] };
    const ps = proposeStage4({
      book: tagged,
      extras: { comments: null, series: null, seriesIndex: null } as never,
      record: record({ text_aside: 'https://bookwalker.jp/x/' }),
      decision,
      bookmeter: null,
      natively: null,
      readings: new Map(),
      cover: null,
      applied: new Map(),
      sameDistance: 5,
      smallCoverPx: 800,
      ai: null,
      seriesSpelling: new Map(),
    } as Parameters<typeof proposeStage4>[0]);
    expect(classOf(ps, 'format')).toBe('auto');
    expect(classOf(ps, 'title')).toBe('review');
  });

  it('leaves other books as they were', () => {
    const ps = propose({ rejected: ['https://bookwalker.jp/x/'] });
    expect(classOf(ps, 'format')).toBe('auto');
    expect(classOf(ps, 'title')).toBe('auto');
  });
});
