/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/*
 * The kinds of a book's Calibre tags, for the book page (2026-11-24): the format shown above the
 * title, the other tags in a fixed order (genres, subjects, story tags, adaptations, then any tag
 * of your own as Calibre has it).
 *
 * The labels are the labels the cleanup's stage 5 writes to Calibre
 * (apps/storage-server/src/cleanup/stage5/vocab.ts): Japanese for Japanese books, English for
 * English books (English books part F; the same terms underneath). A storage-server test keeps
 * these lists equal to it (tests/tag-kinds-parity.test.ts): change both together.
 */

export const FORMAT_LABELS: readonly string[] = [
  'ライトノベル',
  '小説',
  'ノンフィクション',
  'マンガ',
  '画像のみ'
];

export const GENRE_LABELS: readonly string[] = [
  'ファンタジー',
  '異世界',
  '恋愛',
  'ラブコメ',
  'コメディ',
  'バトル・アクション',
  '冒険',
  '学園',
  '日常',
  'ヒューマンドラマ',
  '青春',
  'ミステリー・サスペンス',
  'ホラー・怪異',
  'SF',
  '歴史・時代',
  '戦記・ミリタリー',
  '百合',
  'ボーイズラブ',
  'ティーンズラブ',
  'お色気',
  '官能',
  'スポーツ'
];

export const SUBJECT_LABELS: readonly string[] = [
  'ビジネス・経済',
  '自己啓発',
  '心理',
  '恋愛・人間関係',
  '歴史',
  '哲学・思想',
  '宗教',
  '科学・技術',
  '社会',
  '評論・文学研究',
  'エッセイ',
  '暮らし・健康・料理',
  '趣味・実用',
  '学習・資格'
];

export const STORY_TAG_LABELS: readonly string[] = [
  '男性主人公',
  '女性主人公',
  '転生',
  'ハーレム',
  '魔法',
  '最強主人公',
  '悪役令嬢',
  '乙女ゲーム',
  'ゲーム要素',
  'ダンジョン',
  '剣と魔法',
  'ダーク',
  '現代',
  '貴族',
  'ほのぼの',
  '家族',
  '強いヒロイン',
  'モンスター',
  '復讐',
  'タイムトラベル',
  'サバイバル',
  '魔法学園',
  '性転換',
  '超能力',
  '動物',
  '幼なじみ',
  'ドラゴン',
  '騎士',
  '悪魔・魔族・魔王',
  '商売・経営',
  '料理・グルメ',
  'エルフ',
  'ロボット・メカ',
  '魔女',
  'メイド',
  '姫',
  '結婚',
  '吸血鬼',
  'モンスター娘',
  'スローライフ',
  '犯罪',
  '成長',
  '友情'
];

export const ADAPTATION_LABELS: readonly string[] = ['アニメ化', 'コミカライズ'];

/** English books part F: the same terms' English labels (written to English books). */
export const FORMAT_LABELS_EN: readonly string[] = [
  'Light novel',
  'Novel',
  'Nonfiction',
  'Manga',
  'Image-only'
];

export const GENRE_LABELS_EN: readonly string[] = [
  'Fantasy',
  'Isekai',
  'Romance',
  'Romantic comedy',
  'Comedy',
  'Action',
  'Adventure',
  'School',
  'Slice of life',
  'Drama',
  'Coming of age',
  'Mystery & suspense',
  'Horror & supernatural',
  'Sci-fi',
  'Historical',
  'War & military',
  "Girls' love",
  "Boys' love",
  "Teens' love",
  'Ecchi',
  'Adult',
  'Sports'
];

export const SUBJECT_LABELS_EN: readonly string[] = [
  'Business & economics',
  'Self-help',
  'Psychology',
  'Love & relationships',
  'History',
  'Philosophy',
  'Religion',
  'Science & technology',
  'Society',
  'Criticism & literary studies',
  'Essays',
  'Health & lifestyle',
  'Hobbies & how-to',
  'Study & qualifications'
];

export const STORY_TAG_LABELS_EN: readonly string[] = [
  'Male protagonist',
  'Female protagonist',
  'Reincarnation',
  'Harem',
  'Magic',
  'Overpowered protagonist',
  'Villainess',
  'Otome game',
  'Game elements',
  'Dungeon',
  'Sword and sorcery',
  'Dark',
  'Modern day',
  'Nobility',
  'Heartwarming',
  'Family',
  'Strong female lead',
  'Monsters',
  'Revenge',
  'Time travel',
  'Survival',
  'Magic academy',
  'Gender bender',
  'Superpowers',
  'Animals',
  'Childhood friend',
  'Dragons',
  'Knights',
  'Demons and demon lords',
  'Business',
  'Food and cooking',
  'Elves',
  'Mecha',
  'Witches',
  'Maids',
  'Princesses',
  'Marriage',
  'Vampires',
  'Monster girls',
  'Slow life',
  'Crime',
  'Personal growth',
  'Friendship'
];

export const ADAPTATION_LABELS_EN: readonly string[] = ['Anime adaptation', 'Manga adaptation'];

/**
 * Each known label's place: kind first, then its place in the vocabulary (a Japanese label and
 * its English label have the same place).
 */
const RANK: ReadonlyMap<string, number> = new Map(
  [
    [GENRE_LABELS, GENRE_LABELS_EN],
    [SUBJECT_LABELS, SUBJECT_LABELS_EN],
    [STORY_TAG_LABELS, STORY_TAG_LABELS_EN],
    [ADAPTATION_LABELS, ADAPTATION_LABELS_EN]
  ].flatMap((lists, kind) =>
    lists.flatMap((list) => list.map((label, i) => [label, kind * 1000 + i] as const))
  )
);

