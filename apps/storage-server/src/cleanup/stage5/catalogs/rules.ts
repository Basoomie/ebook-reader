/**
 * The source rule for a manga's genres (decided with the user 2026-12-05: "genres are facts": a
 * genre is written only when a source states it). A genre is true when
 *   - the publisher's categories or description name it (the store record stage 4 identified),
 *   - Japanese Wikipedia's infobox ジャンル names it, or
 *   - MyAnimeList AND AniList both list it.
 * Measured on 218 labeled units (two blind samples): 154 get a term, 94.4 % right against the
 * frozen labels, the rest mostly gaps in the labels, not wrong terms.
 */
import { STARTING_TAGS } from '../starting-tags';
import { siteMap } from '../vocab';
import type { AniHit, MalPage } from './parse';

type Rule = [RegExp, string[]];

/** Words (categories, 'ジャンル') → ids. */
const WORDS: Rule[] = [
  [/ラブコメ/, ['romance', 'comedy', 'romcom']],
  [/恋愛|ラブストーリー|ラブ・ストーリー|ロマンス/, ['romance']],
  [/ギャグ|コメディ/, ['comedy']],
  [/ファンタジー/, ['fantasy']],
  [/異世界/, ['isekai']],
  [/転生/, ['reincarnation']],
  [/(^|[^A-Za-z])SF|サイエンス・?フィクション/, ['scifi']],
  [/学園/, ['school']],
  [/日常/, ['slice']],
  [/百合/, ['yuri']],
  [/ボーイズラブ|(^|[^A-Za-z])BL([^A-Za-z]|$)/, ['bl']],
  [/グルメ|料理/, ['cooking']],
  [/冒険/, ['adventure']],
  [/バトル|アクション/, ['action']],
  [/ホラー|ゾンビ/, ['horror']],
  [/ミステリー|推理|サスペンス/, ['mystery']],
  [/ハーレム/, ['harem']],
  [
    /スポーツ|テニス|野球|サッカー|バスケ|バレーボール|ボクシング|ゴルフ|陸上|水泳|競馬/,
    ['sports'],
  ],
];
/** The description names fewer things: only what a blurb states outright. */
const DESCRIPTION_WORDS: Rule[] = [
  [/ラブコメ/, ['romance', 'comedy', 'romcom']],
  [/百合/, ['yuri']],
  [/ボーイズラブ/, ['bl']],
  [/異世界/, ['isekai']],
  // 転生 as what a character does, not inside a name (異種族レビュアーズ: 「魚介類転生専門店」).
  [/[にへ]転生|転生(し|す|さ|者|先|後|前|二|回|ライフ|生活|物語|ファンタジー)/, ['reincarnation']],
  [/ハーレム/, ['harem']],
];
/** A person's name that holds 百合 (夜王 6's 小百合, the author 吉田真百合, 百合若大臣): no genre. */
const YURI_IN_A_NAME = /[小早真紗茉]百合|百合[子香恵絵奈若]/gu;
/**
 * What comes FROM another world (rules 12, 2026-12-28): ゴンロン・エッグ's 「異世界の竜神に敗れて支配された
 * 人類」 names the invaders of our world, nobody goes to another one. Only creatures and invaders:
 * 「異世界の貴族」, 「異世界の住人」 and the genre's own 「異世界ファンタジー」 say nothing of the kind.
 */
const FROM_ANOTHER_WORLD =
  /異世界の(竜神|竜族|怪物|化け物|魔物|侵略者|侵入者|憑依生命体|生命体|軍勢|敵)/gu;
/** Someone is sent, called or reborn: then such a mention tells of the world they are in. */
const CROSSING =
  /転生|転移|召喚|召還|生まれ変わ|飛ばされ|迷い込|目覚め|目を覚ま|異界|別世界|平行世界|並行世界/;
/** The category every manga carries; it says nothing about the story. */
const GENERIC_CATEGORY = /コミック・ラノベ・BL|コミック・アニメ・BL/;

// No School from MyAnimeList or AniList: both call a kindergarten one (クレヨンしんちゃん); 学園 only
// as the publisher or Wikipedia says it (2026-12-06). The names are the list's (starting-tags.ts).
const one = (m: Record<string, string[]>): Record<string, string> =>
  Object.fromEntries(Object.entries(m).map(([k, ids]) => [k, ids[0]]));
