/**
 * A BOOK☆WALKER page that is another author's book (the user's "Both", 2026-12-14; measured on
 * the snapshot of 2026-12-14: 132 of the 37,479 books whose saved page could be compared held
 * the page of another book, 131 of them written by stage 4, which picked the page by its title
 * alone: 「視線」 by 石沢英太郎 held 永嶋恵美's, 「砂の魚」 by 二一 held 銀色夏生's). Pure.
 *
 * The page is another book's ('wrong') only when it names a person as its author and no name on
 * it is one of the book's authors, however the name is written. Everything that could be the
 * same person, or that says nothing of who wrote the book, keeps the page:
 * - the same name after the cleanup's own name form (title-rules NA), or one inside the other
 *   (kind.ts personKey: 「蘇我 捨恥（ヒーロー文庫／イマジカインフォス）」, 「サイトウケンジ奈央晃徳」);
 * - another form of the same characters (﨑/崎, 竜/龍, 髙/高, 遙/遥, 聰/聡, 鷗/鴎, 寬/寛), another
 *   dash or kana (「真彩-mahya-」 / 「真彩‐ｍａｈｙａ‐」, 「ペリ一」 / 「ぺり一」), the name's parts in another
 *   order (「かすみ,朝倉」), a part left out (「入部司」 / 「入部隆司」);
 * - a foreign name sharing a part of four letters or more, or one a letter apart
 *   (「レオ・トルストイ」 / 「レフ・トルストイ」, 「バァネット」 / 「バーネット」, 「シェークスピア」 / 「シェイクスピア」);
 * - a name the book's own other records credit (Amazon's product page, openBD's record of its
 *   ISBN: 「グイン・サーガ143」 is 五代ゆう's on every record, 栗本薫 only in Calibre).
 * 'unproven' (never taken off, never set aside): the book has no author or an unknown one, the
 * page names nobody (a store's bonus short story), only an editor, a supervisor, a translator,
 * an illustrator, a company or 「アンソロジー」, only the 原作 beside those (a guidebook), or the
 * two are written in different scripts (「チャールズ・ペゾルド」 / 「Charles Petzold」).
 *
 * Measured on the 519 books whose page names differ from Calibre's under the plain comparison,
 * each read (tests/fixtures/bookwalker-author-labeled.json, tests/bookwalker-author.test.ts).
 */
import { NA, nfkc } from '../title-rules';
import { personKey } from './kind';

/** A BOOK☆WALKER book page as the rule reads it (stage4/parse.ts parseBwDetail). */
export interface PagePeople {
  title?: string | null;
  /** 「title,reading,author…,label,category,電子書籍」. */
  keywords?: string | null;
  credits?: readonly { role: string; name: string }[] | null;
}

export type AuthorVerdict = 'wrong' | 'kept' | 'unproven';

export interface AuthorJudged {
  verdict: AuthorVerdict;
  /** The people the page names as its authors (as the card shows them). */
  names: string[];
}

/** Characters written two ways in the same name (the second is compared). */
const VARIANTS: Record<string, string> = {
  﨑: '崎',
  嵜: '崎',
  髙: '高',
  龍: '竜',
  遙: '遥',
  聰: '聡',
  鷗: '鴎',
  寬: '寛',
  德: '徳',
  澤: '沢',
  濱: '浜',
  邊: '辺',
  邉: '辺',
  齋: '斎',
  齊: '斎',
  斉: '斎',
  廣: '広',
  國: '国',
  惠: '恵',
  眞: '真',
  實: '実',
  櫻: '桜',
  瑤: '瑶',
};
const SMALL: Record<string, string> = {
  ァ: 'ア',
  ィ: 'イ',
  ゥ: 'ウ',
  ェ: 'エ',
  ォ: 'オ',
  ッ: 'ツ',
  ャ: 'ヤ',
  ュ: 'ユ',
  ョ: 'ヨ',
  ヮ: 'ワ',
};

/** A name as compared here: personKey, then dashes and marks dropped, variants and kana folded. */
export function foldName(name: string): string {
  let out = '';
  for (const ch of personKey(name).replace(
    /[-‐‑‒–—―－*＊&＆×+＋@＠:：;；!！?？「」『』【】[\]]/g,
    '',
  )) {
    const c = ch.codePointAt(0)!;
    // Hiragana as katakana.
    const k = c >= 0x3041 && c <= 0x3096 ? String.fromCodePoint(c + 0x60) : ch;
    out += VARIANTS[k] ?? SMALL[k] ?? k;
  }
  return out;
}

/** The parts of a name (「オルコット，ルイザ．メイ．」, 「かすみ,朝倉」), folded. */
function parts(name: string): string[] {
  return nfkc(name)
    .replace(/[(（][^)）]*[)）]/g, '')
    .split(/[\s・,、，.．=＝/／]+/u)
    .map(foldName)
    .filter(Boolean);
}

