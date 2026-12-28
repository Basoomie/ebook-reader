/**
 * Stage 4's rules (WP20d): the measured rules v3 (rules-v3.ts, unchanged) plus what the plan
 * decided after them (section 6) and the fixes from fresh check D:
 *
 * - An Amazon match in a manga category is rejected when the file has text (check D, 8671:
 *   the search matched the manga volume of the same title and pulled the format with it).
 * - ライトノベル anywhere in Amazon's categories (menu path or ranking) = light novel (decided
 *   2026-11-12; v3 read the menu path only).
 * - Edition kind (full, sample, bonus, special edition, omnibus) from the titles, as stage 3
 *   decides it; format and kind stay apart.
 * - The number's best guess where v3 sends it to review: a side volume after its predecessor
 *   (10.5) or its printed decimal; a store bonus = its volume + .1; an omnibus right after the
 *   last volume it covers (1-5 -> 5.9), unknown range = no number. v3's auto/review classes are
 *   kept, so the measured numbers stay comparable; WP20e's flagged fields use these guesses.
 */
import { N, NA, nfkc } from '../title-rules';
import { editionKind, type EditionKind } from '../stage3-kinds';
import { nums } from './pick';
import { ndlRoles, personKey, splitCreator } from './ndl-credits';
import {
  decide,
  fixName,
  titleNumber,
  type Format,
  type RefRecord,
  type V3Auto,
  type V3Trace,
  type V3Values,
} from './rules-v3';

/**
 * 2 (WP20e, the stage-4 On preparation): BookWalker's series keeps a closing wave dash that
 * pairs with an opening one; the AI step then decides every book again from the stored answers
 * and gives each series one spelling.
 * 3 (series-order follow-up, 2026-11-22): the order of each series (series-order.ts) after the
 * spelling; every book is decided again from the stored answers.
 * 4 (the changed-series measurements, 2026-11-22): store list places, arcs counted straight
 * through, the second batch's fixes; decided again from the stored answers.
 * 5 (the live run of 2026-11-22): sub-series the models each numbered from 1 follow the list as
 * 1, 2, 3… (惑星ハシエラ); decided again from the stored answers.
 * 6 (the stop-3 hold, 2026-11-22): a best guess never overwrites a value Calibre has, the
 * description's spacing, author readings for the authors written, BookWalker's manga editions
 * never a text book's record; decided again from the stored answers.
 * 7 (the live Preview of the stop-3 hold, 2026-11-22): a value the cleanup wrote and Calibre still
 * holds is not changed automatically (to review), the same description text is no change, absence
 * removes no value, the Google run's description rule never clears a written one.
 * 8 (the rehearsal of 2026-11-22): a best guess is never written (also into an empty field), a
 * generated author reading is a guess, a written author reading is kept, a company is no author,
 * the series order's store title only where it adds just the number; arcs that number again are
 * counted straight through automatically only where their order is sure (the series list, or the
 * arcs' own numbers), from dates alone a best guess (the user, 2026-11-22).
 * 9 (the live Preview of rules 8, 2026-11-22): author readings without NDL's notes (a profession,
 * "pub. 2013", "1886- 薬剤師"); a written value that only loses them is corrected; a name whose
 * namesakes NDL reads differently is a best guess.
 * 10 (2026-11-23, (仮)花嫁 still out of order after rules 9): a series number the cleanup wrote as
 * a best guess yields to a confirmed one (titles, authors and illustrators keep rules 7: their
 * confirmed values measured worse); after a write, the series step proposes again a book whose
 * review proposal disagrees with its choice, and no title only loses its volume number.
 * 11 (2026-11-25, the held series reviews measured): 「Ep.N」/「level.N」 are volume numbers, 「N+」
 * is no number and 「N+M」 an omnibus; a book whose own title, part mark or list place backs its
 * number is not moved by date or by another list; a side book nothing places keeps its number.
 * Also: RanobeDB's places beside two volumes on theirs, and side books after the count of the
 * list's main volumes, are automatic; parts in another store list are another edition; deciding
 * again deletes only stage 4's own open proposals.
 * 12 (2026-11-25, 本好き's 第五部 II-XII proposed as 2-12): a volume of a later part (「第五部「女神
 * の化身II」」) prints the part's own count, not the series'; its place in the series list is its
 * number where two volumes of the list sit on theirs (automatic). A side book between two volumes
 * on their list places is counted as a volume; one listed after the volume just before it, none
 * missing between, its date agreeing and both neighbours on their numbers, is automatic.
 * 13 (2026-11-25): a count of weeks (「2週間でわかる」) is no volume number; new arrivals propose the
 * series changes of books already in Calibre under stage 4's own analysis (arrivals/stage4-ai.ts).
 * 14 (2026-11-28): a merged-away series name is written as the kept name; one spelling for a series
 * Calibre holds under two; a later part after the full name's subtitle; parts the stores count
 * straight through not counted twice; one work in parts not recounted; Latin units glued to a
 * number (55Minutes, 3LDK); a part of one work after its subtitle (PART 1); a side book follows a
 * later volume the list doesn't hold; side books never take the next volume's number; a record of
 * another volume does not number the unnumbered first volume; a "bonus" with no volume of its
 * number is that volume; a flagged series name kept as Calibre has it does not hold a number from
 * the book's own title or one Amazon's list agrees with (cleanup.db 43).
 * 15 (manga D2, 2026-11-28): a manga's credits from BookWalker's roles (原作 and 漫画/作画 authors,
 * キャラクター原案 not credited; mangaCredits), its authors and illustrators not automatic without
 * them where Amazon's roles can't tell; BookWalker picks need a close title (REPICK_VERSION 4).
 * 17 (2026-11-30, manga-ndl-roles.md): where every store credit of a manga is generic (「著」), its
 * credits come from its own NDL Search record's statement of responsibility (ndl-credits.ts), final
 * (the models' agreed answer doesn't override them), when NDL and the book's sources name the same
 * people; a value the cleanup wrote is corrected by them.
 */
