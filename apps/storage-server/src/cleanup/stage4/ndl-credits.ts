/**
 * Manga credits from NDL Search (docs/design/manga-ndl-roles.md, plan approved 2026-11-30 with
 * the four recommended answers). When the stores credit everyone with a generic 「著」, NDL's
 * statement of responsibility often still says who did what (「臼井儀人 キャラクター原作, 塚原洋一
 * 漫画」). Pure: parsing NDL Search's OpenSearch answer, choosing the book's own record, reading
 * its statement and turning it into the people the book's sources already name.
 *
 * Measured before it was built (.tmp-e2e/manga-roles, both libraries): 738 manga with generic
 * store credits, 211 fired, 107 changed, every changed book checked against its record and its
 * cover, 0 wrong; the labeled books 3 fixed, 0 broken.
 */
import { nfkc } from '../title-rules';

export interface NdlItem {
  title: string;
  /** dcndl:volume as NDL gives it ('6', '第2巻'…), '' when none. */
  vol: string;
  /** NDL's <author>: the dated creators joined, then the statement of responsibility. */
  author: string;
  /** dc:creator, the dated creators. */
  creators: string[];
}

export interface NdlCredit {
  name: string;
  role: string;
}

export type NdlVia = 'isbn' | 'title' | 'title2';

/** The record kept on the book's online evidence (`ev.ndl`, and the RefRecord's `ndl`). */
export interface NdlEvidence {
  /** The queries asked, in order. */
  asked: NdlVia[];
  /** The book's own record, or null when none (`why` says why). */
  record: (NdlItem & { via: NdlVia }) | null;
  why?: string;
  failed?: string;
}

const unescape = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/** The items of an NDL Search OpenSearch answer; null when the body is not one. */
export function parseNdlItems(body: Buffer | string): NdlItem[] | null {
  const h = typeof body === 'string' ? body : body.toString('utf8');
  if (!/<rss[\s>]/.test(h) || !/<channel>/.test(h)) return null;
  const out: NdlItem[] = [];
  for (const m of h.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const s = m[1];
    const g = (tag: string) => {
      const r = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(s);
      return r ? unescape(r[1]) : '';
    };
    out.push({
      title: g('title'),
      vol: g('dcndl:volume'),
      author: g('author'),
      creators: [...s.matchAll(/<dc:creator>([^<]*)<\/dc:creator>/g)].map((x) => unescape(x[1])),
    });
  }
  return out;
}

/** A person's key: NFKC, dates, spaces, ・, = and punctuation aside, lower case. */
export function personKey(s: string): string {
  return nfkc(s)
    .replace(/,?\s*\d{4}-(\d{4})?/g, '')
    .replace(/[\s・=＝,，.．\-‐－()（）]/gu, '')
    .toLowerCase();
}

/** The role words a statement part may end with, longest first (measured on 738 records). */
export const NDL_ROLES = [
  'キャラクター原案',
  'キャラクター原作',
  'キャラクターデザイン',
  'コンテ構成',
  'ネーム構成',
  '企画・漫画',
  '原作・漫画',
  '原作',
  '原案',
  '漫画',
  'マンガ',
  'まんが',
  '作画',
  '脚本',
  'シナリオ',
  'ストーリー',
  '構成',
  '監修',
  '協力',
  '翻訳',
  '訳',
  '編集',
  '編',
  'イラスト',
  '装画',
  '表紙',
  'カバー',
  '挿絵',
  '挿画',
  '絵',
  '画',
  '文',
  '作',
  '著者',
  '著',
  '作者',
] as const;

/** The roles that make a statement a comic's (the artist's credit). */
export const NDL_MANGA_ROLE = /漫画|マンガ|まんが|作画|^画$/u;
/** The roles that say nothing about who did what. */
export const NDL_GENERIC_ROLE = /^(?:著|著者|作者|作家)$/u;

/**
 * The statement of responsibility as {name, role}: the part after the dated creators, split on
 * commas; names before a role share it (「清水栄一, 下口智裕 著」). Null when the <author> is not
 * the creators-then-statement form or a name is left without a role.
 */
export function ndlStatement(it: NdlItem): NdlCredit[] | null {
  let st = it.author;
  const pre = it.creators.join(',');
  if (pre) {
    if (!st.startsWith(pre)) return null;
    st = st.slice(pre.length).replace(/^,/, '');
  }
  const out: NdlCredit[] = [];
  let pending: string[] = [];
  for (const raw of st.split(/[,，;；]/)) {
    const part = raw.replace(/[[\]［］]/g, '').trim();
    if (!part) continue;
    const role = NDL_ROLES.find((w) => part.endsWith(w) && part.length > w.length);
    if (!role) {
      pending.push(part);
      continue;
    }
    const name = part.slice(0, part.length - role.length).trim();
    for (const n of [...pending, name].filter(Boolean)) out.push({ name: n, role });
    pending = [];
  }
  if (pending.length) return null;
  return out;
}

const ROMAN: Record<string, number> = {
  Ⅰ: 1,
  Ⅱ: 2,
  Ⅲ: 3,
  Ⅳ: 4,
  Ⅴ: 5,
  Ⅵ: 6,
  Ⅶ: 7,
  Ⅷ: 8,
  Ⅸ: 9,
  Ⅹ: 10,
  Ⅺ: 11,
  Ⅻ: 12,
};

/** The book's volume: the last number in its title (Roman numerals Ⅰ-Ⅻ read as numbers). */
export function bookVolume(title: string): number | null {
  const raw = title.replace(/[Ⅰ-Ⅻ]/gu, (c) => ` ${ROMAN[c]} `);
  const m = /(\d+)(?!.*\d)/u.exec(nfkc(raw));
  return m ? Number(m[1]) : null;
}

