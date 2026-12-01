/**
 * The kind of edition of an id's own record, for every id a book carries (ISBN, Amazon, Natively),
 * and whether it is the other kind than the book (pure). Measured 2026-11-30 on both libraries
 * (`.tmp-e2e/sdc/nk-report.md`, plan approved by the user "Approve the plan"): 117 books held the
 * other kind of edition's id. Three signals were not proof on their own, so a record is the other
 * kind only when its kind AND its credits say so:
 *
 * - Natively's type: 5 pages typed "Manga" are the light novels (GA文庫 / 電撃文庫 ISBNs, the
 *   novelist alone credited).
 * - A comic label: Kodansha prints novelizations under comic labels (小説ブルーロック under
 *   KCデラックス, 五等分の花嫁〈春夏秋冬〉 under KCDX, 小説 金田一 under 講談社漫画文庫).
 * - A text label on a manga: manga are printed in 文庫 editions (西原理恵子's できるかな in 角川文庫).
 *
 * So: a novel's id is the other kind when its record is a comic that credits someone who is not
 * one of the book's authors (the manga artist; often the novel's own illustrator: ひだかなみ draws
 * 乙女ゲームの破滅フラグ's manga, so an illustrator counts as someone else). A manga's id is
 * the other kind when its openBD record has a novel label (as measured first: 40 of 43), its
 * Amazon record is filed under ライトノベル, or its Natively page lacks someone the manga credits.
 * The rehearsal (2026-11-30) proved "someone the book doesn't credit" too strict: it would have
 * kept 48 of the 649 ISBNs run 2 rightly took off (illustrators who draw the manga; manga whose
 * Calibre credits came from the novel's listing).
 */

export type EditionKind = 'comic' | 'text';
export type BookKind = 'text' | 'manga';

/** Labels are read after NFKC (ｶﾞﾝｶﾞﾝｺﾐｯｸｽ is ガンガンコミックス). KCG文庫 is a novel label. */
const COMIC_LABEL =
  /コミック|COMIC|Comic|comic|COMIX|Comix|マンガ|まんが|漫画|ガンガン|^MFC|(^|[^A-Za-z])KC(DX|x|[^A-Za-z]|$)/;
/** Comic words in a title (not the story's マンガ / 漫画: エロマンガ先生, 春日坂高校漫画研究部). */
const COMIC_TITLE = /@comic|THE\s*COMIC|縦読み|フルカラー/i;
/** A novelization: never a comic, whatever its label (小説ブルーロック under KCデラックス). */
const NOVEL_TITLE = /^\s*小説|ノベライズ/;
const TEXT_LABEL = /文庫|ノベル|NOVEL|Novel|novel|ブックス|BOOKS|Books|新書|FICTIONS/;
/** A text imprint that also prints manga (手塚治虫文庫全集, 劇画 in 講談社+α文庫, まんがで読破). */
const MANGA_EDITION = /全集|劇画|漫画|まんが|マンガ|コミック|comic/i;

/**
 * A comic label that prints novels too: Kodansha's KCデラックス has a ラノベ line
 * (五等分の花嫁【春夏秋冬】 by あさのハジメ, 2025; its illustrator 春場ねぎ is credited), and
 * 講談社漫画文庫 printed 小説 金田一. Under such a label a comic is proven only by someone the book
 * credits nowhere (not as author, not as illustrator).
 */
const MIXED_LABEL = /^KCDX|^KCデラックス|漫画文庫/;

/** The label prints both kinds (MIXED_LABEL). */
export function mixedLabel(label: string | null): boolean {
  return MIXED_LABEL.test(nfkc(label).trim());
}

const nfkc = (s: string | null | undefined): string => (s ?? '').normalize('NFKC');

