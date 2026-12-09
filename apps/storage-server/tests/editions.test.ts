import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/db/migrations';
import {
  englishVolume,
  goodreadsOriginalTitle,
  japaneseBooksOf,
  japaneseByTitle,
  japaneseIndex,
  mangaAdaptations,
  normTitle,
  rdbIsEnglishBook,
  searchPicks,
  wholeTitle,
  type JapaneseBook,
  type RdbBookInfo,
} from '../src/editions/rules';
import { EditionLinks } from '../src/editions/service';

describe('editions: rules', () => {
  it('reads the volume an English title prints', () => {
    expect(englishVolume('The Water Magician: Arc 1 Volume 4')).toBe(4);
    expect(englishVolume('Kunon the Sorcerer Can See, Vol. 3')).toBe(3);
    expect(englishVolume('Kokoro')).toBeNull();
    expect(englishVolume('Altina the Sword Princess: Volume II')).toBe(2);
  });

  it('folds old kana (坊つちやん is 坊っちゃん)', () => {
    expect(normTitle('坊つちやん')).toBe(normTitle('坊っちゃん'));
  });

  it('never takes a RanobeDB book whose English volume differs, even by the same ISBN', () => {
    // Abilities Average "5" and "8" carry vol 6's ISBN in Calibre (stop 0).
    const vol6: RdbBookInfo = {
      id: 6,
      jaTitle: '私、能力は平均値でって言ったよね！ 6',
      releases: [
        {
          lang: 'en',
          isbn: '9781642750867',
          title: "Didn't I Say to Make My Abilities Average in the Next Life?! Vol. 6",
        },
      ],
    };
    const five = {
      title: "Didn't I Say to Make My Abilities Average in the Next Life?! Vol. 5",
      seriesIndex: 5,
      isbns: ['9781642750867'],
    };
    const six = { ...five, title: five.title.replace('5', '6'), seriesIndex: 6 };
    expect(rdbIsEnglishBook(vol6, five)).toBeNull();
    expect(rdbIsEnglishBook(vol6, six)).toBe('isbn');
  });

  it('picks only search hits of the same volume', () => {
    const hits = [
      { id: 1, title: 'The Water Magician: Arc 1 Volume 1' },
      { id: 4, title: 'The Water Magician: Arc 1 Volume 4' },
    ];
    expect(
      searchPicks(hits, { title: 'The Water Magician: Arc 1 Volume 4', seriesIndex: 4, isbns: [] }),
    ).toEqual([4]);
  });

  it('finds every Japanese copy: by id, by ISBN, by title, never a manga or another id', () => {
    const books: JapaneseBook[] = [
      {
        id: 'a',
        title: '水属性の魔法使い 第一部 中央諸国編1',
        rdbIds: [10],
        isbns: [],
        manga: false,
      },
      {
        id: 'b',
        title: '水属性の魔法使い 第一部 中央諸国編Ⅰ',
        rdbIds: [],
        isbns: ['9784867205211'],
        manga: false,
      },
      { id: 'c', title: '水属性の魔法使い 第一部 中央諸国編1', rdbIds: [], isbns: [], manga: true },
      {
        id: 'd',
        title: '水属性の魔法使い 第一部 中央諸国編1',
        rdbIds: [99],
        isbns: [],
        manga: false,
      },
    ];
    const info: RdbBookInfo = {
      id: 10,
      jaTitle: '水属性の魔法使い 第一部 中央諸国編1',
      releases: [
        { lang: 'ja', isbn: '9784867205211', title: '水属性の魔法使い 第一部 中央諸国編1' },
      ],
    };
    const got = japaneseBooksOf(info, japaneseIndex(books))
      .map((x) => x.book.id)
      .sort();
    expect(got).toEqual(['a', 'b']);
  });

  it('takes a work split in parts (上/下) as the whole title', () => {
    expect(wholeTitle('枕草子（下）')).toBe('枕草子');
    const ix = japaneseIndex([
      { id: 'u', title: '枕草子（上）', rdbIds: [], isbns: [], manga: false },
      { id: 'l', title: '枕草子（下）', rdbIds: [], isbns: [], manga: false },
    ]);
    expect(
      japaneseByTitle('枕草子', ix)
        .map((b) => b.id)
        .sort(),
    ).toEqual(['l', 'u']);
  });

  it("reads a Goodreads page's original title without its romanisation", () => {
    const data = {
      props: {
        pageProps: {
          apolloState: {
            'Book:x': { title: 'Kokoro', legacyId: 57920, details: {}, work: { __ref: 'Work:w' } },
            'Work:w': { details: { originalTitle: 'こころ [Kokoro]' } },
          },
        },
      },
    };
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
    expect(goodreadsOriginalTitle(html, '57920')).toBe('こころ');
    expect(goodreadsOriginalTitle(html, '1')).toBeNull();
  });
});

