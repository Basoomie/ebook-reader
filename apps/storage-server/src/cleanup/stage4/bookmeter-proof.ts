/**
 * One pipeline P2: the two-proof rule of More Bookmeter matches' daily pass (the user, 2026-12-14:
 * "Yes, build it", after the measurement below).
 *
 * A near miss (its Bookmeter results failed the card's rules) is a match without the AI check when
 *  1. every candidate listing's own store list was read, and exactly one of them names an id the
 *     book already holds (its BOOK☆WALKER id, its ISBN, or its Amazon id) while none of the ids it
 *     names differs from one the book holds; and
 *  2. that listing passes the Bookmeter links card's own same-book check (bookmeter-same.ts) on
 *     everything but the title's wording: the authors and the volume agree, and it is no set, comic,
 *     adaptation or novel of a comic.
 *
 * Measured on the copy of the 2026-12-14 snapshot (japanese-library, the 13,506 books added since
 * the card's run): 1,114 near misses, 153 matched, every one read, 0 wrong. Proof 1 alone matched
 * 193 with 2 wrong, both books whose own saved BOOK☆WALKER id is another author's book of the same
 * title: proof 2 refuses them. Any change to this file, bookmeter-same.ts, bookmeter-rules.ts or
 * store-links.ts's store-list parser can change what is written: tests/bookmeter-proof.test.ts pins
 * their hash to BM_PROOF_RULES_VERSION, and the daily pass writes only while that version is
 * BM_PROOF_APPROVED_VERSION (measured again, every match read, none wrong, the user's word).
 */
import type { BookmeterFacts } from './analysis';
import { sameBook, type SameBook, type SameFail } from './bookmeter-same';
import {
  isbn13From10,
  parseBookmeterStores,
  type BookmeterHit,
  type StoreIds,
} from './store-links';

// Version 2 (2026-12-20): the same-book check also refuses an audiobook's listing and the まんが
// label. Approved the same day (the user: "Merge, keep it writing"): the pass's own proof step on a
// copy of the live databases proves the same 158 matches with the same listings under versions 1
// and 2.
// Version 3 (2026-12-21): the same-title rule (bookmeter-plain.ts) joins what the daily pass writes
// by itself; the two-proof rule is unchanged. Approved by the user the same day ("Yes, A on all
// three": "Write by itself only matches with the same title, same number and a shared author").
// Measured through the pass's own write step on a copy of the live databases of that day: of the
// 793 listed matches the rule takes 461, each read, none wrong; 217 are written (ids added only)
// and 244 stay listed, two copies of one volume matching the one listing (the batch planner gives
// a store record to one book only).
// Version 4 (2026-12-23): a proven listing that is another release of the work (bookmeter-release.ts:
// a single chapter, a collected, split or colour edition, or a title that goes on in other words)
// is not proven. Holds only: of the 158 matches written under versions 1 to 3 it holds none; the
// whole-library look that found the need for it is in .claude/rules/cleanup-one-pipeline.md.
export const BM_PROOF_RULES_VERSION = 4 as number;
export const BM_PROOF_APPROVED_VERSION = 4 as number;

/** The same-book check's failures the rule allows: only the title's wording. */
const ALLOWED: ReadonlySet<SameFail> = new Set(['title']);

export type ProofKind = 'bookwalker' | 'isbn' | 'amazon';

/** The ids a listing's store list names (the Amazon link's id is read too). */
export interface ListingIds {
  stores: StoreIds;
  isbns: string[];
  amazon: string | null;
}

/** A book's ISBN as 13 digits (null: none, or not an ISBN). */
export function isbn13Of(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(d)) return d;
  return /^\d{9}[\dX]$/.test(d) ? isbn13From10(d) : null;
}

export function listingIds(body: Buffer | string): ListingIds {
  const text = typeof body === 'string' ? body : body.toString('utf8');
  const stores = parseBookmeterStores(text);
  const dp = /amazon\.co\.jp\/dp\/([0-9A-Z]{10})/.exec(text)?.[1] ?? null;
  const isbns = [stores.isbn ?? null, dp ? isbn13Of(dp) : null].filter((x): x is string => !!x);
  return { stores, isbns, amazon: dp };
}