const KATAKANA = /^[ァ-ヺー]+$/u;
const LATIN = /^[a-z0-9]+$/;

/** One letter apart (a letter changed, added or left out). */
function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.length === l.length ? s.slice(i + 1) === l.slice(i + 1) : s.slice(i) === l.slice(i + 1);
}

/** Every letter of `a` in `b`, in order. */
function within(a: string, b: string): boolean {
  let i = 0;
  for (const ch of b) if (ch === a[i]) i++;
  return i === a.length;
}

/** The same person, however written (see the top of this file). */
export function sameAuthor(a: string, b: string): boolean {
  const x = foldName(a);
  const y = foldName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x))) return true;
  const px = parts(a);
  const py = parts(b);
  // The same parts in another order.
  if (px.length > 1 && px.length === py.length && [...px].sort().join() === [...py].sort().join())
    return true;
  // Family and given name the other way round, one of them written without the break.
  if (px.length === 2 && px[1] + px[0] === y) return true;
  if (py.length === 2 && py[1] + py[0] === x) return true;
  // A part left out of one of them (same first letter, three letters or more).
  if (x.length >= 3 && y.length >= 3 && x[0] === y[0] && (within(x, y) || within(y, x)))
    return true;
  // A foreign name: a shared part, or one a letter apart.
  for (const p of px) {
    if (p.length < 4 || !KATAKANA.test(p)) continue;
    if (y.includes(p)) return true;
    for (const q of py) if (q.length >= 4 && KATAKANA.test(q) && near(p, q)) return true;
  }
  for (const q of py) if (q.length >= 4 && KATAKANA.test(q) && x.includes(q)) return true;
  return false;
}

/** Roles that say nothing of who wrote the book. */
const NOT_AUTHOR =
  /^(編|監|訳|翻訳|イラスト|絵$|挿絵|挿画|装画|キャラクター|協力|その他|解説|写真|撮影|デザイン|カバー|原案)/u;
/** A credit that is no person: an editorial office, a company, an anthology. */
const NOT_PERSON =
  /編集部|編集局|編集室|編$|[(（]編[)）]|アンソロジー|委員会|プロジェクト|株式会社|ほか$|他$|研究会$/u;
const ANONYMOUS = /作者(未詳|不詳|不明)|詠み人知らず|^(unknown|author|不明|未詳)$/iu;
/** A group's name, not a person's (「韓国文化交流会」, 「ねりさま文庫」): it proves nothing. */
const GROUP = /(会|社|文庫|書房|書店|出版|編集部|プロジェクト)$/u;

/**
 * Two names that share a family name or a given name (their first or last two characters):
 * possibly one person under two names (新免武蔵 / 宮本武蔵, 畠山けんじ / 畠山憲司, 金子文子 /
 * 金子ふみ子). Never proof of another author.
 */
function shareNamePart(a: string, b: string): boolean {
  const x = foldName(a);
  const y = foldName(b);
  if (x.length < 3 || y.length < 3) return false;
  return x.slice(0, 2) === y.slice(0, 2) || x.slice(-2) === y.slice(-2);
}

/** The names in a page's keywords: between the title with its reading and the label. */
function keywordNames(keywords: string): string[] {
  // Commas only: a title holds 「、」 (「その神父、神敵につき」).
  const t = keywords.split(',').map((s) => s.trim());
  return t.slice(2, Math.max(2, t.length - 3)).filter(Boolean);
}

/**
 * The page against the book's authors (Calibre's). `others`: the names the book's own other
 * records credit (its Amazon product page, openBD's record of its ISBN).
 */
