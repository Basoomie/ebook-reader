/**
 * Rules 27 (2026-12-03, the error books' spot check): who a book's own records credit as its
 * illustrator. Measured on both libraries (`.tmp-e2e/s4rules/report.md`): on manga the models put
 * the source novel's キャラクター原案 (真早), the 原作 writer or the manga's own artist in the
 * illustrator field with no record of the book crediting them イラスト (25 of 27 sampled values
 * wrong), and a light novel's メカデザイン people were proposed as its illustrators (エイルン).
 *
 * Pure helpers; proposals.ts applies them:
 * - a manga's added illustrator needs a record of this book crediting that person イラスト/絵
 *   (`illustratorBacked`), else the change is listed for review, never written;
 * - a person whose only credit on the book's own BOOK☆WALKER page is a design role
 *   (メカデザイン; never キャラクターデザイン, never with イラスト) is not added (`designOnly`);
 * - an illustrator the cleanup wrote on a manga that the book's own BOOK☆WALKER page credits
 *   only as キャラクター原案, 監修 and the like (`creditedAsNone`) is taken off.
 *
 * GA文庫's novels label their own illustrator キャラクター原案: these rules never read a novel's
 * キャラクター原案 as "not an illustrator".
 */
import { N, NA, nfkc } from '../title-rules';
import type { RefRecord } from './rules-v3';
import { mangaCreditRole, type Stage4Decision } from './stage4-rules';

export interface Credit {
  role: string;
  name: string;
}

/** A role that credits pictures of the book (cover, illustrations; a コミックノベル's 「絵」). */
const ILLUSTRATOR_CREDIT = /イラスト|装画|表紙|カバー|挿絵|挿画|絵/u;
/** A manga's artist (「金彩ケイ(作画)」 credited イラスト) is one of its authors, not its illustrator. */
const ARTIST_ROLE = /作画|漫画|まんが|マンガ/u;
const isIllustratorRole = (role: string) => ILLUSTRATOR_CREDIT.test(nfkc(role));
const isPictureRole = (role: string) => isIllustratorRole(role) && !ARTIST_ROLE.test(nfkc(role));
/** A store's credit that names no part of the work (著, 著者, 作者). */
const GENERIC_ROLE = /^(?:著|著者|作者)$/u;

/**
 * Each person of a store's credits: names listed together apart (「涼香、トモセシュンサク、ほか」
 * credited イラスト on both stores), a role written after a name (「金彩ケイ(作画)」) added to its role.
 */
export function creditEntries(credits: readonly Credit[]): Credit[] {
  const out: Credit[] = [];
  for (const c of credits)
    for (const part of nfkc(c.name).split(/[、,，/／&＆]/u)) {
      let name = part
        .trim()
        .replace(/\s*(?:ほか|他)$/u, '')
        .trim();
      let role = nfkc(c.role).trim();
      const m = name.match(/^(.+?)\s*[(（]([^)）]*)[)）]$/u);
      if (m) {
        name = m[1].trim();
        role = `${m[2]} ${role}`;
      }
      if (name) out.push({ name, role });
    }
  return out;
}

/** The BOOK☆WALKER credits, only when that page is the book (its cleaned title is the decided one). */
export function ownBookwalkerCredits(r: RefRecord, d: Stage4Decision): Credit[] | null {
  const detail = r.bookwalker?.detail as { credits?: Credit[] } | null | undefined;
  const credits = detail?.credits ?? [];
  const cleaned = d.trace.cleaned.bookwalker;
  return cleaned && N(cleaned) === N(d.values.t) && credits.length ? credits : null;
}

/**
 * Rules 28: the credits of a BOOK☆WALKER page of the same work when it is not the book's own page:
 * its 合本 (「【合本版】エイルン・ラストコード ～架空世界より戦場へ～ 全１０巻」 for volume 6). Only for
 * design-only roles, never to back a credit.
 */
export function workBookwalkerCredits(r: RefRecord, bookTitle: string): Credit[] | null {
  const detail = r.bookwalker?.detail as { credits?: Credit[]; title?: string } | null | undefined;
  const credits = detail?.credits ?? [];
  const t = nfkc(detail?.title ?? '');
  if (!credits.length || !/合本/u.test(t)) return null;
  const key = (s: string) =>
    nfkc(s)
      .replace(/【[^】]*】|\[[^\]]*\]/gu, '')
      .replace(/[\s\u3000]*(?:\d+|[IVX]+)?[\s\u3000]*$/u, '')
      .replace(/[\s\u3000・:：~〜～\-―]/gu, '');
  const own = key(bookTitle);
  return own.length >= 4 && key(t).includes(own) ? credits : null;
}

