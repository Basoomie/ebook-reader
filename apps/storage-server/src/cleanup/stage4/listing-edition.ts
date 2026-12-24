/**
 * Whether the 読書メーター listing a first lookup accepted is another edition than the book
 * (2026-12-23). Stage 4's accept rules set edition words, labels and publishers aside, so a new
 * book was given the ISBN and store ids of another edition's listing (ミニスカ宇宙海賊, KADOKAWA's
 * file, with 朝日ノベルズ' ISBN; 邪魔 新装版 with the first edition's), and sometimes a listing that
 * is not its content at all (クローズ 新装版 1 → the first edition's volume 1).
 *
 * Such a listing gives the book nothing, neither its link nor its store ids (the user, 2026-12-23:
 * "Hold it too"; the link was kept until then, by decision 1 of 2026-11-25).
 * Held only where the difference is proven (the zero-regressions rule); what is not proven stays as
 * stage 4 decided it. Nothing is held where the listing's store list names an id the book holds or
 * an ISBN its own pages print: then it is the book's own.
 */
import { otherSplit } from '../series-links/natively-series';
import { printedIsbns } from '../shared-ids/rules';
import { revisedEdition } from './bookmeter-listing';
import { compareIds, isbn13Of } from './bookmeter-proof';
import { otherImprint } from './imprint';
import type { StoreIds } from './store-links';

export interface ListingEditionBook {
  /** The book's own titles: Calibre's and the file's (never a store's, which may be another's). */
  titles: string[];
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

/**
 * The publishers the file says brought the work out before it (「この作品は昭和二十四年七月河出書房より
 * 刊行された。」, 新潮文庫's closing line in 仮面の告白): as Calibre's publisher such a name is the first
 * edition's, not the file's.
 */
function earlierHouses(text: string): Set<string> {
  const found = new Set<string>();
  for (const m of nfkc(text).matchAll(
    /([^\s、。「」()]{2,40}?)(?:より|から)[^。]{0,12}刊行さ?れ/gu,
  )) {
    const h = houseOf(m[1].replace(/^.*[年月日はに]/u, ''));
    if (h) found.add(h);
  }
  return found;
}

const NOT_THE_BOOK: [string, RegExp][] = [
  ['a free preview', /無料|試し読み|お試し版|立ち読み版|体験版/u],
  ['another language’s edition', /韓国語版|中国語版|繁体字版|簡体字版|English Edition/iu],
];

/** Why the listing is not the book's own edition, or null (not proven). */
export function listingEdition(
  book: ListingEditionBook,
  listing: EditionListing,
  stores: StoreIds,
): string | null {
  const isbn = isbn13Of(stores.isbn);
  const { agree } = compareIds(book.identifiers, {
    stores,
    isbns: isbn ? [isbn] : [],
    amazon: null,
  });
  const printed = printedIsbns(book.text);
  if (agree.length || (isbn && printed.includes(isbn))) return null;
  // 「愛蔵版コミックス」 is a label (集英社), no edition.
  const plain = (t: string) => nfkc(t).replace(/愛蔵版コミックス/gu, '');
  const own = plain(book.titles.join(' '));
  const title = plain(listing.title);

  for (const [what, re] of NOT_THE_BOOK)
    if (re.test(title) && !re.test(own)) return `The 読書メーター listing is ${what}`;

  // A collected edition and other volumes: 【合本版 1-3】 and 【全7巻 合本版】; a 合本版 and one volume's
  // listing (or the whole work's in one volume), known by the store ids it names (the 合本版's own
  // listing may leave the word out).
  const mine = book.titles.map(collected).find((x) => x !== null) ?? null;
  const theirs = collected(title);
  if (mine && theirs && mine !== theirs) return 'The 読書メーター listing collects other volumes';
  if (mine !== null && theirs === null && (isbn || stores.bookwalker))
    return 'The book is a collected edition, the 読書メーター listing one volume';

  // A revised edition keeps its own listing, never the earlier edition's (the user, 2026-12-22).
  const revised = revisedEdition(own);
  const theirRevised = revisedEdition(title);
  if (revised.some((w) => !theirRevised.includes(w)))
    return `The book is the ${revised.join('、')}, the 読書メーター listing is not`;

  // 新装版, 文庫版…: the collected editions are judged above.
  const cut = (t: string) => t.replace(/合[本冊]版/gu, '');
  const split = otherSplit(cut(own), cut(title));
  if (book.comic && split && otherPages(book.pictures, listing.pages))
    return 'The 読書メーター listing is an edition cut into other volumes';

  const label = amazonLabel(book);
  const houses = new Set([...printedHouses(book.text), ...(label ? [label] : [])]);
  if (!houses.size) {
    const before = earlierHouses(book.text);
    for (const p of book.publishers) {
      const h = houseOf(p);
      if (h && !before.has(h)) houses.add(h);
    }
  }
  const theirHouse = houseOfIsbn(isbn) ?? houseOfLabel(listing.title);
  if (theirHouse && houses.size && !houses.has(theirHouse))
    return `The 読書メーター listing is ${theirHouse}’s edition, the book ${[...houses].join('・')}’s`;

  // Edition words the book's own title prints and the listing's lacks prove it. Words on the listing
  // alone need a second sign: a store leaves them out of the book's title (パン屋再襲撃's file is made
  // from the 新装版 its listing names).
  const listingOnly = split && !otherSplit(cut(title), `${cut(title)} ${cut(own)}`);
  const moreRevised = theirRevised.some((w) => !revised.includes(w));
  if (split && !listingOnly && !madeFrom(book.text, listing.title))
    return 'The 読書メーター listing is another edition (新装版, 文庫版 …)';
  if (
    (listingOnly || moreRevised) &&
    ((isbn && printed.length > 0) || otherImprint(book.amazonTitle, listing.title))
  )
    return 'The 読書メーター listing is another edition by its title and its imprint or ISBN';

  // Without an ISBN its label says so, unless a publisher made the file from that text.
  if ((isbn || (theirHouse && !houses.size)) && isAozora(book.text))
    return 'The file is a free 青空文庫 text, the 読書メーター listing a publisher’s edition';
  return null;
}

/**
 * The file's own line that 青空文庫 made it. Not its address alone (本当は怖い世界の童謡 cites a page of
 * it), nor its text format (箱はマのつく水の底！, 角川ビーンズ文庫's book typed 「のテキスト形式で」).
 */
function isAozora(text: string): boolean {
  return /青空文庫\s*\(https?:\/\/www\.aozora\.gr\.jp\/?\)\s*で作られ/u.test(nfkc(text));
}