export function pageAuthor(
  authors: readonly string[],
  page: PagePeople,
  others: readonly string[] = [],
): AuthorJudged {
  const credits = (page.credits ?? []).filter((c) => c.name.trim());
  const keywords = page.keywords ?? '';
  const mine = authors.map((a) => a.trim()).filter((a) => a && !ANONYMOUS.test(a));
  // The people the page names as authors.
  const written = credits.filter(
    (c) => !NOT_AUTHOR.test(c.role.trim()) && !NOT_PERSON.test(c.name),
  );
  const own = written.filter((c) => !/^原作/u.test(c.role.trim()));
  const names = credits.length
    ? (own.length ? written : []).map((c) => c.name)
    : keywordNames(keywords).filter((n) => !NOT_PERSON.test(n));
  if (!mine.length || mine.length < authors.filter((a) => a.trim()).length)
    return { verdict: 'unproven', names };
  if (mine.some((a) => GROUP.test(a)) || names.some((n) => GROUP.test(n.trim())))
    return { verdict: 'unproven', names };
  // Every name on the page, whatever its role, and every keyword (as measured).
  const all = [
    ...credits.map((c) => c.name),
    ...keywords
      .split(/[,、]/u)
      .map((s) => s.trim())
      .filter(Boolean),
  ];
  if (all.some((n) => ANONYMOUS.test(n))) return { verdict: 'unproven', names };
  const want = new Set(mine.map((a) => NA(a)));
  if (all.some((n) => want.has(NA(n)))) return { verdict: 'kept', names };
  if (mine.some((a) => all.some((n) => sameAuthor(a, n)))) return { verdict: 'kept', names };
  if (!names.length) return { verdict: 'unproven', names };
  // The book's other records credit one of the page's authors (not its illustrator or its
  // supervisor: 「ティアマリア・エステミロワ」 shares only the illustrator with 原田修明's).
  if (others.some((o) => o.trim() && names.some((n) => sameAuthor(o, n))))
    return { verdict: 'kept', names };
  // A foreign name in two scripts: one side in Latin letters only, the other in katakana only.
  const latin = (l: readonly string[]) => l.every((n) => LATIN.test(foldName(n)));
  const kana = (l: readonly string[]) => l.every((n) => KATAKANA.test(foldName(n)));
  if ((latin(mine) && kana(names)) || (latin(names) && kana(mine)))
    return { verdict: 'unproven', names };
  if (mine.some((a) => names.some((n) => shareNamePart(a, n))))
    return { verdict: 'unproven', names };
  return { verdict: 'wrong', names };
}

// ---------------------------------------------------------------- the same work's other form

/**
 * A BOOK☆WALKER page that is the same work's other form: the manga's page on the novel, the
 * novel's on the manga (the user's "Yes, design it" and "Yes, build it", 2026-12-15; measured that
 * day on every saved page: of 34,600 books whose form and whose page's form are both known, 163
 * differ: 144 novels of japanese-library hold a マンガ page (転生したらスライムだった件, 妖怪アパートの
 * 幽雅な日常), 19 manga of manga-library a novel's (わたしが恋人になれるわけないじゃん、ムリムリ!)).
 *
 * The store's own category is not proof alone: it files two novels under マンガ (彼女たちが綴じる世界,
 * 彼岸花の咲く夜に: the novelist and an illustrator are all they credit) and three manga under
 * 文芸・小説 / ライトノベル (ものがたり ゆんぼくん 1 and 2, 青ブタ振り返りコミック: their own author
 * alone). So the page's credits must say it too:
 * - a novel's page is the comic's when it is filed under マンガ and names, under a role that is
 *   not an illustrator's (イラスト, 画, 絵) nor 原作, someone who is none of the book's authors (the
 *   manga's artist);
 * - a manga's page is the novel's when it is filed under a text category and credits an
 *   illustrator (a comic's page credits none).
 */
export type PageForm = 'comic' | 'text';

const TEXT_CATEGORIES = ['ライトノベル', '文芸・小説', '新文芸'];
const ILLUSTRATOR = /^(イラスト|挿絵|挿画|装画)/u;
/** Roles that never prove a comic: an illustrator's, the original work's, and the ones that say nothing. */
const NOT_ARTIST = /^(画|絵|原作)/u;

/** The form the store files the page under (its keywords' category), null for any other. */
export function pageForm(page: PagePeople): PageForm | null {
  const t = (page.keywords ?? '').split(',').map((s) => s.trim());
  const category = t.length >= 2 && t[t.length - 1] === '電子書籍' ? t[t.length - 2] : null;
  if (category === 'マンガ') return 'comic';
  return category && TEXT_CATEGORIES.includes(category) ? 'text' : null;
}

/**
 * The page is the other form than the book ('text' or 'manga', rules.ts bookKind): the form it is,
 * and the people who prove it. Null when the forms agree or nothing proves it.
 */
export function pageOtherForm(
  kind: 'text' | 'manga' | null,
  authors: readonly string[],
  page: PagePeople,
): { form: PageForm; names: string[] } | null {
  const form = kind ? pageForm(page) : null;
  if (!form) return null;
  const credits = (page.credits ?? []).filter((c) => c.name.trim());
  if (kind === 'text' && form === 'comic') {
    const mine = authors.map((a) => a.trim()).filter((a) => a && !ANONYMOUS.test(a));
    if (!mine.length || mine.some((a) => GROUP.test(a))) return null;
    const artists = credits.filter((c) => {
      const role = c.role.trim();
      return (
        !NOT_AUTHOR.test(role) &&
        !NOT_ARTIST.test(role) &&
        !NOT_PERSON.test(c.name) &&
        !mine.some((a) => NA(a) === NA(c.name) || sameAuthor(a, c.name) || shareNamePart(a, c.name))
      );
    });
    return artists.length ? { form, names: artists.map((c) => c.name) } : null;
  }
  if (kind === 'manga' && form === 'text') {
    const drawn = credits.filter((c) => ILLUSTRATOR.test(c.role.trim()));
    return drawn.length ? { form, names: credits.map((c) => c.name) } : null;
  }
  return null;
}
