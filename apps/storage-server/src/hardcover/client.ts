/**
 * Hardcover's GraphQL API (2026-12-08, design goodreads-hardcover.md part C): requests with the
 * user's own token, straight to api.hardcover.app (an API for token holders: no VPN, no fetch
 * queue). Paced under the free plan: at least `minGapMs` between requests, and the `RateLimit`
 * header followed (`"Free";r=9;t=0, "daily";r=4976;t=24293`: r what is left, t seconds to its
 * reset): with nothing left in a window, the next request waits for its reset. Read only: every
 * request is a query.
 */

export const HARDCOVER_URL = 'https://api.hardcover.app/v1/graphql';
export const USER_AGENT = 'ttsu-ebook-reader (personal shelf sync, read only)';

/** The token was refused (401/403, or GraphQL's own "invalid token"): a new one is needed. */
export class TokenRefused extends Error {}
/** Any other failure of a request (network, 429, 5xx, a GraphQL error, an answer not JSON). */
export class HardcoverRequestError extends Error {}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface ClientOptions {
  token: () => string | null;
  fetch?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** At least this long between two requests (default 1.5 s: at most 40 a minute). */
  minGapMs?: number;
  timeoutMs?: number;
}

/** The windows of a RateLimit header: what is left and seconds to reset, by name. */
export function parseRateLimit(
  header: string | null,
): { name: string; left: number; reset: number }[] {
  if (!header) return [];
  const out = [];
  for (const part of header.split(',')) {
    const m = /^\s*"?([^";]+)"?\s*;(.*)$/.exec(part);
    if (!m) continue;
    const r = /(?:^|;)\s*r=(\d+)/.exec(m[2]);
    const t = /(?:^|;)\s*t=(\d+)/.exec(m[2]);
    if (!r) continue;
    out.push({ name: m[1], left: Number(r[1]), reset: t ? Number(t[1]) : 60 });
  }
  return out;
}

const REFUSED =
  /invalid[- ]jwt|jwt|unauthori[sz]ed|not authori[sz]ed|invalid token|token .*expired/i;

export class HardcoverClient {
  private readonly opts: ClientOptions;
  private readonly fetch: FetchLike;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private last = 0;
  /** The time before which no request is sent (a spent rate-limit window). */
  private notBefore = 0;
  private chain: Promise<unknown> = Promise.resolve();
  /** Requests sent since the server started (Settings shows them). */
  sent = 0;

  constructor(opts: ClientOptions) {
    this.opts = opts;
    this.fetch = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** One query; requests go one at a time, paced. */
  query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const run = this.chain.then(() => this.send<T>(query, variables));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async send<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = this.opts.token();
    if (!token) throw new TokenRefused('No Hardcover token is set');
    const gap = Math.max(
      this.last + (this.opts.minGapMs ?? 1500) - this.now(),
      this.notBefore - this.now(),
    );
    if (gap > 0) await this.sleep(gap);
    this.last = this.now();
    this.sent += 1;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? 30_000);
    let res;
    try {
      res = await this.fetch(HARDCOVER_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify({ query, variables }),
        signal: ctl.signal,
      });
    } catch (err) {
      throw new HardcoverRequestError(`Hardcover didn't answer (${(err as Error).message})`);
    } finally {
      clearTimeout(timer);
    }
    for (const w of parseRateLimit(res.headers.get('ratelimit'))) {
      if (w.left === 0)
        this.notBefore = Math.max(this.notBefore, this.now() + (w.reset + 1) * 1000);
    }
    const text = await res.text();
    if (res.status === 401 || res.status === 403)
      throw new TokenRefused(`Hardcover refused the token (${res.status})`);
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after'));
      this.notBefore = this.now() + (Number.isFinite(retry) && retry > 0 ? retry : 60) * 1000;
      throw new HardcoverRequestError('Hardcover asked to slow down (429)');
    }
    if (res.status !== 200) throw new HardcoverRequestError(`Hardcover answered ${res.status}`);
    let body: { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] };
    try {
      body = JSON.parse(text);
    } catch {
      throw new HardcoverRequestError("Hardcover's answer wasn't JSON");
    }
    if (body.errors?.length) {
      const msg = body.errors.map((e) => e.message ?? '').join('; ');
      const code = body.errors.map((e) => e.extensions?.code ?? '').join(' ');
      if (REFUSED.test(msg) || /invalid-jwt|access-denied/.test(code))
        throw new TokenRefused(`Hardcover refused the token: ${msg.slice(0, 200)}`);
      throw new HardcoverRequestError(`Hardcover: ${msg.slice(0, 300)}`);
    }
    if (!body.data) throw new HardcoverRequestError('Hardcover answered without data');
    return body.data;
  }
}
