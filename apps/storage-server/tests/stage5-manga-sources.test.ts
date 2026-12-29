/**
 * A manga's genres and tags only from the sources (2026-12-06, the user: "correct tags, even if
 * they're sparse, is better than nothing"). Each case is a wrong term found on the 333 labeled
 * manga books, and failed before the fix.
 */
import { describe, expect, it } from 'vitest';
import { catalogTerms } from '../src/cleanup/stage5/catalogs/rules';
import {
  LIST_TAGS_MEASURED,
  listPairTerms,
  mangaOwn,
  strongPairTerms,
  type OwnTerms,
} from '../src/cleanup/stage5/decide';
import { pairGate, pairRefuses, pairUnmeasured, type PairLabels } from '../src/cleanup/stage5/gate';
import type { Stage5Answer } from '../src/cleanup/stage5/prompt';

const own = (terms: OwnTerms['terms']): OwnTerms => ({ terms, asked: true, oneModel: 0 });
const none = new Map<string, string>();
const book = (title: string, adaptationText = '') => ({ title, adaptationText });

describe('mangaOwn: a manga keeps only what a source states', () => {
  it("drops the models' own genres and story tags (梅之助: 学園 for a university dorm)", () => {
    const o = mangaOwn(
      own({ school: ['models'], romance: ['models', 'catalogs'], tl: ['store'] }),
      new Map([['comedy', 'publisher']]),
      book('梅之助くんは男子寮の女の子 （1）'),
    );
    expect(Object.keys(o.terms).sort()).toEqual(['comedy', 'romance', 'tl']);
    expect(o.terms.romance).toEqual(['catalogs']);
  });

  it('never gives a manga the manga adaptation (14 labeled comicalizations got コミカライズ)', () => {
    const o = mangaOwn(
      own({ manga: ['models'], fantasy: ['catalogs'] }),
      none,
      book('十歳の最強魔導師 第2話 後編', '待望のコミカライズ！'),
    );
    expect(o.terms.manga).toBeUndefined();
    expect(o.terms.fantasy).toEqual(['catalogs']);
  });

  it('keeps the anime adaptation the text states, not on the comic of an anime (超かぐや姫！)', () => {
    expect(
      mangaOwn(own({ anime: ['models'] }), none, book('てーきゅう 1', '【TVアニメ2期放送】')).terms
        .anime,
    ).toEqual(['models']);
    expect(
      mangaOwn(
        own({ anime: ['models'] }),
        none,
        book('超かぐや姫！（1）', '話題のアニメをコミカライズ！'),
      ).terms.anime,
    ).toBeUndefined();
    expect(
      mangaOwn(own({ anime: ['ranobedb'] }), none, book('Fate/strange Fake (1)')).terms.anime,
    ).toEqual(['ranobedb']);
  });

  it('gives a book named as another kind no term (公女殿下の家庭教師 cura画集: 異世界)', () => {
    const o = mangaOwn(
      own({ harem: ['models'] }),
      new Map([['isekai', 'wikipedia']]),
      book('公女殿下の家庭教師 cura画集'),
    );
    expect(o.terms).toEqual({});
  });
});

describe('catalogTerms: the sources as read', () => {
  const base = { categories: [], description: null, wikiGenre: null, mal: null, ani: null };

  it('no ラブコメ from romance and comedy side by side (アンテイアの心臓)', () => {
    const t = catalogTerms({
      ...base,
      mal: { genres: ['Action', 'Comedy', 'Romance', 'Supernatural'], themes: ['School'] },
      ani: { genres: ['Comedy', 'Romance', 'Supernatural'], tags: [] },
    });
    expect(t.has('romance')).toBe(true);
    expect(t.has('comedy')).toBe(true);
    expect(t.has('romcom')).toBe(false);
  });

  it('ラブコメ where a source says it', () => {
    const t = catalogTerms({ ...base, description: '新世代イチャデレ同棲ラブコメ、第４巻!!' });
    expect([...t.keys()].sort()).toEqual(['comedy', 'romance', 'romcom']);
    expect(catalogTerms({ ...base, wikiGenre: 'ラブコメ・学園コメディ・SF' }).has('romcom')).toBe(
      true,
    );
  });

  it("Wikipedia's 異世界転生 is isekai, not reincarnation (理想のヒモ生活: summoned)", () => {
    const t = catalogTerms({ ...base, wikiGenre: '異世界転生、ファンタジー、なろう系' });
    expect(t.has('isekai')).toBe(true);
    expect(t.has('fantasy')).toBe(true);
    expect(t.has('reincarnation')).toBe(false);
    expect(
      catalogTerms({ ...base, description: '異世界に転生した少女の物語' }).has('reincarnation'),
    ).toBe(true);
  });
});

