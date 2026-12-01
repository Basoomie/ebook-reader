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
import { printedNumber } from '../stage4/series-order';
import { seriesKey } from '../stage4/series-spelling';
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
}

export type RdbOutcome = 'join' | 'move' | 'onename' | 'same' | 'leave' | 'review' | 'none';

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
  /** Group -> its numbered books in their own series (entry and number), to test list places. */
  groupNumbers?: Map<string, { bid: string; index: number }[]>;
}

/** Counts the library's books into the facts `decide` reads (pure; the pass feeds it in slices). */
export class RdbTally {
  private readonly perSeries = new Map<string, Map<string, number>>();
  private readonly perGroup = new Map<string, Map<string, number>>();
  /** Group -> every name its books carry now ('' for none). */
  private readonly everyName = new Map<string, Map<string, number>>();
  private readonly numbered: { series: string; group: string; bid: string; index: number }[] = [];
  readonly holds = new Map<string, { key: string; index: number | null; uuid: string }[]>();

  add(b: RdbBook): void {
    if (b.series) {
      const l = this.holds.get(b.series) ?? [];
      l.push({ key: entryKey(b.title), index: b.index, uuid: b.uuid });
      this.holds.set(b.series, l);
    }
    if (!b.hit) return;
    const all = this.everyName.get(b.hit.group) ?? new Map<string, number>();
    all.set(b.series ?? '', (all.get(b.series ?? '') ?? 0) + 1);
    this.everyName.set(b.hit.group, all);
    if (!b.series) return;
    if (b.index !== null)
      this.numbered.push({ series: b.series, group: b.hit.group, bid: b.hit.bid, index: b.index });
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
    // RanobeDB's own title (the group's key), then by name.
    const groupName = new Map<string, string>();
    for (const [g, m] of this.perGroup) {
      const own = [...m].filter(([s]) => seriesGroup.get(s) === g);
      if (!own.length) continue;
      own.sort(
        (a, b) =>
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
    const groupNumbers = new Map<string, { bid: string; index: number }[]>();
    for (const x of this.numbered)
      if (seriesGroup.get(x.series) === x.group) {
        const l = groupNumbers.get(x.group) ?? [];
        l.push({ bid: x.bid, index: x.index });
        groupNumbers.set(x.group, l);
      }
    return { seriesGroup, groupName, holds: this.holds, groupCounts, groupNumbers };
  }
}

/** The decision for one book (see the file's comment). */
export function decide(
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
  const forming =
    !!libName && !!counts && counts.incoming > counts.hold && shareStart(libName, list.title);
  const target = libName && !forming ? libName : list.title;
  // A number from RanobeDB's list place only where the series' numbered books in the library
  // sit at their places (a place is no volume number: ブギーポップ's side books, 美少年's order).
  const placesHold = (() => {
    const own = (lib.groupNumbers?.get(g) ?? []).filter((x) =>
      list.books.some((e) => e.id === x.bid),
    );
    return own.every((x) => entryPlace(list, x.bid) === x.index);
  })();
  let fromPlace = false;
  const numberIn = (name: string): number | null => {
    const printed = printedNumber(b.title, name) ?? printedNumber(b.title, list.title);
    if (printed !== null) return printed;
    fromPlace = true;
    return entryPlace(list, b.hit!.bid);
  };
  const placeWhy =
    'Its number is only its place in RanobeDB’s list, and the series’ numbers don’t follow the list';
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
  if (!b.series) {
    // A series of one book is a series only as part of a work (本好き's 貴族院外伝 一年生, related
    // to the main series); a standalone novel RanobeDB lists alone gets none.
    if (list.books.length < 2 && !list.related) return none('none');
    const n = numberIn(target);
    if (fromPlace && !placesHold)
      return { outcome: 'review', name: target, index: n, why: placeWhy };
    const c = clash(target, n);
    if (c) return { outcome: 'review', name: target, index: n, why: c };
    return { outcome: 'join', name: target, index: n, why: null };
  }
  const sg = lib.seriesGroup.get(b.series);
  if (sg === g) {
    if (b.series === target) return none('same');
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
  if (fromPlace && !placesHold) return { outcome: 'review', name: target, index: n, why: placeWhy };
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
