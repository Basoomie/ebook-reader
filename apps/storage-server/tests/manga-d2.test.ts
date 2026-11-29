/**
 * Manga D2 (2026-11-28): stages 4 and 5 measured on a labeled manga sample and fixed where they
 * failed (decisions.md "Manga part D2"). Each case here failed on the code before the fix.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import {
  heldByGroup,
  inManga,
  isMangaBook,
  labelGroup,
  mangaBooks,
  pausesByGroup,
  setMangaPause,
} from '../src/cleanup/format-gate';
import { listFieldPauses, pauseField } from '../src/cleanup/stage2-gate';
import { scoreAiGate } from '../src/cleanup/stage4/ai-gate';
import { novelListingForComic } from '../src/cleanup/stage4/bookmeter-rules';
import { sameBookFails } from '../src/cleanup/stage4/bookmeter-same';
import { parseBwCredits, parseBwDetail } from '../src/cleanup/stage4/parse';
import { stage4Evidence } from '../src/cleanup/stage4/ai-prompt';
import { closeTitles } from '../src/cleanup/stage4/pick';
import { clearlyNotTheBook } from '../src/cleanup/stage4/record-judge';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import { decideStage4, mangaCreditRole } from '../src/cleanup/stage4/stage4-rules';
import { judgeBookmeter, type BookmeterHit } from '../src/cleanup/stage4/store-links';
import { tagChange } from '../src/cleanup/stage5/decide';

/** A BookWalker book page's credits block as the store serves it (cut from a cached page). */
const BW_PAGE = `<html><head><script type="application/ld+json">{"name":"異世界のんびり農家 1","description":"…"}</script></head><body>
<dl class="t-c-product-main-data__authors">
  <dt>原作</dt>
  <dd><a href="https://bookwalker.jp/author/1/">内藤騎之介</a></dd>
  <dt>漫画</dt>
  <dd><a href="https://bookwalker.jp/author/2/">剣 康之</a></dd>
  <dt>キャラクター原案</dt>
  <dd><a href="https://bookwalker.jp/author/3/">やすも</a></dd>
</dl></body></html>`;

const mangaRecord = (credits: boolean): RefRecord =>
  ({
    calibre: {
      cal_title: '異世界のんびり農家 1',
      cal_authors: '内藤騎之介',
      cal_tags: '',
      has_cover: 1,
    },
    file: {
      opf_title: '異世界のんびり農家 1',
      creators: [{ name: '内藤騎之介', role: 'aut' }],
      chars: 300,
      images: 180,
      front_text: '',
      colophon_text: '',
    },
    amazon: {
      product: {
        title: '異世界のんびり農家 1 (ドラゴンコミックスエイジ)',
        asin: 'B07AAAAAAA',
        authors: [
          { name: '内藤騎之介', role: 'その他' },
          { name: 'やすも', role: 'その他' },
          { name: '剣康之', role: 'イラスト' },
        ],
        series: '異世界のんびり農家 (ドラゴンコミックスエイジ) (1巻)',
        breadcrumbs: ['Kindleストア', 'Kindle本', 'マンガ'],
        rank_categories: ['青年マンガ'],
      },
      picked_from_search: false,
    },
    ranobedb: {},
    bookwalker: {
      detail: {
        title: '異世界のんびり農家 1',
        keywords: '',
        ...(credits ? { credits: parseBwCredits(BW_PAGE) } : {}),
      },
    },
  }) as unknown as RefRecord;

