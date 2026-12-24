/**
 * Requests to a public reference site: one at a time with a pause (they refuse faster asking),
 * tried again when refused, each answer kept in a file, so a run started again asks nothing twice
 * and gets the same text. A request that stays refused throws: it is never "nothing found".
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';

export interface KeptFetchOptions {
  pauseMs?: number;
  tries?: number;
  fetchImpl?: typeof fetch;
}

export class KeptFetch<T> {
  private readonly cache: Record<string, T>;
  constructor(
    private readonly file: string,
    private readonly o: KeptFetchOptions = {},
  ) {
    this.cache = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, T>)
      : {};
  }

  /** The kept answer, else `get`'s, kept. */
  async kept<V extends T>(key: string, get: () => Promise<V>): Promise<V> {
    if (!Object.hasOwn(this.cache, key)) {
      this.cache[key] = await get();
      writeFileSync(this.file, JSON.stringify(this.cache));
    }
    return this.cache[key] as V;
  }

  /** The site's answer; with `mayMiss`, null when it says there is no such page. */
  async get(site: string, what: string, url: string): Promise<Response>;
  async get(site: string, what: string, url: string, mayMiss: true): Promise<Response | null>;
  async get(site: string, what: string, url: string, mayMiss = false): Promise<Response | null> {
    const { pauseMs = 1500, tries = 5, fetchImpl = fetch } = this.o;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let why = '';
    for (let n = 1; n <= tries; n++) {
      await wait(pauseMs * n);
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'ebook-reader-cards/1.0' },
        signal: AbortSignal.timeout(30_000),
      }).catch((e: Error) => {
        why = e.message;
        return null;
      });
      if (!res) continue;
      if (res.ok) return res;
      if (mayMiss && res.status === 404) return null;
      why = `status ${res.status}`;
      await wait(Math.min(60, Number(res.headers.get('retry-after')) || 0) * 1000);
    }
    throw new Error(`${site} did not answer for "${what}": ${why}`);
  }
}
