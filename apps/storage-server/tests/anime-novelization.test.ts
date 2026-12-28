import { describe, expect, it } from 'vitest';
import { isNovelOfAnime, novelOfAnime, ownTerms } from '../src/cleanup/stage5/decide';
import { adaptationText, type Stage5Item } from '../src/cleanup/stage5/evidence';
import { NovelSeries } from '../src/cleanup/stage5/novel-series';
import { parseStage5Answer } from '../src/cleanup/stage5/prompt';

/** What stage 5 gives a book both models call an anime adaptation; the texts are the live ones. */
const anime = (
  description: string,
  store_categories: string[] = [],
  ranobedbTags: { name: string }[] | null = null,
) => {
  const text = adaptationText({
    description,
    store_notes: [],
    store_categories,
  } as unknown as Stage5Item);
  const answer = parseStage5Answer({
    genres: [],
    nonfiction_subjects: [],
    tags: [],
    anime_adaptation: true,
    manga_adaptation: false,
    confidence: 'high',
    basis: 'description',
  });
  return ownTerms({
    primary: answer,
    secondary: answer,
    ranobedbTags,
    storeCategories: [],
    adaptationText: text,
    novelOfAnime: () => isNovelOfAnime('', text),
  }).terms.anime;
};

describe('アニメ化 is the anime made from the book, not the book made from an anime', () => {
  it('a store tag アニメ alone states nothing; one that says アニメ化 does', () => {
    // フリクリ 1, SMガールズ セイバーマリオネットR: BOOK☆WALKER's tag, no アニメ in the blurb.
    const blurb = 'GAINAXが放つちょっと切ない青春SF、裏設定満載の完全小説化！';
    expect(anime(blurb, ['男性向け', 'アニメ', '完結'])).toBeUndefined();
    expect(anime('人気OVAシリーズ、ついに小説化！', ['アニメ'])).toBeUndefined();
    expect(anime('ただのあらすじ', ['2013年アニメ化作品'])).toEqual(['models']);
    expect(anime('ただのあらすじ', ['アニメ化･実写化'])).toEqual(['models']);
  });

  it.each([
    'TVアニメ最新作「ユリ熊嵐」を完全ノベライズ!',
    '大人気ＴＶアニメがノベライズ!',
    '劇場アニメーション『言の葉の庭』を、監督自ら小説化。',
    '人気ＯＶＡシリーズ、ついに小説化！ アニメも好評。',
  ])('no アニメ化 for the novel of an anime: %s', (t) => {
    expect(anime(t)).toBeUndefined();
    // Nor from RanobeDB: its tie-in only says the series has an anime.
    expect(anime(t, [], [{ name: 'Anime Tie-In' }])).toBeUndefined();
  });

  it.each([
    // The novel of a manga that has an anime.
    '2022年10月、テレビアニメがスタートする大人気サッカー漫画、待望のノベライズ！',
    '『週刊少年サンデー』で好評連載中＆TVアニメ放映中の執事コメディーを、極上のノベライズ!',
    '話題のアニメ化作品をガガガ流ノベライズ！',
    // The author's other work.
    'TVアニメ放送中！ 一般文芸、アニメノベライズ、PCゲームの脚本などにも活動の場を広げている。',
    // A giveaway of the anime, in the novel of a manga (【推しの子】 ～一番星のスピカ～).
    'アニメ第1話先行上映会で入場者特典として配布された書き下ろし小説も収録した超豪華な初小説版!',
    // The novel the anime was made from.
    '2017年10～12月に放映となるテレビアニメの原作小説。',
    'TVアニメ放送開始！ シリーズ初の短編集。',
  ])('アニメ化 stays: %s', (t) => {
    expect(novelOfAnime(t)).toBe(false);
    expect(anime(t)).toEqual(['models']);
  });

  it("RanobeDB's tie-in stays on every other book", () => {
    expect(anime('ただのあらすじ', [], [{ name: 'Anime Tie-In' }])).toEqual(['ranobedb']);
  });

  it.each([
    ['小説 アニメ 葬送のフリーレン 3', '話題の後日譚ファンタジーの第3巻！', true],
    ['アニメ 五等分の花嫁 ノベライズ 1', '', true],
    ['小説 劇場版『ウマ娘 プリティーダービー 新時代の扉』', '劇場版ノベライズが登場！', true],
    ['劇場版 ドラゴンボール超 ブロリー', '【小説版登場！】', true],
    ['アニメを仕事に！', '小説', false],
    ['小説 空挺ドラゴンズ', '人気コミックが完全オリジナルストーリーでノベライズ！', false],
    ['君の名は。', '人気映画の小説版！', false],
  ])('by the title: %s', (title, text, novel) => {
    expect(isNovelOfAnime(title, text)).toBe(novel);
  });

  it('a silent volume follows its series only when every other volume says so', () => {
    const says = '人気アニメのノベライズついに登場！';
    const items: Record<string, [string | null, string]> = {
      madoka1: ['まどか', says],
      madoka2: ['まどか', '監修虚淵玄のノベライズ版、ここに完結！'],
      gxp1: ['GXP', says],
      gxp2: ['GXP', 'ノベライズ第二弾！'],
      gxp5: ['GXP', 'シリーズ第五弾！'],
      alone: ['ひとつ', 'ただのあらすじ'],
      none: [null, 'ただのあらすじ'],
    };
    const item = (u: string) =>
      ({
        title: u,
        description: items[u][1],
        store_notes: [],
        store_categories: [],
      }) as unknown as Stage5Item;
    const s = new NovelSeries(
      () => Object.entries(items).map(([uuid, [series]]) => ({ uuid, series })),
      item,
    );
    expect(Object.keys(items).filter((u) => s.isNovel(u, item(u)))).toEqual([
      'madoka1',
      'madoka2',
      'gxp1',
    ]);
  });
});
