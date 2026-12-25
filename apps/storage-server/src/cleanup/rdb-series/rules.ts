/**
 * Books follow RanobeDB's series (the series audit's rule A, docs/design/series-audit-fixes.md;
 * approved by the user 2026-12-01 "Approve, build rule A"). Pure rules; the pass is pass.ts.
 *
 * A book is matched to a RanobeDB list entry BY ITS OWN TITLE (the title key of shared-ids'
 * `bookKey`, readings set aside), never by the entry stage 4 picked: the measurement found picks
 * of another volume (本好き's ふぁんぶっく 2-4 on main volumes' entries, 無職転生 26 on vol 5's).
 * Series whose titles read the same are one series (RanobeDB splits some works into same-titled
 * entries). A title that reads the same as entries of two series matches neither.
 *
 * Then, per book (decisions 1 and the guards from the labeled samples):
 *   join         no Calibre series, its RanobeDB series lists 2+ books: the series' name
 *   move         its Calibre series belongs to another RanobeDB series and the two names share a
 *                start (a sub-series of the same work: ふぁんぶっく, 短編集, 外伝, スペシャルブック)
 *   one name     its Calibre series is its own RanobeDB series under another spelling of the same
 *                start, while most of the series' books carry the series' library name
 *   leave        unrelated names (the user's own groupings: 人喰い三部作, NOVELiDOL)
 * The series' name: the name most of its library books carry, else RanobeDB's own title as
 * written (decision 1, 「本好きの下剋上(ふぁんぶっく)」). The number: printed in the title after the
 * name, else the entry's place in RanobeDB's list; kept as it is for "one name". A number another
 * book of the series holds under another title is review, never written.
 */
import { afterName, isSideTitle, kanjiNumber, printedNumber } from '../stage4/series-order';
import { seriesKey } from '../stage4/series-spelling';
import { unwrapSeries } from '../stage4/series-wrap';
import { bookKey } from '../shared-ids/rules';

export interface RdbEntry {
  id: string;
  title: string;
  sort: number | null;
}

export interface RdbList {
  sid: string;
  title: string;
  books: RdbEntry[];
  /** RanobeDB relates the series to another (a side story, spin-off, sequel of a work). */
  related?: boolean;
}

/** A book's title as the entries are matched (readings and edition words aside). */
export const entryKey = (title: string): string => bookKey(title || '', true);

/** Series whose titles read the same are one series: the group's key. */
export const groupKey = (title: string): string => seriesKey(title || '');

export interface EntryHit {
  sid: string;
  bid: string;
  group: string;
  /** The edition words of the entry's title (EDITIONS). */
  ed?: string[];
}

/**
 * Words naming an edition of a book or a story apart from it: an edition RanobeDB doesn't list is
 * its own series (decision 3: 本好き's TOジュニア文庫; 「魔王様、リトライ！【完全版】」 is not the
 * original's volume 5), and a bonus story is no volume (「わたし、二番目の彼女でいいから。【バレンタイン
 * 特別賞編掌編2022】」 is not volume 1), so a title printing one its entry lacks matches no entry.
 */
const EDITIONS =
  /新装版|完全版|愛蔵版|決定版|改訂版|改稿版|新訂版|新版|ジュニア文庫|つばさ文庫|青い鳥文庫|みらい文庫|ポプラキミノベル|ノベライズ|コミカライズ|掌編|SS|ショートストーリー|特典|書き下ろし|書下ろし|小冊子|試し読み|立ち読み/gu;

/** The edition words a title prints. */
export function editionWords(title: string): string[] {
  return [...new Set((title || '').normalize('NFKC').match(EDITIONS) ?? [])].sort();
}

/** A subtitle between wave dashes (「〜司書になるためには手段を選んでいられません〜」). */
const WAVE_SUBTITLE = /[〜～~][^〜～~\n]{2,}[〜～~]/gu;

/**
 * The title with its wave-dash subtitles set aside: RanobeDB names 本好き's fanbooks
 * 「本好きの下剋上ふぁんぶっく2」 where Calibre has 「本好きの下剋上 〜司書に…〜 ふぁんぶっく2」. Null when
 * the title has none.
 */
export function shortKey(title: string): string | null {
  const t = title || '';
  const s = t.replace(WAVE_SUBTITLE, ' ');
  return s === t ? null : entryKey(s);
}

/** Short keys live in the same index under this mark (never a title key's first character). */
const SHORT = '\u0001';

/**
 * The title index over every stored list: a title key to its entry, or null when entries of two
 * series (groups) read the same; each entry also under its short key (wave-dash subtitles aside).
 * Keys under two characters are never matched.
 */
export function buildIndex(lists: Iterable<RdbList>): Map<string, EntryHit | null> {
  const out = new Map<string, EntryHit | null>();
  const put = (k: string, hit: EntryHit) => {
    if (!out.has(k)) out.set(k, hit);
    else {
      const was = out.get(k);
      if (was && was.group !== hit.group) out.set(k, null);
    }
  };
  for (const l of lists) {
    const g = groupKey(l.title);
    for (const e of l.books) {
      const ed = editionWords(e.title);
      const hit = { sid: l.sid, bid: e.id, group: g, ...(ed.length ? { ed } : {}) };
      const k = entryKey(e.title);
      if (k.length >= 2) put(k, hit);
      const s = shortKey(e.title) ?? k;
      if (s.length >= 2) put(SHORT + s, hit);
    }
  }
  return out;
}

/**
 * The entry a book's own title is, or null (no entry, or entries of two series): the title as
 * written first; only when no entry reads so, the title and the entries with their wave-dash
 * subtitles aside.
 */
export function matchTitle(index: Map<string, EntryHit | null>, title: string): EntryHit | null {
  const k = entryKey(title);
  if (k.length < 2) return null;
  const ed = editionWords(title);
  // An edition word the entry doesn't print: another edition, no entry of RanobeDB's.
  const same = (hit: EntryHit | null | undefined): EntryHit | null =>
    hit && ed.every((w) => hit.ed?.includes(w)) ? hit : null;
  if (index.has(k)) return same(index.get(k));
  // Only when the book's own title carries the subtitle: a title without one (本好き's junior
  // edition, 「本好きの下剋上 第一部 兵士の娘1」) is never matched to an entry that has one.
  const s = shortKey(title);
  if (!s || s.length < 2) return null;
  return same(index.get(SHORT + s));
}

