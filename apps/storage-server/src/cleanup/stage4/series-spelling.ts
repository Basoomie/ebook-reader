/**
 * One spelling per series across the library (WP20e, the stage-4 On preparation, decided with
 * the user 2026-11-21: "most books' spelling").
 *
 * Calibre keeps every spelling of a series name as its own series. Measured on the live Preview
 * (2026-11-20): 200 series and 1,510 books would have been split across spellings that differ
 * only in width (Re:ゼロ / Re：ゼロ), wave dashes (〜 / ～ / ~), spaces or other punctuation,
 * because the sources and the models spell the same series differently.
 *
 * Names with the same key (seriesKey) are one series. Each such series takes, in order:
 *   1. a spelling whose wave dashes, dash subtitle and brackets pair up, when one does (a
 *      cut-off 「無職転生 ~異世界行ったら本気だす」 or 「喰 -kuu」 never wins over the whole name);
 *   2. not a spelling that is another one cut before its closing punctuation (「F‐エフ」 of
 *      「F‐エフ‐」, 「ぷりぷり」 of 「ぷりぷり!!」: measured in the spot check, 2026-11-21);
 *   3. the spelling most of its books would have after stage 4 On;
 *   4. on a tie, the spelling most of its books have in Calibre now;
 *   5. then the first in code-point order (the same answer on every run).
 * A spelling wrapped whole in 「」 or 『』 never wins over the same name without them (rules 23).
 * A value the user set is counted and never changed. Short and full names (本好きの下剋上 and
 * the name with its subtitle) are different keys: spin-offs look the same, so they are not
 * merged here.
 */
import { nfkc } from '../title-rules';
import { OPEN_DASH } from './bw-standin';
import { wrappedSeries } from './series-wrap';

export { unwrapSeries, wrappedSeries } from './series-wrap';

/** Spaces, dashes, wave dashes, ・, colons, ! and ?, Japanese punctuation, quotes and brackets. */
const IGNORED =
  /[\s\u3000~～〜\-‐―—–・:：!！?？、。,.'"“”「」『』()（）[\]［］【】<>＜＞〈〉《》]/gu;

/** Closing punctuation a cut-off name lost (not a stray ・ or space: 「シャーロック・ホームズ・」). */
const CLOSING = /^[\s・]*[!?~〜\-‐―)\]」』】〉》>]/u;

/** The key two spellings of one series share. */
export function seriesKey(name: string): string {
  return nfkc(name).replace(IGNORED, '').toLowerCase();
}

const PAIRS: [string, string][] = [
  ['(', ')'],
  ['（', '）'],
  ['[', ']'],
  ['［', '］'],
  ['【', '】'],
  ['「', '」'],
  ['『', '』'],
  ['〈', '〉'],
  ['《', '》'],
  ['<', '>'],
  ['＜', '＞'],
];

/** Whether the name's wave dashes pair up, a dash subtitle is closed and each bracket is closed. */
export function balanced(name: string): boolean {
  if ((name.match(/[~～〜]/gu) ?? []).length % 2 === 1) return false;
  if (OPEN_DASH.test(name)) return false;
  for (const [o, c] of PAIRS) {
    let depth = 0;
    for (const ch of name) {
      if (ch === o) depth++;
      else if (ch === c && --depth < 0) return false;
    }
    if (depth !== 0) return false;
  }
  return true;
}

export interface SpellingBook {
  /** The series name the book would have after stage 4 On, before this choice (null = none). */
  after: string | null;
  /** The series name Calibre has for the book now (null = none). */
  now: string | null;
}

/**
 * The chosen spelling of every series that has more than one, by its key. Series with one
 * spelling are left out.
 */
