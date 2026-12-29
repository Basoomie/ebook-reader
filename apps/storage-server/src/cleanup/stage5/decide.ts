/**
 * Stage 5's decisions (WP20f), pure:
 *
 *   own(book)     Haiku AND Luna per id (a term only when both give it), RanobeDB's series tags
 *                 (accepted matches only, mapped by vocab.ts), the store rules (BL, TL, adult
 *                 imprints), and the adaptation tags (RanobeDB's tie-ins, or both models AND the
 *                 statement in the text: never guessed)
 *   per book      each book keeps its own terms (decided with the user 2026-11-21 at stop 1:
 *                 the union per series of 2026-11-13 put genres at 86.4 % and tags at 77.4 %
 *                 right on the blind labels; per book 96.2 % / 96.5 %). `seriesUnion` with no
 *                 series gives exactly that; a series name groups volumes where a union is
 *                 wanted again
 *   change        the labels to add (and the format tag) and the tags to remove (the approved
 *                 list; never a custom tag), against the book's tags in Calibre now
 */
import { isCustomTag } from '../settings';
import type { Stage5Answer } from './prompt';
import {
  BY_ID,
  FORMAT_TAGS,
  GENRE_IDS,
  SUBJECT_IDS,
  TAG_IDS,
  fromRanobedb,
  fromStoreCategories,
  isRemovedTag,
  label,
} from './vocab';
import type { Format } from '../stage4/rules-v3';

/** Raised when a decision rule or the mapping changes (decided again, nobody asked). */
/**
 * 3 (manga D2, 2026-11-28): the decided format tag replaces the book's other format tags (one
 * book held ライトノベル and 小説: 130 in japanese-library), and only a format stage 4 decided
 * automatically is a tag (a best guess is never written).
 * 4 (2026-12-02): 画像のみ comes off a book whose own file has text (`ruledOut`).
 * 5 (2026-12-03): nor is it added to one: a format stage 4 decided image-only before its re-read
 *   found the file's text (11602 地方自治のしくみがわかる本 lost ノンフィクション for 画像のみ).
 * 6 (2026-12-05): nor does it come off a book whose own file is pictures only (under
 *   IMAGE_ONLY_MAX_CHARS) for a text format decided from a store record (manga-library: 46 books,
 *   e.g. 学戦都市アスタリスク, 907 characters, would have lost 画像のみ for ライトノベル): the file's
 *   own fact stays, the text format's tag is not added (`pictureOnly`).
 * 7 (2026-12-06): a manga's terms only from the sources (`mangaOwn`), no ラブコメ from romance and
 *   comedy side by side, Wikipedia's 異世界転生 is isekai only.
 * 8 (2026-12-06): the books a new-arrivals run added are decided again too (step.ts
 *   `arrivalsBooks`), from the answers that run got; before, a rules deploy never reached them.
 * 9 (2026-12-06): every re-decide walks the books for the catalogs again (`catalogsWalked` was set
 *   once), so the works of the books rules 8 took in are looked up (PandoraHearts had none).
 * 10 (2026-12-24): 百合 inside a person's name is no genre (catalogs/rules.ts: 夜王 6 and 7, a host
 *   club's manga, were to be tagged 百合 for a customer named 小百合).
 * 11 (2026-12-24, the user's "Give neither tag"): a book the models give both a male and a female
 *   lead gets neither from them (`bothLeads`). On the 63 labeled novels a book with one lead tag
 *   was right 38 times of 38; of the 5 books with both, 4 had one of the two wrong (the only wrong
 *   tags of the whole set), and nothing tells which. A lead RanobeDB states stays.
 * 12 (2026-12-28): a blurb's creatures from another world are no 異世界 (catalogs/rules.ts: ゴンロン・エッグ
 *   1, 「異世界の竜神に敗れて支配された人類」, was to be tagged 異世界).
 * 13 (2026-12-28): Wikipedia's 「サイエンス・ファンタジー」 is no ファンタジー (catalogs/rules.ts: AGRAVITY
 *   BOYS 1-7 were to be tagged ファンタジー).
 * 14 (2026-12-28): アニメ化 is not taken from the models for a book its own text calls the novel of
 *   an anime (`novelOfAnime`), and a store tag that only says アニメ states no adaptation
 *   (evidence.ts `adaptationText`): BOOK☆WALKER gives it to novels made from an anime too
 *   (SMガールズ セイバーマリオネットR, フリクリ). RanobeDB's tie-in stays.
 * 15 (2026-12-28): a book a new-arrivals run added whose run knew no format is judged a comic by
 *   stage 4's format of now (step.ts decideStep): ホタルの嫁入り 1-4, decided マンガ later, lost the
 *   genres the catalogs state.
 * 16 (2026-12-28, the user's "Close the gap"): the novel of an anime gets no アニメ化 from RanobeDB
 *   either (its tie-in says the series has an anime, not which came first: 魔法少女まどか☆マギカ 上),
 *   and its title can say so too (`isNovelOfAnime`: 小説 アニメ 葬送のフリーレン 2, 小説 劇場版『ウマ娘…』),
 *   or every other volume of its series (novel-series.ts: まどか☆マギカ 下, 乙女ノ巻3).
 * 17 (2026-12-28, the user's "sample, change the cleanup's rule and test it"): a book of the manga
 *   library also takes what the stronger pair (Sonnet AND Sol, `strongPairTerms`) both gave it. The
 *   labels that spoke against the models (rules 7) were incomplete: 11 of 16 "wrong" story tags read
 *   again were stated in the blurb. The cheaper pair's terms stay out. The pair has its own labels
 *   and gate (gate.ts `pairGate`): below its bar, or without its labels, it adds nothing and every
 *   other term goes on as before.
 * (No new version, 2026-12-28, the user's "add ヤンデレ, ツンデレ, and 逆ハーレム so that future runs apply
 *   them automatically": a manga of the manga library also takes the tags of "Tags you can pick"
 *   that were measured on manga, where the stronger pair both gave them (`listPairTerms`, the source
 *   `list`). Only a book asked with a list has such an answer, so no decision made before changes.)
 */
