// Rules 34 (2026-12-07, the measurement before its deploy): an automatic series change never puts a
// book on a number another book of the series keeps.
//
// The series step plans a whole series at once, but each book's proposal is then held or not on
// its own. 優等生がアダルトグッズを買いに来た: the step planned 「1 下」 on 1 and 「2」 on 2; 「1 下」's
// change was held for review (it would replace a number the cleanup wrote), so it stays on 2 in
// Calibre, and 「2」 went on 2 automatically beside it. This looks at the series as they will stand
// after On (Calibre's value for every book, an automatic change in its place) and holds every
// automatic change that would leave two books on one number, again until nothing more is held
// (a held change keeps its book on its old number, which can meet another automatic change).

import { nfkc } from '../title-rules';
import { afterName, leadingNumber, partOf } from './series-order';
import { seriesKey } from './series-spelling';

export interface CollideBook {
  uuid: string;
  title: string;
  /** The series Calibre holds now. */
  now: { name: string | null; index: number | null };
  /** The book's open series proposal, if any. */
  proposal: {
    id: number;
    auto: boolean;
    name: string | null;
    index: number | null;
    /** Only the new arrivals' four models give it (ai-decide.ts isStrongFill). */
    strong?: boolean;
  } | null;
}

const placeKey = (s: { name: string | null; index: number | null }): string | null => {
  if (!s.name || s.index === null || s.index === undefined) return null;
  const k = seriesKey(s.name);
  return k ? `${k}\u0000${s.index}` : null;
};

/** A title without its numbers and marks: what the volumes of one series share. */
const stemOf = (title: string): string => seriesKey(title.normalize('NFKC').replace(/\d+/g, ' '));

/** A bonus story on its own (never 「小冊子付き特装版」, 「ショートストーリー特典付き」: the volume). */
const BONUS = /特典|ショートストーリ|書き?下ろし|(?<![A-Za-z])SS(?![A-Za-z])/u;
const BUNDLED = /付|つき/u;
const SAMPLE = /立ち?読み|試し?読み|お試し|試読|無料/u;

/**
 * Rules 41: whether a book's own title prints this series with this number right after the name
 * (「ホタルの嫁入り 1」, 「BRAIN VALLEY（下）」), a bonus story its volume's number + .1. The four
 * models also agreed on names no title or record shows (「PC仕事術」 1 for a shortcut-key guide,
 * 「Sword Art Online」 2 for 「一日目」, 四神青龍記 twice as 1 and 2): agreement alone proves nothing.
 */
export function titlePrints(title: string, name: string, index: number | null): boolean {
  if (index === null || SAMPLE.test(nfkc(title))) return false;
  // The name's own closing mark (「のあ先輩はともだち。 5」, 「神学校-Noli me tangere- 上」).
  const rest = afterName(title.replace(/♯/gu, '#'), name)?.replace(/^[\s。.…\-‐―—–~～〜]+/u, '');
  if (rest === undefined) return false;
  const n = leadingNumber(rest);
  if (n === null) {
    const part = partOf(rest);
    if (part === 'first') return index === 1;
    if (part === 'middle') return index === 2;
    return part === 'last' && (index === 2 || index === 3);
  }
  const t = nfkc(title);
  const bonus = BONUS.test(t) && !BUNDLED.test(t) && Number.isInteger(n);
  return Math.abs(index - (bonus ? n + 0.1 : n)) < 1e-6;
}

/**
 * Rules 41: a series only the new arrivals' four models give (`strong`) joins the series the
 * library has, or starts one of its own, never beside a relative: オナマス【分冊版】(6) was to
 * become the one book of 「オナマス【分冊版】」 while its 14 sister volumes are in 「オナマス」. Held:
 * a name no other book holds, when the library has a series whose name begins this one or is begun
 * by it; and any name, when a book of the same title (numbers aside) is in another series.
 * Held first of all: what the book's own title does not print (titlePrints).
 */
export function heldRelatives(books: readonly CollideBook[]): Map<number, string> {
  const held = new Map<number, string>();
  const strong = books.filter((b) => b.proposal?.auto && b.proposal.strong && b.proposal.name);
  if (!strong.length) return held;
  const have = new Map<string, string>();
  const byStem = new Map<string, Map<string, string>>();
  for (const b of books) {
    if (!b.now.name) continue;
    const k = seriesKey(b.now.name);
    if (!k) continue;
    // A series called only 「シリーズ」 is no relative of 「シリーズ日本近現代史」.
    if (!have.has(k) && k !== 'シリーズ') have.set(k, b.now.name);
    const stem = stemOf(b.title);
    if (stem.length < 2) continue;
    const m = byStem.get(stem) ?? new Map<string, string>();
    m.set(k, b.now.name);
    byStem.set(stem, m);
  }
  for (const b of strong) {
    if (!titlePrints(b.title, b.proposal!.name!, b.proposal!.index)) {
      held.set(b.proposal!.id, 'A best guess: the title does not print this series and number');
      continue;
    }
    const k = seriesKey(b.proposal!.name!);
    const sisters = byStem.get(stemOf(b.title));
    let other = sisters && !sisters.has(k) ? [...sisters.values()][0] : undefined;
    if (!other && !have.has(k))
      for (const [h, name] of have)
        if (Math.min(h.length, k.length) >= 2 && (h.startsWith(k) || k.startsWith(h))) {
          other = name;
          break;
        }
    if (other)
      held.set(
        b.proposal!.id,
        `The library has the series 「${other}」: another series, or this one?`,
      );
  }
  return held;
}

const fmt = (n: number): string => String(n);

/** The automatic series changes to hold, with the reason for each (by proposal id). */
export function heldNumberCollisions(
  books: readonly CollideBook[],
  /**
   * One pipeline P4, for a new-arrivals run: two books the caller calls the same volume may share
   * a number (a second copy of a volume joins its twin's place; 138 of the 154 numbers a run's
   * book shared on 2026-12-16 were that). The library's own step passes nothing: unchanged.
   */
  sameVolume?: (a: CollideBook, b: CollideBook) => boolean,
): Map<number, string> {
  const held = new Map<number, string>();
  const autoOf = (b: CollideBook) =>
    b.proposal && b.proposal.auto && !held.has(b.proposal.id) ? b.proposal : null;
  for (;;) {
    const at = new Map<string, CollideBook[]>();
    for (const b of books) {
      const p = autoOf(b);
      const k = placeKey(p ? { name: p.name, index: p.index } : b.now);
      if (k) at.set(k, [...(at.get(k) ?? []), b]);
    }
    let more = false;
    for (const b of books) {
      const p = autoOf(b);
      if (!p) continue;
      const k = placeKey({ name: p.name, index: p.index });
      // Only a change of place: a book staying where it is (a respelling) moves nothing.
      if (!k || k === placeKey(b.now)) continue;
      const others = (at.get(k) ?? []).filter((o) => o.uuid !== b.uuid && !sameVolume?.(b, o));
      if (!others.length) continue;
      held.set(
        p.id,
        `Another book of the series would be on number ${fmt(p.index!)} too: 「${others[0].title}」`,
      );
      more = true;
    }
    if (!more) return held;
  }
}