/**
 * A series name as two spellings of it are compared: bracketed kana readings
 * (「異世界（ゲームガルド）」, 「Myrla〈ミルラ〉」) and dash and wave characters (「86─エイティシックス─」 and
 * 「86―エイティシックス―」) set aside.
 */
export function nameKey(name: string): string {
  const t = (name || '')
    .normalize('NFKC')
    .replace(/[(（〈<＜《]\s*[ぁ-ゖァ-ヺー・\s]+\s*[)）〉>＞》]/gu, '')
    .replace(/[─―—–‐\-~～〜]/gu, '');
  return seriesKey(t);
}

/**
 * Two series names of the same work: they start alike for at least half of the shorter name's
 * key (「本好きの下剋上 ～司書に…～」 and 「本好きの下剋上(ふぁんぶっく)」 share 「本好きの下剋上」; 「君に恋を
 * するなんて…」 and 「君に恋をしただけじゃ…」 only 「君に恋をし」, and 人喰い三部作 and MAMA nothing).
 */
export function shareStart(a: string, b: string): boolean {
  const x = [...nameKey(a)];
  const y = [...nameKey(b)];
  if (!x.length || !y.length) return false;
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i >= 2 && i * 2 >= Math.min(x.length, y.length);
}

/** The entry's place in its list: 1-based by RanobeDB's sort order (ties by list order). */
export function entryPlace(list: RdbList, bid: string): number | null {
  const sorted = list.books
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.sort ?? a.i) - (b.e.sort ?? b.i) || a.i - b.i);
  const at = sorted.findIndex((x) => x.e.id === bid);
  return at < 0 ? null : at + 1;
}

export interface RdbBook {
  uuid: string;
  title: string;
  series: string | null;
  index: number | null;
  hit: EntryHit | null;
  /** The book's own saved RanobeDB id (Calibre's identifier `ranobedb`), if any. */
  rdbId?: string | null;
  /** The book's authors as Calibre holds them. */
  authors?: string[];
  /** The series the book's own Amazon record (by its saved ASIN) lists it in, if any. */
  amazonSeries?: string | null;
  /** Rule A's own series write Calibre still holds, with the value it replaced. */
  wrote?: {
    name: string;
    index: number | null;
    fromName: string | null;
    fromIndex: number | null;
  } | null;
}

/** The words between the series' name and the number a title prints (「改」 of 「…改 06」), or null. */
function countWords(title: string, name: string): string | null {
  const rest = printedNumber(title, name) === null ? null : afterName(title, name);
  const words = rest === null ? null : /^[^\dIVX]*/u.exec(rest.normalize('NFKC'))![0];
  return words === null ? null : words.replace(/[^\p{L}]/gu, '');
}

/**
 * Whether the list counts the entry's volumes anew: under words of their own they print a number
 * an earlier entry prints under other words.
 */
export function countsAnew(list: RdbList, bid: string, title: string, name: string): boolean {
  const own = countWords(title, name);
  if (!own) return false;
  const counted = list.books.flatMap((e) => {
    const words = countWords(e.title, name);
    return words === null
      ? []
      : [{ words, n: printedNumber(e.title, name), place: entryPlace(list, e.id)! }];
  });
  const mine = counted.filter((e) => e.words === own);
  return mine.some((m) => counted.some((e) => e.words !== own && e.n === m.n && e.place < m.place));
}

/** The series name of an Amazon record's series line (「全6冊中4番目の本 左遷先は女性都市!」). */
export function amazonSeriesName(line: string | null | undefined): string | null {
  const m = /全\s*\d+\s*(?:冊|巻)中\s*(?:第\s*)?\d+\s*(?:番目|巻)(?:の本)?\s*(.+)$/u.exec(
    (line ?? '').normalize('NFKC'),
  );
  return m ? m[1].trim() || null : null;
}

/**
 * A book RanobeDB lists as a series of one book while its own Amazon record lists it in the series
 * it is in (2026-12-06, the no-regression check: rule A had taken 左遷先は女性都市！TB, Amazon's 4 of
 * 6, ダイブ！～潜水系～, Amazon's 1 of 2, and クールな公爵様のゆゆしき恋情 外伝 out of their series into
 * one-book series of RanobeDB's). A store's series is the series (the user: numbers follow the stores).
 */
function amazonKeeps(series: string | null, b: RdbBook, list: RdbList | null): boolean {
  return (
    !!series &&
    !!list &&
    list.books.length === 1 &&
    !!b.amazonSeries &&
    nameKey(b.amazonSeries) === nameKey(series)
  );
}

/** An author's name as two spellings of it are compared (spaces, ・, role marks and readings aside). */
export function authorKey(name: string): string {
  return (
    (name || '')
      .normalize('NFKC')
      .replace(/^(?:著|作|文|原作|編|編集|イラスト|絵|訳)\s*[:：]\s*/u, '')
      // A reading in brackets after the name: 「小狐丸(こぎつねまる)」 is 小狐丸.
      .replace(/[(（][^)）]*[)）]/gu, '')
      .replace(/[\s・･.]/gu, '')
      .toLowerCase()
  );
}

export type RdbOutcome =
  | 'join'
  | 'move'
  | 'onename'
  | 'edition'
  | 'same'
  | 'leave'
  | 'review'
  | 'none';

export interface RdbDecision {
  outcome: RdbOutcome;
  name: string | null;
  index: number | null;
  why: string | null;
}

/**
 * The library-wide facts every book's decision reads: each Calibre series' RanobeDB group (by
 * most of its matched books), each group's library name, and the books each series holds now.
 */
export interface RdbLibrary {
  /** Calibre series name -> the group most of its matched books belong to. */
  seriesGroup: Map<string, string>;
  /** Group -> the Calibre name most of its matched books carry, among series of that group. */
  groupName: Map<string, string>;
  /** Calibre series name -> its books (title key, number). */
  holds: Map<string, { key: string; index: number | null; uuid: string }[]>;
  /** Group -> how many of its books carry the library name, and how many come in. */
  groupCounts?: Map<string, { hold: number; incoming: number }>;
  /**
   * Group -> its numbered books in their own series (entry, number and title), to test list places
   * and printed numbers.
   */
  groupNumbers?: Map<string, { bid: string; index: number; title?: string }[]>;
  /** `<group>\n<title key>` -> how many of the library's books of the group read so. */
  keyCount?: Map<string, number>;
  /** Group -> the authors (keys) of its books in the group's own series. */
  groupAuthors?: Map<string, Set<string>>;
}