// 18 (2026-12-02): rule A's series kept, held guesses decided again by the series step, a booklet
// on its own a bonus, two Amazon lists under one name; 19: the step proposes again every book with
// an open review; 20: and every book with an automatic one; 21: never a store id a written cleanup
// change took off (decisions.md "Rules 18"); 22: a book whose own file has text is never
// image-only (the reader read no pages of <opf:itemref> / single-quoted packages); 23: a series
// name wrapped whole in 「」/『』 is written without them (series-wrap.ts); 24: the series step
// proposes those books outside the analysis too (new arrivals, inherit, series pairs: proposesAgain).
// 25: a store's series tag after the title (「三毛猫ホームズ」シリーズ) goes with the title rules, and a
// title whose only change is that is written over a title the cleanup wrote (title-rules.ts), also a
// tag the models kept (13536) and Amazon's half-width ｢｣; the series step proposes again the books
// outside the analysis whose Calibre title carries one (new arrivals: 三毛猫ホームズ 25-31).
// 26 (2026-12-03, the series audit R1, R3, R4, R6): the Amazon record's trailing store series tag
// set aside when identifying the book (小市民), a series the cleanup wrote with no number counted as
// its own (倫敦スコーンの謎), one spelling for a series formed from another's name (〜/~) and for
// names differing only by full/half-width marks, and two books far apart in length that share
// their text one way only are two books for a value another book holds (化物語（上）); an Amazon
// list named after the book itself gives way to the record title's series tag (刀城言耶シリーズ), and
// a respelling that keeps Calibre's number is written whatever the number's confirmation.
// 27: a manga's illustrator only from a record crediting its pictures, illustrators the cleanup wrote
// that the credits prove wrong taken off (illustrator-credits.ts); a volume in parts printing no
// number never on another title's printed number (series-order.ts; ポポロクロニクル); the Google
// Books run's description cleared only when proven another book's (desc.ts googleDescriptionWrong:
// another language, another volume), and a booklet named in English a bonus like 小冊子 (BOOKLET).
// 28: the audit before On (rules28.ts): nothing written from a record no evidence proves this
// book's (a title of only a number, a 10-page file for a novel, one record for several books),
// authors over nothing only as a record, the file or the title credits them, never dropping a
// credited author, another volume's or the other kind's description, an illustrator nobody
// credits, design-only people from the work's 合本 page.
// 29: store ids follow the volume two sources agree on whatever each calls the series (Amazon's
// 「小市民シリーズ」 beside RanobeDB's 「〈小市民〉シリーズ」), and a title with a trailing 「。」 the stores
// don't print is still the book when identifying it (このすば 3「…ダクネスさん。」).
// 30: one work in parts whose first part has no number counts from the later parts' numbers less
// their places (series-order.ts; アリアレイン 上 no number, 中 2, 下 3 had become 2, 3, 4).
// 31: a side book listed in RanobeDB's list right after a side book on its number, only side
// entries or none between them and the dates agreeing, follows it automatically (series-order.ts
// SIDE_AFTER_SIDE; このすば よりみち4回目！ 17.7 had been held at 4).
// 32: rules 31's neighbours are kept when sure on the number Calibre holds, not the step's
// start (a rules deploy clears the series order first: よりみち3回目！ started from the models' 17.5).
// 33: Amazon's list place where Amazon's list orders the series, two volumes on theirs beside it,
// and a work's own count inside the series (NEXT BOX GTAきみとあさまで I-IV) on its list place, are
// automatic (series-order.ts AMAZON_PLACE_SURE, SUBWORK_PLACE; 無責任シリーズ 4-9 back on their numbers).
// 35 (cleanup leftovers): a text book's BOOK☆WALKER page that isn't the book set aside (its
// one-time pass), an edition word the book's own file prints never dropped from the title (一般版),
// episode books' authors gain the artist the series credits, D2's held manga credits written where
// the book's own BOOK☆WALKER roles confirm them, a company credited 原作 an author, anthology
// contributors as Amazon lists them, 分冊版/単話 on V.0N, magazine issues by their issue, and a
// 特装版小冊子 the cleanup filed as a series of its own on its volume's N.1.
// 36 (cleanup leftovers' live Preview, 2026-12-08): a book whose BOOK☆WALKER page the text pages'
// pass set aside keeps its format, title, series, illustrator and description in review
// (proposals.ts TEXT_ASIDE_HELD); decided again after that pass's version 2 marks them, so the
// holds after the series step (one store record on several books, two books on one number) apply.
// 37 (2026-12-14): a BOOK☆WALKER page of the book's own title by another author is never the
// book's record (wrong-volume/author.ts; the search is by title alone: 「視線」 by 石沢英太郎 held
// 永嶋恵美's): set aside when read and by the text pages' pass version 3, the book marked and held
// like rules 36's; decided again after that pass so the same holds apply.
// 38 (2026-12-16): a BOOK☆WALKER page of another imprint than the book's own Amazon record names
// is not added as the book's id (imprint.ts otherImprint, proposals.ts: 雪国, 角川文庫's file offered
// 新潮文庫's page once Ids of another volume had taken the manga's page off); decided again so the
// open proposal goes. Measured as a deploy decides, before and after on one copy: that 1 change.
// 39 (2026-12-22, stage 4 On): a BOOK☆WALKER id only when its own page, read, is the book's
// edition (bw-proof.ts: no page, a 青空文庫 file on another label, a credited person the book and
// its file never name: 8番出口's dead listing id, ヰタ・セクスアリス, 父と子, 阿Q正伝, 夢十夜), and a
// picture file on a light novel's Amazon record with a comic of its title listed keeps its format
// in review without the record's ids (今日から俺はロリのヒモ!). Holds only.
// 40 (2026-12-24, converted books decided again): an imported picture book keeps the title, people
// and series it already has right against another way to write them, and takes no shop link of a
// 読書メーター listing that nothing proves (converted-books.ts importNamesKept, storeHeldOnImport).
// Holds only, on imports only.
// 41 (2026-12-27, the new arrivals' answers written): what the stronger pair of setup J settles is
// no best guess where E's two models say the same: a series with its number and a format fill an
// empty field (ai-decide.ts isStrongFill). Until then every such value was held (isConfirmed was
// written before setup J: ホタルの嫁入り 1-4 got no series and no format).
// A series is written only when the book's own title prints it with its number right after it, and
// never beside a related series of the library (series-collisions.ts heldRelatives, titlePrints):
// the four models also agreed on names nothing shows (「Sword Art Online」 2 for 「一日目」).
export const STAGE4_RULES_VERSION = 41;

