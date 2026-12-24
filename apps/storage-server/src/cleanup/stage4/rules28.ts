/**
 * Rules 28 (2026-12-04, the audit of every change stage 4 On would write: `.tmp-e2e/s4rules/
 * report.md` "The audit before On"). Each guard holds for review a change no record proves this
 * book's; none adds or changes a value. Pure, except the input it is given.
 *
 * - A title that is only a number (「8 | mokuro」) identifies nothing: an Amazon search for 「8」
 *   found イクサガミ（８）.
 * - A picture file of a few pages is no novel volume (a 10-page SS booklet got 女神の化身XII).
 * - Authors from nothing (Calibre's Unknown) only when a record of this book, the book's own file
 *   or its own title's credit names exactly them (うみねこ Episode3 got Episode2's 竜騎士07 alone;
 *   Akatsuki-no-yona the English edition's romanized name).
 * - Never drops an author a record of this book credits (恥知らずのパープルヘイズ: 荒木飛呂彦 著).
 * - A description of another volume (the record prints 7, the book prints no number) or of the
 *   other kind of edition (the novel's blurb on its manga).
 * - An illustrator no record credits at all (阪急電車: 徒花スクモ; 半分の月がのぼる空: 「山本」).
 */
import { amazonKind } from '../wrong-volume/kind';

const nfkc = (s: string | null | undefined): string => (s ?? '').normalize('NFKC');
/** A name as compared: NFKC, no spaces, dots or separators, lower case. */
export const nameKey = (s: string): string =>
  nfkc(s)
    .replace(/[\s・･.．,，、'’"]/gu, '')
    .toLowerCase();

/** Numeric HTML entities written out (「&#12354;&#12398;…」 is 「あの…」: a title with words). */
const decodeEntities = (s: string | null | undefined): string =>
  (s ?? '').replace(/&#(x[0-9a-f]+|\d+);/giu, (_, n: string) => {
    const c = /^x/iu.test(n) ? parseInt(n.slice(1), 16) : parseInt(n, 10);
    return Number.isFinite(c) && c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
  });

/** The file's title when it is a placeholder (calibre's converter writes "in", "book"). */
const PLACEHOLDER_TITLE = /^(in|book|unknown|不明)?$/iu;

/**
 * Nothing in the book's own titles names it: only numbers, marks and the mokuro tag remain.
 * 「8 | mokuro」, 「9」 are; 「GOTH 夜の章」, 「1984」 with a file title are not.
 */
export function identityless(titles: readonly (string | null | undefined)[]): boolean {
  const own = titles
    .map((t) => nfkc(decodeEntities(t)).trim())
    .filter((t) => !PLACEHOLDER_TITLE.test(t));
  if (!own.length) return false;
  return own.every(
    (t) =>
      !/\p{L}/u.test(
        t
          .replace(/\|\s*mokuro\s*$/iu, '')
          .replace(/(^|[^\p{L}])(vol|v|no)\.?(?=\s*\d)/giu, '$1')
          .replace(/[巻話]/gu, ''),
      ),
  );
}

/**
 * The people a title credits itself: 「[平庫ワカ] …」, 「(一般小説) [橋本紡] …」 or
 * 「… - 竜騎士07_夏海ケイ」. Null when it credits nobody.
 */
export function titleCredits(title: string): string[] | null {
  const t = nfkc(title).trim();
  const lead = /^(?:\([^)]*\)\s*)?\[([^\]]+)\]/u.exec(t);
  const tail = /\s-\s([^-]+)$/u.exec(t);
  const raw = lead?.[1] ?? tail?.[1] ?? null;
  if (!raw) return null;
  const names = raw
    .split(/[×xX_&＆、,/／]/u)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
  return names.length ? names : null;
}

export const sameNameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const x = new Set(a.map(nameKey));
  const y = new Set(b.map(nameKey));
  return x.size === y.size && [...x].every((k) => y.has(k));
};