/** Which of the book's ids the listing names, and which it names otherwise. */
export function compareIds(
  held: Record<string, string | undefined>,
  l: ListingIds,
): { agree: ProofKind[]; differ: ProofKind[] } {
  const agree: ProofKind[] = [];
  const differ: ProofKind[] = [];
  const bw = held.bookwalker ?? null;
  if (bw && l.stores.bookwalker) (l.stores.bookwalker === bw ? agree : differ).push('bookwalker');
  const isbn = isbn13Of(held.isbn);
  if (isbn && l.isbns.length) (l.isbns.includes(isbn) ? agree : differ).push('isbn');
  const amazon = [held.amazon_jp, held.asin, held['mobi-asin']].filter((x): x is string => !!x);
  if (l.amazon && amazon.length) {
    if (amazon.includes(l.amazon)) agree.push('amazon');
    // An e-book's ASIN (B0…) and a print book's ISBN-10 are not two answers to one question.
    else if (/^B0/.test(l.amazon) === amazon.some((x) => /^B0/.test(x))) differ.push('amazon');
  }
  return { agree, differ };
}

export interface ProofCandidate<H extends BookmeterHit = BookmeterHit> {
  hit: H;
  /** The listing's store list (null: not read, or the request failed). */
  body: Buffer | string | null;
}

export interface Proof<H extends BookmeterHit = BookmeterHit> {
  hit: H;
  stores: StoreIds;
  agree: ProofKind[];
}

/** The rule (see the top of the file). Null: not proven, the book goes to the AI check. */
export function proveMatch<H extends BookmeterHit>(
  held: Record<string, string | undefined>,
  book: SameBook,
  candidates: ProofCandidate<H>[],
): Proof<H> | null {
  if (!candidates.length || candidates.some((c) => c.body === null)) return null;
  const strict: Proof<H>[] = [];
  for (const c of candidates) {
    const l = listingIds(c.body as Buffer | string);
    const { agree, differ } = compareIds(held, l);
    if (agree.length && !differ.length) strict.push({ hit: c.hit, stores: l.stores, agree });
  }
  if (strict.length !== 1) return null;
  const fails = sameBook(strict[0].hit, book).fails;
  return fails.every((f) => ALLOWED.has(f)) ? strict[0] : null;
}

/** A near miss's candidate listings: all of them (several close results), else its one. */
export function candidatesOf(hit: BookmeterHit & { candidates?: BookmeterHit[] }): BookmeterHit[] {
  const plain = (h: BookmeterHit): BookmeterHit => ({
    id: h.id,
    title: h.title,
    ...(h.listTitle !== undefined ? { listTitle: h.listTitle } : {}),
    authors: h.authors,
    pages: h.pages,
  });
  return hit.candidates?.length ? hit.candidates.map(plain) : [plain(hit)];
}

/** The book holds an id the rule can compare with a store list (else it is never proven). */
export function holdsComparableId(ids: Record<string, string | undefined>): boolean {
  return !!(ids.bookwalker || ids.isbn || ids.amazon_jp || ids.asin || ids['mobi-asin']);
}

/** The same-book check's view of the book, from the pass's facts (as measured). */
export function sameBookInput(f: BookmeterFacts): SameBook {
  return {
    title: f.input.title,
    authors: f.input.authors,
    own: (f.input.own ?? []).filter((t: unknown): t is string => typeof t === 'string'),
    fmt: f.input.chosen?.fmt ?? null,
    series: f.input.chosen?.series ?? null,
  };
}

/** The reason shown with a match the rule made. */
export function proofReason(p: Proof): string {
  const names: Record<ProofKind, string> = {
    bookwalker: 'BOOK☆WALKER id',
    isbn: 'ISBN',
    amazon: 'Amazon id',
  };
  return `its store list names the book's own ${p.agree.map((k) => names[k]).join(' and ')}, no other listing does, and the authors and volume agree`;
}