/**
 * A booklet on its own, not one attached to the book (小冊子付き, 小冊子つき). Rules 27: also named in
 * English (「Houseki No Kuni V13 Special Edition Booklet」 was a special edition, the 小冊子 rule
 * read only Japanese), never one that comes with the book ("with Booklet", "+ booklet").
 */
export const BOOKLET =
  /小冊子(?![^】)）\]」』]{0,6}(?:付|つき|ツキ))|(?<![a-z])(?<!(?:with|w\/|plus|and|\+|&)\s*)booklet(?![a-z])/iu;

/** The gold labels' names for the kinds. */
export type Kind = 'full' | 'sample' | 'bonus' | 'special edition' | 'omnibus';
const KIND_NAME: Record<EditionKind, Kind> = {
  full: 'full',
  sample: 'sample',
  bonus: 'bonus',
  special: 'special edition',
  omnibus: 'omnibus',
};

/** A store title's work: brackets (labels, editions), a comic set's words and the number aside. */
function workOf(t: string | null | undefined): string {
  return nfkc(t ?? '')
    .replace(/[(（[【［][^)）\]】］]*[)）\]】］]/gu, '')
    .replace(/コミック\s*(?:全|\d).*$/u, '')
    .replace(/[\s!！?？・:：]/gu, '')
    .replace(/\d+$/u, '')
    .toLowerCase();
}