describe('editions: manga adaptations', () => {
  const s = (id: number, name: string, authors: string[], credits?: string[]) => ({
    id,
    name,
    libraryId: 'L',
    authors,
    originalCredits: credits,
  });

  it('pairs by name and author, prefix and author, and name with a 原作 credit', () => {
    const novels = [
      s(1, '狼と香辛料', ['支倉凍砂']),
      s(2, '涼宮ハルヒ', ['谷川流']),
      s(3, '異世界迷宮でハーレムを', ['蘇我捨恥']),
    ];
    const mangas = [
      s(11, '狼と香辛料', ['支倉凍砂', '小梅けいと']),
      s(12, '涼宮ハルヒの憂鬱', ['谷川流', 'ツガノガク']),
      s(13, '異世界迷宮でハーレムを', ['氷樹一世'], ['蘇我　捨恥']),
    ];
    const got = mangaAdaptations(novels, mangas).map(
      (p) => `${p.novel.id}<-${p.manga.id}:${p.how}`,
    );
    expect(got).toEqual(['1<-11:name', '2<-12:prefix', '3<-13:credit']);
  });

  it('pairs a same name whose novel credits the manga author as 原作 (まどマギ)', () => {
    const novel = {
      ...s(1, '魔法少女まどか☆マギカ', ['一肇']),
      originalCredits: ['一肇', 'Magica Quartet'],
    };
    const manga = s(2, '魔法少女まどか☆マギカ', ['Magica Quartet', 'ハノカゲ']);
    expect(mangaAdaptations([novel], [manga]).map((p) => p.how)).toEqual(['credit']);
  });

  it('leaves out a same name with no shared author and no credit (ヴァンパイア)', () => {
    expect(
      mangaAdaptations([s(1, 'ヴァンパイア', ['江坂純'])], [s(2, 'ヴァンパイア', ['DECO*27'])]),
    ).toEqual([]);
  });

  it('leaves out a shorter manga name beside a nearer one (To LOVEる)', () => {
    const novels = [s(1, 'To LOVEる－とらぶる－ダークネス', ['矢吹健太朗', '長谷見沙貴'])];
    const mangas = [
      s(2, 'To LOVEる -とらぶる-', ['矢吹健太朗', '長谷見沙貴']),
      s(3, 'To LOVEる―とらぶる―ダークネス カラー版', ['矢吹健太朗', '長谷見沙貴']),
    ];
    expect(mangaAdaptations(novels, mangas).map((p) => p.manga.id)).toEqual([3]);
  });
});

describe('editions: the book page', () => {
  it('answers a book its other editions and the manga of its series', () => {
    const db = new Database(':memory:');
    migrate(db);
    const now = Date.now();
    db.prepare(
      `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at) VALUES ('ja','ja','ja','ja',1,0,0), ('en','en','en','en',1,0,0), ('mg','mg','mg','ja',1,0,0)`,
    ).run();
    db.prepare(`INSERT INTO series (id, name) VALUES (1, '水属性の魔法使い')`).run();
    db.prepare(`INSERT INTO tags (id, name) VALUES (1, 'マンガ')`).run();
    const book = db.prepare(
      `INSERT INTO books (id, library_id, title, series_id, series_index, added_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    );
    book.run('J', 'ja', '水属性の魔法使い 1', 1, now, now, now);
    book.run('E', 'en', 'The Water Magician: Arc 1 Volume 1', null, now, now, now);
    book.run('M', 'mg', '水属性の魔法使い 1', 1, now, now, now);
    db.prepare(`INSERT INTO book_tags (book_id, tag_id) VALUES ('M', 1)`).run();
    const src = db.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, has_cover, created_at, updated_at) VALUES (?, ?, 'calibre', ?, ?, 0, 0, 0)`,
    );
    for (const [b, l] of [
      ['J', 'ja'],
      ['E', 'en'],
      ['M', 'mg'],
    ])
      src.run(`s${b}`, b, l, `u${b}`);
    db.prepare(
      `INSERT INTO edition_members (book_id, grp, how) VALUES ('J','J','ranobedb'), ('E','J','ranobedb')`,
    ).run();
    db.prepare(`INSERT INTO edition_manga VALUES ('ja', 1, 'mg', 1, 'name')`).run();
    const e = new EditionLinks({ db, cacheDir: null, queue: () => null });
    const en = e.editionsOf('E');
    expect(en?.kind).toBe('en');
    expect(en?.books.map((b) => [b.id, b.lang])).toEqual([['J', 'ja']]);
    expect(en?.manga).toEqual([{ name: '水属性の魔法使い', libraryId: 'mg' }]);
    const m = e.editionsOf('M');
    expect(m?.kind).toBe('manga');
    expect(m?.novels.map((n) => n.lang)).toEqual(['ja']);
    expect(e.editionsOf('nope')).toBeNull();
  });
});