describe('A: a manga credits the 原作 writer and the 漫画 artist, never the キャラクター原案', () => {
  it('reads the credits with their roles from a BookWalker book page', () => {
    expect(parseBwCredits(BW_PAGE)).toEqual([
      { role: '原作', name: '内藤騎之介' },
      { role: '漫画', name: '剣 康之' },
      { role: 'キャラクター原案', name: 'やすも' },
    ]);
    expect(parseBwDetail(BW_PAGE).credits).toHaveLength(3);
    expect(parseBwCredits('<html></html>')).toEqual([]);
  });

  it('sorts the roles: writer and artist are authors, cover art illustrators, the rest neither', () => {
    for (const r of ['原作', '漫画', '作画', 'マンガ', '著者', '原案', 'ストーリー'])
      expect(mangaCreditRole(r)).toBe('author');
    for (const r of ['イラスト', 'カバーイラスト', '表紙'])
      expect(mangaCreditRole(r)).toBe('illustrator');
    for (const r of ['キャラクター原案', 'キャラクターデザイン', '監修', '翻訳', '編集', '協力'])
      expect(mangaCreditRole(r)).toBe('none');
    expect(mangaCreditRole('絵')).toBeNull();
  });

  it('a role it does not know leaves the credits unconfirmed (nobody dropped as sure)', () => {
    const rec = mangaRecord(true);
    (rec.bookwalker!.detail as { credits: unknown }).credits = [
      { role: '原作', name: '内藤騎之介' },
      { role: '絵', name: '剣康之' },
    ];
    const d = decideStage4(rec);
    expect(d.values.au).toEqual(['内藤騎之介']);
    expect(d.auto.au).toBe(false);
    expect(d.auto.il).toBe(false);
  });

  it('takes the authors from the page when it is the book; Amazon backs one of them', () => {
    const d = decideStage4(mangaRecord(true));
    expect(d.values.fmt).toBe('manga');
    expect(d.values.au).toEqual(['内藤騎之介', '剣康之']);
    expect(d.values.il).toEqual([]);
    expect(d.auto.au).toBe(true);
  });

  it("the models see a manga's credits; a text book's evidence stays as it was", () => {
    const manga = mangaRecord(true);
    expect(stage4Evidence(manga, { manga: true }).bookwalker?.credits).toHaveLength(3);
    const text = mangaRecord(true);
    text.file.chars = 120_000;
    expect(stage4Evidence(text).bookwalker).not.toHaveProperty('credits');
  });

  it("without the roles, Amazon's その他 and イラスト people leave the credits unconfirmed", () => {
    const d = decideStage4(mangaRecord(false));
    expect(d.values.fmt).toBe('manga');
    expect(d.auto.au).toBe(false);
    expect(d.auto.il).toBe(false);
  });
});

describe('B: stage 5 writes one format tag', () => {
  it('replaces another format tag with the decided one', () => {
    const ch = tagChange(['comedy'], 'manga', ['ライトノベル', 'コメディ'], [], []);
    expect(ch.add).toEqual(['マンガ']);
    expect(ch.remove).toEqual(['ライトノベル']);
  });
  it('without a decided format, the format tags are left as they are', () => {
    const ch = tagChange(['comedy'], null, ['ライトノベル', 'コメディ'], [], []);
    expect(ch.remove).toEqual([]);
  });
});

describe('C: a BOOK☆WALKER page is taken only for a close title', () => {
  it('keeps the volumes of the series, drops another series with the same number', () => {
    const cands: [string, string][] = [
      ['a', '真夜中ハートチューン（６）'],
      ['b', '真夜中ハートチューン（６） (週刊少年マガジンコミックス)'],
      ['c', 'ハートの国のアリス（６）'],
      ['d', '魔法少女まどか☆マギカ 6'],
    ];
    expect(closeTitles('真夜中ハートチューン（６）', cands).map((c) => c[0])).toEqual(['a', 'b']);
  });

  const book = (title: string) => ({ title, text: '', textBook: true });
  const no = (q: string, t: string) => clearlyNotTheBook(book(q), q, { title: t });
  it('keeps a page held that is the book written another way (cases from a live copy)', () => {
    expect(
      no(
        '9 TAILS III ─ナイン・テイルズ 刻の終わりに─',
        '9TAILS III ―ナイン・テイルズ 刻の終わりに―',
      ),
    ).toBe(false);
    expect(
      no(
        'ホーンテッド・ナイト? スレイヤーズすぺしゃる14',
        'スレイヤーズすぺしゃる14 ホーンテッド・ナイト?',
      ),
    ).toBe(false);
    expect(no('東京レイヴンズ13 COUNT>DOWN', '東京レイヴンズ13 COUNT&gt;DOWN')).toBe(false);
    // The label's number is no volume.
    expect(no('差がつく読書 (角川oneテーマ21)', '差がつく読書')).toBe(false);
  });
  it('sets aside a held page of another book or another volume', () => {
    expect(no('実現力 第3巻', '異世界転移、地雷付き。３')).toBe(true);
    expect(
      no(
        '海外出版ブランディング: あなたの魅力が世界で輝く',
        '週刊東洋経済 2026年8月1日-8月8日合併号',
      ),
    ).toBe(true);
    expect(
      no(
        'ゼルトリーク戦記 追放された皇子が美女たちを娶り帝国を統一するまで(ノベル) : 1',
        'ゼルトリーク戦記 追放された皇子が美女たちを娶り帝国を統一するまで（ノベル） ： 3',
      ),
    ).toBe(true);
  });
});