export function chooseSpellings(books: Iterable<SpellingBook>): Map<string, string> {
  const groups = new Map<string, Map<string, { after: number; now: number }>>();
  const count = (name: string | null, which: 'after' | 'now') => {
    if (!name) return;
    const key = seriesKey(name);
    if (!key) return;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = new Map()));
    const c = g.get(name) ?? { after: 0, now: 0 };
    c[which]++;
    g.set(name, c);
  };
  for (const b of books) {
    count(b.after, 'after');
    count(b.now, 'now');
  }
  const out = new Map<string, string>();
  for (const [key, g] of groups) {
    // Only the spellings books would have after On compete; Calibre's own count breaks ties.
    let names = [...g].filter(([, c]) => c.after > 0);
    if (names.length < 2) continue;
    // A spelling that is another one without its closing punctuation is that name cut off
    // (「F‐エフ」 of 「F‐エフ‐」, 「ぷりぷり」 of 「ぷりぷり!!」): the whole name is kept.
    const whole = names.filter(
      ([n]) =>
        !names.some(([m]) => {
          const a = nfkc(n);
          const b = nfkc(m);
          return (
            b.length > a.length && b.startsWith(a) && CLOSING.test(b.slice(a.length)) && balanced(m)
          );
        }),
    );
    if (whole.length) names = whole;
    // A name wrapped whole in 「」/『』 yields to any spelling without them (rules 23).
    const plain = names.filter(([n]) => !wrappedSeries(n));
    if (plain.length) names = plain;
    if (names.length === 1) {
      out.set(key, names[0][0]);
      continue;
    }
    const anyBalanced = names.some(([n]) => balanced(n));
    names.sort(
      ([a, ca], [b, cb]) =>
        (anyBalanced ? Number(balanced(b)) - Number(balanced(a)) : 0) ||
        cb.after - ca.after ||
        cb.now - ca.now ||
        (a < b ? -1 : a > b ? 1 : 0),
    );
    out.set(key, names[0][0]);
  }
  return out;
}

/** The chosen spelling of a name, or the name itself. */
export function spellingOf(
  map: ReadonlyMap<string, string> | null | undefined,
  name: string,
): string {
  return map?.get(seriesKey(name)) ?? name;
}

/** Spellings of one character the series' key folds together (wave dashes; NFKC does the rest). */
const WAVES = /[~～〜]/u;
const SPACE = /[\s\u3000]/u;

/**
 * `name` starts with `parent` spelled another way (series audit R4, 2026-12-03): the name with that
 * part in the parent's own spelling, or null. Only wave dashes, full/half width, letter case and
 * spaces may differ (「本好きの下剋上~司書…~ 短編集」 under 「本好きの下剋上 〜司書…〜」; 「懲役警察 B Side
 * Diary(合本版)」 under 「懲役警察 B side diary」); a character one has and the other lacks is another
 * series (「ホーンテッド・キャンパス」 is not 「ホーンテッド!」 spelled otherwise).
 */
export function respellPrefix(name: string, parent: string): string | null {
  const a = [...name];
  const p = [...parent];
  let i = 0;
  let j = 0;
  while (j < p.length) {
    if (i < a.length && same(a[i], p[j])) {
      i++;
      j++;
    } else if (i < a.length && SPACE.test(a[i])) i++;
    else if (SPACE.test(p[j])) j++;
    else return null;
  }
  const rest = a.slice(i).join('');
  if (!rest.trim()) return null;
  const out = parent + rest;
  return out === name ? null : out;
}

function same(x: string, y: string): boolean {
  if (x === y) return true;
  if (WAVES.test(x) && WAVES.test(y)) return true;
  if (SPACE.test(x) || SPACE.test(y)) return false;
  return nfkc(x).toLowerCase() === nfkc(y).toLowerCase();
}

/**
 * The one spelling of every series Calibre holds now (chooseSpellings over Calibre's names), with
 * the user's own spelling first and split-off series in their parent's spelling (R4):
 * `user` the series names the user set, `counts` Calibre's names with their books.
 */
