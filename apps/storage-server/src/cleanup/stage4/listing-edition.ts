/**
 * Whether the 読書メーター listing a first lookup accepted is another edition than the book
 * (2026-12-23). Stage 4's accept rules set edition words, labels and publishers aside, so a new
 * book was given the ISBN and store ids of another edition's listing (ミニスカ宇宙海賊, KADOKAWA's
 * file, with 朝日ノベルズ' ISBN; 邪魔 新装版 with the first edition's), and sometimes a listing that
 * is not its content at all (クローズ 新装版 1 → the first edition's volume 1).
 *
 * Two answers, holds only:
 * - link: the listing is not this book, so nothing of it is taken;
 * - ids: the listing is the same work's other edition. The user's decision 1 of 2026-11-25 lets a
 *   book link to it (editions of one work share the listing readers log), but its ISBN and store
 *   ids are that edition's (the user, 2026-11-28: the same id only on the same book).
 * Held only where the difference is proven (the zero-regressions rule); what is not proven stays as
 * stage 4 decided it. Nothing is held where the listing's store list names an id the book holds or
 * an ISBN its own pages print: then it is the book's own.
 */
import { otherSplit } from '../series-links/natively-series';
import { printedIsbns } from '../shared-ids/rules';
import { creditNames } from '../wrong-volume/kind';
import { foldName } from '../wrong-volume/author';
import { revisedEdition, translatedBook } from './bookmeter-listing';
import { compareIds, isbn13Of } from './bookmeter-proof';
import { otherImprint } from './imprint';
import type { StoreIds } from './store-links';

export interface ListingEditionBook {
  /** The book's own titles: Calibre's and the file's (never a store's, which may be another's). */
  titles: string[];
  authors: string[];
  /** Calibre's publisher and the file's data; heard only where the pages and Amazon say nothing. */
  publishers: string[];
  /** The title of the Amazon record stage 4 identified as the book, or null. */
  amazonTitle: string | null;
  identifiers: Record<string, string | undefined>;
  comic: boolean;
  /** The file's front pages and colophon. */
  text: string;
  /** The pictures in a file of pictures only (null: a text book, or not counted). */
  pictures: number | null;
}

export interface EditionListing {
  title: string;
  pages: number | null;
  /** The people openBD's record of the listing's ISBN credits (null: not read). */
  isbnCredits: string[] | null;
}

export interface ListingEdition {
  link: string | null;
  ids: string | null;
}

const nfkc = (s: string) => s.normalize('NFKC');

/**
 * Publishers known to be independent of each other, by the names Calibre and the files print. A
 * name in none of them says nothing: a small publisher's books are often sold under another's
 * ISBN (一迅社 and 星海社 by 講談社, アルファポリス by 星雲社).
 */
const HOUSES: [string, RegExp][] = [
  [
    'KADOKAWA',
    /角川|KADOKAWA|アスキー・?メディアワークス|メディアファクトリー|富士見書房|エンターブレイン/iu,
  ],
  ['岩波書店', /岩波書店/u],
  ['朝日新聞出版', /朝日新聞/u],
  ['講談社', /^(?:株式会社)?\s*講談社$/u],
  ['集英社', /集英社/u],
  ['小学館', /^(?:株式会社)?\s*小学館$/u],
  ['新潮社', /新潮社/u],
  ['中央公論新社', /中央公論|Chuokoron/iu],
  ['早川書房', /早川書房/u],
  ['文藝春秋', /文[藝芸]春秋/u],
  ['徳間書店', /徳間書店/u],
  ['光文社', /光文社/u],
  ['祥伝社', /祥伝社/u],
  ['実業之日本社', /実業之日本社/u],
  ['筑摩書房', /筑摩書房/u],
  ['東京創元社', /東京創元社/u],
  ['双葉社', /双葉社/u],
  ['白泉社', /白泉社/u],
  ['幻冬舎', /幻冬舎/u],
  ['河出書房新社', /河出書房/u],
  ['ポプラ社', /ポプラ社/u],
  ['秋田書店', /秋田書店/u],
  ['芳文社', /芳文社/u],
  ['日本文芸社', /日本文芸社/u],
  ['PHP研究所', /PHP研究所/iu],
  // Digital reprints of other publishers' books.
  ['アドレナライズ', /アドレナライズ/u],
  ['クリーク・アンド・リバー社', /クリーク・?アンド・?リバー/u],
  ['グーテンベルク21', /グーテンベルク21/u],
  ['ゴマブックス', /ゴマブックス/u],
  ['ぶんか社', /ぶんか社/u],
  ['パブリッシングリンク', /パブリッシングリンク/u],
];

