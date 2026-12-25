/**
 * The cover the Discord status shows (docs/design/discord-status.md). Discord loads the picture
 * itself, so it must have a public address: this server has none, and the user's own cover files
 * never leave it. Used: the address a store's saved answer names (Amazon, then BOOK☆WALKER),
 * else Amazon's picture for the book's ISBN.
 *
 * - Every address is tried first: about 1 in 25 saved ones no longer works.
 * - The ISBN's picture counts only when it looks like the book's own cover: of the pictures
 *   compared by eye (2026-12-24), only that step gave another book's or volume's.
 * - Kept in memory only. Whatever fails, Discord shows the application's icon.
 */
import type Database from 'better-sqlite3';
import type { StoreCovers } from '../cleanup/edits/store-covers';

export interface CoverSource {
  /** The cover's address if it is known by now; `found` is called when a look finds one. */
  get(bookId: string, found: () => void): string | null;
}

/** The stores' picture servers: nothing else is ever asked, or handed to Discord. */
const PICTURE_HOSTS = new Set([
  'm.media-amazon.com',
  'images-na.ssl-images-amazon.com',
  'rimg.bookwalker.jp',
  'c.bookwalker.jp',
]);
const ANSWER_MS = 15_000;
const MAX_BYTES = 20 * 1024 * 1024;
/** Amazon answers an ISBN it has no picture for with a 43-byte blank. */
const MIN_BYTES = 200;
/** Longer than any store picture address seen; a stray one never reaches Discord. */
const MAX_ADDRESS = 256;
/** A book without a cover, or whose stores didn't answer, is looked at again after this. */
const LOOK_AGAIN_MS = 60 * 60_000;
/** Books kept at once. */
const MAX_BOOKS = 500;

/** The ISBN-10 Amazon's picture addresses use; null for a wrong ISBN or one that has none (979). */
export function isbn10(value: string): string | null {
  const v = value.replace(/[-\s]/g, '').toUpperCase();
  const nine = /^978\d{10}$/.test(v) ? v.slice(3, 12) : /^\d{9}[\dX]$/.test(v) ? v.slice(0, 9) : '';
  if (!nine) return null;
  const sum = [...nine].reduce((s, d, i) => s + Number(d) * (10 - i), 0);
  const check = (11 - (sum % 11)) % 11;
  return nine + (check === 10 ? 'X' : check);
}

function allowed(address: string): boolean {
  if (address.length > MAX_ADDRESS) return false;
  try {
    const u = new URL(address);
    return u.protocol === 'https:' && !u.port && PICTURE_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

export class DiscordCovers implements CoverSource {
  private readonly known = new Map<string, { address: string | null; at: number }>();
  private readonly looking = new Map<string, Promise<string | null>>();

  constructor(
    private readonly db: Database.Database,
    private readonly stores: Pick<StoreCovers, 'savedAddresses' | 'looksLikeOwn'>,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
    private readonly now: () => number = Date.now,
  ) {}

  get(bookId: string, found: () => void): string | null {
    const k = this.known.get(bookId);
    if (k && (k.address || this.now() - k.at < LOOK_AGAIN_MS)) return k.address;
    if (!this.looking.has(bookId)) {
      void this.look(bookId).then((address) => {
        if (address) found();
      });
    }
    return null;
  }

  /** Looks for the book's cover now. Never throws. */
  look(bookId: string): Promise<string | null> {
    const look = this.find(bookId)
      .catch((err) => {
        console.error(`Discord status: no cover: ${(err as Error).message}`);
        return null;
      })
      .then((address) => {
        this.looking.delete(bookId);
        this.known.delete(bookId);
        this.known.set(bookId, { address, at: this.now() });
        if (this.known.size > MAX_BOOKS) this.known.delete([...this.known.keys()][0]);
        return address;
      });
    this.looking.set(bookId, look);
    return look;
  }

  private async find(bookId: string): Promise<string | null> {
    for (const address of this.stores.savedAddresses(bookId))
      if (await this.picture(address)) return address;
    const row = this.db
      .prepare("SELECT value FROM book_identifiers WHERE book_id = ? AND type = 'isbn'")
      .get(bookId) as { value: string } | undefined;
    const isbn = row && isbn10(row.value);
    if (!isbn) return null;
    const address = `https://m.media-amazon.com/images/P/${isbn}.09.LZZZZZZZ.jpg`;
    const picture = await this.picture(address);
    return picture && (await this.stores.looksLikeOwn(bookId, picture)) ? address : null;
  }

  /** The picture at an address, or null when there is none. */
  private async picture(address: string): Promise<Buffer | null> {
    if (!allowed(address)) return null;
    try {
      const res = await this.fetchImpl(address, {
        redirect: 'error',
        signal: AbortSignal.timeout(ANSWER_MS),
      });
      const usable =
        res.ok &&
        (res.headers.get('content-type') ?? '').startsWith('image/') &&
        Number(res.headers.get('content-length') ?? 0) <= MAX_BYTES;
      if (!usable) {
        await res.body?.cancel();
        return null;
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length >= MIN_BYTES ? bytes : null;
    } catch {
      return null;
    }
  }
}
