/**
 * An audiobook's cover for the cleanup pages, from Audiobookshelf (the cleanup pages' redesign,
 * the user, 2026-12-27: "yes fetch covers from ABS"). Reading only: GET requests to Audiobookshelf
 * (its libraries, a library's item list, one item's cover file as it is: `raw=1`, so
 * Audiobookshelf resizes and stores nothing for us), and SELECTs in cleanup.db. Nothing is written
 * anywhere; the API key never leaves the server.
 *
 * Which item is a row's book:
 *   - the row's own Audiobookshelf item id, when it has one;
 *   - else its folder in the library (`japanese/Author/Title`, as the ledger and the run's plan
 *     keep it): the item Audiobookshelf has at that folder;
 *   - else its recording (`unit_key`): the library book built from it (the ledger
 *     `audio_library_books`, else a book a daily run built), then as above.
 * A recording that is no library book has no cover.
 *
 * The folder → item list of a library is asked from Audiobookshelf once and kept for
 * ITEMS_MAX_AGE_MS, and asked again as soon as a daily run starts or ends (a run is what moves or
 * adds the library's books). The ledger's recording → folder list is kept with it (one read of two
 * short columns, never a look through the ledger per picture).
 */
import type Database from 'better-sqlite3';
import { AbsClient, AbsError, type AbsClientOptions } from './abs-client';
import type { AudioLibrary } from './library';

/** How long a library's item list is used before Audiobookshelf is asked again. */
export const ITEMS_MAX_AGE_MS = 10 * 60_000;
/** The pages may keep a cover this long (seconds) before asking again. */
export const COVER_MAX_AGE_SECONDS = 3600;

/** What a list row carries of its book; the first that is there is used. */
export interface AudioCoverRef {
  itemId?: string | null;
  folder?: string | null;
  unitKey?: string | null;
}

export interface AudioCover {
  type: string;
  bytes: Buffer;
}

export interface AbsCoversDeps {
  db: Database.Database;
  lib: AudioLibrary;
  /** Audiobookshelf's address, key and timeout; null while either is not set. */
  abs: () => Omit<AbsClientOptions, 'fetchImpl'> | null;
  /** The folder Audiobookshelf sees the audiobooks under (`audiobooks.absMediaFolder`). */
  mediaFolder: () => string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Audiobookshelf's item ids are UUIDs (its cover route answers 400 to anything else). */
const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One item's cover file from Audiobookshelf, as it is. Its own small request (the JSON client
 * reads no pictures); it can only send GET. Null: the item has no cover (or is gone).
 */
export async function fetchAbsCover(
  opts: AbsClientOptions,
  itemId: string,
): Promise<AudioCover | null> {
  if (!ITEM_ID.test(itemId)) return null;
  const url = `${opts.baseUrl.replace(/\/$/, '')}/api/items/${itemId}/cover?raw=1`;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: 'image/*' },
      signal: AbortSignal.timeout(opts.timeoutMs),
      redirect: 'error',
    });
  } catch (err) {
    const e = err as Error;
    throw new AbsError(
      e.name === 'TimeoutError'
        ? `Audiobookshelf did not answer within ${Math.round(opts.timeoutMs / 1000)} s`
        : `Audiobookshelf can't be reached: ${e.message}`.slice(0, 300),
      null,
    );
  }
  if (res.status === 404 || res.status === 400 || res.status === 204) return null;
  if (res.status === 401) throw new AbsError('Audiobookshelf refused the API key (401)', 401);
  if (!res.ok) throw new AbsError(`Audiobookshelf answered ${res.status}`, res.status);
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  // Only a picture is passed on, whatever Audiobookshelf answers.
  if (!/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(type)) return null;
  return { type, bytes: Buffer.from(await res.arrayBuffer()) };
}

interface Lists {
  at: number;
  runs: string;
  /** Recording → the folder of the library book built from it. */
  unitFolders: Map<string, string>;
  /** Top folder (`japanese`) → the folder inside it → item id; null: no such ABS library. */
  items: Map<string, Promise<Map<string, string> | null>>;
}

export class AbsCovers {
  private lists: Lists | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: AbsCoversDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** The cover of a row's book; null when it has none. Throws AbsError when ABS can't be asked. */
  async cover(ref: AudioCoverRef): Promise<AudioCover | null> {
    const abs = this.deps.abs();
    if (!abs) throw new AbsError('Audiobookshelf’s address and API key are not set', null);
    const opts = { ...abs, fetchImpl: this.deps.fetchImpl };
    const id = await this.itemId(ref, opts);
    return id ? fetchAbsCover(opts, id) : null;
  }