/** The same publishers by their ISBN prefix after 978-4 (openBD's records of the library's books). */
const PREFIXES: [string, string][] = [
  ['00', '岩波書店'],
  ['02', '朝日新聞出版'],
  ['04', 'KADOKAWA'],
  ['06', '講談社'],
  ['08', '集英社'],
  ['09', '小学館'],
  ['10', '新潮社'],
  ['12', '中央公論新社'],
  ['15', '早川書房'],
  ['16', '文藝春秋'],
  ['19', '徳間書店'],
  ['253', '秋田書店'],
  ['309', '河出書房新社'],
  ['334', '光文社'],
  ['344', '幻冬舎'],
  ['396', '祥伝社'],
  ['408', '実業之日本社'],
  ['480', '筑摩書房'],
  ['488', '東京創元社'],
  ['537', '日本文芸社'],
  ['569', 'PHP研究所'],
  ['575', '双葉社'],
  ['591', 'ポプラ社'],
  ['592', '白泉社'],
  ['7577', 'KADOKAWA'],
  ['8291', 'KADOKAWA'],
  ['8322', '芳文社'],
  ['8401', 'KADOKAWA'],
  ['8402', 'KADOKAWA'],
];

/** The same publishers by the label a store title ends with. */
const LABELS: [string, RegExp][] = [
  [
    'KADOKAWA',
    /角川|電撃文庫|スニーカー文庫|ファンタジア文庫|富士見|MF文庫|ファミ通文庫|ビーズログ文庫|ビーンズ文庫|ルビー文庫/iu,
  ],
  ['筑摩書房', /ちくま/u],
  ['文藝春秋', /文春/u],
  ['中央公論新社', /中公|C★?NOVELS|C・NOVELS/iu],
  ['早川書房', /ハヤカワ/u],
  ['東京創元社', /創元(?:推理|SF|ライブラリ)/iu],
  ['集英社', /集英社|コバルト文庫|ダッシュエックス文庫|スーパーダッシュ文庫|ジャンプコミックス/u],
  ['小学館', /小学館|ガガガ文庫|ルルル文庫|てんとう虫コミックス/u],
  ['講談社', /講談社/u],
  ['徳間書店', /徳間|トクマ/u],
  ['白泉社', /ジェッツコミックス|花とゆめコミックス/u],
  ['双葉社', /双葉文庫|アクションコミックス/u],
  ['朝日新聞出版', /朝日文庫|朝日ノベルズ|朝日新書/u],
  ['実業之日本社', /実業之日本社/u],
  ['新潮社', /新潮/u],
  ['岩波書店', /岩波/u],
  ['光文社', /光文社|カッパ・ノベルス/u],
  ['祥伝社', /祥伝社/u],
  ['幻冬舎', /幻冬舎/u],
  ['河出書房新社', /河出/u],
  ['ポプラ社', /ポプラ文庫/u],
  ['創芸社', /創芸社/u],
];

export function houseOf(publisher: string): string | null {
  const p = nfkc(publisher).trim();
  return HOUSES.find(([, re]) => re.test(p))?.[0] ?? null;
}

export function houseOfIsbn(isbn: string | null | undefined): string | null {
  const v = isbn13Of(isbn);
  if (!v?.startsWith('9784')) return null;
  return PREFIXES.find(([p]) => v.startsWith(p, 4))?.[1] ?? null;
}