export const STAGE5_RULES_VERSION = 17;

/**
 * `pair`: the stronger models' agreement on a manga (rules 17), behind its own gate (gate.ts).
 * `list`: their agreement on a measured tag of "Tags you can pick" on a manga (`listPairTerms`).
 */
export type Source = 'models' | 'ranobedb' | 'store' | 'catalogs' | 'pair' | 'list';

/** A term only the stronger pair gave: held or written by the pair's gate, never by the others. */
export const pairOnly = (sources: readonly string[]): boolean =>
  sources.length > 0 && sources.every((s) => s === 'pair');

/** One book's own terms, with where each came from. */
export interface OwnTerms {
  /** id → its sources on this book. */
  terms: Record<string, Source[]>;
  /** Both models answered (else no term from the models). */
  asked: boolean;
  /** Terms one model gave and the other didn't (kept for the report and a later upgrade). */
  oneModel: number;
}

const ANIME_WORDS = /アニメ/;
const MANGA_WORDS = /コミカライズ|漫画化|マンガ化/;

/**
 * The text says this book is the novel of an anime (「TVアニメ「ユリ熊嵐」を完全ノベライズ」, 「人気OVA
 * シリーズ、ついに小説化」), all in one sentence. Not the novel of a manga or game that also has an
 * anime (ブルーロック: 「テレビアニメがスタートする大人気サッカー漫画、待望のノベライズ」), and not what
 * else the author writes (オーフェン: 「アニメノベライズ、PCゲームの脚本などにも活動の場を広げている」), nor a
 * giveaway of the anime (【推しの子】 ～一番星のスピカ～).
 */
const NOVEL_OF_ANIME =
  /(?:アニメ(?!化)|OVA).*(?:小説化|小説版|ノベライズ|ノベライゼーション|ノベル化)/;
const OTHER_ORIGIN_OR_AUTHOR = /漫画|マンガ|コミック|連載|ゲーム|活動|活躍|特典/;

export const novelOfAnime = (text: string): boolean =>
  text
    .normalize('NFKC')
    .split(/[。!?\n]/)
    .some((s) => NOVEL_OF_ANIME.test(s) && !OTHER_ORIGIN_OR_AUTHOR.test(s));

/** 「小説 アニメ 葬送のフリーレン 3」, 「アニメ 五等分の花嫁 ノベライズ 1」. */
const NOVEL_OF_ANIME_TITLE =
  /^小説版?\s*(?:TV|テレビ|劇場版?)?\s*アニメ(?!化)|^(?:TV|テレビ|劇場版?)?\s*アニメ(?!化).*(?:ノベライズ|小説版)/;