/**
 * Amazon's or BOOK☆WALKER's search results list a comic (its title names コミック/COMIC) of the
 * same work as the Amazon record's title (rules 39).
 */
export function comicOfTitleListed(r: RefRecord, title: string | null | undefined): boolean {
  const w = workOf(title);
  if (w.length < 2) return false;
  const list = (x: unknown): [unknown, string][] =>
    ((x as { search_candidates?: [unknown, string][] } | null | undefined)?.search_candidates ??
      []) as [unknown, string][];
  return [...list(r.amazon), ...list(r.bookwalker)].some(
    ([, t]) => /コミック|COMIC/iu.test(nfkc(t ?? '')) && workOf(t) === w,
  );
}

/** Amazon's menu path says manga (rules v3's own test), and not ライトノベル. */
export function amazonSaysManga(breadcrumbs: readonly string[] | null | undefined): boolean {
  const bc = (breadcrumbs || []).join(' ');
  if (bc.includes('ライトノベル')) return false;
  return (
    ['マンガ', 'コミック ', ' コミック'].some((x) => bc.includes(x)) || bc.endsWith('コミック')
  );
}

export interface Stage4Options {
  /** Characters of the book's text; at least this many = "the file has text" (v3: 5,000). */
  textChars?: number;
}

export interface Stage4Decision {
  values: V3Values & { kind: Kind };
  auto: V3Auto & { kind: boolean };
  /** The number's best guess where the rules don't apply one (side volume, bonus, omnibus). */
  numberGuess: { value: number | null; rule: string } | null;
  /** Why an Amazon match was set aside. */
  amazonRejected: string | null;
  kindMarker: string | null;
  /** Rules 39: a picture file on a light novel's Amazon record with a comic of its title listed. */
  comicListed?: boolean;
  trace: V3Trace;
}