/** Spaces and dots out, lines kept (a name never runs on into the next line). */
const lineKey = (s: string): string =>
  nfkc(s)
    .replace(/[ \t\u3000・･.．'’"]/gu, '')
    .toLowerCase();
/**
 * What may follow a whole name: the end, a mark, a role written after it (「丹地陽子画」), its
 * reading or a word in hiragana (「福島敦子ふくしまあつこ」, 「岸田メル様」); never more of a name
 * in katakana or kanji (「山本ケイジ」).
 */
const NAME_END = /^(?:$|[^\p{L}\p{N}]|[著作画絵訳編監装様氏]|イラスト|\p{Script=Hiragana})/u;

/**
 * The whole name is in the file's own words (its front matter or colophon): 「山本」 is not in
 * 「イラスト 山本ケイジ」, and two kanji alone are a family name (半分の月がのぼる空's afterword
 * thanks 「イラストの山本《やまもと》さん」: the models made the illustrator 「山本」).
 */
export function inFileText(name: string, fileText: string): boolean {
  const k = lineKey(name).replace(/[\n,，、]/gu, '');
  if (k.length < 2 || /^\p{Script=Han}{2}$/u.test(k)) return false;
  const t = lineKey(fileText);
  for (let i = t.indexOf(k); i >= 0; i = t.indexOf(k, i + 1))
    if (NAME_END.test(t.slice(i + k.length, i + k.length + 4))) return true;
  return false;
}

/** Labels, bracketed notes and spacing out of a store title, for comparing with the book's. */
const bare = (s: string): string =>
  nfkc(s)
    .replace(/【[^】]*】|\[[^\]]*\]|〔[^〕]*〕/gu, ' ')
    .replace(/\s*[(（][^()（）]*[)）]\s*$/u, ' ')
    .replace(/[\s\u3000]+/gu, '')
    .replace(/[!！?？:：・~〜～\-―‐—]/gu, '');

/**
 * The volume number a store record prints after the book's whole title when the book's own title
 * prints none: 「年年百暗殺恋歌【電子限定おまけ付き】 7」 for 「年年百暗殺恋歌」 is 7. One (the
 * first volume of a title with no number) and a record that is not this title are null.
 */
export function recordVolumeBeyondTitle(bookTitle: string, recordTitle: string): number | null {
  const b = bare(bookTitle);
  if (!b || /\d/u.test(nfkc(bookTitle))) return null;
  const r = bare(recordTitle);
  if (!r.startsWith(b)) return null;
  const m = /^0*(\d{1,3})(?:巻)?$/u.exec(r.slice(b.length));
  const n = m ? parseInt(m[1], 10) : null;
  return n !== null && n >= 2 ? n : null;
}

/** A store record that is the other kind of edition than the book (a novel's record on a manga). */
export function otherKindRecord(recordTitle: string | null, bookIsManga: boolean): boolean {
  if (!recordTitle) return false;
  const k = amazonKind(recordTitle);
  return bookIsManga ? k === 'text' : false;
}

/**
 * A picture file too short for the novel volume its record is (an SS booklet of 10 pages): no
 * text of its own. A short story of 1,500 characters and 2 pictures is a text (its record may be
 * its own: the bonus SS of a store fair).
 */
export const NOVEL_MIN_PICTURES = 30;
export const PICTURE_FILE_MAX_CHARS = 200;
export function tooShortForNovel(
  file: { chars?: number | null; images?: number | null } | null,
): boolean {
  if (!file) return false;
  return (
    (file.chars ?? 0) < PICTURE_FILE_MAX_CHARS &&
    (file.images ?? 0) > 0 &&
    (file.images ?? 0) < NOVEL_MIN_PICTURES
  );
}

/** A booklet, SS or bonus in the record's or the book's title (no full volume is expected). */
const SHORT_WORK =
  /小冊子|ブックレット|booklet|特典|SS|ショートストーリー|ふぁんぶっく|ファンブック/iu;
export const shortWorkTitle = (s: string | null | undefined): boolean => SHORT_WORK.test(nfkc(s));

/** An open stage-4 proposal as the cross-book holds read it. */
export interface OpenProposal {
  id: number;
  uuid: string;
  field: string;
  auto: boolean;
  old: unknown;
  new: unknown;
  evidence: Record<string, unknown> | null;
}

/** Fields a store record gives a book (held with its ids when the record is another book's). */
const RECORD_FIELDS = new Set([
  'identifiers',
  'series',
  'description',
  'title',
  'illustrator',
  'authors',
  'cover',
]);

const idsOf = (v: unknown): Record<string, string> => {
  const o: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v))
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      if (typeof x === 'string') o[k.toLowerCase()] = x;
  return o;
};