/** The publisher of the label in a store title's last brackets. */
export function houseOfLabel(title: string | null | undefined): string | null {
  const groups = [...nfkc(title ?? '').matchAll(/[([]([^()[\]]*)[)\]]/gu)].map((m) => m[1]);
  for (const g of groups.reverse()) {
    const h = LABELS.find(([, re]) => re.test(g));
    if (h) return h[0];
  }
  return null;
}

/** The same publishers by the web address a colophon prints. */
const SITES: [string, RegExp][] = [
  ['KADOKAWA', /kadokawa\.(?:co\.)?jp|mediafactory\.jp|enterbrain\.co\.jp|fujimishobo\.co\.jp/iu],
  ['岩波書店', /iwanami\.co\.jp/iu],
  ['朝日新聞出版', /publications\.asahi\.com/iu],
  ['講談社', /kodansha\.(?:co\.)?jp/iu],
  ['集英社', /shueisha\.co\.jp/iu],
  ['小学館', /shogakukan\.co\.jp/iu],
  ['新潮社', /shinchosha\.co\.jp/iu],
  ['中央公論新社', /chuko\.co\.jp/iu],
  ['早川書房', /hayakawa-online\.co\.jp/iu],
  ['文藝春秋', /bunshun\.(?:co\.)?jp/iu],
  ['徳間書店', /tokuma\.(?:co\.)?jp/iu],
  ['光文社', /kobunsha\.com/iu],
  ['祥伝社', /shodensha\.co\.jp/iu],
  ['実業之日本社', /j-n\.co\.jp/iu],
  ['筑摩書房', /chikumashobo\.co\.jp/iu],
  ['東京創元社', /tsogen\.co\.jp/iu],
  ['双葉社', /futabasha\.co\.jp/iu],
  ['白泉社', /hakusensha\.co\.jp/iu],
  ['幻冬舎', /gentosha\.(?:co\.)?jp/iu],
  ['河出書房新社', /kawade\.co\.jp/iu],
  ['ポプラ社', /poplar\.co\.jp/iu],
  ['PHP研究所', /php\.co\.jp/iu],
];

/**
 * The publishers a file's own pages name as its publisher: after 発行所 or 発行, or by their web
 * address. Calibre's publisher is wrong on some books (天久鷹央の事件カルテ 久遠の檻: 実業之日本社 in
 * Calibre, 「発行所 株式会社新潮社」 in the file), so it speaks only where nothing better does.
 */
export function printedHouses(text: string): string[] {
  const t = nfkc(text);
  const out = new Set(SITES.filter(([, re]) => re.test(t)).map(([h]) => h));
  for (const m of t.matchAll(
    /(?:発行所|発行元|発行|発売元|発売)\s*[:/]?\s*((?:株式会社)?\s*\S{2,20})/gu,
  )) {
    const h = houseOf(m[1]);
    if (h) out.add(h);
  }
  return [...out];
}

/** 「合本版1-2巻」, 「全7巻 合本版」: the volumes a collected edition names ('' = none named). */
function collected(title: string): string | null {
  const t = nfkc(title);
  if (!/合本|合冊/u.test(t)) return null;
  const range = /(\d+)\s*[-~〜～‐–－]\s*(\d+)/u.exec(t);
  if (range) return `${Number(range[1])}-${Number(range[2])}`;
  const all = /全\s*(\d+)\s*巻/u.exec(t);
  return all ? `1-${Number(all[1])}` : '';
}

/**
 * A comic's file and a listing whose edition words differ, cut into other volumes by the page
 * count: クローズ 新装版 1 has 262 pictures, the first edition's volume 1 194 pages. 崑崙の珠 新装版 1
 * (192 and 192) is the same cut. False where a count is missing.
 */
function otherPages(pictures: number | null, pages: number | null): boolean {
  if (!pictures || !pages || pages <= 1) return false;
  const r = pictures / pages;
  return r < 0.95 || r > 1.12;
}

