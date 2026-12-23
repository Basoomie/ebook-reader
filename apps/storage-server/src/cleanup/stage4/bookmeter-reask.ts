/**
 * Bookmeter asked again for books without a link (the user, 2026-12-23: "Re-ask once, then by
 * age"; decisions.md "Bookmeter: asking again for books without a link").
 *
 * Measured first (copy of 2026-12-22): the fetch queue keeps each answer for good, and
 * Bookmeter's search now answers the same address differently: asked again, 36 of 80 sampled
 * japanese-library books whose search had listings but no match found their own listing (16 of
 * 50 in manga-library), every one the right book.
 *
 * - Only a book of the library's analysis with no Bookmeter id in Calibre and no accepted match,
 *   whose title search was answered: a book that has a link is never asked again.
 * - Asked again once its last answer is `fetch.bookmeterReaskDays` old (0: never); the first
 *   look after the deploy takes once every answer stored more than a day before it
 *   (`oneOffBefore`).
 * - The new search is its own request (BOOKMETER_REASK_KEY, dated): the old answer stays for
 *   every other book and card that reads it.
 * - A match takes the same steps as stage 4's own lookups (the first author's listings, then the
 *   listing's store list) and the book is proposed again. The one-time look's matches are held
 *   (`fetch.bookmeterReaskHold`) until switched off: the user's choice, every one checked first.
 */
import type Database from 'better-sqlite3';
import { gunzipSync, gzipSync } from 'node:zlib';
import { getStage } from '../stages';
import { otherSplit } from '../series-links/natively-series';
import { compareIds, isbn13Of, listingIds } from './bookmeter-proof';
import type { BookmeterHit, StoreIds } from './store-links';
import { BOOKMETER_SEARCH_KEY } from './store-links';

export const DAY_MS = 86_400_000;
/** A whole look over the library starts at most this often. */
export const REASK_SCAN_EVERY_MS = DAY_MS;
/** Books looked at per step of a look. */
export const REASK_SCAN_CHUNK = 200;
/** Answers handled per step. */
export const REASK_ANSWER_CHUNK = 100;
/**
 * Below every other lookup on the queue (the lease takes the highest first): the daily passes
 * (-3 to -6: series links, wrong volumes, routine Bookmeter, ratings, reviews, editions) and new
 * books go first. -1 (the first deploy) put 12,000 searches ahead of them for hours.
 */
export const REASK_PRIORITY = -7;
/** The waiters' library key: the analysis's own answer loop never takes them. */
export const reaskWaiterLibrary = (libraryId: string) => `${libraryId}#reask`;

/** The dated queue key of a search asked again (one answer per title and day). */
export function bookmeterReaskKey(title: string, now: number): string {
  return `${BOOKMETER_SEARCH_KEY}${title}\n@${new Date(now).toISOString().slice(0, 10)}`;
}

/** A book's last ask again (stored in its online evidence, `bookmeter.reask`). */
export interface BookmeterReask {
  /** When it was asked. */
  at: number;
  /** Part of the look-again of `oneOffBefore` (the first after the deploy). */
  oneOff: boolean;
  phase: 'search' | 'listing' | 'stores' | 'done';
  /** The new title search (its fetch request). */
  request?: number;
  hits?: BookmeterHit[];
  listing?: { hits: BookmeterHit[]; pages: number };
  /** The match its answers give under the rules (null: none). */
  accepted?: { id: string; reason: string } | null;
  stores?: StoreIds;
  /** Why it ended without a match being used ('no match', 'gave up: …'). */
  ended?: string;
  /**
   * Waiting, unwritten: matched in the one-time look while the hold is on, or a match not proven
   * the book's (`reaskProven`, `unproven`) until a review marks it right.
   */
  held?: boolean;
  /** Held because it is not proven the book's: only a review's "right" writes it. */
  unproven?: boolean;
  /** The ids the listing's store list shares with the book (`compareIds`'s agree). */
  proof?: string[];
  /** A person's (or a reviewing session's) mark: right writes it, wrong ends it. */
  reviewed?: { right: boolean; why: string; at: number };
  /** Its match is the book's (its evidence took the new answers). */
  applied?: boolean;
}