export function calibreSpellings(
  counts: ReadonlyMap<string, number>,
  user: Iterable<string>,
): Map<string, string> {
  const books: SpellingBook[] = [];
  for (const [n, c] of counts) for (let i = 0; i < c; i++) books.push({ after: n, now: n });
  const map = chooseSpellings(books);
  const mine = new Set<string>();
  for (const n of user) {
    const k = seriesKey(n);
    if (!k || mine.has(k)) continue;
    mine.add(k);
    // Only a name Calibre holds now: the user's value on a book.
    if (counts.has(n) && [...counts.keys()].some((m) => m !== n && seriesKey(m) === k))
      map.set(k, n);
  }
  // Split-off series: a name whose key starts with another series' key (5 characters or more) and
  // whose shared part is that series spelled otherwise, the parent holding at least as many books.
  const byKey = new Map<string, string[]>();
  for (const n of counts.keys()) {
    const k = seriesKey(n);
    if (k) byKey.set(k, [...(byKey.get(k) ?? []), n]);
  }
  for (const [k, names] of byKey) {
    if (mine.has(k)) continue;
    // The longest other key this one starts with (by its prefixes: every pair would be 81 M checks).
    const cps = [...k];
    let parentKey: string | null = null;
    for (let len = cps.length - 1; len >= 5 && !parentKey; len--) {
      const pk = cps.slice(0, len).join('');
      if (byKey.has(pk)) parentKey = pk;
    }
    if (!parentKey) continue;
    const parentNames = byKey.get(parentKey)!;
    const parent = map.get(parentKey) ?? parentNames[0];
    const parentBooks = parentNames.reduce((s, n) => s + (counts.get(n) ?? 0), 0);
    const childBooks = names.reduce((s, n) => s + (counts.get(n) ?? 0), 0);
    if (parentBooks < childBooks) continue;
    const name = map.get(k) ?? names[0];
    const out = respellPrefix(name, parent);
    if (out && out !== name && seriesKey(out) === k) map.set(k, out);
  }
  return map;
}

/** A book of a series as the series step sees it after its proposals (heldRespellings). */
export interface RespellBook {
  /** Calibre's series name now. */
  now: string | null;
  /** Its open series proposal, if any. */
  proposal: { id: number; auto: boolean; name: string | null } | null;
  title: string;
}

/**
 * R4 (rehearsal of 2026-12-03): the automatic respellings of one series to hold for review, so
 * that its automatic changes never leave it under more spellings than Calibre has now. A series
 * whose other book keeps the old spelling (its change in review: フルメタル・パニック! アナザー 13,
 * its number 12.5 to decide; or not proposed) is respelled together or not at all: its spelling
 * changes wait, with the reason naming the book that keeps the old spelling. Empty when nothing
 * is split by the automatic changes.
 */
export function heldRespellings(books: readonly RespellBook[]): {
  ids: number[];
  reason: string | null;
} {
  const before = new Set<string>();
  const after = new Set<string>();
  for (const b of books) {
    if (b.now) before.add(b.now);
    const name = b.proposal?.auto ? b.proposal.name : b.now;
    if (name) after.add(name);
  }
  if (after.size <= 1 || after.size <= before.size) return { ids: [], reason: null };
  const ids: number[] = [];
  const respelled = new Set<string>();
  for (const b of books) {
    const p = b.proposal;
    if (!p?.auto || !p.name || !b.now || p.name === b.now) continue;
    if (seriesKey(p.name) !== seriesKey(b.now)) continue;
    ids.push(p.id);
    respelled.add(b.now);
  }
  if (!ids.length) return { ids: [], reason: null };
  const keeps = books.find(
    (b) =>
      b.now !== null && respelled.has(b.now) && !(b.proposal?.auto && b.proposal.name !== b.now),
  );
  return {
    ids,
    reason: keeps
      ? `Held so the series keeps one spelling: 「${keeps.title}」 keeps 「${keeps.now}」 for now`
      : 'Held so the series keeps one spelling',
  };
}