/** A name for comparing: brackets go first (a folded name loses what stands in them), old kanji as new. */
const nameOf = (n: string) =>
  foldName(nfkc(n).replace(/[()]/gu, ' ').replace(/澁/gu, '渋').replace(/彥/gu, '彦'));

/**
 * The listing's ISBN is another translator's text: its record names Japanese people, none of whom
 * the book credits (東方見聞録: 長澤和俊's translation, 青木富太郎's ISBN). Where neither the authors nor a
 * printed 「…訳」 line name anybody Japanese its own pages are asked; otherwise not, since an afterword names the earlier
 * translators (未来のイヴ). A shared family or given name is no proof (澁澤龍彦 / 渋沢, 竜彦).
 */
function otherTranslator(book: ListingEditionBook, credits: string[] | null): boolean {
  if (!credits || !book.authors.length || !translatedBook({ authors: [book.authors[0]] }))
    return false;
  const isJapanese = (n: string) => /[\p{Script=Han}\p{Script=Hiragana}]/u.test(n);
  const theirs = creditNames(credits).filter(isJapanese).map(nameOf);
  if (!theirs.length) return false;
  // The translator the file prints on a line of its own: 「高野優訳」, 「…／高野優［訳］」.
  const printed = [
    ...nfkc(book.text).matchAll(/(?:^|\/)\s*([^\s/、。「」()[\]]{2,10})\s*[[(]?訳[\])]?\s*$/gmu),
  ];
  const mine = [...book.authors, ...printed.map((m) => m[1])].filter(isJapanese).map(nameOf);
  if (mine.length)
    return !theirs.some((t) =>
      mine.some((m) => m.slice(0, 2) === t.slice(0, 2) || m.slice(-2) === t.slice(-2)),
    );
  const own = nameOf(book.text);
  return !theirs.some((t) => own.includes(t));
}

/**
 * The file says it was made from the very edition the listing names: 女体リコール 〈新装版〉, 「徳間文庫
 * 『女体リコール』(2004年8月刊)を底本としています」, and the listing 「女体リコール (徳間文庫)」.
 */
