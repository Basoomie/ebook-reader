import { createHash, randomBytes } from 'node:crypto';
import { type CheckResult, unreachable } from '../readiness/key-checks';

/*
 * The Calibre password's read-only Check (Settings › Setup, 2026-12-12): one GET of the content
 * server's library list with the saved user name and password, the way calibredb signs in.
 * Calibre's server asks for Digest sign-in over plain http and Basic over https (its auth mode
 * "auto"); both are answered. Nothing is written: /ajax/library-info only lists the libraries.
 */

type FetchLike = typeof fetch;

export interface CalibreLoginOptions {
  url: string;
  username: string;
  password: string;
  timeoutMs: number;
  fetchImpl?: FetchLike;
}

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

/** The parts of a `WWW-Authenticate: Digest …` header. */
export function digestParams(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of header.replace(/^\s*Digest\s+/i, '').matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g))
    out[m[1].toLowerCase()] = m[2] ?? m[3];
  return out;
}

/** The Authorization header answering a Digest challenge (RFC 7616, MD5, qop "auth"). */
export function digestAnswer(
  header: string,
  o: { username: string; password: string; method: string; uri: string; cnonce?: string },
): string {
  const p = digestParams(header);
  const ha1 = md5(`${o.username}:${p.realm ?? ''}:${o.password}`);
  const ha2 = md5(`${o.method}:${o.uri}`);
  const qop = (p.qop ?? '')
    .split(',')
    .map((q) => q.trim())
    .includes('auth')
    ? 'auth'
    : '';
  const nc = '00000001';
  const cnonce = o.cnonce ?? randomBytes(8).toString('hex');
  const response = qop
    ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${p.nonce}:${ha2}`);
  const parts = [
    `username="${o.username}"`,
    `realm="${p.realm ?? ''}"`,
    `nonce="${p.nonce ?? ''}"`,
    `uri="${o.uri}"`,
    `response="${response}"`,
  ];
  if (p.algorithm) parts.push(`algorithm=${p.algorithm}`);
  if (p.opaque !== undefined) parts.push(`opaque="${p.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

export async function checkCalibreLogin(o: CalibreLoginOptions): Promise<CheckResult> {
  const fetchImpl = o.fetchImpl ?? fetch;
  let base: URL;
  try {
    base = new URL(o.url);
  } catch {
    return { ok: false, message: 'The content server address is not a web address.' };
  }
  const target = new URL(
    'ajax/library-info',
    base.href.endsWith('/') ? base.href : `${base.href}/`,
  );
  const uri = `${target.pathname}${target.search}`;
  const get = (authorization?: string) =>
    fetchImpl(target.href, {
      method: 'GET',
      headers: authorization ? { Authorization: authorization } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(o.timeoutMs),
    });
  let res: Response;
  try {
    res = await get();
    if (res.status === 401) {
      const challenge = res.headers.get('www-authenticate') ?? '';
      if (/^\s*Digest/i.test(challenge)) {
        res = await get(
          digestAnswer(challenge, {
            username: o.username,
            password: o.password,
            method: 'GET',
            uri,
          }),
        );
      } else {
        const basic = Buffer.from(`${o.username}:${o.password}`, 'utf8').toString('base64');
        res = await get(`Basic ${basic}`);
      }
    } else if (res.ok) {
      return {
        ok: true,
        message:
          'The content server answered without asking for a password (its user accounts are off), so the password is not used.',
      };
    }
  } catch (err) {
    return unreachable('The Calibre content server', err, o.timeoutMs);
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      message: `The Calibre content server refused the user name and password (${res.status}).`,
    };
  }
  if (!res.ok) return { ok: false, message: `The Calibre content server answered ${res.status}.` };
  let count = 0;
  try {
    const body = (await res.json()) as { library_map?: Record<string, unknown> };
    count = Object.keys(body.library_map ?? {}).length;
  } catch {
    // Signed in is enough.
  }
  return {
    ok: true,
    message: `Signed in to the Calibre content server as ${o.username}${count ? ` (${count} ${count === 1 ? 'library' : 'libraries'})` : ''}.`,
  };
}