describe("D: a comic never takes the novel's Bookmeter listing", () => {
  it("knows a novel label the comic's title lacks", () => {
    expect(novelListingForComic('魔女の旅々 3 (GAノベル)', ['魔女の旅々 3'])).toBe(true);
    expect(novelListingForComic('魔女の旅々 3 (ガンガンコミックスUP!)', ['魔女の旅々 3'])).toBe(
      false,
    );
    expect(novelListingForComic('魔女の旅々 3', ['魔女の旅々 3'])).toBe(false);
    // A label inside the comic's own title is no novel label: 「…ノベル」 as a title word.
    expect(novelListingForComic('ノベルゲームの世界 2', ['ノベルゲームの世界 2'])).toBe(false);
  });

  it('judges the novel listing out for a comic, the comic listing in', () => {
    const hit = (id: string, title: string): BookmeterHit => ({
      id,
      title,
      authors: ['白石定規'],
      pages: 200,
      registrations: id === 'n' ? 900 : 40,
    });
    const hits = [
      hit('n', '魔女の旅々 3 (GAノベル)'),
      hit('c', '魔女の旅々 3 (ガンガンコミックスUP!)'),
    ];
    const j = judgeBookmeter(hits, {
      title: '魔女の旅々 3',
      authors: ['白石定規'],
      chosen: { series: '魔女の旅々', ix: 3, fmt: 'manga', calTitle: '魔女の旅々 3' },
    } as never);
    expect(j.guard).toEqual(['novel', null]);
    expect(
      sameBookFails(hits[0], {
        title: '魔女の旅々 3',
        authors: ['白石定規'],
        series: '魔女の旅々',
        fmt: 'manga',
        own: ['魔女の旅々 3'],
      }),
    ).toContain('novel');
  });
});

describe('The manga group of the gates', () => {
  const lib = 'jp-lib';
  const manga = 'manga-lib';
  const db = () => {
    const d = new Database(':memory:');
    migrateCleanup(d);
    d.pragma('foreign_keys = OFF');
    return d;
  };

  it('groups a label by its format', () => {
    expect(labelGroup('manga')).toBe('manga');
    expect(labelGroup('image-only')).toBe('manga');
    expect(labelGroup('light novel')).toBe('text');
    expect(labelGroup(undefined)).toBeNull();
  });

  it('scores the text and manga labels apart', () => {
    const v = (au: string[]) =>
      ({
        asked: true,
        au: { value: au, source: 'rules' },
        t: { value: 'x', source: 'rules' },
      }) as never;
    const gold = (fmt: string, au: string[]) => ({ t: 'x', au, il: [], se: null, ix: null, fmt });
    const g = scoreAiGate([
      { gid: '1', gold: gold('novel', ['A']), ai: v(['A']) },
      { gid: 'm2', gold: gold('manga', ['B', 'C']), ai: v(['B']) },
    ]);
    expect(g.text.fields.au.autoRight).toBe(1);
    expect(g.manga.fields.au.auto).toBe(1);
    expect(g.manga.fields.au.autoRight).toBe(0);
    // The 600 and check D stay gold800's own.
    expect(g.the600.books).toBe(1);
  });

  it('a manga pause holds manga books only; a text pause text books only; failures both', () => {
    const d = db();
    setMangaPause(d, 4, 'authors', 'Manga and image-only books: 80 % right');
    pauseField(d, '', 4, 'title', 'gate', 'below');
    pauseField(d, lib, 4, 'series', 'failures', 'many failed');
    const g = pausesByGroup(listFieldPauses(d, lib, 4));
    expect(g.text.sort()).toEqual(['series', 'title']);
    expect(g.manga.sort()).toEqual(['authors', 'series']);
    setMangaPause(d, 4, 'authors', null);
    expect(pausesByGroup(listFieldPauses(d, lib, 4)).manga).toEqual(['series']);
  });

  it("judges a book manga by its decided format, every book of the move's target library", () => {
    const d = db();
    const ins = d.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'format', 'null', ?, 'rules', '{}', ?, 'proposed', 'a', 0, 0)`,
    );
    ins.run(lib, 1, 'u-manga', '"manga"', 'auto');
    ins.run(lib, 2, 'u-image', '"image-only"', 'review');
    ins.run(lib, 3, 'u-novel', '"novel"', 'auto');
    const set = mangaBooks(d, lib);
    expect(inManga(set, 'u-manga')).toBe(true);
    expect(inManga(set, 'u-image')).toBe(true);
    expect(inManga(set, 'u-novel')).toBe(false);
    expect(isMangaBook(d, lib, 'u-image')).toBe(true);
    expect(isMangaBook(d, lib, 'u-novel')).toBe(false);
    d.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at)
       VALUES (1, 'b', ?, 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
    ).run(lib, manga);
    expect(mangaBooks(d, manga)).toBe('all');
    expect(isMangaBook(d, manga, 'anything')).toBe(true);
  });

  it('the planner holds a manga book of japanese-library by the manga pause, a text book not', () => {
    const d = db();
    const ins = d.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'format', 'null', ?, 'rules', '{}', 'auto', 'proposed', 'a', 0, 0)`,
    );
    ins.run(lib, 1, 'u-manga', '"manga"');
    ins.run(lib, 2, 'u-novel', '"light novel"');
    setMangaPause(d, 4, 'number', 'Manga and image-only books: 90 % right');
    const expand = (f: string) => (f === 'number' ? ['series'] : [f]);
    let held = heldByGroup(d, lib, listFieldPauses(d, lib, 4), expand);
    expect(held('u-manga', 'series')).toBe(true);
    expect(held('u-novel', 'series')).toBe(false);
    expect(held('u-manga', 'title')).toBe(false);
    // The text group's pause holds the text book only.
    setMangaPause(d, 4, 'number', null);
    pauseField(d, lib, 4, 'title', 'gate', 'below');
    held = heldByGroup(d, lib, listFieldPauses(d, lib, 4), expand);
    expect(held('u-novel', 'title')).toBe(true);
    expect(held('u-manga', 'title')).toBe(false);
  });
});