  /** The Audiobookshelf item of a row's book, or null. */
  async itemId(ref: AudioCoverRef, opts: AbsClientOptions): Promise<string | null> {
    if (ref.itemId) return ITEM_ID.test(ref.itemId) ? ref.itemId : null;
    let folder = ref.folder ? norm(ref.folder) : null;
    if (!folder && ref.unitKey) {
      const built = this.builtBook(ref.unitKey);
      if (built?.itemId && ITEM_ID.test(built.itemId)) return built.itemId;
      folder = this.current().unitFolders.get(ref.unitKey) ?? built?.folder ?? null;
    }
    if (!folder) return null;
    const cut = folder.indexOf('/');
    if (cut <= 0) return null;
    const top = folder.slice(0, cut);
    const live = this.deps.lib.liveFolders;
    // Only this library's own folders are ever looked up.
    if (top !== live.main && top !== live.ai) return null;
    const items = await this.itemsOf(top, opts);
    return items?.get(folder.slice(cut + 1)) ?? null;
  }

  /** The newest book a daily run built from this recording (through the unit index). */
  private builtBook(unitKey: string): { itemId: string | null; folder: string } | null {
    const r = this.deps.db
      .prepare(
        `SELECT abs_item_id, folder FROM audio_arrival_books INDEXED BY audio_arrival_books_unit
         WHERE unit_key = ? AND library = ? AND state = 'built' ORDER BY id DESC LIMIT 1`,
      )
      .get(unitKey, this.deps.lib.key) as
      | { abs_item_id: string | null; folder: string }
      | undefined;
    return r ? { itemId: r.abs_item_id, folder: norm(r.folder) } : null;
  }

  /** The kept lists, read again when they are old or a daily run started or ended since. */
  private current(): Lists {
    const db = this.deps.db;
    const r = db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS last,
           COALESCE(SUM(state = 'running'), 0) AS running
         FROM audio_arrival_runs WHERE library = ?`,
      )
      .get(this.deps.lib.key) as { n: number; last: number; running: number };
    const runs = `${r.n}:${r.last}:${r.running}`;
    const now = this.now();
    if (this.lists && this.lists.runs === runs && now - this.lists.at < ITEMS_MAX_AGE_MS)
      return this.lists;
    const unitFolders = new Map<string, string>();
    for (const b of db
      .prepare(
        `SELECT unit_key, folder FROM audio_library_books INDEXED BY audio_library_books_library
         WHERE library = ? AND unit_key IS NOT NULL`,
      )
      .iterate(this.deps.lib.key) as IterableIterator<{ unit_key: string; folder: string }>)
      unitFolders.set(b.unit_key, norm(b.folder));
    this.lists = { at: now, runs, unitFolders, items: new Map() };
    return this.lists;
  }

  /** folder inside `top` → item id, of the ABS library on that folder (asked once, then kept). */
  private itemsOf(top: string, opts: AbsClientOptions): Promise<Map<string, string> | null> {
    const lists = this.current();
    let p = lists.items.get(top);
    if (!p) {
      p = this.readItems(top, new AbsClient(opts));
      lists.items.set(top, p);
      // A failed read is not kept: the next cover asks again.
      p.catch(() => {
        if (lists.items.get(top) === p) lists.items.delete(top);
      });
    }
    return p;
  }

  private async readItems(top: string, client: AbsClient): Promise<Map<string, string> | null> {
    const libs =
      (
        await client.get<{ libraries?: { id: string; folders?: { fullPath?: string }[] }[] }>(
          '/libraries',
        )
      )?.libraries ?? [];
    const root = this.deps.mediaFolder();
    const want = `${root === '/' ? '' : norm(root)}/${top}`;
    const lib = libs.find((x) => (x.folders ?? []).some((f) => norm(f.fullPath ?? '') === want));
    if (!lib) return null;
    const out = new Map<string, string>();
    for (let page = 0; page < 1000; page++) {
      const r = await client.get<{ results?: { id: string; relPath?: string }[] }>(
        `/libraries/${encodeURIComponent(lib.id)}/items?limit=500&page=${page}&minified=1`,
      );
      const rs = r?.results ?? [];
      for (const it of rs) if (it.relPath) out.set(norm(it.relPath), it.id);
      if (rs.length < 500) break;
    }
    return out;
  }
}

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}