const NOVELIZED = /小説化|小説版|ノベライズ|ノベライゼーション|ノベル化/;

/** The book's own title or text says it is the novel of an anime, or of a film (劇場版 in the title). */
export function isNovelOfAnime(title: string, text: string): boolean {
  const t = title.normalize('NFKC');
  return (
    novelOfAnime(text) ||
    NOVEL_OF_ANIME_TITLE.test(t) ||
    (t.includes('劇場版') && NOVELIZED.test(`${t}\n${text.normalize('NFKC')}`))
  );
}

export interface OwnInputs {
  primary: Stage5Answer | null;
  secondary: Stage5Answer | null;
  /** The accepted RanobeDB match's series tags (null = no accepted match). */
  ranobedbTags: { name?: unknown; type?: unknown }[] | null;
  /** The identified Amazon record's categories. */
  storeCategories: string[];
  /** The description, the store notes and the categories: where a statement must be. */
  adaptationText: string;
  /** The book is the novel of an anime (novel-series.ts): no アニメ化, whoever states it. */
  novelOfAnime: () => boolean;
}

const LEADS = ['male_lead', 'female_lead'] as const;

export function ownTerms(i: OwnInputs): OwnTerms {
  const terms: Record<string, Source[]> = {};
  const add = (id: string, s: Source) => {
    const l = (terms[id] ??= []);
    if (!l.includes(s)) l.push(s);
  };
  const a = i.primary;
  const b = i.secondary;
  let oneModel = 0;
  if (a && b) {
    for (const k of ['genres', 'subjects', 'tags'] as const) {
      const bs = new Set(b[k]);
      for (const id of a[k]) if (bs.has(id)) add(id, 'models');
      const as = new Set(a[k]);
      oneModel += a[k].filter((x) => !bs.has(x)).length + b[k].filter((x) => !as.has(x)).length;
    }
    if (a.anime && b.anime && ANIME_WORDS.test(i.adaptationText)) add('anime', 'models');
    if (a.manga && b.manga && MANGA_WORDS.test(i.adaptationText)) add('manga', 'models');
  }
  // Rules 11: both leads from the models say nothing about the book's lead.
  if (LEADS.every((id) => terms[id]?.includes('models'))) for (const id of LEADS) delete terms[id];
  if (i.ranobedbTags) for (const id of fromRanobedb(i.ranobedbTags)) add(id, 'ranobedb');
  for (const id of fromStoreCategories(i.storeCategories)) add(id, 'store');
  if (terms.anime && i.novelOfAnime()) delete terms.anime;
  return { terms, asked: !!(a && b), oneModel };
}

/**
 * Terms the stronger pair got wrong on a manga read page by page (2026-12-28), never taken from it:
 * 冒険 (崑崙の珠 2, ghost tales), 結婚 (黒崎さんの一途な愛がとまらない 3), 女性主人公 (とらドラ3！).
 */
export const MANGA_PAIR_HELD: ReadonlySet<string> = new Set([
  'adventure',
  'marriage',
  'female_lead',
]);

/**
 * The genres, subjects and story tags both models of a pair gave a manga (rules 17). Only stage 5's
 * own terms: one the user added to "Tags you can pick" was never measured on manga. Both leads say
 * nothing about the lead (rules 11).
 */
export function strongPairTerms(a: Stage5Answer | null, b: Stage5Answer | null): Set<string> {
  const out = new Set<string>();
  if (!a || !b) return out;
  for (const k of ['genres', 'subjects', 'tags'] as const) {
    const bs = new Set(b[k]);
    for (const id of a[k]) if (bs.has(id) && BY_ID.has(id)) out.add(id);
  }
  if (LEADS.every((id) => out.has(id))) for (const id of LEADS) out.delete(id);
  for (const id of MANGA_PAIR_HELD) out.delete(id);
  return out;
}

/**
 * The tags of "Tags you can pick" (their id is their label) that a manga takes from the models:
 * the three measured by the paid test of 2026-12-28 (scripts/three-tags-test.ts: 188 manga, 32
 * tags given, all right by their blurb). A novel takes every tag of the list both models give (the
 * design of 2026-11-23); any other tag added to the list is not taken for a manga until it is
 * measured there. English books: none (en/prompt.ts EN_LIST_MEASURED).
 */
export const LIST_TAGS_MEASURED: ReadonlySet<string> = new Set([
  'ヤンデレ',
  'ツンデレ',
  '逆ハーレム',
]);