/** The store ids that say two Calibre books are copies of one book (one of them held alike). */
const COPY_IDS = ['isbn', 'amazon_jp', 'bookwalker'];

/**
 * Copies of one book whose shared 読書メーター listing moves (the Bookmeter links card): every one
 * of them holds the same listing now, and the same ISBN, Amazon or BOOK☆WALKER id, and no two
 * hold different ISBNs. Moving them together gives no book a record it didn't share before.
 */
export function copiesMove(olds: readonly unknown[]): boolean {
  const ids = olds.map(idsOf);
  const same = (k: string) => !!ids[0]?.[k] && ids.every((o) => o[k] === ids[0][k]);
  if (ids.length < 2 || !same('bookmeter') || !COPY_IDS.some(same)) return false;
  return new Set(ids.map((o) => o.isbn).filter(Boolean)).size <= 1;
}

/**
 * Rules 28, across the books of a library: one store record never goes to two books (six
 * 「今日から俺はロリのヒモ!」 files with no number each took volume 1's Amazon, ISBN, RanobeDB and
 * 読書メーター ids, its number and its description). A store id the proposals would add to two
 * or more books holds every record value of those books; a person a page of the work credits
 * only with design (エイルン's 合本: メカデザイン) is not added to the work's other volumes either.
 * `listingMoves` (the Bookmeter links card's own changes): copies of one book that share their
 * listing already may move to the better one together (copiesMove).
 */
export function crossBookHolds(
  rows: readonly OpenProposal[],
  opts: { listingMoves?: boolean } = {},
): Map<number, string> {
  const holders = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.field !== 'identifiers') continue;
    const o = idsOf(r.old);
    for (const [k, v] of Object.entries(idsOf(r.new))) {
      if (o[k] === v || k === 'google' || k === 'mobi-asin') continue;
      const key = `${k}:${v}`;
      const s = holders.get(key) ?? new Set<string>();
      s.add(r.uuid);
      holders.set(key, s);
    }
  }
  const shared = new Map<string, string>();
  for (const [key, s] of holders)
    if (
      s.size > 1 &&
      !(
        opts.listingMoves &&
        key.startsWith('bookmeter:') &&
        copiesMove(rows.filter((r) => r.field === 'identifiers' && s.has(r.uuid)).map((r) => r.old))
      )
    )
      for (const u of s) if (!shared.has(u)) shared.set(u, `${key} (${s.size} books)`);
  const design = new Set<string>();
  for (const r of rows) {
    const d = (r.evidence?.credits as { designOnly?: unknown } | undefined)?.designOnly;
    if (Array.isArray(d)) for (const n of d) if (typeof n === 'string') design.add(nameKey(n));
  }
  const out = new Map<number, string>();
  for (const r of rows) {
    if (!r.auto) continue;
    const why = shared.get(r.uuid);
    if (why && RECORD_FIELDS.has(r.field)) {
      out.set(r.id, `The same store record would go to several books: ${why}`);
      continue;
    }
    if (r.field === 'illustrator' && Array.isArray(r.new) && Array.isArray(r.old)) {
      const before = new Set((r.old as unknown[]).map((x) => nameKey(String(x))));
      const added = (r.new as unknown[])
        .map(String)
        .filter((x) => !before.has(nameKey(x)) && design.has(nameKey(x)));
      if (added.length)
        out.set(
          r.id,
          `A page of this work credits ${added.join(', ')} only with design, not illustration`,
        );
    }
  }
  // The authors' reading (author_sort) follows the authors: held with a held authors change.
  const heldAuthors = new Set(
    rows.filter((r) => r.field === 'authors' && out.has(r.id)).map((r) => r.uuid),
  );
  for (const r of rows)
    if (r.auto && r.field === 'author_sort' && heldAuthors.has(r.uuid))
      out.set(r.id, "The book's authors change is held: its reading waits with it");
  return out;
}