/** Counts the library's books into the facts `decide` reads (pure; the pass feeds it in slices). */
export class RdbTally {
  private readonly perSeries = new Map<string, Map<string, number>>();
  private readonly perGroup = new Map<string, Map<string, number>>();
  /** Group -> every name its books carry now ('' for none). */
  private readonly everyName = new Map<string, Map<string, number>>();
  private readonly numbered: {
    series: string;
    group: string;
    bid: string;
    index: number;
    title: string;
  }[] = [];
  readonly holds = new Map<string, { key: string; index: number | null; uuid: string }[]>();
  private readonly keyCount = new Map<string, number>();
  private readonly seriesAuthors = new Map<string, Set<string>>();

  add(b: RdbBook): void {
    if (b.series && b.hit) {
      const a = this.seriesAuthors.get(b.series) ?? new Set<string>();
      for (const x of b.authors ?? []) if (authorKey(x)) a.add(authorKey(x));
      this.seriesAuthors.set(b.series, a);
    }
    if (b.series) {
      const l = this.holds.get(b.series) ?? [];
      l.push({ key: entryKey(b.title), index: b.index, uuid: b.uuid });
      this.holds.set(b.series, l);
    }
    if (!b.hit) return;
    const kk = `${b.hit.group}\n${entryKey(b.title)}`;
    this.keyCount.set(kk, (this.keyCount.get(kk) ?? 0) + 1);
    const all = this.everyName.get(b.hit.group) ?? new Map<string, number>();
    all.set(b.series ?? '', (all.get(b.series ?? '') ?? 0) + 1);
    this.everyName.set(b.hit.group, all);
    if (!b.series) return;
    if (b.index !== null)
      this.numbered.push({
        series: b.series,
        group: b.hit.group,
        bid: b.hit.bid,
        index: b.index,
        title: b.title,
      });
    const s = this.perSeries.get(b.series) ?? new Map<string, number>();
    s.set(b.hit.group, (s.get(b.hit.group) ?? 0) + 1);
    this.perSeries.set(b.series, s);
    const g = this.perGroup.get(b.hit.group) ?? new Map<string, number>();
    g.set(b.series, (g.get(b.series) ?? 0) + 1);
    this.perGroup.set(b.hit.group, g);
  }

