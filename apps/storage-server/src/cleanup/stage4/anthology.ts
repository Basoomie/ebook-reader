/**
 * Cleanup leftovers, item 4d (the user's convention, decision Q5 A, 2026-12-08): every contributor
 * of an anthology is one of its authors, as Amazon lists them. Amazon's list is taken only when it
 * holds no placeholder (編集部, 「アンソロジー」, 他) and drops nobody a record of the book credits;
 * else BOOK☆WALKER's list on the same terms; else nothing (the authors stay as they are).
 * Measured 2026-12-08 on 120 anthologies: メイドインアビス公式アンソロジー 三-五層 (「窓口基、他、つくし
 * あきひと」) and お兄ちゃんはおしまい！ 5 (「アンソロジー」) take Amazon's list; 渡航, 谷川ニコ and NARUE,
 * whom Amazon's record leaves out, keep their books as they are; 闇BLアンソロジー2025, matched to
 * Amazon's 2026 edition, is left (the numbers its title prints differ).
 */
import type { Stage2Book } from '../stage2-snapshot';
import { NA, nfkc, normalizeName } from '../title-rules';
import type { RefRecord } from './rules-v3';
import { mangaCreditRole, type Stage4Decision } from './stage4-rules';

const ANTHOLOGY = /アンソロジー|アンソロ(?![ー-])/u;
/** A name that stands for nobody in particular, or several people joined. */
const PLACEHOLDER =
  /編集部|アンソロジー|^他$|ほか|^その他|著者|作家|Various|[┴、,，&]|(?:^|\s)他(?:\s|$)/iu;
const digits = (t: string) => (nfkc(t).match(/\d+/gu) ?? []).join(',');

export function anthologyAuthors(
  book: Stage2Book,
  r: RefRecord,
  d: Stage4Decision,
): string[] | null {
  if (!ANTHOLOGY.test(nfkc(book.title))) return null;
  const credited = new Set(
    [
      ...(r.amazon?.product?.authors ?? []).map((a) => a.name),
      ...((r.bookwalker?.detail as { credits?: { name: string }[] } | null)?.credits ?? []).map(
        (c) => c.name,
      ),
    ].map((n) => NA(normalizeName(n))),
  );
  // People the book's own file credits only in another role (its illustrators, 'ill'): never
  // its authors, whatever the store lists (VS.こち亀: Amazon lists its 12 illustrators 「著」
  // beside the 8 writers; live copy, 2026-12-08).
  const creators = r.file?.creators ?? [];
  const asAuthor = new Set(
    creators.filter((c) => !c.role || c.role === 'aut').map((c) => NA(normalizeName(c.name))),
  );
  const otherRole = new Set(
    creators
      .filter((c) => c.role && c.role !== 'aut')
      .map((c) => NA(normalizeName(c.name)))
      .filter((k) => !asAuthor.has(k)),
  );
  // Everyone a store record of this book credits as an author (Amazon's 「著」, BOOK☆WALKER's
  // author roles): a list that leaves one out is a shortened list (live copy, 2026-12-08:
  // お兄ちゃんはおしまい！ 公式アンソロジーコミック 5, BOOK☆WALKER's first 6 of Amazon's 17).
  const recordAuthors = [
    ...(r.amazon?.product?.authors ?? [])
      .filter((a) => /著/u.test(nfkc(a.role ?? '')))
      .map((a) => a.name),
    ...(
      (r.bookwalker?.detail as { credits?: { role: string; name: string }[] } | null)?.credits ?? []
    )
      .filter((c) => mangaCreditRole(c.role) === 'author')
      .map((c) => c.name),
  ]
    .map((n) => normalizeName(n))
    .filter((n) => n !== '' && !PLACEHOLDER.test(nfkc(n)) && !otherRole.has(NA(n)));
  const pick = (all: string[]): string[] | null => {
    const names = all.filter((n) => !otherRole.has(NA(n)));
    const list = [...new Map(names.map((n) => [NA(n), n])).values()].filter((n) => n !== '');
    if (list.length < 2 || list.some((n) => PLACEHOLDER.test(nfkc(n)))) return null;
    const keys = new Set(list.map((n) => NA(n)));
    // Nobody a record credits dropped (Calibre's placeholders and joined names aside).
    const dropped = book.authors.filter(
      (a) => !keys.has(NA(a)) && !PLACEHOLDER.test(nfkc(a)) && credited.has(NA(a)),
    );
    if (dropped.length) return null;
    // Nor anyone Calibre holds, a joined name read as the people it joins (live copy, 2026-12-08:
    // リコリス・リコイル アンソロジー's 10 contributors against BOOK☆WALKER's 2 credits, メイドイン
    // アビス's 17 in one 「/」 name against 6): the user's convention adds contributors, never drops.
    const held = book.authors
      .flatMap((a) => nfkc(a).split(/[/／、,，&┴]/u))
      .map((a) => normalizeName(a.trim()))
      .filter((a) => a !== '' && !PLACEHOLDER.test(a));
    if (held.some((a) => !keys.has(NA(a)))) return null;
    if (recordAuthors.some((a) => !keys.has(NA(a)))) return null;
    // The same people already: nothing to change.
    const same = book.authors.length === list.length && book.authors.every((a) => keys.has(NA(a)));
    return same ? null : list;
  };
  const product = r.amazon?.product;
  if (d.trace.amazonIdentified && product && digits(product.title ?? '') === digits(book.title)) {
    const names = (product.authors ?? [])
      .filter((a) => /著/u.test(nfkc(a.role ?? '')))
      .map((a) => normalizeName(a.name));
    const got = pick(names);
    if (got) return got;
    if (names.length >= 2 && !names.some((n) => PLACEHOLDER.test(nfkc(n)))) return null;
  }
  const detail = r.bookwalker?.detail as
    | { title?: string; credits?: { role: string; name: string }[] }
    | null
    | undefined;
  if (
    detail?.credits?.length &&
    d.trace.cleaned.bookwalker &&
    digits(detail.title ?? '') === digits(book.title)
  ) {
    const names = detail.credits
      .filter((c) => mangaCreditRole(c.role) === 'author')
      .map((c) => normalizeName(c.name));
    return pick(names);
  }
  return null;
}

/**
 * Cleanup leftovers, item 4e: a booklet of a volume's special edition by its title: 「「お兄ちゃんは
 * おやすみ！」お兄ちゃんはおしまい！7巻 特装版小冊子電子版」 → お兄ちゃんはおしまい！, volume 7;
 * 「きみが死ぬまで恋をしたい：5 「けんかのあとは」 特装版小冊子電子版」 → volume 5; 「「古谷家」大室家
 * 特装版小冊子電子版」 → 大室家, no volume.
 */
export function bookletOf(title: string): { series: string; volume: number | null } | null {
  const t = nfkc(title).trim();
  let m = /^「[^」]+」\s*(.+?)\s*(?:(\d+)\s*巻)?\s*(?:特装版|初回限定版|限定版)小冊子/u.exec(t);
  if (m) return { series: m[1].trim(), volume: m[2] ? Number(m[2]) : null };
  m = /^(.+?)\s*[:：]\s*(\d+)\s*「[^」]+」\s*(?:特装版|初回限定版|限定版)小冊子/u.exec(t);
  if (m) return { series: m[1].trim(), volume: Number(m[2]) };
  return null;
}
