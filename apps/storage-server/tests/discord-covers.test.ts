/**
 * The Discord status's cover (docs/design/discord-status.md): which address is found for a book,
 * from the cleanup's saved answers and the book's own ids. No store is really asked.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { gzipSync } from 'zlib';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { StoreCovers } from '../src/cleanup/edits/store-covers';
import { getSettings } from '../src/cleanup/settings';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { DiscordCovers, isbn10 } from '../src/discord-status/covers';
import { makeTempDir } from './helpers/spawn-server';
import { coverImage } from './helpers/stage2-fixture';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const BW = '5b1a695e-9481-4a89-8bc2-c924090c6114';
const AMAZON = 'https://m.media-amazon.com/images/I/81big._SL1500_.jpg';
const BOOKWALKER = 'https://rimg.bookwalker.jp/1/cover__.jpg';
const BY_ISBN = 'https://m.media-amazon.com/images/P/4047287245.09.LZZZZZZZ.jpg';
const IDS = { amazon_jp: 'B00ABCDEFG', bookwalker: BW, isbn: '9784047287242' };
const ANSWERS = {
  amazon: { product: { asin: 'B00ABCDEFG', cover_url: AMAZON } },
  bookwalker: { detail: { url: `https://bookwalker.jp/de${BW}/`, image: BOOKWALKER } },
};

/** One book, its saved answers, its own cover, and the pictures that exist by address. */
function covers(
  ids: Record<string, string>,
  answers: object | null,
  own: Buffer | null,
  pictures: Record<string, Buffer>,
) {
  const dir = makeTempDir('discord-covers-');
  const cleanup = openCleanupDatabase(path.join(dir, 'cleanup.db'));
  const main = new Database(':memory:');
  cleanups.push(() => {
    cleanup.close();
    main.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  main.exec(`CREATE TABLE book_identifiers (book_id TEXT, type TEXT, value TEXT);
    CREATE TABLE book_sources (book_id TEXT, kind TEXT, library_id TEXT, calibre_uuid TEXT, missing_at INTEGER);
    INSERT INTO book_sources VALUES ('b1', 'calibre', 'L', 'U', NULL)`);
  for (const [type, value] of Object.entries(ids))
    main.prepare("INSERT INTO book_identifiers VALUES ('b1', ?, ?)").run(type, value);
  if (answers)
    cleanup
      .prepare(
        `INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at)
         VALUES ('L', 'U', 'online', 1, ?, 0)`,
      )
      .run(gzipSync(JSON.stringify(answers)));
  const queue = new FetchQueue(cleanup, path.join(dir, 'cache'), () => getSettings(cleanup).fetch);
  const stores = new StoreCovers({ cleanup, main, queue, currentCover: () => own });
  const asked: string[] = [];
  const answer = (async (address: string) => {
    asked.push(address);
    const p = pictures[address];
    return p
      ? new Response(new Uint8Array(p), { headers: { 'content-type': 'image/jpeg' } })
      : new Response('gone', { status: 404 });
  }) as typeof fetch;
  return { found: new DiscordCovers(main, stores, answer), asked };
}

describe('a book’s cover for Discord', () => {
  it('takes Amazon’s saved address, then BOOK☆WALKER’s when that one is gone', async () => {
    const own = await coverImage(300, 420);
    const both = covers(IDS, ANSWERS, own, { [AMAZON]: own, [BOOKWALKER]: own });
    expect(await both.found.look('b1')).toBe(AMAZON);
    const gone = covers(IDS, ANSWERS, own, { [BOOKWALKER]: own });
    expect(await gone.found.look('b1')).toBe(BOOKWALKER);
  });

  it('never uses a saved answer about another book’s id', async () => {
    const own = await coverImage(300, 420);
    const other = { amazon_jp: 'B00OTHER00', bookwalker: BW.replace('5b', '6c') };
    const c = covers(other, ANSWERS, own, { [AMAZON]: own, [BOOKWALKER]: own });
    expect(await c.found.look('b1')).toBeNull();
    expect(c.asked).toEqual([]);
  });

  it('takes the ISBN’s picture only when it looks like the book’s own cover', async () => {
    const own = await coverImage(300, 420);
    // The same picture mirrored stands for another volume's.
    const another = await sharp(own).flop().jpeg().toBuffer();
    const isbn = { isbn: IDS.isbn };
    expect(await covers(isbn, null, own, { [BY_ISBN]: own }).found.look('b1')).toBe(BY_ISBN);
    expect(await covers(isbn, null, own, { [BY_ISBN]: another }).found.look('b1')).toBeNull();
    expect(await covers(isbn, null, null, { [BY_ISBN]: own }).found.look('b1')).toBeNull();
    // Amazon's 43-byte blank for an ISBN it doesn't know.
    const blank = covers(isbn, null, own, { [BY_ISBN]: Buffer.alloc(43) });
    expect(await blank.found.look('b1')).toBeNull();
  });

  it('asks only the stores’ picture servers, and each book once', async () => {
    const own = await coverImage(300, 420);
    const away = 'https://example.com/a.jpg';
    const elsewhere = { amazon: { product: { asin: IDS.amazon_jp, cover_url: away } } };
    const c = covers({ amazon_jp: IDS.amazon_jp }, elsewhere, own, { [away]: own });
    expect(await c.found.look('b1')).toBeNull();
    expect(c.asked).toEqual([]);

    const known = covers(IDS, ANSWERS, own, { [AMAZON]: own });
    const first = await new Promise<string | null>((done) => {
      expect(known.found.get('b1', () => done(known.found.get('b1', () => {})))).toBeNull();
    });
    expect(first).toBe(AMAZON);
    expect(known.asked).toEqual([AMAZON]);
  });

  it('makes the ISBN-10 of Amazon’s addresses', () => {
    expect(isbn10('978-4-04-728724-2')).toBe('4047287245');
    expect(isbn10('9784101010137')).toBe('4101010137');
    expect(isbn10('9791234567896')).toBeNull();
    expect(isbn10('')).toBeNull();
  });
});