export interface ReaskProgress {
  /**
   * 'scan' while a look goes through the books, 'answers' while books it asked wait for
   * Bookmeter, 'done' until the next look.
   */
  phase: 'scan' | 'answers' | 'done';
  cursor: string;
  /** Answers stored before this are asked again once (a day before the first look). */
  oneOffBefore: number;
  lastScanAt: number | null;
  /** When the answers in were last all taken (`fetch.bookmeterReaskAnswersMinutes`). */
  answersAt?: number;
  /** The hold as the last look saw it (a change starts a look at once). */
  holdSeen: boolean;
  /** Counts since the first look. */
  asked: number;
  answered: number;
  matched: number;
  held: number;
  applied: number;
  /** Books asked and not yet answered (any look). */
  outstanding: number;
  /** The current look's books answered of those asked (the progress bar). */
  done: number;
  total: number;
  /** Requests queued at an earlier REASK_PRIORITY were lowered to the current one. */
  lowered?: number;
  /** Of the held, those not proven the book's (they wait for a review whatever the hold). */
  unproven?: number;
}

export function emptyReask(now: number, hold: boolean): ReaskProgress {
  return {
    phase: 'scan',
    cursor: '',
    // A day back: answers of the last day (a fresh install's first lookups) aren't asked twice.
    oneOffBefore: now - DAY_MS,
    lastScanAt: null,
    holdSeen: hold,
    asked: 0,
    answered: 0,
    matched: 0,
    held: 0,
    applied: 0,
    outstanding: 0,
    done: 0,
    total: 0,
  };
}

/**
 * Why a match found by asking again is not the book's, or null. Holds only, where stage 4's own
 * lookups take the match (the copy check of 2026-12-23: Cat Shit One JP 愛蔵版 matched the plain
 * edition's listing, whose store list names another BOOK☆WALKER id and the plain edition's ISBN):
 * - the listing's store list names a BOOK☆WALKER id, ISBN or Amazon id other than the book's
 *   (the two-proof rule's reading, `compareIds`), as Store links in a series refuses it;
 * - a comic and a listing of which one names an edition cut into other volumes (新装版, 完全版,
 *   愛蔵版…: `otherSplit`), as Bookmeter links rules 6 refuse it.
 */
export function reaskNotTheBook(
  held: Record<string, string | undefined>,
  storeList: Buffer | string,
  comic: boolean,
  bookTitles: string,
  listingTitle: string,
): string | null {
  const differ = compareIds(held, listingIds(storeList)).differ;
  if (differ.length) return `the listing's store list names another ${differ.join(', ')}`;
  if (comic && otherSplit(bookTitles, listingTitle))
    return 'the listing is an edition cut into other volumes';
  return null;
}

/**
 * Whether a book is asked again now. `lastAnswer` is when its title search was answered (stage
 * 4's own); `reask` its last ask again, if any.
 */
export function reaskDue(
  lastAnswer: number,
  reask: BookmeterReask | undefined,
  oneOffBefore: number,
  days: number,
  now: number,
): { due: boolean; oneOff: boolean } {
  if (days <= 0) return { due: false, oneOff: false };
  if (reask && (reask.phase !== 'done' || reask.held)) return { due: false, oneOff: false };
  const last = reask?.at ?? lastAnswer;
  if (!reask && lastAnswer < oneOffBefore) return { due: true, oneOff: true };
  return { due: now - last >= days * DAY_MS, oneOff: false };
}

/**
 * Lowers to `priority` every queued request that only asked-again books wait on (a request
 * another pass also waits on keeps its place). Run once per priority change: one grouped pass
 * over fetch_waiters (168 ms on the live queue of 2026-12-23: 9,079 waiters, 8,717 requests).
 */
export function lowerReaskRequests(db: Database.Database, priority: number): number {
  return db
    .prepare(
      `UPDATE fetch_requests SET priority = ? WHERE state = 'queued' AND priority > ? AND id IN (
         SELECT request_id FROM fetch_waiters GROUP BY request_id
         HAVING SUM(library_id NOT LIKE '%#reask') = 0)`,
    )
    .run(priority, priority).changes;
}

