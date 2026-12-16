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

import { seriesKey } from './series-spelling';

export interface CollideBook {
  uuid: string;
  title: string;
  /** The series Calibre holds now. */
  now: { name: string | null; index: number | null };
  /** The book's open series proposal, if any. */
  proposal: { id: number; auto: boolean; name: string | null; index: number | null } | null;
}

const placeKey = (s: { name: string | null; index: number | null }): string | null => {
  if (!s.name || s.index === null || s.index === undefined) return null;
  const k = seriesKey(s.name);
  return k ? `${k}\u0000${s.index}` : null;
};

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