/** The kind of edition a label and a title name (openBD's label, a store title's last bracket). */
export function labelKind(title: string, label: string | null): EditionKind | null {
  const t = nfkc(title);
  const l = nfkc(label);
  if (NOVEL_TITLE.test(t)) return MANGA_EDITION.test(l) || COMIC_LABEL.test(l) ? null : textOf(l);
  if (COMIC_LABEL.test(l) || COMIC_TITLE.test(t)) return 'comic';
  return textOf(l, t);
}

function textOf(label: string, title = ''): EditionKind | null {
  return TEXT_LABEL.test(label) && !MANGA_EDITION.test(label) && !MANGA_EDITION.test(title)
    ? 'text'
    : null;
}

/** The label at the end of a store title: 「八男って、それはないでしょう！ １ (MFC)」 → MFC. */
export function tailLabel(title: string): string | null {
  const m = /[(（]([^()（）]{1,40})[)）]\s*$/.exec(nfkc(title));
  return m ? m[1].trim() : null;
}

/** An Amazon product's kind: the label its title ends with (and comic words in the title). */
export function amazonKind(title: string): EditionKind | null {
  return labelKind(title, tailLabel(title));
}

/** Natively's type of a page ("Manga", "Light novel", "Novel", "Short Story"…). */
export function nativelyKind(type: string | null): EditionKind | null {
  if (!type) return null;
  if (/^manga$/i.test(type.trim())) return 'comic';
  if (/^(light novel|novel|short story)$/i.test(type.trim())) return 'text';
  return null;
}

/**
 * A person's name as compared: NFKC, without a bracketed note (「（GA文庫／ＳＢクリエイティブ刊）」),
 * a year (「1984-」, 「pub. 2018」) or spaces and separators; openBD writes 「西尾, 維新, 1981-」 and
 * 「岬, pub. 2018」.
 */
export function personKey(name: string): string {
  return nfkc(name)
    .replace(/[(（][^)）]*[)）]/g, '')
    .replace(/pub\.?\s*\d{4}/gi, '')
    .replace(/\d{4}-?(\d{4})?/g, '')
    .replace(/[\s・,、.=＝'’"]/g, '')
    .toLowerCase();
}

/** The names a credit line holds (「足立慎吾／神奈月昇」 is two; 「岬」 and 「條」 are names too). */
export function creditNames(credits: readonly string[]): string[] {
  return credits
    .flatMap((c) => nfkc(c).split(/[／/]/))
    .map(personKey)
    .filter((k) => k.length >= 1);
}

/** The same person: the same name, or one within the other (a one-letter name only exactly). */
const samePerson = (a: string, b: string) =>
  a === b || (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)));

/** The book as the kind rule reads it: its kind, its authors and its illustrators (Calibre's). */
export interface KindBookPeople {
  kind: BookKind | null;
  authors: readonly string[];
  illustrators: readonly string[];
}

/**
 * The record's credits against the book. For a novel: true when the record credits someone who
 * is not one of the book's authors (the manga artist, the novel's illustrator included). For a
 * manga: true when the book credits someone the record doesn't. Null when either list is empty.
 */
export function creditsDiffer(
  book: BookKind,
  people: { authors: readonly string[]; illustrators: readonly string[] },
  credits: readonly string[] | null,
  /** A mixed label: for a novel, someone the book credits nowhere (author nor illustrator). */
  strict = false,
): boolean | null {
  const theirs = credits ? creditNames(credits) : [];
  if (book === 'text') {
    const authors = creditNames(
      strict ? [...people.authors, ...people.illustrators] : people.authors,
    );
    if (!authors.length || !theirs.length) return null;
    return theirs.some((c) => !authors.some((m) => samePerson(m, c)));
  }
  const mine = creditNames([...people.authors, ...people.illustrators]);
  if (!mine.length || !theirs.length) return null;
  return mine.some((m) => !theirs.some((c) => samePerson(m, c)));
}

/**
 * An id against its own record:
 * - wrong: the other kind of edition, proven (see the top of this file); taken off by Ids of
 *   another volume.
 * - unproven: the record's kind is the other one but what proves it is not known yet (its
 *   credits, Amazon's category); never added by a pass, never taken off.
 * - kept: the other kind by its label or type, but the credits are the book's own authors (a
 *   novelization under a comic label, a light novel Natively types "Manga"); left alone.
 * - fits: the same kind; null: either kind is not known.
 */