export const MAL_IDS: Record<string, string> = one(siteMap(STARTING_TAGS, (e) => e.mal));
export const ANI_GENRES: Record<string, string> = one(siteMap(STARTING_TAGS, (e) => e.aniGenre));
export const ANI_TAGS: Record<string, string> = one(siteMap(STARTING_TAGS, (e) => e.aniTag));
/** The names MyAnimeList and AniList use, each with the tags it means (the list's entries). */
export interface CatalogNames {
  mal: Readonly<Record<string, readonly string[]>>;
  aniGenre: Readonly<Record<string, readonly string[]>>;
  aniTag: Readonly<Record<string, readonly string[]>>;
}
/** The starting list's names (what every call used before the names could be changed). */
export const STARTING_NAMES: CatalogNames = {
  mal: siteMap(STARTING_TAGS, (e) => e.mal),
  aniGenre: siteMap(STARTING_TAGS, (e) => e.aniGenre),
  aniTag: siteMap(STARTING_TAGS, (e) => e.aniTag),
};
/** An AniList tag counts from this rank (percent of voters). */
export const ANI_TAG_MIN_RANK = 60;

const fromWords = (rules: Rule[], text: string | null | undefined): Set<string> => {
  const s = new Set<string>();
  if (!text) return s;
  for (const [re, ids] of rules) if (re.test(text)) ids.forEach((i) => s.add(i));
  return s;
};

/** The publisher's own words (the identified record's categories and description). */
export function fromPublisher(
  categories: readonly string[],
  description: string | null,
): Set<string> {
  const cats = categories.filter((c) => !GENERIC_CATEGORY.test(c)).join(' ');
  // A blurb that calls the book anti-harem names a harem only to set it apart (霜月さんはモブが好き:
  // 「アンチハーレム青春ラブコメ」, the harem is another character's): none of its ハーレム count.
  const raw = (description ?? '').replace(/『[^』]*』/g, '').replace(YURI_IN_A_NAME, '');
  const harem = /アンチハーレム/.test(raw) ? raw.replace(/ハーレム/g, '') : raw;
  const desc = CROSSING.test(harem) ? harem : harem.replace(FROM_ANOTHER_WORLD, '');
  return new Set([...fromWords(WORDS, cats), ...fromWords(DESCRIPTION_WORDS, desc)]);
}

/** The ids MyAnimeList lists (genres and themes). */
export function malIds(
  p: Pick<MalPage, 'genres' | 'themes'> | null,
  names: CatalogNames = STARTING_NAMES,
): Set<string> {
  const s = new Set<string>();
  for (const x of [...(p?.genres ?? []), ...(p?.themes ?? [])])
    for (const id of names.mal[x] ?? []) s.add(id);
  return s;
}

/** The ids AniList lists (genres and the non-spoiler tags of rank ≥ ANI_TAG_MIN_RANK). */
export function aniIds(
  h: Pick<AniHit, 'genres' | 'tags'> | null,
  names: CatalogNames = STARTING_NAMES,
): Set<string> {
  const s = new Set<string>();
  if (!h) return s;
  for (const g of h.genres) for (const id of names.aniGenre[g] ?? []) s.add(id);
  for (const t of h.tags)
    if (t.rank >= ANI_TAG_MIN_RANK) for (const id of names.aniTag[t.name] ?? []) s.add(id);
  return s;
}

export type CatalogSource = 'publisher' | 'wikipedia' | 'catalogs';

export interface CatalogInputs {
  categories: readonly string[];
  description: string | null;
  wikiGenre: string | null;
  mal: Pick<MalPage, 'genres' | 'themes'> | null;
  ani: Pick<AniHit, 'genres' | 'tags'> | null;
}

/** The ids a source states for the book, each with the source that states it (a first only). */
export function catalogTerms(
  i: CatalogInputs,
  names: CatalogNames = STARTING_NAMES,
): Map<string, CatalogSource> {
  const out = new Map<string, CatalogSource>();
  const put = (ids: Iterable<string>, s: CatalogSource) => {
    for (const id of ids) if (!out.has(id)) out.set(id, s);
  };
  put(fromPublisher(i.categories, i.description), 'publisher');
  put(fromWords(WORDS, wikiGenreWords(i.wikiGenre)), 'wikipedia');
  const ani = aniIds(i.ani, names);
  put(
    [...malIds(i.mal, names)].filter((x) => ani.has(x)),
    'catalogs',
  );
  // ラブコメ only where a source says ラブコメ (2026-12-06): romance and comedy listed side by side
  // is no love comedy (アンテイアの心臓, a suspense action story MyAnimeList and AniList give both).
  return out;
}

/**
 * Wikipedia's ジャンル as the rules read it (2026-12-06): its 「異世界転生」 names the isekai
 * subgenre, not that the hero was reborn (理想のヒモ生活: summoned, its infobox says 異世界転生),
 * so it states isekai only; reincarnation comes from the publisher or both catalogs.
 * Its 「サイエンス・ファンタジー」 (rules 13, 2026-12-28) is a kind of science fiction, no ファンタジー
 * (AGRAVITY BOYS, a space comedy; MyAnimeList and AniList both say Sci-Fi, neither Fantasy): the
 * word says nothing here, the genres beside it count as before.
 */
function wikiGenreWords(genre: string | null): string | null {
  return genre === null
    ? null
    : genre.replace(/異世界転生/g, '異世界').replace(/サイエンス・?ファンタジー/g, '');
}