function madeFrom(text: string, listing: string): boolean {
  const base =
    /([^\s、。「『』」]{2,24}(?:文庫|ノベルス|新書))\s*『([^』]+)』[^。『]{0,30}底本/u.exec(
      nfkc(text),
    );
  if (!base || otherSplit(base[2], '')) return false;
  // The label ends the words before the title (「電子書籍化にあたり徳間文庫『…』」).
  const labels = [...nfkc(listing).matchAll(/[([]\s*([^\s()[\]]{2,}?(?:文庫|ノベルス|新書))/gu)];
  return labels.some((m) => base[1].endsWith(m[1]));
}

/** Letters and digits only. */
const bare = (t: string) => nfkc(t).replace(/[^\p{L}\p{N}]/gu, '');

/** The Amazon record's title starts with one of the book's: stage 4 may hold another book's (潮騒 → 潮音). */
function amazonLabel(book: ListingEditionBook): string | null {
  const a = bare(book.amazonTitle ?? '');
  return a && book.titles.some((t) => a.includes(bare(t).slice(0, 12)) && bare(t))
    ? houseOfLabel(book.amazonTitle)
    : null;
}

const NOT_THE_BOOK: [string, RegExp][] = [
  ['a free preview', /無料|試し読み|お試し版|立ち読み版|体験版/u],
  ['another language’s edition', /韓国語版|中国語版|繁体字版|簡体字版|English Edition/iu],
];

export function listingEdition(
  book: ListingEditionBook,
  listing: EditionListing,
  stores: StoreIds,
): ListingEdition {
  const none: ListingEdition = { link: null, ids: null };
  const link = (why: string): ListingEdition => ({ link: why, ids: why });
  const ids = (why: string): ListingEdition => ({ link: null, ids: why });
  const isbn = isbn13Of(stores.isbn);
  const { agree } = compareIds(book.identifiers, {
    stores,
    isbns: isbn ? [isbn] : [],
    amazon: null,
  });
  const printed = printedIsbns(book.text);
  if (agree.length || (isbn && printed.includes(isbn))) return none;
  // 「愛蔵版コミックス」 is a label (集英社), no edition.
  const plain = (t: string) => nfkc(t).replace(/愛蔵版コミックス/gu, '');
  const own = plain(book.titles.join(' '));
  const title = plain(listing.title);

  for (const [what, re] of NOT_THE_BOOK)
    if (re.test(title) && !re.test(own)) return link(`The 読書メーター listing is ${what}`);

  // A collected edition and other volumes: 【合本版 1-3】 and 【全7巻 合本版】; a 合本版 and one volume's
  // listing, known by the store ids it names (the 合本版's own listing may leave the word out).
  const mine = book.titles.map(collected).find((x) => x !== null) ?? null;
  const theirs = collected(title);
  if (mine && theirs && mine !== theirs)
    return link('The 読書メーター listing collects other volumes');
  if (mine !== null && theirs === null && (isbn || stores.bookwalker)) {
    // 上下合本版: a listing that names no part is the whole work (白鳥異伝, 598 pages in one volume).
    const parts = /上[・、]?(?:中[・、]?)?下/u;
    if (
      parts.test(own) &&
      !/[上中下]\s*(?:巻|\)|$)/u.test(title.replace(/\([^)]*(?:文庫|ノベルス)[^)]*\)/gu, '').trim())
    )
      return ids('The 読書メーター listing is the whole work in one volume, the book its 合本版');
    return link('The book is a collected edition, the 読書メーター listing one volume');
  }

  // A revised edition keeps its own listing, never the earlier edition's (the user, 2026-12-22).
  const revised = revisedEdition(own);
  const theirRevised = revisedEdition(title);
  if (revised.some((w) => !theirRevised.includes(w)))
    return link(`The book is the ${revised.join('、')}, the 読書メーター listing is not`);

  // 新装版, 文庫版…: the collected editions are judged above.
  const cut = (t: string) => t.replace(/合[本冊]版/gu, '');
  const split = otherSplit(cut(own), cut(title));
  if (book.comic && split && otherPages(book.pictures, listing.pages))
    return link('The 読書メーター listing is an edition cut into other volumes');

  const label = amazonLabel(book);
  const houses = new Set([...printedHouses(book.text), ...(label ? [label] : [])]);
  if (!houses.size)
    for (const p of book.publishers) {
      const h = houseOf(p);
      if (h) houses.add(h);
    }
  const theirHouse = houseOfIsbn(isbn) ?? houseOfLabel(listing.title);
  if (theirHouse && houses.size && !houses.has(theirHouse)) {
    const why = `The 読書メーター listing is ${theirHouse}’s edition, the book ${[...houses].join('・')}’s`;
    return otherTranslator(book, listing.isbnCredits)
      ? link(`${why}, by another translator`)
      : ids(why);
  }

  // Edition words the book's own title prints and the listing's lacks prove it. Words on the listing
  // alone need a second sign: a store leaves them out of the book's title (パン屋再襲撃's file is made
  // from the 新装版 its listing names).
  const listingOnly = split && !otherSplit(cut(title), `${cut(title)} ${cut(own)}`);
  const moreRevised = theirRevised.some((w) => !revised.includes(w));
  if (split && !listingOnly && !madeFrom(book.text, listing.title))
    return ids('The 読書メーター listing is another edition (新装版, 文庫版 …)');
  if (
    (listingOnly || moreRevised) &&
    ((isbn && printed.length > 0) || otherImprint(book.amazonTitle, listing.title))
  )
    return ids('The 読書メーター listing is another edition by its title and its imprint or ISBN');

  if (isbn && isAozora(book.text))
    return ids('The file is a free 青空文庫 text, the ISBN a print edition’s');
  return none;
}

function isAozora(text: string): boolean {
  const t = nfkc(text);
  return t.includes('青空文庫作成ファイル') || t.includes('aozora.gr.jp');
}