export type KindVerdict = 'wrong' | 'unproven' | 'kept' | 'fits' | null;

export interface KindRecord {
  /** Whose record: openBD's (an ISBN), Amazon's product, Natively's page. */
  source: 'openbd' | 'amazon' | 'natively';
  kind: EditionKind | null;
  /** The people the record credits; null when not read. */
  credits: string[] | null;
  /** The store's category for the record (Amazon's breadcrumbs), when known. */
  category?: string | null;
  /** Its label prints both kinds (mixedLabel). */
  mixed?: boolean;
}

export function kindVerdict(book: KindBookPeople, rec: KindRecord): KindVerdict {
  if (!book.kind || !rec.kind) return null;
  if ((book.kind === 'text') === (rec.kind === 'text')) return 'fits';
  if (book.kind === 'manga') {
    // openBD's novel label on a manga: as measured first (40 of 43 wrong; the manga editions of
    // a novel imprint carry 全集 / 劇画 / まんが and are not read as text).
    if (rec.source === 'openbd') return 'wrong';
    // Amazon files manga printed in 文庫 editions under 文学 or マンガ, light novels under
    // ライトノベル (できるかな in 角川文庫 vs 寝取り魔法使いの冒険 in オシリス文庫).
    if (rec.source === 'amazon')
      return rec.category
        ? /ライトノベル|Light Novel/i.test(rec.category)
          ? 'wrong'
          : 'kept'
        : 'unproven';
  }
  const d = creditsDiffer(book.kind, book, rec.credits, !!rec.mixed);
  if (d === null) return 'unproven';
  return d ? 'wrong' : 'kept';
}

/** Why, as the card says it. */
export function kindWhy(book: BookKind, rec: { kind: EditionKind; label?: string | null }): string {
  const lab = rec.label ? ` (${rec.label})` : '';
  return book === 'text' ? `a comic edition${lab}` : `a text edition${lab}`;
}

// ---------------------------------------------------------------- the stores' own pages

/** A Natively book page's type, credits and ISBN-13 (its HTML). */
export function parseNativelyKind(
  html: string,
): { type: string | null; credits: string[]; isbn13: string | null } | null {
  const type = /<div class="item-type">([^<]*)<\/div>/.exec(html)?.[1] ?? null;
  if (!type) return null;
  const credits = /class="author-display" title="([^"]*)"/.exec(html)?.[1] ?? '';
  const isbn13 = /ISBN13:[^0-9]{0,80}([0-9]{13})/.exec(html)?.[1] ?? null;
  return { type: own(unescapeHtml(type)), credits: splitCredits(credits), isbn13: own(isbn13) };
}

/** The entries of a Natively series page: each book id with its media type and credits. */
export function parseNativelySeriesKinds(
  html: string,
): { id: string; type: string; credits: string[] }[] {
  const out: { id: string; type: string; credits: string[] }[] = [];
  const re =
    /<a class="title"[^>]*href="\/book\/([0-9a-f]{10})\/"[\s\S]*?<div class="author-display"[^>]*?title="([^"]*)"[\s\S]*?<div class="media-type">([^<]*)<\/div>/g;
  for (const m of html.matchAll(re))
    out.push({
      id: own(m[1]) ?? '',
      type: own(unescapeHtml(m[3])) ?? '',
      credits: splitCredits(m[2]),
    });
  return out;
}

function splitCredits(s: string): string[] {
  return unescapeHtml(s)
    .split(/,\s*/)
    .map((x) => own(x.trim()) ?? '')
    .filter(Boolean);
}

/** A copy, so the page it was cut from isn't kept alive by it. */
function own(s: string | null): string | null {
  return s === null ? null : Buffer.from(s, 'utf8').toString('utf8');
}

function unescapeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");
}