describe('fromPublisher: an anti-harem blurb', () => {
  it('names no harem anywhere in it (霜月さんはモブが好き)', () => {
    const t = catalogTerms({
      categories: [],
      description:
        'アンチハーレム青春ラブコメディ！クラスでハーレムを形成中のモテ男・竜崎龍馬の大本命',
      wikiGenre: null,
      mal: null,
      ani: null,
    });
    expect(t.has('harem')).toBe(false);
    expect(t.has('romcom')).toBe(true);
  });
});

describe('fromPublisher: 百合 in a name', () => {
  const yuri = (description: string) =>
    catalogTerms({ categories: [], description, wikiGenre: null, mal: null, ani: null }).has(
      'yuri',
    );
  it('is no genre (夜王 6, 犬火の兄弟); the word itself is', () => {
    expect(yuri('沙耶と小百合…二人の女の人生とそれぞれの派閥の行く末が絡み合い')).toBe(false);
    expect(yuri('『ライカの星』の吉田真百合が次に挑むのは、兄弟の悲しき')).toBe(false);
    expect(yuri('海辺の町を舞台にした青春百合漫画の第3巻です。')).toBe(true);
    expect(yuri('原百合子が描く百合アンソロジー')).toBe(true);
  });
});

describe('catalogTerms: school', () => {
  it("never from MyAnimeList and AniList (クレヨンしんちゃん's kindergarten)", () => {
    const t = catalogTerms({
      categories: [],
      description: null,
      wikiGenre: 'ギャグ漫画、青年漫画',
      mal: { genres: ['Comedy', 'Slice of Life'], themes: ['School'] },
      ani: { genres: ['Comedy'], tags: [{ name: 'School', rank: 79 }] },
    });
    expect(t.has('school')).toBe(false);
    expect(t.has('comedy')).toBe(true);
  });
});

describe('more of the spot check (2026-12-06)', () => {
  it("a manga magazine's issue gets no term (月刊ビッグガンガン: 転生 from a listed series)", () => {
    const o = mangaOwn(own({ reincarnation: ['catalogs'] }), none, {
      title: '月刊ビッグガンガン 2026 Vol.06',
      adaptationText: '',
      categories: ['Kindleストア', 'マンガ', 'マンガ雑誌'],
    });
    expect(o.terms).toEqual({});
  });
  it("a blurb's 転生 only as what a character does (異種族レビュアーズ: 魚介類転生専門店)", () => {
    const base = { categories: [], wikiGenre: null, mal: null, ani: null };
    expect(
      catalogTerms({ ...base, description: '魚介類転生専門店まで！？' }).has('reincarnation'),
    ).toBe(false);
    for (const d of ['悪役令嬢に転生した', '転生したら最強', '転生二回目', '異世界へ転生'])
      expect(catalogTerms({ ...base, description: d }).has('reincarnation')).toBe(true);
  });
});

describe('a picture book that is not a comic', () => {
  it('gets no story term (屋久島 photo book: 異世界; a self-help scan: 恋愛)', () => {
    const o = mangaOwn(own({ isekai: ['catalogs'] }), none, {
      title: '[世界遺産]夏の屋久島 縄文杉',
      adaptationText: '',
      categories: ['Kindleストア', '歴史・地理', '海外旅行ガイド (本)'],
      format: 'image-only',
    });
    expect(o.terms).toEqual({});
  });
  it('a picture book a store files as a comic keeps them', () => {
    const o = mangaOwn(own({ comedy: ['catalogs'] }), none, {
      title: 'X',
      adaptationText: '',
      categories: ['Kindleストア', 'マンガ', '少年マンガ'],
      format: 'image-only',
    });
    expect(o.terms).toEqual({ comedy: ['catalogs'] });
  });
});

describe("a magazine's issue by its title", () => {
  it('gets no term with no categories (月刊ビッグガンガン 2026 Vol.05: ラブコメ)', () => {
    const b = (title: string) => ({ title, adaptationText: '', categories: [], format: 'manga' });
    expect(
      mangaOwn(own({ romance: ['catalogs'] }), none, b('月刊ビッグガンガン 2026 Vol.05')).terms,
    ).toEqual({});
    expect(
      mangaOwn(own({ romance: ['catalogs'] }), none, b('月刊少女野崎くん (10)')).terms,
    ).toEqual({
      romance: ['catalogs'],
    });
  });
});