describe("a repick deploy keeps the new arrivals' AI values", () => {
  it("keeps the analysis's books and the library's new-arrivals books, nothing else", async () => {
    const { aiItemsKept } = await import('../src/cleanup/stage4/ai-step');
    const d = new Database(':memory:');
    migrateCleanup(d);
    const ins = d.prepare(
      `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
       VALUES (?, ?, ?, ?, 0, 'proposed', 1)`,
    );
    ins.run('lib', 'a1', 1, 'analysis');
    ins.run('lib', 'n1', 2, 'arrivals:7');
    ins.run('other', 'n2', 3, 'arrivals:7');
    const kept = aiItemsKept(d, 'lib', ['a1']);
    expect([...kept].sort()).toEqual(['lib:a1', 'lib:n1']);
  });
});

describe('manga credits: generic roles, and no author as illustrator', () => {
  it('a page listing everyone as 著者 tells nothing new: the rules stand', () => {
    const withRoles = decideStage4(mangaRecord(true));
    const rec = mangaRecord(true);
    (rec.bookwalker!.detail as { credits: unknown }).credits = [
      { role: '著者', name: '内藤騎之介' },
      { role: '著者', name: 'やすも' },
    ];
    const generic = decideStage4(rec);
    expect(withRoles.values.au).toEqual(['内藤騎之介', '剣康之']);
    // As without any credits: Amazon's その他 and イラスト people leave it unconfirmed.
    expect(generic.auto.au).toBe(false);
    expect(generic.values.au).toEqual(decideStage4(mangaRecord(false)).values.au);
  });

  it("an image-only book's author is not also its illustrator (an art book's artist)", async () => {
    const { decideStage4Ai } = await import('../src/cleanup/stage4/ai-decide');
    const d = decideStage4(mangaRecord(true));
    d.values.fmt = 'image-only';
    d.values.au = ['武田弘光'];
    d.values.il = ['武田弘光'];
    const out = decideStage4Ai(d, { primary: null, secondary: null }, '');
    expect(out.au.decision.value).toEqual(['武田弘光']);
    expect(out.il.decision.value).toEqual([]);
    // A text book keeps an author who illustrates it.
    d.values.fmt = 'novel';
    expect(decideStage4Ai(d, { primary: null, secondary: null }, '').il.decision.value).toEqual([
      '武田弘光',
    ]);
  });
});

describe("a manga's artist Amazon credits as an author is never only its illustrator", () => {
  it('drops the illustrator value; nobody is added to the authors', async () => {
    const { decideStage4Ai } = await import('../src/cleanup/stage4/ai-decide');
    const d = decideStage4(mangaRecord(true));
    d.values.au = ['岩船晶'];
    d.values.il = ['戸部淑'];
    d.trace.amazonIdentified = true;
    d.trace.amazon = { ...d.trace.amazon!, au: ['岩船晶', '戸部淑'] };
    const out = decideStage4Ai(d, { primary: null, secondary: null }, '');
    expect(out.il.decision.value).toEqual([]);
    expect(out.au.decision.value).toEqual(['岩船晶']);
  });
});