export function decideStage4(record: RefRecord, options: Stage4Options = {}): Stage4Decision {
  const textChars = options.textChars ?? 5000;
  let r = record;
  let amazonRejected: string | null = null;
  const product = r.amazon?.product;
  if (product && (r.file.chars || 0) >= textChars && amazonSaysManga(product.breadcrumbs)) {
    amazonRejected = 'Amazon lists it as manga, but the file has text';
    r = { ...r, amazon: { ...r.amazon, product: null } };
  }
  const { P, AU, trace } = decide(r);
  const values = { ...P } as V3Values & { kind: Kind };
  const auto = { ...AU } as V3Auto & { kind: boolean };

  // ライトノベル anywhere in Amazon's categories (menu path or ranking).
  const ap = r.amazon?.product;
  if (
    trace.amazonIdentified &&
    ap &&
    values.fmt !== 'light novel' &&
    values.fmt !== 'image-only' &&
    values.fmt !== 'manga' &&
    (ap.rank_categories || []).some((c) => c.includes('ライトノベル'))
  ) {
    values.fmt = 'light novel' as Format;
  }

  let comicListed = false;
  // Rules 39: a picture file read as image-only on a light novel's Amazon record, where the
  // stores list a comic of the same title, is the novel scanned or its manga: neither proven
  // (今日から俺はロリのヒモ!: a manga given the novel's Amazon id and 画像のみ). Marked only: the
  // decision stays as it was (the models' answers combine with it as before) and proposals.ts
  // keeps the format in review and adds no store id.
  if (
    values.fmt === 'image-only' &&
    trace.amazonIdentified &&
    (ap?.breadcrumbs || []).join(' ').includes('ライトノベル') &&
    comicOfTitleListed(r, ap?.title)
  )
    comicListed = true;

  mangaCredits(values, auto, trace, r);

  const titles = [r.file.opf_title, r.calibre.cal_title];
  const k = editionKind(titles);
  // A special edition's booklet on its own (「きみが死ぬまで恋をしたい：5 「けんかのあとは」 特装版
  // 小冊子電子版」) is the volume's bonus, not an edition of it: read as one, it took volume 5's
  // number beside volume 5 (2026-12-02). A book with the booklet attached (小冊子付き) stays.
  if (k.kind !== 'sample' && titles.some((t) => !!t && BOOKLET.test(t.normalize('NFKC')))) {
    k.kind = 'bonus';
    k.marker = '小冊子';
  }
  values.kind = KIND_NAME[k.kind];
  auto.kind = true;

  const numberGuess = guessNumber(values, trace, r, k.kind);
  return {
    values,
    auto,
    numberGuess,
    amazonRejected,
    kindMarker: k.marker,
    trace,
    ...(comicListed ? { comicListed } : {}),
  };
}

/**
 * A manga's credits (manga D2, the user's rule at stop 0): 原作 and 漫画/作画 are both authors,
 * キャラクター原案 (the novel's illustrator on a comic adaptation), 監修 and 協力 are not credited,
 * and only cover or illustration roles make illustrators. Amazon gives the 原作 writer and the
 * キャラクター原案 the same role (「その他」) and often a 作画 artist 「イラスト」, so the roles come from
 * the BookWalker page when that page is the book (its cleaned title is the decided one).
 */
const MANGA_AUTHOR_ROLE =
  /原作|原案|漫画|マンガ|まんが|作画|脚本|シナリオ|ストーリー|^作$|^画$|^著$|^著者$|^文$/u;
const NOT_CREDITED_ROLE = /キャラクター|監修|協力|翻訳|訳|編集|^編$|構成|デザイン/u;
const GENERIC_ROLE = /^(?:著|著者|作者|作家)$/u;
const ILLUSTRATOR_ROLE = /イラスト|装画|表紙|カバー|挿絵|挿画/u;

/** A credit role: an author, an illustrator, credited as neither ('none'), or unknown (null). */
export function mangaCreditRole(role: string): 'author' | 'illustrator' | 'none' | null {
  const r = nfkc(role).trim();
  if (NOT_CREDITED_ROLE.test(r)) return 'none';
  if (MANGA_AUTHOR_ROLE.test(r)) return 'author';
  if (ILLUSTRATOR_ROLE.test(r)) return 'illustrator';
  return null;
}