describe('rules 17: what the stronger pair agreed on', () => {
  const answer = (genres: string[], tags: string[], subjects: string[] = []): Stage5Answer => ({
    genres,
    subjects,
    tags,
    anime: false,
    manga: false,
    dropped: 0,
  });

  it('takes only what both gave, never one model alone or an unanswered pair', () => {
    const a = answer(['romance', 'comedy'], ['modern', 'magic']);
    const b = answer(['romance'], ['modern', 'dark']);
    expect([...strongPairTerms(a, b)].sort()).toEqual(['modern', 'romance']);
    expect(strongPairTerms(a, null).size).toBe(0);
    expect(strongPairTerms(null, b).size).toBe(0);
  });

  it('leaves out the terms found wrong on a page-read manga, and both leads', () => {
    const a = answer(['adventure', 'fantasy'], ['marriage', 'male_lead', 'female_lead']);
    expect([...strongPairTerms(a, a)]).toEqual(['fantasy']);
    const f = answer([], ['female_lead']);
    expect(strongPairTerms(f, f).size).toBe(0);
  });

  it("leaves the list's tags to listPairTerms: the three measured ones, only from both models", () => {
    const a = answer(['romance'], ['ヤンデレ', 'ツンデレ', 'クーデレ']);
    const b = answer(['romance'], ['ヤンデレ', 'クーデレ']);
    expect([...strongPairTerms(a, a)]).toEqual(['romance']);
    expect([...listPairTerms(a, b)]).toEqual(['ヤンデレ']);
    expect(listPairTerms(a, null).size).toBe(0);
    expect([...LIST_TAGS_MEASURED].sort()).toEqual(['ツンデレ', 'ヤンデレ', '逆ハーレム']);
  });

  it('a manga takes a list tag beside its sources, never an art book or a magazine', () => {
    const list = new Set(['逆ハーレム']);
    const o = mangaOwn(own({ tl: ['store'] }), none, { ...book('ある漫画 1'), list });
    expect(o.terms).toEqual({ tl: ['store'], 逆ハーレム: ['list'] });
    expect(mangaOwn(own({}), none, { ...book('ある漫画 画集'), list }).terms).toEqual({});
  });

  it('adds to what the sources state and takes nothing away', () => {
    const base = own({ tl: ['store'], school: ['models'] });
    const stated = new Map([['comedy', 'publisher']]);
    const before = mangaOwn(base, stated, book('ある漫画 1')).terms;
    const after = mangaOwn(base, stated, {
      ...book('ある漫画 1'),
      pair: new Set(['comedy', 'modern']),
    }).terms;
    expect(Object.keys(before).every((id) => id in after)).toBe(true);
    expect(after).toEqual({ tl: ['store'], comedy: ['catalogs', 'pair'], modern: ['pair'] });
  });

  it('never puts 男性主人公 beside a female lead a source states', () => {
    const o = mangaOwn(own({ female_lead: ['ranobedb'] }), none, {
      ...book('ある漫画 1'),
      pair: new Set(['male_lead']),
    });
    expect(o.terms).toEqual({ female_lead: ['ranobedb'] });
  });

  const labels: PairLabels = {
    genres: { n1: [['romance'], ['comedy']], n2: [['drama'], []] },
    tags: { n1: [['modern'], []], n2: [[], []] },
    hold: ['n9'],
  };
  const bars = { genresRight: 95, tagsRight: 95, genresFound: 0, tagsFound: 0 };

  it('its own gate: passes on right terms, holds the wrong kind alone, fails closed', () => {
    const good = pairGate(labels, () => new Set(['romance', 'comedy', 'modern']), bars);
    expect(good.held).toEqual({ genres: true, tags: true });
    const one = pairGate(
      labels,
      (g) => (g === 'n1' ? new Set(['romance', 'comedy', 'magic']) : null),
      bars,
    );
    expect(one.held).toEqual({ genres: false, tags: true });
    expect(pairGate(null, () => null, bars).held).toEqual({ genres: true, tags: true });
    expect(pairGate(labels, () => new Set(), bars).held).toEqual({ genres: true, tags: true });
  });

  it('a page-read book never gets a term its labels lack, a held book none', () => {
    expect(pairRefuses(labels, 1, 'comedy')).toBe(false);
    expect(pairRefuses(labels, 1, 'horror')).toBe(true);
    expect(pairRefuses(labels, 2, 'modern')).toBe(true);
    expect(pairRefuses(labels, 9, 'romance')).toBe(true);
    expect(pairRefuses(labels, 3, 'horror')).toBe(false);
  });

  it('leaves the erotic shelves alone: never measured', () => {
    expect(pairUnmeasured(new Set(['マンガ', 'お色気']))).toBe(true);
    expect(pairUnmeasured(new Set(['ボーイズラブ', '学園']))).toBe(true);
    expect(pairUnmeasured(new Set(['ボーイズラブ', '恋愛']))).toBe(false);
    expect(pairUnmeasured(new Set(['学園', '恋愛']))).toBe(false);
  });

  it('still gives a guide, a magazine issue or a picture book that is no comic nothing', () => {
    const pair = new Set(['romance']);
    expect(mangaOwn(own({}), none, { ...book('ある漫画 公式ファンブック'), pair }).terms).toEqual(
      {},
    );
    expect(
      mangaOwn(own({}), none, { ...book('月刊ビッグガンガン 2026 Vol.05'), pair }).terms,
    ).toEqual({});
    expect(
      mangaOwn(own({}), none, {
        ...book('屋久島'),
        categories: ['写真集'],
        format: 'image-only',
        pair,
      }).terms,
    ).toEqual({});
  });
});