/** A title as the proof compares it: one trailing label in brackets set aside, nothing else. */
export function plainTitle(t: string): string {
  return t
    .normalize('NFKC')
    .replace(/\s*\([^()]*\)\s*$/, '')
    .toLowerCase()
    .replace(/[\s、。・:：/／\-‐―~〜～!?「」『』]/g, '');
}

const plainName = (a: string) => a.normalize('NFKC').replace(/\s/g, '');

/**
 * Whether a match found by asking again is proven the book's, so it may be written without a
 * person looking (the review of the first look, 2026-12-23: 222 matches read, 10 wrong, every one
 * outside these two): the listing's store list names the book's own BOOK☆WALKER id, ISBN or
 * Amazon id; or it adds nothing but the Bookmeter id, and the listing's title (one trailing label
 * in brackets set aside) and an author are the book's. Everything else waits for a review
 * (読む世界遺産【法隆寺・西院】 → 【法隆寺・完全版】, a 合本版 → its first volume's ISBN, a free
 * text of 邪宗門 → a print edition's ISBN, スタア: 今日から… → スタア 性転のへきれき).
 */
export function reaskProven(
  x: BookmeterReask,
  held: Record<string, string | undefined>,
  bookTitle: string,
  bookAuthors: string[],
): boolean {
  const stores = x.stores ?? {};
  const proof =
    x.proof ??
    [
      held.bookwalker && stores.bookwalker === held.bookwalker ? 'bookwalker' : null,
      isbn13Of(held.isbn) && isbn13Of(stores.isbn) === isbn13Of(held.isbn) ? 'isbn' : null,
    ].filter((k): k is string => !!k);
  if (proof.length) return true;
  const adds = Object.entries(stores).some(
    ([k, v]) =>
      v && held[k] !== v && !(k === 'isbn' && !!isbn13Of(v) && isbn13Of(held.isbn) === isbn13Of(v)),
  );
  if (adds) return false;
  const id = x.accepted?.id;
  const hit = [...(x.hits ?? []), ...(x.listing?.hits ?? [])].find((h) => h.id === id);
  if (!hit || plainTitle(hit.title) !== plainTitle(bookTitle)) return false;
  const names = new Set(hit.authors.map(plainName));
  return bookAuthors.some((a) => names.has(plainName(a)));
}

export interface ReaskMark {
  uuid: string;
  right: boolean;
  why: string;
}

/**
 * Review marks for held matches, stored on each book's online evidence (`bookmeter.reask.reviewed`)
 * and acted on at the look's next pass (daily, or at once when the hold changes): right writes the
 * match, wrong ends it. Used by `POST /cleanup/stages/4/bookmeter-reask/review` and `cleanup
 * reask-review <marks.json>`. Refused while a pass goes through the books, so a mark is never
 * written over; a book that is not held is named back, untouched.
 */
export function recordReaskReview(
  db: Database.Database,
  libraryId: string,
  marks: ReaskMark[],
  now = Date.now(),
): { marked: number; notHeld: string[] } {
  const p = getStage(db, libraryId, 4).progress as { bookmeterReask?: ReaskProgress } | null;
  if (p?.bookmeterReask?.phase === 'scan') throw new Error('the look is going through the books');
  const get = db.prepare(
    "SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = 'online'",
  );
  const put = db.prepare(
    "UPDATE evidence_records SET data = ? WHERE library_id = ? AND calibre_uuid = ? AND kind = 'online'",
  );
  const notHeld: string[] = [];
  let marked = 0;
  db.transaction(() => {
    for (const m of marks) {
      const row = get.get(libraryId, m.uuid) as { data: Buffer } | undefined;
      const ev = row
        ? (JSON.parse(gunzipSync(row.data).toString('utf8')) as {
            bookmeter?: { reask?: BookmeterReask };
          })
        : null;
      const x = ev?.bookmeter?.reask;
      if (!ev || !x?.held) {
        notHeld.push(m.uuid);
        continue;
      }
      x.reviewed = { right: m.right, why: m.why.slice(0, 300), at: now };
      put.run(gzipSync(Buffer.from(JSON.stringify(ev), 'utf8')), libraryId, m.uuid);
      marked++;
    }
  })();
  return { marked, notHeld };
}
