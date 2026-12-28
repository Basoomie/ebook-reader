/**
 * Manga genres from the catalogs: the parsers on real MyAnimeList / Wikipedia answers
 * (fixtures cut from the live pages 2026-12-05), the match rules and the source rule.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  isAnimanga,
  parseAniList,
  parseMalPage,
  parseMalPerson,
  parseMalSearch,
  parseWikiPages,
  wikiGenre,
} from '../src/cleanup/stage5/catalogs/parse';
import {
  authorNames,
  malIsSeries,
  nameKey,
  pickAniList,
  pickWiki,
  wikiTitles,
} from '../src/cleanup/stage5/catalogs/match';
import { catalogTerms, aniIds, malIds } from '../src/cleanup/stage5/catalogs/rules';

const fx = (n: string) =>
  fs.readFileSync(path.join(__dirname, 'fixtures/manga-catalogs', n), 'utf8');

describe('parsers on real pages', () => {
  it('reads a MyAnimeList manga page', () => {
    const p = parseMalPage(fx('mal-page-yotsuba.html'))!;
    expect(p.jp).toBe('よつばと!');
    expect(p.type).toBe('Manga');
    expect(p.genres).toEqual(['Award Winning', 'Comedy', 'Slice of Life']);
    expect(p.themes).toEqual(['Childcare', 'Iyashikei']);
    expect(p.people).toEqual(['/people/1939/Kiyohiko_Azuma']);
    expect(parseMalPage('<html>nothing</html>')).toBeNull();
    expect(parseMalPage(null)).toBeNull();
  });
  it('reads the search and a people page', () => {
    expect(parseMalSearch(fx('mal-search-yotsuba.html'))[0]).toBe(104);
    expect(parseMalSearch(fx('mal-search-yotsuba.html')).length).toBeLessThanOrEqual(3);
    expect(parseMalPerson(fx('mal-person.html'))).toContain('伊藤ハチ');
  });
  it("reads Wikipedia's infobox", () => {
    const pages = parseWikiPages(fx('wiki-yotsuba.json'))!;
    expect(pages).toHaveLength(1);
    expect(isAnimanga(pages[0].text)).toBe(true);
    expect(wikiGenre(pages[0].text)).toBe('コメディ・ホームドラマ');
    expect(parseWikiPages('not json')).toBeNull();
  });
  it('reads AniList', () => {
    const body = JSON.stringify({
      data: {
        Page: {
          media: [
            {
              id: 1,
              idMal: 104,
              format: 'MANGA',
              title: { native: 'よつばと!', romaji: 'Yotsuba to!', english: null },
              synonyms: [],
              genres: ['Comedy'],
              tags: [
                { name: 'School', rank: 70, isMediaSpoiler: false },
                { name: 'Zombie', rank: 90, isMediaSpoiler: true },
              ],
              staff: {
                edges: [{ node: { name: { native: 'あずまきよひこ', full: 'Kiyohiko Azuma' } } }],
              },
            },
          ],
        },
      },
    });
    const h = parseAniList(body)!;
    expect(h[0].idMal).toBe(104);
    expect(h[0].tags).toEqual([{ name: 'School', rank: 70 }]);
    expect(parseAniList('x')).toBeNull();
  });
});

describe('matching', () => {
  const authors = ['あずまきよひこ'];
  it('MyAnimeList: equal Japanese title and an author in common', () => {
    const p = parseMalPage(fx('mal-page-yotsuba.html'))!;
    expect(malIsSeries('よつばと！', authors, p, ['東', 'あずまきよひこ'])).toBe(true);
    expect(malIsSeries('よつばと！', ['別の人'], p, ['あずまきよひこ'])).toBe(false);
    expect(malIsSeries('月が綺麗ですね', authors, p, ['あずまきよひこ'])).toBe(false);
    expect(
      malIsSeries('よつばと！', authors, { ...p, type: 'Light Novel' }, ['あずまきよひこ']),
    ).toBe(false);
  });
  it('Wikipedia: an animanga page with the author in its text', () => {
    const pages = parseWikiPages(fx('wiki-yotsuba.json'))!;
    expect(pickWiki(authors, pages)?.title).toBe('よつばと!');
    expect(pickWiki(['別の人'], pages)).toBeNull();
    expect(wikiTitles('よつばと！')).toContain('よつばと！ (漫画)');
  });
  it('AniList: never a novel, never a look-alike, never a staff that contradicts', () => {
    const hit = (o: object) => ({
      id: 1,
      idMal: null,
      format: 'MANGA',
      titles: ['よつばと!'],
      genres: [],
      tags: [],
      staff: ['あずまきよひこ'],
      ...o,
    });
    expect(pickAniList('よつばと！', authors, [hit({})])?.author).toBe(true);
    expect(pickAniList('よつばと！', authors, [hit({ format: 'NOVEL' })])).toBeNull();
    expect(pickAniList('よつばと！', ['別の人'], [hit({})])).toBeNull();
    expect(pickAniList('よつば', authors, [hit({})])).toBeNull();
    expect(pickAniList('よつばと！', authors, [hit({ staff: [] })])?.author).toBeNull();
  });
  it('names', () => {
    expect(nameKey('よつばと！')).toBe(nameKey('よつばと!'));
    expect(authorNames(['原作:あずま', 'Unknown'])).toEqual(['あずま']);
  });
});

describe('the source rule', () => {
  it('writes a genre only when a source states it', () => {
    const t = catalogTerms({
      categories: ['コミック・ラノベ・BL', '少年マンガ'],
      description: null,
      wikiGenre: 'コメディ・ホームドラマ',
      mal: parseMalPage(fx('mal-page-yotsuba.html')),
      ani: { genres: ['Comedy', 'Slice of Life'], tags: [] },
    });
    expect([...t.keys()].sort()).toEqual(['comedy', 'slice']);
    expect(t.get('comedy')).toBe('wikipedia');
    expect(t.get('slice')).toBe('catalogs');
  });
  it('MyAnimeList alone is not enough; AniList tags below rank 60 are ignored', () => {
    const mal = { genres: ['Romance'], themes: ['School'] };
    expect(
      catalogTerms({ categories: [], description: null, wikiGenre: null, mal, ani: null }).size,
    ).toBe(0);
    expect([...aniIds({ genres: [], tags: [{ name: 'Isekai', rank: 59 }] })]).toEqual([]);
    expect([...malIds(mal)].sort()).toEqual(['romance']);
  });
  it('the description names only what a blurb states outright', () => {
    const t = catalogTerms({
      categories: [],
      description: '百合ラブコメ。『ハーレム』',
      wikiGenre: null,
      mal: null,
      ani: null,
    });
    expect([...t.keys()].sort()).toEqual(['comedy', 'romance', 'romcom', 'yuri']);
  });
});

describe('異世界 in a blurb (rules 12)', () => {
  const isekai = (description: string) =>
    catalogTerms({ categories: [], description, wikiGenre: null, mal: null, ani: null }).has(
      'isekai',
    );
  it('is no genre when it only names creatures that came from there', () => {
    // ゴンロン・エッグ 1 and よくわかる現代魔法 1.
    expect(
      isekai(
        '異世界の竜神に敗れて支配された人類。竜神の奴隷・ゴンロンは、喋る卵のオーマと出会う。',
      ),
    ).toBe(false);
    expect(
      isekai('こよみの魔法は変に発動してしまい…異世界の魔物（デーモン）まであらわれた！？'),
    ).toBe(false);
  });
  it('stays the genre where someone goes there, or the blurb calls the book one', () => {
    for (const d of [
      'ある異世界に召喚された魔力のない聖女ナナは、同じく魔法が使えない王女と出会う。',
      '異世界から転移してきた魔法使い・ロゼ。島民の女の子・紗菜と佐渡ライフを満喫中。',
      '大人気異世界ファンタジー、待望の第２巻！',
      '平行世界へ辿り着いた僕は、異世界の怪物と戦う。',
      '目覚めるとそこは森の中。異世界の魔物が襲いかかる！',
      '異世界の竜神を討て！ 異世界バトルファンタジー開幕！',
      '異世界の貴族の少年として生きる。',
    ])
      expect(isekai(d), d).toBe(true);
  });
});

describe("Wikipedia's サイエンス・ファンタジー (rules 13)", () => {
  const terms = (wikiGenre: string, both: string[] = []) =>
    [
      ...catalogTerms({
        categories: [],
        description: null,
        wikiGenre,
        mal: { genres: both, themes: [] },
        ani: { genres: both, tags: [] },
      }).keys(),
    ].sort();
  it('is no fantasy; the genres beside it stay', () => {
    // AGRAVITY BOYS.
    expect(
      terms('少年漫画、スペースオペラ、サイエンス・ファンタジー、ギャグ', ['Comedy', 'Sci-Fi']),
    ).toEqual(['comedy', 'scifi']);
  });
  it('leaves fantasy where Wikipedia also says it, or both catalogs do', () => {
    expect(terms('サイエンス・ファンタジー、ファンタジー')).toEqual(['fantasy']);
    expect(terms('サイエンス・ファンタジー', ['Fantasy'])).toEqual(['fantasy']);
    for (const g of ['ロー・ファンタジー', 'ダーク・ファンタジー', '学園ファンタジー漫画'])
      expect(terms(g), g).toContain('fantasy');
  });
});

describe('the lookup through the queue', () => {
  // A stand-in queue: requests are answered from a table by their site and key.
  class Fake {
    reqs: { site: string; key: string; url: string; state: string; body: Buffer | null }[] = [];
    answers = new Map<string, Buffer | 'gone'>();
    enqueue(spec: { site: string; key: string; url: string }) {
      let i = this.reqs.findIndex((r) => r.site === spec.site && r.key === spec.key);
      if (i < 0) {
        const a = this.answers.get(`${spec.site}|${spec.key}`);
        this.reqs.push({
          ...spec,
          state: a === 'gone' ? 'gone' : a ? 'done' : 'queued',
          body: a && a !== 'gone' ? a : null,
        });
        i = this.reqs.length - 1;
      }
      return { id: i, state: this.reqs[i].state };
    }
    requestState = (id: number) => this.reqs[id]?.state ?? null;
    readAnswer = (id: number) => this.reqs[id]?.body ?? null;
    requeue = () => {};
  }
  it('finds Yotsuba on all three catalogs, asking MyAnimeList only after AniList', async () => {
    const { advanceLookup, emptyLookupState } = await import(
      '../src/cleanup/stage5/catalogs/lookup'
    );
    const q = new Fake();
    const st = emptyLookupState();
    const authors = ['あずまきよひこ'];
    const run = () => advanceLookup(q as never, st, 'よつばと！', authors, 0, 1);
    expect(run().done).toBeNull();
    expect(q.reqs.map((r) => r.site).sort()).toEqual(['anilist', 'jawiki']);
    // answer the first two
    const ani = JSON.stringify({
      data: {
        Page: {
          media: [
            {
              id: 30104,
              idMal: 104,
              format: 'MANGA',
              title: { native: 'よつばと!', romaji: 'Yotsuba to!' },
              synonyms: [],
              genres: ['Comedy', 'Slice of Life'],
              tags: [],
              staff: {
                edges: [{ node: { name: { native: 'あずまきよひこ', full: 'Kiyohiko Azuma' } } }],
              },
            },
          ],
        },
      },
    });
    for (const r of q.reqs) {
      r.state = 'done';
      r.body = r.site === 'anilist' ? Buffer.from(ani) : Buffer.from(fx('wiki-yotsuba.json'));
    }
    expect(run().done).toBeNull();
    const mal = q.reqs.find((r) => r.site === 'myanimelist')!;
    expect(mal.key).toBe('manga:104');
    mal.state = 'done';
    mal.body = Buffer.from(fx('mal-page-yotsuba.html'));
    const done = run().done!;
    expect(done.ani?.id).toBe(30104);
    expect(done.mal).toMatchObject({ id: 104, how: 'anilist' });
    expect(done.wiki).toMatchObject({ title: 'よつばと!', genre: 'コメディ・ホームドラマ' });
  });
  it('a failed request waits (never "not found"); a 404 is "not found"', async () => {
    const { advanceLookup, emptyLookupState } = await import(
      '../src/cleanup/stage5/catalogs/lookup'
    );
    const q = new Fake();
    let requeued = 0;
    q.requeue = () => {
      requeued++;
    };
    const st = emptyLookupState();
    advanceLookup(q as never, st, 'x作品', ['作者あ'], 0, 1);
    q.reqs[0].state = 'failed';
    expect(advanceLookup(q as never, st, 'x作品', ['作者あ'], 0, 2).done).toBeNull();
    expect(requeued).toBe(1);
    for (const r of q.reqs) r.state = 'gone';
    const d = advanceLookup(q as never, st, 'x作品', ['作者あ'], 0, 3);
    expect(d.done).toBeNull(); // the MyAnimeList search is asked now
    q.reqs.forEach((r) => (r.state = 'gone'));
    expect(advanceLookup(q as never, st, 'x作品', ['作者あ'], 0, 4).done).toEqual({
      ani: null,
      mal: null,
      wiki: null,
    });
  });
});