function mangaCredits(values: V3Values, auto: V3Auto, trace: V3Trace, r: RefRecord): void {
  if (values.fmt !== 'manga') return;
  const detail = r.bookwalker?.detail as { credits?: { role: string; name: string }[] } | null;
  const credits = detail?.credits ?? [];
  const bwIsBook =
    !!trace.cleaned.bookwalker && N(trace.cleaned.bookwalker) === N(values.t) && credits.length > 0;
  const amazon = trace.amazonIdentified ? (r.amazon?.product?.authors ?? []) : [];
  // Roles that say who did what (原作, 漫画, キャラクター原案, イラスト…): with only 「著者」/「著」 for
  // everyone the page tells nothing Amazon doesn't (manga D2 rehearsal: 臼井儀人, the cover's
  // キャラクター原案, listed 「著者」 beside the artist; a company 「著」 beside マキアヴェッリ).
  const telling = credits.some((c) => !GENERIC_ROLE.test(nfkc(c.role).trim()));
  if (bwIsBook && telling) {
    const authors: string[] = [];
    const illustrators: string[] = [];
    // A role the map doesn't know (「絵」 beside 「作」 in a コミックノベル) is nobody dropped: the
    // credits are taken, unconfirmed (manga D2 rehearsal: 圭島ユウ, 「絵」, dropped as confirmed).
    let unknown = false;
    for (const c of credits) {
      const kind = mangaCreditRole(c.role);
      if (kind === null) unknown = true;
      const name = fixName(c.name);
      const list = kind === 'author' ? authors : kind === 'illustrator' ? illustrators : null;
      if (list && !list.some((x) => NA(x) === NA(name))) list.push(name);
    }
    if (!authors.length) return;
    const ils = illustrators.filter((x) => !authors.some((a) => NA(a) === NA(x)));
    // A second source names one of them: Amazon (any role) or the file's creators.
    const others = new Set(
      [...amazon.map((a) => a.name), ...(r.file.creators ?? []).map((c) => c.name)].map((x) =>
        NA(x),
      ),
    );
    const seen = !unknown && authors.some((a) => others.has(NA(a)));
    values.au = authors;
    values.il = ils;
    auto.au = seen;
    auto.il = seen;
    trace.mangaCredits = 'bookwalker';
    return;
  }
  // Rules 17: every store credit generic, the book's own NDL record says who did what.
  if (ndlMangaCredits(values, auto, trace, r)) return;
  // No roles to go by: a person Amazon lists as 「その他」 or 「イラスト」 may be the 原作 writer, a
  // キャラクター原案 or the 作画 artist, so neither list is sure.
  if (amazon.some((a) => a.role === 'その他' || a.role.includes('イラスト'))) {
    auto.au = false;
    auto.il = false;
    trace.mangaCredits = 'unsure';
  }
}

/** The people a manga's own sources credit: Amazon, BookWalker, the file's creators. */
export function creditedPeople(r: RefRecord): { key: string; name: string }[] {
  const detail = r.bookwalker?.detail as { credits?: { role: string; name: string }[] } | null;
  const names = [
    ...(r.amazon?.product?.authors ?? []).map((a) => a.name),
    ...(detail?.credits ?? []).map((c) => c.name),
    ...(r.file.creators ?? []).flatMap((c) => splitCreator(String(c.name ?? ''))),
  ];
  const out = new Map<string, string>();
  for (const n of names) {
    const name = String(n ?? '').trim();
    const key = personKey(name);
    if (key && !out.has(key)) out.set(key, name);
  }
  return [...out].map(([key, name]) => ({ key, name }));
}

/**
 * Rules 17's books (manga-ndl-roles.md section 3): a manga whose stores credit two or more people
 * and say nothing about who did what (BookWalker's roles all 「著」/「著者」/「作者」/「作家」 or none,
 * Amazon's all 著 or none). Stage 4 asks NDL Search for these only.
 */
export function ndlCandidate(r: RefRecord, fmt: Format): boolean {
  if (fmt !== 'manga') return false;
  const detail = r.bookwalker?.detail as { credits?: { role: string; name: string }[] } | null;
  const telling =
    (detail?.credits ?? []).some((c) => !GENERIC_ROLE.test(nfkc(c.role ?? '').trim())) ||
    (r.amazon?.product?.authors ?? []).some((a) => a.role !== '著');
  return !telling && creditedPeople(r).length >= 2;
}

/**
 * Rules 17: the credits from the book's NDL record (r.ndl, chosen by the lookup), final. Nobody is
 * added or dropped from NDL alone: NDL and the sources must name the same people. Spelling: the
 * rules' own (values.au/il), else Amazon's, BookWalker's or the file's, through fixName.
 */