/**
 * The measured list tags both models of the pair gave a book. Apart from `strongPairTerms`: these
 * need neither the pair's gate nor the library's stage to be On (the user, 2026-12-28: releasing
 * them must not write the pair's other terms).
 */
export function listPairTerms(a: Stage5Answer | null, b: Stage5Answer | null): Set<string> {
  const out = new Set<string>();
  if (!a || !b) return out;
  const bs = new Set(b.tags);
  for (const id of a.tags) if (bs.has(id) && LIST_TAGS_MEASURED.has(id)) out.add(id);
  return out;
}

/**
 * Titles that name another kind of book than a story (fanbooks, guides, art books, mooks): a
 * manga's story genres say nothing about them (公女殿下の家庭教師 cura画集 took 異世界 from the
 * work's Wikipedia page), and マンガ is not their format (夏目友人帳公式ファンブック).
 */
export const NOT_A_STORY_TITLE =
  /ファンブック|ガイドブック|公式ガイド|スターティングガイド|画集|アートワーク|art ?works?|設定資料|表紙集|イラスト集|ビジュアルブック|visual ?book|写真集|ムック/i;

/** The text says this book is the comic of an anime (超かぐや姫！: 「話題のアニメをコミカライズ」). */
/** A manga magazine's issue holds many series: its blurb names theirs (月刊ビッグガンガン: 転生). */
const MANGA_MAGAZINE = /マンガ雑誌|コミック・アニメ・BLの雑誌/;
/** A magazine's issue by its title (月刊ビッグガンガン 2026 Vol.05 has no store categories). */
const MAGAZINE_ISSUE = /(月刊|週刊|隔週刊|増刊).*(\d{4}|vol\.?\s*\d|号)|\d{4}年.*号/i;
/** A store category naming a comic (the generic 「コミック・ラノベ・BL」 aside). */
const A_COMIC = /マンガ(?!雑誌)|まんが|漫画|^コミック$|コミックス/;
const COMIC_OF_ANIME = /アニメ[^。！!？?\n]{0,8}(コミカライズ|漫画化|マンガ化)/;

/**
 * A manga's own terms from the sources (manga genres from the catalogs, 2026-12-05; "genres are
 * facts": a term is written only when a source states it): every term a source states (`stated`:
 * the publisher, Wikipedia, MyAnimeList AND AniList) with RanobeDB's and the store rules' terms.
 *
 * 2026-12-06 (the user: "correct tags, even if they're sparse, is better than nothing"; measured on
 * the 333 labeled manga): the models' genres and story tags are dropped (their own terms were
 * 94 % right: 学園 on a university dorm, モダン on SPY×FAMILY), the manga adaptation is never a
 * manga's (14 labeled comicalizations got コミカライズ for being one), the anime adaptation only
 * where the text doesn't call the book the comic of an anime, and a book whose title names
 * another kind (`NOT_A_STORY_TITLE`) or a manga magazine's issue gets no term at all.
 *
 * 2026-12-28 (rules 17): `pair`, what the stronger models agreed on, is added to them.
 */
export function mangaOwn(
  own: OwnTerms,
  stated: ReadonlyMap<string, string>,
  book: {
    title: string;
    adaptationText: string;
    categories?: readonly string[] | null;
    /** Stage 4's decided format; undefined = a manga. */
    format?: string | null;
    /** The stronger pair's terms (`strongPairTerms`), for a book of the manga library. */
    pair?: ReadonlySet<string>;
    /** The measured list tags the stronger pair gave (`listPairTerms`), the manga library's too. */
    list?: ReadonlySet<string>;
  },
): OwnTerms {
  if (NOT_A_STORY_TITLE.test(book.title)) return { ...own, terms: {} };
  const cats = book.categories ?? [];
  if (cats.some((c) => MANGA_MAGAZINE.test(c)) || MAGAZINE_ISSUE.test(book.title))
    return { ...own, terms: {} };
  // A picture book that isn't a comic (photo books, magazines, self-help scans: 屋久島's
  // 「緑色の異世界」, a 恋愛心理 category) has no story: terms only for a comic.
  if (book.format !== undefined && book.format !== 'manga' && !cats.some((c) => A_COMIC.test(c)))
    return { ...own, terms: {} };
  const comicOfAnime = COMIC_OF_ANIME.test(book.adaptationText);
  const terms: Record<string, Source[]> = {};
  for (const [id, src] of Object.entries(own.terms)) {
    if (id === 'manga') continue;
    if (id === 'anime' && comicOfAnime) continue;
    const keep = src.filter((x) => x !== 'models' || id === 'anime');
    if (keep.length) terms[id] = keep;
  }
  for (const id of stated.keys()) {
    const l = (terms[id] ??= []);
    if (!l.includes('catalogs')) l.push('catalogs');
  }
  for (const id of book.pair ?? []) {
    // A source that names the other lead is right about it.
    if (id === 'male_lead' && terms.female_lead) continue;
    const l = (terms[id] ??= []);
    if (!l.includes('pair')) l.push('pair');
  }
  for (const id of book.list ?? []) terms[id] = ['list'];
  return { ...own, terms };
}