const rolesOf = (name: string, credits: readonly Credit[]) =>
  creditEntries(credits)
    .filter((c) => NA(c.name) === NA(name))
    .map((c) => c.role);
const amazonCredits = (r: RefRecord, d: Stage4Decision) =>
  d.trace.amazonIdentified ? creditEntries(r.amazon?.product?.authors ?? []) : [];

/**
 * A record of this book credits the person with pictures of it. The book's own BOOK☆WALKER page
 * decides when it names the person: an Amazon record matched to a manga may be its source novel's
 * (寝取り魔法使いの冒険: the オシリス文庫 novel's イラスト is the manga's キャラクター原案).
 */
export function illustratorBacked(
  name: string,
  r: RefRecord,
  d: Stage4Decision,
  fmt: string | null,
): boolean {
  const key = NA(name);
  const bw = ownBookwalkerCredits(r, d);
  const bwRoles = bw ? rolesOf(name, bw) : [];
  if (bwRoles.some((x) => !GENERIC_ROLE.test(nfkc(x).trim()))) return bwRoles.some(isPictureRole);
  if (amazonCredits(r, d).some((a) => NA(a.name) === key && isPictureRole(a.role))) return true;
  if ((r.file.creators ?? []).some((c) => c.role === 'ill' && NA(c.name) === key)) return true;
  if (d.trace.colophonIllustrators.some((x) => NA(x) === key)) return true;
  // RanobeDB lists light novels: its artist on a manga is the source novel's illustrator.
  if (
    fmt !== 'manga' &&
    d.trace.ranobedbIdentified &&
    (d.trace.ranobedb?.il ?? []).some((x) => NA(x) === key)
  )
    return true;
  return false;
}

/** A record of this book credits the person as one of its authors (著, 原作, 漫画, 作画…). */
export function authorCredited(name: string, r: RefRecord, d: Stage4Decision): boolean {
  const key = NA(name);
  const bw = ownBookwalkerCredits(r, d);
  const bwRoles = bw ? rolesOf(name, bw) : [];
  if (bwRoles.length) return bwRoles.some((x) => mangaCreditRole(x) === 'author');
  return amazonCredits(r, d).some(
    (a) => NA(a.name) === key && (/^著/u.test(a.role) || ARTIST_ROLE.test(a.role)),
  );
}

/**
 * Cleanup leftovers, item 3: a record of this book credits the person as one of its authors, and
 * never for the source alone (原案, キャラクター原案, 監修: ゼロマキナ's Deino stays out).
 */
export function authorCreditedOwn(name: string, r: RefRecord, d: Stage4Decision): boolean {
  if (!authorCredited(name, r, d)) return false;
  const bw = ownBookwalkerCredits(r, d);
  const roles = [
    ...(bw ? rolesOf(name, bw) : []),
    ...amazonCredits(r, d)
      .filter((a) => NA(a.name) === NA(name))
      .map((a) => a.role),
  ];
  return !roles.some((x) => /原案|監修/u.test(nfkc(x)));
}

/** Credited on the book's own page only with a design role (メカデザイン), never with pictures. */
export function designOnly(name: string, credits: readonly Credit[] | null): boolean {
  if (!credits) return false;
  const roles = rolesOf(name, credits);
  return (
    roles.length > 0 &&
    roles.every(
      (r) => r.includes('デザイン') && !r.includes('キャラクター') && !isIllustratorRole(r),
    )
  );
}

/** A role only a manga's page gives (a novel's page credits 著/著者 and キャラクター原案 too). */
const MANGA_PAGE_ROLE = /漫画|マンガ|まんが|作画|原作/u;

/**
 * On a manga's own page (it credits a manga's roles: 漫画, 作画, 原作), the person is credited only
 * with roles that make nobody an author or illustrator (キャラクター原案, 監修, 協力…).
 */
export function creditedAsNone(name: string, credits: readonly Credit[] | null): boolean {
  if (
    !credits ||
    !credits.some((c) => {
      const r = nfkc(c.role);
      return (
        MANGA_PAGE_ROLE.test(r) && !r.includes('キャラクター') && mangaCreditRole(r) === 'author'
      );
    })
  )
    return false;
  const roles = rolesOf(name, credits);
  return (
    roles.length > 0 && roles.every((r) => mangaCreditRole(r) === 'none' && !isIllustratorRole(r))
  );
}