function ndlMangaCredits(values: V3Values, auto: V3Auto, trace: V3Trace, r: RefRecord): boolean {
  const rec = r.ndl?.record;
  if (!rec || !ndlCandidate(r, values.fmt)) return false;
  const people = creditedPeople(r);
  const res = ndlRoles(rec, new Set(people.map((p) => p.key)), mangaCreditRole);
  if (res.why) return false;
  const spelled = new Map<string, string>();
  for (const n of [...values.au, ...values.il]) {
    const k = personKey(n);
    if (k && !spelled.has(k)) spelled.set(k, n);
  }
  const name = (k: string) => spelled.get(k) ?? fixName(people.find((p) => p.key === k)!.name);
  // The rules' order for people already there, then NDL's.
  const order = (keys: string[], list: string[]) => [
    ...list.filter((x) => keys.includes(personKey(x))),
    ...keys.filter((k) => !list.some((x) => personKey(x) === k)).map(name),
  ];
  const auBefore = auto.au;
  values.au = order(res.authors, values.au);
  values.il = order(res.illustrators, values.il);
  auto.au = true;
  auto.il = true;
  trace.mangaCredits = 'ndl';
  trace.ndl = { via: rec.via, statement: res.statement, auBefore };
  return true;
}

/** Half-width digits (with a decimal) out of a title part. */
function numbersIn(s: string): number[] {
  return [...nfkc(s).matchAll(/\d+(?:\.\d+)?/g)]
    .map((m) => parseFloat(m[0]))
    .filter((n) => n < 500);
}

function guessNumber(
  values: V3Values,
  trace: V3Trace,
  r: RefRecord,
  kind: EditionKind,
): Stage4Decision['numberGuess'] {
  const se = values.se;
  if (!se) return null;
  const title = nfkc(r.file.opf_title || r.calibre.cal_title);
  if (kind === 'bonus') {
    // 『<series> 3 ～…』BOOK☆WALKER限定書き下ろし…: the volume it belongs to + .1.
    const quoted = /『([^』]+)』/u.exec(title)?.[1] ?? title;
    const n = titleNumber(quoted, se) ?? numbersIn(quoted).at(-1) ?? null;
    return { value: n === null ? null : Math.floor(n) + 0.1, rule: 'store bonus: its volume + .1' };
  }
  if (kind === 'omnibus') {
    const m = /(\d+)\s*[~〜～\-–・]\s*(\d+)/u.exec(nfkc(values.t));
    return m
      ? { value: parseInt(m[2], 10) + 0.9, rule: 'omnibus: right after the last volume it covers' }
      : { value: null, rule: 'omnibus with unknown volumes: no number' };
  }
  if (!trace.side) return null;
  const printed = titleNumber(values.t, se);
  if (printed !== null && !Number.isInteger(printed))
    return { value: printed, rule: 'side volume: printed number' };
  if (!trace.ranobedb?.sub) {
    // v3's "side": the title carries a number the rules couldn't confirm as the series number.
    const last = numbersIn(values.t).at(-1);
    if (last !== undefined)
      return { value: last, rule: 'number not confirmed: the number printed in the title' };
    const part = /[(（〈]?(上|中|下|前編|中編|後編)[)）〉]?\s*$/u.exec(nfkc(values.t));
    if (part) {
      const n = { 上: 1, 前編: 1, 中: 2, 中編: 2, 下: 2, 後編: 2 }[part[1]]!;
      return { value: n, rule: 'number not confirmed: (上)/(下) in the title' };
    }
    const other = [...nums(values.t)];
    return other.length === 1
      ? { value: other[0], rule: 'number not confirmed: a roman or kanji number in the title' }
      : { value: null, rule: 'number not confirmed: none printed' };
  }
  // A side volume (RanobeDB "sub"): after its predecessor.
  const books = (r.ranobedb?.series?.books || []).filter((b) => typeof b.sort_order === 'number');
  const me = r.ranobedb?.book?.id;
  const sorted = [...books].sort((a, b) => (a.sort_order as number) - (b.sort_order as number));
  const at = sorted.findIndex((b) => b.id === me);
  for (let i = at - 1; i >= 0; i--) {
    const prev = sorted[i] as { type?: string | null; title_orig?: string | null };
    if (prev.type === 'sub') continue;
    const n =
      titleNumber(prev.title_orig, se) ??
      titleNumber(prev.title_orig, r.ranobedb?.series?.title_orig);
    if (n !== null)
      return { value: Math.floor(n) + 0.5, rule: 'side volume: after its predecessor' };
  }
  return { value: null, rule: 'side volume: predecessor not known' };
}

/** The series name as the gold labels compare it (for reports). */
export const sameSeries = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : N(a) === N(b);