/** Where a series' term came from: which books, by which source. */
export interface UnionTerm {
  sources: Source[];
  /** Calibre ids of the volumes that had it (a few kept for the evidence). */
  books: number[];
  count: number;
}

/**
 * The union per series. `series` maps a book to its Calibre series name (null = standalone).
 * Returns per book: every term it gets and from where. Linear in the books (lessons 3: no
 * pair structures; a Map per series name, at most the library's 9,000 series).
 */
export function seriesUnion(
  books: { calibreId: number; series: string | null; own: OwnTerms }[],
): Map<number, Record<string, UnionTerm>> {
  const bySeries = new Map<string, Record<string, UnionTerm>>();
  const add = (into: Record<string, UnionTerm>, id: string, s: Source[], book: number) => {
    const t = (into[id] ??= { sources: [], books: [], count: 0 });
    for (const x of s) if (!t.sources.includes(x)) t.sources.push(x);
    t.count += 1;
    if (t.books.length < 5) t.books.push(book);
  };
  for (const b of books) {
    if (b.series === null) continue;
    const u = bySeries.get(b.series) ?? {};
    for (const [id, s] of Object.entries(b.own.terms)) add(u, id, s, b.calibreId);
    bySeries.set(b.series, u);
  }
  const out = new Map<number, Record<string, UnionTerm>>();
  for (const b of books) {
    if (b.series !== null) {
      out.set(b.calibreId, bySeries.get(b.series) ?? {});
      continue;
    }
    const own: Record<string, UnionTerm> = {};
    for (const [id, s] of Object.entries(b.own.terms)) add(own, id, s, b.calibreId);
    out.set(b.calibreId, own);
  }
  return out;
}

/** The ids by kind (for the page, the gate and the evidence). */
/**
 * Rules 8 (2026-12-06): a fiction format (小説, ライトノベル) is not added to a book whose own terms
 * are only nonfiction subjects (エッセイ, 評論・文学研究, 歴史…) with no genre: the two disagree and
 * neither is sure (殊能将之 読書日記, a reading diary, would have had 小説; 草の花, a novel, has
 * only エッセイ). Held, never removed: a format tag already there stays.
 */
export function fictionFormatShown(format: Format | null, ids: Iterable<string>): Format | null {
  if (format !== 'novel' && format !== 'light novel') return format;
  const k = byKind(ids);
  return k.subjects.length > 0 && k.genres.length === 0 ? null : format;
}

export function byKind(ids: Iterable<string>): {
  genres: string[];
  subjects: string[];
  tags: string[];
  adaptations: string[];
} {
  const all = [...ids].sort();
  return {
    genres: all.filter((x) => GENRE_IDS.has(x)),
    subjects: all.filter((x) => SUBJECT_IDS.has(x)),
    tags: all.filter((x) => TAG_IDS.has(x)),
    adaptations: all.filter((x) => BY_ID.get(x)?.kind === 'adaptation'),
  };
}

export interface TagChange {
  add: string[];
  remove: string[];
}

/**
 * The change to a book's Calibre tags. `ids` are the terms it gets (null for a book stage 4
 * never read: removals only), `format` stage 4's decided format, `current` its tags now,
 * `addedBefore` the labels the cleanup added to it earlier (one now missing was removed by the
 * user and is never added again).
 */