/**
 * The places of the tags the user added to "Tags you can pick" (tag-terms.ts `setUserTerms`,
 * from the server's list at run time, never from code): each within its group, after the
 * vocabulary's own labels. Empty until a list is set.
 */
let USER_RANK: ReadonlyMap<string, number> = new Map();

/** The kinds' order in RANK, and where the user's tags of a kind start. */
export const RANK_KINDS = ['genre', 'subject', 'story', 'adaptation'] as const;
const USER_RANK_FROM = 500;

/**
 * Sets the user's tags' places: `names` are one tag's names (both get the same place), in the
 * order the tags are shown. A name the vocabulary has keeps its own place.
 */
export function setUserRanks(
  tags: readonly { kind: (typeof RANK_KINDS)[number]; names: readonly string[] }[]
): void {
  const next = new Map<string, number>();
  tags.forEach((tag, i) => {
    const kind = RANK_KINDS.indexOf(tag.kind);
    if (kind < 0) return;
    for (const name of tag.names) {
      if ((!RANK.has(name) || MOVED.has(name)) && !FORMATS.has(name) && !next.has(name)) {
        // Below the next kind's first place, however many tags there are.
        next.set(name, kind * 1000 + USER_RANK_FROM + (i / (tags.length + 1)) * 499);
      }
    }
  });
  USER_RANK = next;
}

/** The names a renamed tag has or had → the name it started with (tag-terms.ts sets it). */
let STARTED_AS: ReadonlyMap<string, string> = new Map();
/** Tags the user moved to another group, by their starting name: placed by `USER_RANK`. */
let MOVED: ReadonlySet<string> = new Set();
export function setStartedAs(names: ReadonlyMap<string, string>, moved: ReadonlySet<string>): void {
  STARTED_AS = names;
  MOVED = moved;
}

/** A tag under the name it started with ("マンガ" whatever the user calls it): what code compares. */
export const startedAs = (tag: string): string => STARTED_AS.get(tag) ?? tag;

const rankOf = (tag: string): number | undefined => {
  const start = startedAs(tag);
  return (MOVED.has(start) ? undefined : RANK.get(start)) ?? USER_RANK.get(tag);
};

const ALL_FORMATS: readonly string[] = [...FORMAT_LABELS, ...FORMAT_LABELS_EN];
const FORMATS = new Set(ALL_FORMATS);

export interface SortedTags {
  /** The book's format tags, in the vocabulary's order (one for every book stage 5 processed). */
  formats: string[];
  /** Every other tag: the known kinds in order, then the rest in Calibre's order. */
  others: string[];
}

export function sortTags(tags: readonly string[]): SortedTags {
  const formats = ALL_FORMATS.flatMap((label) => tags.filter((tag) => startedAs(tag) === label));
  const known: string[] = [];
  const rest: string[] = [];
  for (const tag of tags) {
    if (FORMATS.has(startedAs(tag))) continue;
    (rankOf(tag) !== undefined ? known : rest).push(tag);
  }
  known.sort((a, b) => rankOf(a)! - rankOf(b)!);
  return { formats, others: [...known, ...rest] };
}

/**
 * Each term's id, in the same order as its labels (stage 5's ids, vocab.ts; the parity test keeps
 * them equal): one tag across languages (tag-terms.ts).
 */
export const FORMAT_IDS: readonly string[] = [
  'fmt_light_novel',
  'fmt_novel',
  'fmt_nonfiction',
  'fmt_manga',
  'fmt_image_only'
];
export const GENRE_IDS: readonly string[] = [
  'fantasy',
  'isekai',
  'romance',
  'romcom',
  'comedy',
  'action',
  'adventure',
  'school',
  'slice',
  'drama',
  'youth',
  'mystery',
  'horror',
  'scifi',
  'historical',
  'war',
  'yuri',
  'bl',
  'tl',
  'ecchi',
  'adult',
  'sports'
];
export const SUBJECT_IDS: readonly string[] = [
  'nf_business',
  'nf_selfhelp',
  'nf_psych',
  'nf_relationships',
  'nf_history',
  'nf_philosophy',
  'nf_religion',
  'nf_science',
  'nf_society',
  'nf_criticism',
  'nf_essay',
  'nf_living',
  'nf_hobby',
  'nf_study'
];
export const STORY_TAG_IDS: readonly string[] = [
  'male_lead',
  'female_lead',
  'reincarnation',
  'harem',
  'magic',
  'op_lead',
  'villainess',
  'otome_game',
  'game_world',
  'dungeon',
  'sword_sorcery',
  'dark',
  'modern',
  'nobility',
  'heartwarming',
  'family',
  'strong_heroine',
  'monsters',
  'revenge',
  'time_travel',
  'survival',
  'magic_academy',
  'gender_bender',
  'superpowers',
  'animals',
  'childhood_friend',
  'dragons',
  'knights',
  'demons',
  'business',
  'cooking',
  'elf',
  'mecha',
  'witch',
  'maid',
  'princess',
  'marriage',
  'vampire',
  'monster_girls',
  'slow_life',
  'crime',
  'personal_growth',
  'friendship'
];
export const ADAPTATION_IDS: readonly string[] = ['anime', 'manga'];