/** NDL's volume as a number (第2巻 → 2), null when none. */
export function ndlVolume(vol: string): number | null {
  const d = nfkc(vol).replace(/\D/g, '');
  return d ? Number(d) || null : null;
}

const titleKey = (s: string) =>
  personKey(s.replace(/[Ⅰ-Ⅻ]/gu, '').replace(/[:：!！?？~～〜]/gu, ''));
/** NDL's main title (before 「 = 」, the parallel title). */
const ndlMainTitle = (t: string) => t.split(/\s=\s|＝/u)[0];

/**
 * An ISBN's record is the book: the same volume, and the titles start the same (the series
 * part; 「おかしな転生 : 最強パティシエ異世界降臨」 10 for 「おかしな転生Ⅹ 最強パティシエ…」).
 * Another volume's ISBN (夜光雲のサリッサ (1) holding vol 15's) is refused.
 */
export function sameNdlBook(bookTitle: string, x: NdlItem): boolean {
  if (ndlVolume(x.vol) !== bookVolume(bookTitle)) return false;
  const a = titleKey(ndlMainTitle(x.title)).replace(/\d+$/, '');
  const b = titleKey(bookTitle.replace(/[(（【[〈《][^)）】\]〉》]*[)）】\]〉》]/gu, ' ')).replace(
    /\d+/g,
    '',
  );
  return !!a && b.startsWith(a.slice(0, Math.min(a.length, 6)));
}

/** The book's title for a title search, and for matching its results: brackets and volume aside. */
export function ndlTitleQuery(title: string): string {
  return nfkc(title)
    .replace(/[(（【[〈《][^)）】\]〉》]*[)）】\]〉》]/gu, ' ')
    .replace(/[:：]?\s*(?:第?\d+\s*(?:巻|話)?|[IVXⅠ-Ⅻ]+)\s*$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The book's own record from one answer. By ISBN: the first item when it is the book. By title:
 * the items whose main title is the book's (brackets and volume aside) and whose volume is the
 * book's; several that disagree on the statement are no record.
 */
export function pickNdlRecord(
  bookTitle: string,
  via: NdlVia,
  items: NdlItem[],
): { record: NdlItem | null; why: string | null } {
  if (!items.length) return { record: null, why: 'no NDL record' };
  if (via === 'isbn') {
    return sameNdlBook(bookTitle, items[0])
      ? { record: items[0], why: null }
      : { record: null, why: 'the ISBN record is another volume or book' };
  }
  // As measured: the main title equal to the book's with its brackets and trailing volume aside.
  const vol = bookVolume(bookTitle);
  const key = personKey(
    nfkc(bookTitle)
      .replace(/[(（【[〈《][^)）】\]〉》]*[)）】\]〉》]/gu, ' ')
      .replace(/[:：]?\s*(?:第?\d+\s*(?:巻|話)?)\s*$/u, ''),
  );
  const hits = items.filter((x) => {
    const v = ndlVolume(x.vol);
    return (
      !!key &&
      personKey(ndlMainTitle(x.title)) === key &&
      (vol === null ? !x.vol.trim() : v === vol)
    );
  });
  if (!hits.length) return { record: null, why: 'no NDL record' };
  if (new Set(hits.map((h) => h.author)).size > 1) return { record: null, why: 'records disagree' };
  return { record: hits[0], why: null };
}

export type RoleKind = 'author' | 'illustrator' | 'none' | null;

export interface NdlRoleResult {
  /** Person keys in NDL's order. */
  authors: string[];
  illustrators: string[];
  why: string | null;
  statement: string;
}

/**
 * The record's credits applied to the people the book's sources name (section 3 of the plan):
 * readable, a manga role, no role the map doesn't know, the same people on both sides. Returns
 * the authors' and illustrators' person keys; the caller spells them.
 */
export function ndlRoles(
  record: NdlItem,
  sourceKeys: ReadonlySet<string>,
  roleKind: (role: string) => RoleKind,
): NdlRoleResult {
  const no = (why: string): NdlRoleResult => ({
    authors: [],
    illustrators: [],
    why,
    statement: record.author,
  });
  const cr = ndlStatement(record);
  if (!cr) return no('statement not readable');
  if (
    !cr.some((x) => NDL_MANGA_ROLE.test(nfkc(x.role))) ||
    cr.every((x) => NDL_GENERIC_ROLE.test(x.role))
  )
    return no('no manga role');
  if (cr.some((x) => roleKind(x.role) === null)) return no('a role the rule does not know');
  const ndlKeys = new Set(cr.map((x) => personKey(x.name)));
  if ([...ndlKeys].some((k) => !sourceKeys.has(k)))
    return no('NDL names someone the sources do not');
  if ([...sourceKeys].some((k) => !ndlKeys.has(k)))
    return no('the sources name someone NDL does not');
  const authors = [
    ...new Set(cr.filter((x) => roleKind(x.role) === 'author').map((x) => personKey(x.name))),
  ];
  const illustrators = [
    ...new Set(cr.filter((x) => roleKind(x.role) === 'illustrator').map((x) => personKey(x.name))),
  ].filter((k) => !authors.includes(k));
  if (!authors.length) return no('no author role');
  return {
    authors,
    illustrators,
    why: null,
    statement: cr.map((x) => `${x.name} ${x.role}`).join(', '),
  };
}

/** The file's creators as people (one creator field may name several: 「A/B」, 「A┴B」, 「A&B」). */
export function splitCreator(name: string): string[] {
  return name
    .split(/[/／┴&＆、]/u)
    .map((x) => x.trim())
    .filter(Boolean);
}