export function tagChange(
  ids: Iterable<string> | null,
  format: Format | null,
  current: readonly string[],
  customTags: readonly string[],
  addedBefore: readonly string[] = [],
  /**
   * New books: "Tags you can pick" (tag-list.ts): a term's label, or null when it isn't on the
   * list (left out); a format's label likewise. Without it, stage 5's own vocabulary.
   */
  list?: { label: (id: string) => string | null; format: (f: Format) => string | null },
  /**
   * Formats the book cannot be (2026-12-02: 画像のみ on a book whose own file has text): their
   * labels are taken off whatever stage 4 decided, and never added.
   */
  ruledOut: readonly Format[] = [],
  /**
   * The book's own file is pictures only (stage 4's stored read, under IMAGE_ONLY_MAX_CHARS) and it
   * carries 画像のみ: a text format decided from a record does not replace it (rules 6). A manga
   * or image-only format still does, as before.
   */
  pictureOnly = false,
): TagChange {
  if (
    pictureOnly &&
    format &&
    format !== 'image-only' &&
    format !== 'manga' &&
    current.some((t) => t === FORMAT_TAGS['image-only'].ja)
  )
    format = null;
  const have = new Set(current.map((t) => t.toLowerCase()));
  const removedByUser = new Set(
    addedBefore.map((t) => t.toLowerCase()).filter((t) => !have.has(t)),
  );
  const labels = new Set<string>();
  if (ids)
    for (const id of ids) {
      const l = list ? list.label(id) : label(id);
      if (l) labels.add(l);
    }
  let formatLabel: string | null = null;
  if (ids && format && !ruledOut.includes(format)) {
    formatLabel = list ? list.format(format) : (FORMAT_TAGS[format]?.ja ?? null);
    if (formatLabel) labels.add(formatLabel);
  }
  const add = [...labels]
    .filter((l) => !have.has(l.toLowerCase()) && !removedByUser.has(l.toLowerCase()))
    .sort();
  // The book's format is one tag: the decided format's label replaces the other format labels it
  // holds (stage 5's own vocabulary or the list's), never a custom tag.
  const formatLabels = new Set(
    (Object.keys(FORMAT_TAGS) as Format[])
      .flatMap((f) => [FORMAT_TAGS[f].ja, list ? list.format(f) : null])
      .filter((x): x is string => !!x)
      .map((x) => x.toLowerCase()),
  );
  const ruledOutLabels = new Set(
    ruledOut
      .flatMap((f) => [FORMAT_TAGS[f].ja, list ? list.format(f) : null])
      .filter((x): x is string => !!x)
      .map((x) => x.toLowerCase()),
  );
  const otherFormat = (t: string) =>
    ruledOutLabels.has(t.toLowerCase()) ||
    (formatLabel !== null &&
      formatLabels.has(t.toLowerCase()) &&
      t.toLowerCase() !== formatLabel.toLowerCase());
  const remove = current.filter(
    (t) => (isRemovedTag(t) || otherFormat(t)) && !isCustomTag(t, [...customTags]),
  );
  return { add, remove };
}

/**
 * The tags Calibre should hold after the change, from what it holds now (read at the write,
 * so a tag added in Calibre since the proposal stays). Compared ignoring case, as Calibre
 * does. A custom tag is never removed, whatever the change says.
 */
export function applyTagChange(
  current: readonly string[],
  change: TagChange,
  customTags: readonly string[],
): string[] {
  const drop = new Set(
    change.remove.filter((t) => !isCustomTag(t, [...customTags])).map((t) => t.toLowerCase()),
  );
  const out = current.filter((t) => !drop.has(t.toLowerCase()));
  const have = new Set(out.map((t) => t.toLowerCase()));
  for (const t of change.add) {
    if (t.includes(',')) continue; // Calibre separates tags with commas
    if (!have.has(t.toLowerCase())) {
      out.push(t);
      have.add(t.toLowerCase());
    }
  }
  return out;
}

/** Undo: the cleanup's additions taken off, its removals put back (the user's later tags stay). */
export function undoTagChange(
  current: readonly string[],
  record: { added: string[]; removed: string[] },
): string[] {
  const added = new Set(record.added.map((t) => t.toLowerCase()));
  const out = current.filter((t) => !added.has(t.toLowerCase()));
  const have = new Set(out.map((t) => t.toLowerCase()));
  for (const t of record.removed) if (!have.has(t.toLowerCase())) out.push(t);
  return out;
}

/** Two tag lists hold the same tags (ignoring case and order). */
export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a.map((t) => t.toLowerCase()));
  const y = new Set(b.map((t) => t.toLowerCase()));
  return x.size === y.size && [...x].every((t) => y.has(t));
}