  library(): RdbLibrary {
    const top = (m: Map<string, number>) =>
      [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0][0];
    const seriesGroup = new Map<string, string>();
    for (const [s, m] of this.perSeries) seriesGroup.set(s, top(m));
    // A group's library name: the name most of its books carry; on a tie, the one that reads as
    // RanobeDB's own title (the group's key), then by name. A name wrapped whole in 「」/『』 never
    // wins over its plain spelling among the group's names (stage 4 rules 23 writes the plain one;
    // the 2026-12-04 Preview had 「あるゾンビ少女」 2 : あるゾンビ少女 2 decided by 「 sorting first).
    const groupName = new Map<string, string>();
    for (const [g, m] of this.perGroup) {
      const own = [...m].filter(([s]) => seriesGroup.get(s) === g);
      if (!own.length) continue;
      const names = new Set(own.map(([s]) => s));
      const wrappedOfPlain = (s: string) =>
        Number(unwrapSeries(s) !== s && names.has(unwrapSeries(s)));
      own.sort(
        (a, b) =>
          wrappedOfPlain(a[0]) - wrappedOfPlain(b[0]) ||
          b[1] - a[1] ||
          Number(seriesKey(b[0]) === g) - Number(seriesKey(a[0]) === g) ||
          (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
      );
      groupName.set(g, own[0][0]);
    }
    const groupCounts = new Map<string, { hold: number; incoming: number }>();
    for (const [g, names] of this.everyName) {
      let incoming = 0;
      for (const [name, k] of names) if (name === '' || seriesGroup.get(name) !== g) incoming += k;
      const n = groupName.get(g);
      groupCounts.set(g, { hold: n ? (names.get(n) ?? 0) : 0, incoming });
    }
    const groupNumbers = new Map<string, { bid: string; index: number; title: string }[]>();
    for (const x of this.numbered)
      if (seriesGroup.get(x.series) === x.group) {
        const l = groupNumbers.get(x.group) ?? [];
        l.push({ bid: x.bid, index: x.index, title: x.title });
        groupNumbers.set(x.group, l);
      }
    const groupAuthors = new Map<string, Set<string>>();
    for (const [series, authors] of this.seriesAuthors) {
      const g = seriesGroup.get(series);
      if (g === undefined) continue;
      const set = groupAuthors.get(g) ?? new Set<string>();
      for (const a of authors) set.add(a);
      groupAuthors.set(g, set);
    }
    return {
      seriesGroup,
      groupName,
      holds: this.holds,
      groupCounts,
      groupNumbers,
      keyCount: this.keyCount,
      groupAuthors,
    };
  }
}

/** The decision for one book (see the file's comment). */
/** An edition or a children's imprint in a series name (rule B's names, 新装版 series). */
const EDITION_NAME =
  /ジュニア文庫|つばさ文庫|みらい文庫|青い鳥文庫|フォア文庫|ポプラキミノベル|KK文庫|新装版|完全版|愛蔵版|決定版|改訂版/u;

const nfkcName = (s: string) => (s || '').normalize('NFKC');

/**
 * A series name with its half-width katakana-range characters (U+FF61-FF9F: ｡｢｣､･ and ｱ-ﾝ) in
 * their full-width form. RanobeDB's titles carry some (「記憶喪失の君と､君だけを忘れてしまった僕。」),
 * and rule A wrote one over the book's 「、」 (2026-12-06, the no-regression check). Only those
 * characters change; a name the library already carries in the half-width form is written again in
 * the full-width one (another spelling of its own series: `onename`, the numbers kept).
 */
export function fullWidthName(name: string): string {
  return name.replace(/[｡-ﾟ]+/gu, (m) => m.normalize('NFKC'));
}

/**
 * RanobeDB's name of a series, without the volume number it carries when RanobeDB names the series
 * after its first volume (「クラスメイトをプロデュースして、世界一かわいい人気VTuberに育て上げるまで 1」, whose
 * entries are 「…まで 1」 and 「…まで 2」: rule A proposed volume 2 into a series named 「…まで 1」,
 * 2026-12-07, run 9). Only when the name is one of its own entries' titles ending in a number and
 * every entry starts with the rest; else the name as RanobeDB writes it.
 */
export function listSeriesName(list: RdbList): string {
  const t = list.title || '';
  if (!list.books.some((e) => entryKey(e.title) === entryKey(t))) return t;
  // \s takes the full-width space too.
  const m = /^(.*[^\d０-９\s])\s*(?:\d+|[０-９]+)$/u.exec(t);
  if (!m) return t;
  const base = nfkcName(m[1]);
  if (entryKey(base).length < 2) return t;
  if (!list.books.every((e) => nfkcName(e.title).startsWith(base))) return t;
  return m[1];
}

const SUBTITLE_OPEN = /^[―─—‐\-~〜～(「『【〈《[]/u;

/**
 * The subtitle every entry of a list carries, to its end (「―魔法適性0だけど極大魔力に覚醒しました―」
 * after 「魔王と聖女が導く冒険者ライフ」 and 「…冒険者ライフ2」): the series' own, as RanobeDB writes
 * it (NFKC, spaces aside), or null. Only one that opens with a dash, a tilde or a bracket and
 * holds a number: a number in it is no volume's (rules 2, 2026-12-21: that 0 was written as the
 * first volume's number).
 */
export function seriesSubtitle(list: RdbList): string | null {
  if (list.books.length < 2) return null;
  const ts = list.books.map((e) => nfkcName(e.title).replace(/\s+/gu, ''));
  let k = 0;
  const first = ts[0];
  while (
    k < first.length &&
    ts.every((t) => k < t.length && t[t.length - 1 - k] === first[first.length - 1 - k])
  )
    k++;
  let tail = first.slice(first.length - k);
  // From its opening mark on (a volume's own number or word before it is not the subtitle's).
  while (tail && !SUBTITLE_OPEN.test(tail)) tail = tail.slice(1);
  return [...tail].length >= 4 && /\d/u.test(tail) ? tail : null;
}

/** A title without the series' subtitle at its end (spaces aside); as it is when it has none. */
export function withoutSeriesSubtitle(title: string, subtitle: string | null): string {
  if (!subtitle) return title;
  const t = nfkcName(title);
  const tail = [...subtitle].map((c) => c.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s*');
  const m = new RegExp(`\\s*${tail}\\s*$`, 'u').exec(t);
  return m && m.index > 0 ? t.slice(0, m.index) : title;
}

/**
 * A book in an edition's own series (rule B's 「最弱テイマー…(TOジュニア文庫)」, a 新装版 series)
 * stays there when the change would take it out (2026-12-02: run 3 would have moved the TOジュニア
 * 2 back into the main series as "one name": its title reads the same as the main entry).
 */
export function decide(
  b: RdbBook,
  lib: RdbLibrary,
  list: RdbList | null,
  pending: Map<string, Map<number, string>> = new Map(),
): RdbDecision {
  // Rule A's own move out of the series Amazon lists the book in goes back, as it was before.
  const w = b.wrote;
  if (
    w &&
    w.fromName &&
    b.series === w.name &&
    b.index === w.index &&
    nameKey(w.fromName) !== nameKey(w.name) &&
    amazonKeeps(w.fromName, b, list)
  )
    return { outcome: 'move', name: w.fromName, index: w.fromIndex, why: null };
  const d = decideBook(b, lib, list, pending);
  if (d.outcome === 'move' && amazonKeeps(b.series, b, list))
    return {
      outcome: 'leave',
      name: null,
      index: null,
      why: 'Amazon lists it in its series; RanobeDB lists it as a series of its own',
    };
  const ed = b.series ? (EDITION_NAME.exec(nfkcName(b.series))?.[0] ?? null) : null;
  if (
    ed &&
    (d.outcome === 'join' || d.outcome === 'move' || d.outcome === 'onename') &&
    !nfkcName(d.name ?? '').includes(ed)
  )
    return {
      outcome: 'leave',
      name: null,
      index: null,
      why: 'Its series is an edition of its own',
    };
  return d;
}

function decideBook(
  b: RdbBook,
  lib: RdbLibrary,
  list: RdbList | null,
  pending: Map<string, Map<number, string>> = new Map(),
): RdbDecision {
  const none = (outcome: RdbOutcome, why: string | null = null): RdbDecision => ({
    outcome,
    name: null,
    index: null,
    why,
  });
  if (!b.hit || !list) return none('none');
  const g = b.hit.group;
  // The series' name: its library name; a series being formed now (more of its books come in,
  // from no series or another work's series, than carry its library name) takes RanobeDB's own
  // title when the library name is a spelling of it (decision 1: 本好き's ふぁんぶっく, ten coming
  // in, one under 「本好きの下剋上 ふぁんぶっく」), never a name apart from it (りすか stays in
  // 「りすかシリーズ」).
  const libName = lib.groupName.get(g) ?? null;
  const counts = lib.groupCounts?.get(g);
  const listName = listSeriesName(list);
  const forming =
    !!libName && !!counts && counts.incoming > counts.hold && shareStart(libName, listName);
  const target = fullWidthName(libName && !forming ? libName : listName);
  // A number from RanobeDB's list place only where the series' numbered books in the library
  // sit at their places (a place is no volume number: ブギーポップ's side books, 美少年's order).
  const placesHold = (() => {
    const own = (lib.groupNumbers?.get(g) ?? []).filter((x) =>
      list.books.some((e) => e.id === x.bid),
    );
    return own.every((x) => entryPlace(list, x.bid) === x.index);
  })();
  // A number in the subtitle every entry of the list carries is the series', no volume's.
  const subtitle = seriesSubtitle(list);
  const printedIn = (title: string, name: string): number | null => {
    const t = withoutSeriesSubtitle(title, subtitle);
    return printedNumber(t, name) ?? printedNumber(t, listName);
  };
  // A number printed in the title only where the series' numbered books in the library up to it
  // sit at the numbers their titles print: 男女の友情は成立する？ counts 「Flag 4.〈上〉」 and 「〈下〉」
  // as two books, so Flag 10 is 11 and Flag 12 is 13, not 12 (2026-12-07, run 9); a split after
  // the book's own number moves nothing before it (最果てのパラディンⅡ with Ⅲ〈上〉〈下〉). A book
  // printing none decides nothing.
  const printedHold = (name: string, n: number): boolean =>
    (lib.groupNumbers?.get(g) ?? []).every((x) => {
      if (x.title === undefined || !list.books.some((e) => e.id === x.bid)) return true;
      const p = printedIn(x.title, name);
      return p === null || p > n || p === x.index;
    });
  // マージナル・オペレーション改 06 is the sixth of 改, a second count RanobeDB lists after 01-05 of
  // the series' own: number 6 is the series' next volume, not this one (2026-12-24).
  const secondCount = (n: number): boolean =>
    entryPlace(list, b.hit!.bid) !== n && countsAnew(list, b.hit!.bid, b.title, listName);
  let fromPlace = false;
  let fromPrinted = false;
  const numberIn = (name: string): number | null => {
    const printed = printedIn(b.title, name);
    if (printed !== null) {
      fromPrinted = true;
      return printed;
    }
    fromPlace = true;
    return entryPlace(list, b.hit!.bid);
  };
  const placeWhy =
    'Its number is only its place in RanobeDB’s list, and the series’ numbers don’t follow the list';
  const printedWhy =
    'Its number is the one its title prints, and the series’ books don’t sit at the numbers their titles print';
  const secondWhy =
    'Its title prints its own count, which the series’ list starts again after earlier volumes';
  /** The review a number from the list place or the title gets where the series' numbers differ. */
  const numberDoubt = (name: string, n: number | null): RdbDecision | null =>
    fromPlace && !placesHold
      ? { outcome: 'review', name, index: n, why: placeWhy }
      : fromPrinted && n !== null && !printedHold(name, n)
        ? { outcome: 'review', name, index: n, why: printedWhy }
        : fromPrinted && n !== null && secondCount(n)
          ? { outcome: 'review', name, index: n, why: secondWhy }
          : null;
  // A title that is only the series' name, printing no number, carried by more than one book of the
  // work: any volume may carry it (five scans 「今日から俺はロリのヒモ!」, one with volume 5's text,
  // beside volume 1 of that title), so the place of the entry that reads so is no number for them
  // unless the book's own RanobeDB id is that entry (2026-12-06, run 7's spot check). A lone book
  // of that title (りすか's first volume) is the entry as before.
  const bareName = (n: number | null): RdbDecision | null =>
    fromPlace &&
    entryKey(b.title) === entryKey(list.title) &&
    (lib.keyCount?.get(`${g}\n${entryKey(b.title)}`) ?? 0) > 1 &&
    b.rdbId !== b.hit!.bid
      ? {
          outcome: 'review',
          name: target,
          index: n,
          why: 'Its title is only the series’ name and prints no number: nothing says which volume it is',
        }
      : null;
  const clash = (name: string, n: number | null): string | null => {
    if (n === null) return null;
    const key = entryKey(b.title);
    const there = (lib.holds.get(name) ?? []).find(
      (h) => h.uuid !== b.uuid && h.index === n && h.key !== key,
    );
    if (there) return `Number ${n} of ${name} is another book's`;
    const other = pending.get(name)?.get(n);
    if (other !== undefined && other !== key)
      return `Number ${n} of ${name} goes to another book too`;
    return null;
  };
  // A book joins or moves into a series only when it shares an author with the series' books in
  // the library: a title alone is no work (2026-12-06 audit: Shakespeare's 「リア王」 in the light
  // novel 「リア王!」, 鈴木涼美's 「ギフテッド」 in 二丸修一's). No author known on either side
  // decides nothing.
  const otherAuthors = (n: number | null): RdbDecision | null => {
    const theirs = lib.groupAuthors?.get(g);
    const mine = (b.authors ?? []).map(authorKey).filter(Boolean);
    if (!theirs?.size || !mine.length || mine.some((a) => theirs.has(a))) return null;
    return {
      outcome: 'review',
      name: target,
      index: n,
      why: 'None of its authors is an author of the series’ books',
    };
  };
  // A book in its own series on a number that only an earlier state of the series gave it
  // (鹿の王 水底の橋 on 5 from when 角川文庫 3, 4 were in the series; rule B moved them to their own
  // edition's series): its RanobeDB list place, where its title prints no number, every other
  // numbered book of the series sits on its own list place (two at least), no book of the series
  // holds a number between the place and its number, and no other book holds the place.
  const renumber = (): RdbDecision | null => {
    // A side book's N.5 is its place by the stores' convention, never a number left over.
    if (
      b.index === null ||
      !Number.isInteger(b.index) ||
      printedIn(b.title, target) !== null ||
      isSideTitle(b.title, target) ||
      SIDE_BOOK.test(b.title.normalize('NFKC'))
    )
      return null;
    const place = entryPlace(list, b.hit!.bid);
    if (place === null || place === b.index || !Number.isInteger(place)) return null;
    const others = (lib.groupNumbers?.get(g) ?? []).filter(
      (x) => x.bid !== b.hit!.bid && list.books.some((e) => e.id === x.bid),
    );
    if (others.length < 2 || !others.every((x) => entryPlace(list, x.bid) === x.index)) return null;
    const lo = Math.min(place, b.index);
    const hi = Math.max(place, b.index);
    const held = (lib.holds.get(target) ?? []).filter((h) => h.uuid !== b.uuid);
    if (held.some((h) => h.index !== null && h.index >= lo && h.index <= hi)) return null;
    if (clash(target, place)) return null;
    return {
      outcome: 'onename',
      name: target,
      index: place,
      why: `Its place in RanobeDB’s list; ${b.index} was left from books no longer in the series`,
    };
  };
  // The card's own write of a number it read in the series' subtitle (魔法適性0 as volume 0, written
  // 2026-12-02): the book's place in RanobeDB's list, where Calibre still holds that write, the
  // title prints no number outside the subtitle, the series' other numbered books sit on their
  // own places (one at least) and no other book holds the place.
  const subtitleNumber = (): RdbDecision | null => {
    const w = b.wrote;
    if (!subtitle || !w || b.index === null || w.name !== b.series || w.index !== b.index)
      return null;
    if ((printedNumber(b.title, target) ?? printedNumber(b.title, listName)) !== b.index)
      return null;
    if (printedIn(b.title, target) !== null) return null;
    const place = entryPlace(list, b.hit!.bid);
    if (place === null || place === b.index) return null;
    const others = (lib.groupNumbers?.get(g) ?? []).filter(
      (x) => x.bid !== b.hit!.bid && list.books.some((e) => e.id === x.bid),
    );
    if (!others.length || !others.every((x) => entryPlace(list, x.bid) === x.index)) return null;
    if (clash(target, place)) return null;
    return {
      outcome: 'onename',
      name: target,
      index: place,
      why: `Its place in RanobeDB’s list; ${b.index} was read from the series’ subtitle`,
    };
  };
  if (!b.series) {
    // A series of one book is a series only as part of a work (本好き's 貴族院外伝 一年生, related
    // to the main series); a standalone novel RanobeDB lists alone gets none.
    if (list.books.length < 2 && !list.related) return none('none');
    const n = numberIn(target);
    const doubt = numberDoubt(target, n);
    if (doubt) return doubt;
    const bare = bareName(n) ?? otherAuthors(n);
    if (bare) return bare;
    const c = clash(target, n);
    if (c) return { outcome: 'review', name: target, index: n, why: c };
    return { outcome: 'join', name: target, index: n, why: null };
  }
  const sg = lib.seriesGroup.get(b.series);
  if (sg === g) {
    if (b.series === target) return renumber() ?? subtitleNumber() ?? none('same');
    if (!shareStart(b.series, target))
      return none('leave', `${b.series} and ${target} are not one name`);
    // Another spelling of its own series: the number stays.
    const c = clash(target, b.index);
    if (c) return { outcome: 'review', name: target, index: b.index, why: c };
    return { outcome: 'onename', name: target, index: b.index, why: null };
  }
  if (!shareStart(b.series, target))
    return none('leave', `${b.series} and ${target} are not one work's names`);
  const n = numberIn(target);
  const doubt = numberDoubt(target, n);
  if (doubt) return doubt;
  const bare = bareName(n) ?? otherAuthors(n);
  if (bare) return bare;
  const c = clash(target, n);
  if (c) return { outcome: 'review', name: target, index: n, why: c };
  return { outcome: 'move', name: target, index: n, why: null };
}

/** A RanobeDB /series answer: its own list and its related series' ids. */
export function parseSeriesAnswer(
  sid: string,
  answer: unknown,
): { list: RdbList; related: string[] } | null {
  const o = (x: unknown): Record<string, unknown> =>
    x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
  const s = o('series' in o(answer) ? o(answer).series : answer);
  if (!Array.isArray(s.books)) return null;
  const books: RdbEntry[] = (s.books as unknown[])
    .map((x) => o(x))
    .filter((x) => x.id !== undefined && x.id !== null)
    .map((x) => ({
      id: String(x.id),
      title: String(x.title_orig ?? x.title ?? ''),
      sort: typeof x.sort_order === 'number' ? x.sort_order : null,
    }));
  const related = (Array.isArray(s.child_series) ? (s.child_series as unknown[]) : [])
    .map((x) => o(x).id)
    .filter((x) => x !== undefined && x !== null)
    .map(String);
  return {
    list: { sid, title: String(s.title_orig ?? s.title ?? ''), books },
    related,
  };
}

// ------------------------------------------------------------ rule B: editions RanobeDB doesn't list

/**
 * A children's imprint by openBD's own label (rule B, measured 2026-12-02: japanese-library's 25
 * series holding such books beside other books, manga-library none).
 */
export const JUNIOR_IMPRINT =
  /ジュニア文庫|つばさ文庫|みらい文庫|青い鳥文庫|フォア文庫|ポプラポケット文庫|ポプラキミノベル|KK文庫|ジュニアノベル|カラフル文庫/u;

/** openBD's label as the imprint's name: the part before a " = " reading or a ": " number. */
export function imprintName(label: string | null | undefined): string | null {
  const l = (label ?? '')
    .normalize('NFKC')
    .split(/\s+=\s+|\s*:\s*/u)[0]
    .trim();
  return l || null;
}

export interface EditionBook {
  uuid: string;
  title: string;
  series: string | null;
  index: number | null;
  /** openBD's label of the book's own ISBN, when it has a record. */
  label: string | null;
  /**
   * The children's edition the book's own Amazon record names (R2, series audit 2026-12-03:
   * 本好き's TOジュニア文庫 volumes have no ISBN record): its imprint, and its place on Amazon's list
   * of that edition (「全24冊中7番目」 of 「【TOジュニア文庫】本好きの下剋上」), when the list is the
   * edition's own.
   */
  own?: OwnEdition | null;
  /** The book's Calibre id (stage 3's text measures are by id). */
  id?: number;
  /** Rule A matched the book to a RanobeDB entry of its own. */
  listed?: boolean;
}

export interface OwnEdition {
  imprint: string;
  place: number | null;
}

/**
 * The children's edition a book's own Amazon record names: the record by the book's saved ASIN only
 * (a search pick may be another edition; the colophon was measured unusable: author notes and ads
 * name つばさ文庫), its title's bracket that ends with the imprint (「【TOジュニア文庫】…」, 「… (角川
 * つばさ文庫)」, never 「（つばさ文庫版）」), and its place on Amazon's list when the list names it.
 */
export function ownEditionOf(
  amazon: { title?: string | null; searched?: boolean; series?: string | null } | null | undefined,
): OwnEdition | null {
  if (!amazon || amazon.searched !== false || !amazon.title) return null;
  const t = amazon.title.normalize('NFKC');
  let imprint: string | null = null;
  for (const m of t.matchAll(/[【([]([^【】()[\]]{1,30})[】)\]]/gu)) {
    const c = m[1].trim();
    if (new RegExp(`(?:${JUNIOR_IMPRINT.source})$`, 'u').test(c)) imprint = c;
  }
  if (!imprint) return null;
  const line = (amazon.series ?? '').normalize('NFKC');
  const at = /全\s*(\d+)\s*(?:冊|巻)中\s*(?:第\s*)?(\d+)\s*(?:番目|巻)/u.exec(line);
  const place = at && line.slice(at.index + at[0].length).includes(imprint) ? Number(at[2]) : null;
  return { imprint, place };
}

export interface EditionDecision {
  outcome: 'edition' | 'review' | 'join';
  name: string;
  index: number | null;
  why: string;
}

const squashed = (s: string) => seriesKey(s || '');

/** The part a title names (「第一部 兵士の娘 短編集」 is 1), or null. */
/** An omnibus of one part: 合本 in the title, its part (第N部) and its count (全M巻). */
export function partOmnibusOf(title: string): { part: number; count: number } | null {
  const t = title.normalize('NFKC');
  if (!/合本|合冊/u.test(t)) return null;
  const part = partNumberOf(t);
  const m = /全\s*(\d+)\s*巻/u.exec(t);
  if (part === null || !m) return null;
  const count = parseInt(m[1], 10);
  return count >= 2 && count < 100 ? { part, count } : null;
}

export function partNumberOf(title: string): number | null {
  const m = /第(\d+|[〇零一二三四五六七八九十百壱弐参]+)部/u.exec(title.normalize('NFKC'));
  if (!m) return null;
  return /^\d/u.test(m[1]) ? parseInt(m[1], 10) : kanjiNumber(m[1]);
}

/** A side book's words anywhere in the title (after a part mark 「第一部 兵士の娘 短編集」 too). */
const SIDE_BOOK = /短編集|外伝|番外編|SS集|アンソロジー|ふぁんぶっく|ファンブック|画集|設定資料/u;

/**
 * Rule B (decision 3, the user 2026-12-01; built 2026-12-02 "Build rule B"): an edition RanobeDB
 * doesn't list is its own series, the main title plus its imprint in RanobeDB's brackets
 * (「本好きの下剋上(TOジュニア文庫)」). A series' books of a children's imprint move there when their
 * own title carries the series' name and the series also holds the same work in another edition:
 * a book of the series' name under another imprint, or one on a number a children's book holds
 * (本好き's TOジュニア文庫 3 and 5 beside main 3 and 5). Series first published by a children's
 * imprint (夜カフェ, 一年間だけ: their other volumes only lack a record) stay as they are, and so
 * does a book of another work in the series (海に願いを… beside 明日の世界が…). Numbered by their own
 * titles; a book printing none, or two on one number of the new series, go to review.
 */
export class EditionTally {
  private readonly bySeries = new Map<string, EditionBook[]>();

  private readonly omnibuses: { uuid: string; title: string }[] = [];

  /** A book with no series whose title is an omnibus of one part (「【合本版 第三部】…（全5巻）」). */
  addOmnibus(b: { uuid: string; title: string }): void {
    if (partOmnibusOf(b.title)) this.omnibuses.push(b);
  }

  add(b: EditionBook): void {
    if (!b.series) return;
    const l = this.bySeries.get(b.series) ?? [];
    l.push(b);
    this.bySeries.set(b.series, l);
  }

  decide(
    holds: (holderId: number, heldId: number) => boolean = () => false,
  ): Map<string, EditionDecision> {
    const out = new Map<string, EditionDecision>();
    for (const [series, books] of this.bySeries) {
      const key = squashed(series);
      if (!key) continue;
      const named = (b: EditionBook) => squashed(b.title).includes(key);
      // The imprint: openBD's label, else the children's imprint the title itself prints
      // (「双葉社ジュニア文庫 復讐教室 ： 2」 has no record).
      // R2: else the imprint the book's own Amazon record or colophon names.
      const imprintOf = (b: EditionBook) =>
        b.label && JUNIOR_IMPRINT.test(b.label)
          ? imprintName(b.label)
          : (/\S*(?:ジュニア文庫|つばさ文庫|みらい文庫|青い鳥文庫|ポプラキミノベル)/u.exec(
              b.title.normalize('NFKC'),
            )?.[0] ??
            b.own?.imprint ??
            null);
      const junior = books.filter((b) => imprintOf(b) !== null);
      if (!junior.length) continue;
      const others = books.filter((b) => !junior.includes(b) && named(b));
      const otherImprint = others.some((b) => !!imprintName(b.label));
      const moving = junior.filter(named);
      const sameNumber = moving.some((j) =>
        others.some((o) => o.index !== null && j.index !== null && o.index === j.index),
      );
      // R2: or the edition's own series is there already (本好きの下剋上(TOジュニア文庫) holds 3 and 5,
      // the main edition lives under 本好きの下剋上 〜…〜: the Calibre series 本好きの下剋上 held only
      // the other junior volumes and the 合本, so nothing showed a second edition).
      const editionThere = moving.some((j) => this.bySeries.has(`${series}(${imprintOf(j)})`));
      if ((!others.length || !(otherImprint || sameNumber)) && !editionThere) continue;
      const placed = new Map<string, EditionBook[]>();
      // A side book (短編集, 外伝…) of the edition has no volume number of its own: the 一 of
      // 「第一部 兵士の娘 短編集」 is the part's. Side books are decided after the volumes, which
      // number them.
      const isSide = (j: EditionBook) =>
        isSideTitle(j.title, series) || SIDE_BOOK.test(j.title.normalize('NFKC'));
      const volumes = new Map<string, { title: string; index: number }[]>();
      const volumeUuids = new Map<string, string[]>();
      const sideAfter: { uuid: string; name: string }[] = [];
      for (const j of [...moving.filter((j) => !isSide(j)), ...moving.filter(isSide)]) {
        const imprint = imprintOf(j)!;
        const name = `${series}(${imprint})`;
        const side = isSide(j);
        // A volume number is whole (王様ゲーム's 「起源8.08」 is a date, not volume 8.08).
        const printed = side ? null : printedNumber(j.title, series);
        // R2: the place on Amazon's list of the edition by the book's own record (a later part's
        // volume prints only the part's count: 「第二部 神殿の巫女見習い1」 is 7 of the list).
        const place = side ? null : (j.own?.place ?? null);
        let index =
          place !== null ? place : printed !== null && Number.isInteger(printed) ? printed : null;
        // A side book naming its part follows that part's last volume of the edition, N.5, when the
        // next part's first volume is the next number (no volume of the part missing) and nothing
        // holds N.5 (series audit row 13: 「【TOジュニア文庫】本好きの下剋上 第一部 兵士の娘 短編集」, 「第一部」と
        // 「第二部」の間の物語, after 兵士の娘6 and before 第二部 1 on 7: 6.5).
        let afterPart: number | null = null;
        const part = side ? partNumberOf(j.title) : null;
        if (part !== null) {
          const vols = [
            ...(this.bySeries.get(name) ?? [])
              .filter((b) => b.index !== null && !isSide(b))
              .map((b) => ({ title: b.title, index: b.index! })),
            ...(volumes.get(name) ?? []),
          ];
          const of = (n: number) =>
            vols.filter((v) => partNumberOf(v.title) === n && Number.isInteger(v.index));
          const last = Math.max(...of(part).map((v) => v.index));
          const next = Math.min(...of(part + 1).map((v) => v.index));
          if (
            Number.isFinite(last) &&
            next === last + 1 &&
            !(this.bySeries.get(name) ?? []).some((b) => b.index === last + 0.5)
          ) {
            index = last + 0.5;
            afterPart = part;
          }
        }
        if (!side && index !== null)
          volumes.set(name, [...(volumes.get(name) ?? []), { title: j.title, index }]);
        if (!side) volumeUuids.set(name, [...(volumeUuids.get(name) ?? []), j.uuid]);
        if (afterPart !== null) sideAfter.push({ uuid: j.uuid, name });
        const d: EditionDecision =
          index === null
            ? {
                outcome: 'review',
                name,
                index: null,
                why: side ? 'A side book of the edition' : 'Its own title prints no number',
              }
            : {
                outcome: 'edition',
                name,
                index,
                why:
                  afterPart !== null
                    ? `Another edition: ${imprint}, a side book after the last volume of 第${afterPart}部`
                    : `Another edition: ${imprint}`,
              };
        out.set(j.uuid, d);
        if (index !== null) {
          const k = `${name}\n${index}`;
          placed.set(k, [...(placed.get(k) ?? []), j]);
        }
      }
      for (const [k, js] of placed)
        if (js.length > 1)
          for (const j of js)
            out.set(j.uuid, {
              ...out.get(j.uuid)!,
              outcome: 'review',
              why: `Another book of ${k.split('\n')[0]} prints the same number`,
            });
      // A side book counted from volumes one of which went to review is not sure either.
      for (const a of sideAfter)
        if ((volumeUuids.get(a.name) ?? []).some((u) => out.get(u)?.outcome === 'review'))
          out.set(a.uuid, {
            outcome: 'review',
            name: a.name,
            index: null,
            why: 'A side book of the edition',
          });
    }
    this.unlistedEditions(out, holds);
    this.partOmnibuses(out);
    return out;
  }

  /**
   * A part's omnibus (2026-12-08, the user's "Yes, build it"; 本好き's 「【合本版 第三部】本好きの下剋上
   * （全5巻）」 had no series): it goes after the part's last volume (+ .9, as 合本 第一部 sits on 3.9)
   * in the one series whose name its title starts with and that holds exactly the part's M volumes
   * (their titles print the part, 第N部), on M consecutive whole numbers, nothing on that place.
   */
  private partOmnibuses(out: Map<string, EditionDecision>): void {
    for (const o of this.omnibuses) {
      if (out.has(o.uuid)) continue;
      const om = partOmnibusOf(o.title)!;
      const title = o.title
        .normalize('NFKC')
        .replace(/【[^】]*】|\[[^\]]*\]/gu, '')
        .trim();
      const hits: { series: string; place: number }[] = [];
      for (const [series, books] of this.bySeries) {
        const base = series.normalize('NFKC').split(/[\s〜～~(（]/u)[0];
        if ([...base].length < 2 || !title.startsWith(base)) continue;
        const vols = books.filter(
          (b) =>
            partNumberOf(b.title) === om.part &&
            b.index !== null &&
            Number.isInteger(b.index) &&
            !isSideTitle(b.title, series) &&
            !SIDE_BOOK.test(b.title.normalize('NFKC')),
        );
        if (vols.length !== om.count) continue;
        const nums = vols.map((v) => v.index!).sort((a, b) => a - b);
        if (nums.some((n, i) => i > 0 && n !== nums[i - 1] + 1)) continue;
        const place = nums[nums.length - 1] + 0.9;
        if (books.some((b) => b.index !== null && Math.abs(b.index - place) < 1e-9)) continue;
        hits.push({ series, place: Math.round(place * 10) / 10 });
      }
      if (hits.length !== 1) continue;
      out.set(o.uuid, {
        outcome: 'join',
        name: hits[0].series,
        index: hits[0].place,
        why: `The omnibus of 第${om.part}部: after its last volume`,
      });
    }
  }

  /**
   * Rule B, the edition RanobeDB doesn't list (2026-12-08, the user: "follow RanobeDB as with
   * 本好き"): RanobeDB lists 鹿の王 as the hardcover 上, 下, 水底の橋; 角川文庫 splits the same text
   * into 1-4. A book of a series that RanobeDB doesn't list (no entry of its own), whose whole text
   * a listed book of the series holds (stage 3: held >= 0.9 one way, <= 0.75 the other: another
   * edition's volume, never a copy, and at least 35 % of the holder: never a short, sample or part), goes to 「<series>(<its imprint>)」 by openBD's label of its own
   * ISBN, on the number its title prints. Every such book of the series must name one imprint and
   * print its own whole number, none two on one number, else review. Series with no RanobeDB entry
   * (鳴門秘帖) and books another rule decided stay as they are.
   */
  private unlistedEditions(
    out: Map<string, EditionDecision>,
    holds: (holderId: number, heldId: number) => boolean,
  ): void {
    for (const [series, books] of this.bySeries) {
      const listed = books.filter((b) => b.listed && b.id !== undefined);
      if (!listed.length) continue;
      const side = (b: EditionBook) =>
        isSideTitle(b.title, series) || SIDE_BOOK.test(b.title.normalize('NFKC'));
      const moving = books.filter(
        (b) =>
          !b.listed &&
          b.id !== undefined &&
          !out.has(b.uuid) &&
          !side(b) &&
          listed.some(
            (l) =>
              // the holder is a volume of its own edition (never an omnibus N.9 of the same
              // imprint: 幼女無双 2.9 holds 1 and 2) under another imprint
              l.index !== null &&
              Number.isInteger(l.index) &&
              imprintName(l.label) !== imprintName(b.label) &&
              holds(l.id!, b.id!),
          ),
      );
      if (!moving.length) continue;
      const imprints = new Set(moving.map((b) => imprintName(b.label)));
      const imprint = imprints.size === 1 ? [...imprints][0] : null;
      const nums = moving.map((b) => printedNumber(b.title, series));
      const whole = nums.every((n) => n !== null && Number.isInteger(n));
      const unique = new Set(nums).size === nums.length;
      moving.forEach((b, i) => {
        const name = imprint ? `${series}(${imprint})` : series;
        out.set(
          b.uuid,
          imprint && whole && unique
            ? {
                outcome: 'edition',
                name,
                index: nums[i],
                why: `Another edition, not on RanobeDB: ${imprint}`,
              }
            : {
                outcome: 'review',
                name,
                index: null,
                why: !imprint
                  ? 'Another edition, not on RanobeDB: its imprint is not known'
                  : 'Another edition, not on RanobeDB: its volumes print no number of their own',
              },
        );
      });
    }
  }
}
