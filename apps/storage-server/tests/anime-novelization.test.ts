import { describe, expect, it } from 'vitest';
import { novelOfAnime, ownTerms } from '../src/cleanup/stage5/decide';
import { adaptationText, type Stage5Item } from '../src/cleanup/stage5/evidence';
import { parseStage5Answer } from '../src/cleanup/stage5/prompt';

/** What stage 5 gives a book both models call an anime adaptation; the texts are the live ones. */
const anime = (
  description: string,
  store_categories: string[] = [],
  ranobedbTags: { name: string }[] | null = null,
) => {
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
    adaptationText: adaptationText({
      description,
      store_notes: [],
      store_categories,
    } as unknown as Stage5Item),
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
    // RanobeDB's tie-in is a source of its own.
    expect(anime(t, [], [{ name: 'Anime Tie-In' }])).toEqual(['ranobedb']);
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
});
