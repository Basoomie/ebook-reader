/**
 * Settings › Setup (2026-12-12): every setting the server stores is listed with how it starts and
 * why, every stored key has a read-only Check, every link goes somewhere that exists, and a fresh
 * install says exactly what each feature still needs.
 *
 * The user's rules this keeps: "A feature that isn't set up must refuse to run and say exactly
 * what's missing, with links to the settings", "Tell me every setting I must set before I need
 * it", "Every stored key gets a read-only Test/Check".
 */
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AI_SECRET_NAMES } from '../src/ai/secrets';
import { digestAnswer, checkCalibreLogin } from '../src/cleanup/calibre-login-check';
import { SECRET_NAMES } from '../src/cleanup/secrets';
import { updateSettings } from '../src/cleanup/settings';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrations';
import { createApp } from '../src/app';
import { HardcoverTokenStore } from '../src/hardcover/secrets';
import { HardcoverSync, TOKEN_CHECK } from '../src/hardcover/service';
import { checkDiscordWebhook, checkGmail } from '../src/notifications/channels';
import { NOTIFICATION_SECRET_NAMES } from '../src/notifications/secrets';
import { KeyChecks } from '../src/readiness/key-checks';
import { FEATURE_IDS } from '../src/readiness/features';
import {
  ALL_SETTINGS,
  CREDENTIALS,
  ISSUED_TOKENS,
  SERVER_SETTINGS,
  STORES,
} from '../src/readiness/registry';
import { defaultAt, storeDefaults } from '../src/readiness/routes';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTestApp } from './helpers/test-app';

const WEB = path.resolve(__dirname, '../../web/src');
const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8');

// ------------------------------------------------------------------------------------ helpers

type Plain = Record<string, unknown>;
const isObject = (v: unknown): v is Plain =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** A value that starts "off or empty": the kind a user may have to set before a feature works. */
function emptyish(v: unknown): boolean {
  if (v === null || v === false || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (isObject(v)) return Object.keys(v).length === 0;
  return false;
}

/** Every path whose default is off or empty (objects walked; arrays are values). */
function emptyishPaths(v: unknown, prefix: string, out: string[] = []): string[] {
  if (isObject(v) && Object.keys(v).length > 0) {
    for (const [k, x] of Object.entries(v)) emptyishPaths(x, `${prefix}.${k}`, out);
  } else if (emptyish(v)) out.push(prefix);
  return out;
}

/** The Settings page's sections (id → tab) and rows (id → section), read from its catalog. */
function catalog(): { sections: Map<string, string>; rows: Map<string, string> } {
  const text = read('lib/settings/settings-catalog.ts');
  const sections = new Map<string, string>();
  const rows = new Map<string, string>();
  for (const m of text.matchAll(/\{\s*id:\s*'([^']+)',\s*(tab|section):\s*'([^']+)'/g)) {
    if (m[2] === 'tab') sections.set(m[1], m[3]);
    else rows.set(m[1], m[3]);
  }
  return { sections, rows };
}

/** Whether a link Setup shows goes to a tab, section, row or control that exists. */
function linkProblem(href: string): string | null {
  const { sections, rows } = catalog();
  const url = new URL(href, 'http://reader.test');
  const hash = url.hash.slice(1);
  if (url.pathname === '/library' && !hash) return null;
  if (url.pathname === '/cleanup') {
    const tab = url.searchParams.get('tab');
    if (tab !== null && !['settings', 'audiobooks'].includes(tab)) return `no cleanup tab ${tab}`;
    if (!hash) return null;
    const page = read('lib/components/cleanup/cleanup-settings.svelte');
    return page.includes(`id="${hash}"`) ? null : `no #${hash} on the cleanup settings`;
  }
  if (url.pathname !== '/settings') return `unknown page ${url.pathname}`;
  const tab = (url.searchParams.get('tab') ?? 'reader').toLowerCase();
  const tabs = read('lib/settings/settings-tab.ts');
  const known = [...tabs.matchAll(/^\s*'([A-Za-z]+)',?$/gm)].map((m) => m[1].toLowerCase());
  if (!known.includes(tab)) return `no Settings tab ${tab}`;
  if (!hash) return null;
  if (tab === 'setup') {
    const panel = read('lib/components/settings/setup-panel.svelte');
    return panel.includes(`id="${hash}"`) ? null : `no #${hash} on Settings › Setup`;
  }
  if (hash.startsWith('s-')) {
    const t = sections.get(hash.slice(2));
    if (!t) return `no section ${hash}`;
    return t.toLowerCase() === tab ? null : `section ${hash} is on ${t}, not ${tab}`;
  }
  if (hash.startsWith('setting-')) {
    const sec = rows.get(hash.slice('setting-'.length));
    if (!sec) return `no row ${hash}`;
    const t = sections.get(sec);
    return t?.toLowerCase() === tab ? null : `row ${hash} is on ${t}, not ${tab}`;
  }
  return `unknown anchor #${hash}`;
}

/** The links features.ts writes, read from its source (constants and helpers expanded). */
function featureLinks(): string[] {
  const text = fs.readFileSync(path.resolve(__dirname, '../src/readiness/features.ts'), 'utf8');
  const out = new Set<string>();
  for (const m of text.matchAll(/'(\/(?:settings|cleanup|library)[^']*)'/g)) out.add(m[1]);
  for (const m of text.matchAll(/CLEANUP_SET\('([^']+)'\)/g))
    out.add(`/cleanup?tab=settings#cleanup-set-${m[1]}`);
  for (const m of text.matchAll(/`(\/settings[^`]*)\$\{p\}`/g))
    for (const p of ['anthropic', 'openai']) out.add(`${m[1]}${p}`);
  return [...out];
}

// ------------------------------------------------------------------------------- the registry

describe('Setup: the list of server settings', () => {
  const defaults = storeDefaults() as Record<string, unknown>;

  it('lists every setting of every store, and every one that starts off or empty by its path', () => {
    const listed = new Set(ALL_SETTINGS.map((e) => e.key));
    const missing: string[] = [];
    for (const store of STORES) {
      const d = defaults[store];
      expect(isObject(d), store).toBe(true);
      for (const top of Object.keys(d as Plain)) {
        const key = `${store}.${top}`;
        if (![...listed].some((k) => k === key || k.startsWith(`${key}.`))) missing.push(key);
      }
      for (const p of emptyishPaths(d, store)) {
        // A whole setting listed as the server's own bookkeeping covers what is inside it.
        const covered = ALL_SETTINGS.some(
          (e) => e.key === p || (e.role === 'internal' && p.startsWith(`${e.key}.`)),
        );
        if (!covered) missing.push(p);
      }
    }
    expect(missing, 'add these to src/readiness/registry.ts').toEqual([]);
  });

  it('names no setting that no longer exists, and none twice', () => {
    const stale = ALL_SETTINGS.filter((e) => defaultAt(defaults, e.key) === undefined).map(
      (e) => e.key,
    );
    expect(stale).toEqual([]);
    const keys = ALL_SETTINGS.map((e) => e.key);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    for (const store of STORES)
      for (const e of SERVER_SETTINGS[store])
        expect(e.key.startsWith(`${store}.`), e.key).toBe(true);
  });

  it('gives every setting words, a reason, and (when it matters) its features and place', () => {
    for (const e of ALL_SETTINGS) {
      expect(e.label.trim(), e.key).not.toBe('');
      expect(e.why.trim(), e.key).not.toBe('');
      if (e.role === 'needed' || e.role === 'optional') {
        expect(e.features?.length ?? 0, `${e.key} names no feature`).toBeGreaterThan(0);
        expect(e.href, `${e.key} has no place to set it`).toBeTruthy();
      }
      for (const f of e.features ?? []) expect(FEATURE_IDS).toContain(f);
      // A setting that starts off or empty says so in words.
      if (e.role !== 'internal' && emptyish(defaultAt(defaults, e.key)))
        expect(e.startsAs, `${e.key} starts off or empty: say how`).toBeTruthy();
    }
  });

  it('links only to tabs, sections, rows and controls that exist', () => {
    const links = new Set<string>([
      ...ALL_SETTINGS.flatMap((e) => (e.href ? [e.href] : [])),
      ...CREDENTIALS.map((c) => c.href),
      ...featureLinks(),
    ]);
    expect(links.size).toBeGreaterThan(20);
    const bad = [...links].map((l) => [l, linkProblem(l)]).filter(([, p]) => p !== null);
    expect(bad).toEqual([]);
  });
});

// ---------------------------------------------------------------------------- the stored keys

describe('Setup: stored keys', () => {
  it('lists every key the server keeps, each with a read-only Check', () => {
    const stored = [...AI_SECRET_NAMES, ...NOTIFICATION_SECRET_NAMES, ...SECRET_NAMES, TOKEN_CHECK];
    expect(CREDENTIALS.map((c) => c.name).sort()).toEqual([...stored].sort());
    for (const c of CREDENTIALS) {
      expect(c.check, c.name).toMatch(/^POST \/\S+check/);
      expect(c.features.length, c.name).toBeGreaterThan(0);
    }
  });

  it('lists every kind of token the server issues to a helper', () => {
    const cli = fs.readFileSync(path.resolve(__dirname, '../src/cli.ts'), 'utf8');
    // pair, create and revoke are a person's own device tokens, made and shown in Settings.
    const own = ['pair', 'create', 'revoke'];
    const kinds = [...cli.matchAll(/cli token (\w+) </g)]
      .map((m) => m[1])
      .filter((k) => !own.includes(k))
      .sort();
    expect(ISSUED_TOKENS.map((t) => t.scope).sort()).toEqual(kinds);
    for (const t of ISSUED_TOKENS) expect(t.command).toContain(`token ${t.scope} `);
  });

  it('forgets a Check when the key is replaced', () => {
    const { database } = makeTestApp();
    if (!database.ok) throw new Error('no database');
    const checks = new KeyChecks(database.db, () => 5);
    checks.record('k', 100, { ok: true, message: 'fine' });
    expect(checks.state('k', 100)).toEqual({ passed: true, message: 'fine', checkedAt: 5 });
    expect(checks.state('k', 200)).toBeNull();
    checks.forget('k');
    expect(checks.state('k', 100)).toBeNull();
    expect(
      (database.db.pragma('user_version', { simple: true }) as number) === LATEST_SCHEMA_VERSION,
    ).toBe(true);
  });
});

// ------------------------------------------------------------------- the Checks are read-only

interface Asked {
  url: string;
  method: string;
  headers: Record<string, string>;
}

function stub(answer: (a: Asked, n: number) => Response): { fetch: typeof fetch; asked: Asked[] } {
  const asked: Asked[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const a: Asked = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...((init?.headers as Record<string, string>) ?? {}) },
    };
    expect(init?.body, 'a Check sends no body').toBeUndefined();
    asked.push(a);
    return answer(a, asked.length);
  }) as typeof fetch;
  return { fetch: f, asked };
}

describe('the Checks send and change nothing', () => {
  it('Discord: one GET of the webhook', async () => {
    const s = stub(() => new Response(JSON.stringify({ name: 'reader' }), { status: 200 }));
    const r = await checkDiscordWebhook('https://discord.com/api/webhooks/1/abc', {
      timeoutMs: 3_600_000,
      fetchImpl: s.fetch,
    });
    expect(r).toEqual({ ok: true, message: 'Discord knows this webhook ("reader").' });
    expect(s.asked.map((a) => a.method)).toEqual(['GET']);
    const gone = stub(() => new Response('{}', { status: 404 }));
    const r2 = await checkDiscordWebhook('https://discord.com/api/webhooks/1/abc', {
      timeoutMs: 3_600_000,
      fetchImpl: gone.fetch,
    });
    expect(r2.ok).toBe(false);
  });

  it('Gmail: signs in, sends no mail, and never shows the password', async () => {
    const seen: string[] = [];
    const ok = await checkGmail(
      {
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        user: 'a@b.c',
        pass: 'abcd efgh ijkl mnop',
        timeoutMs: 3_600_000,
      },
      async (o) => {
        seen.push(o.pass);
      },
    );
    expect(ok.ok).toBe(true);
    expect(seen).toEqual(['abcdefghijklmnop']);
    const refused = await checkGmail(
      {
        host: 'h',
        port: 465,
        secure: true,
        user: 'a@b.c',
        pass: 'secretpass',
        timeoutMs: 3_600_000,
      },
      async () => {
        throw Object.assign(new Error('535 bad secretpass'), { code: 'EAUTH' });
      },
    );
    expect(refused.ok).toBe(false);
    expect(refused.message).not.toContain('secretpass');
    const other = await checkGmail(
      {
        host: 'h',
        port: 465,
        secure: true,
        user: 'a@b.c',
        pass: 'secretpass',
        timeoutMs: 3_600_000,
      },
      async () => {
        throw new Error('odd answer with secretpass inside');
      },
    );
    expect(other.message).not.toContain('secretpass');
  });

  it('Calibre: answers a Digest challenge as RFC 2617’s example does', () => {
    const header =
      'Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"';
    const a = digestAnswer(header, {
      username: 'Mufasa',
      password: 'Circle Of Life',
      method: 'GET',
      uri: '/dir/index.html',
      cnonce: '0a4f113b',
    });
    expect(a).toContain('response="6629fae49393a05397450978507c4ef1"');
    expect(a).toContain('qop=auth');
  });

  it('Calibre: GETs the library list only, signing in with Digest', async () => {
    const s = stub((a) =>
      a.headers.Authorization
        ? new Response(JSON.stringify({ library_map: { a: 'A', b: 'B' } }), { status: 200 })
        : new Response('', {
            status: 401,
            headers: { 'WWW-Authenticate': 'Digest realm="calibre", nonce="n1", qop="auth"' },
          }),
    );
    const r = await checkCalibreLogin({
      url: 'http://calibre.test:8080',
      username: 'u',
      password: 'p',
      timeoutMs: 3_600_000,
      fetchImpl: s.fetch,
    });
    expect(r.ok).toBe(true);
    expect(s.asked.map((a) => `${a.method} ${a.url}`)).toEqual([
      'GET http://calibre.test:8080/ajax/library-info',
      'GET http://calibre.test:8080/ajax/library-info',
    ]);
    expect(s.asked[1].headers.Authorization).toMatch(/^Digest username="u"/);
    const refused = stub(
      () =>
        new Response('', {
          status: 401,
          headers: { 'WWW-Authenticate': 'Basic realm="calibre"' },
        }),
    );
    const r2 = await checkCalibreLogin({
      url: 'https://calibre.test/',
      username: 'u',
      password: 'p',
      timeoutMs: 3_600_000,
      fetchImpl: refused.fetch,
    });
    expect(r2.ok).toBe(false);
    expect(refused.asked[1].headers.Authorization).toBe(`Basic ${btoa('u:p')}`);
  });
});

// --------------------------------------------------------------------------- the whole route

describe('GET /readiness on a fresh install', () => {
  const envs: CleanupEnv[] = [];
  afterEach(async () => {
    while (envs.length) await envs.pop()!.close();
  });

  it('says what each feature needs and lists only settings a person can set', async () => {
    const t = makeTestApp();
    const token = t.newUserToken();
    const res = await request(t.app)
      .get('/api/v1/readiness')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const body = res.body as {
      features: { id: string; ready: boolean; inUse: boolean; needed: { href?: string }[] }[];
      notReady: number;
      settings: { key: string; role: string; startsAs: string }[];
      keys: unknown[];
      keyStatus: { name: string; set: boolean | null; check: unknown }[];
      issued: unknown[];
    };
    expect(body.features.map((f) => f.id)).toEqual([...FEATURE_IDS]);
    const lib = body.features.find((f) => f.id === 'libraries')!;
    // No library switched on yet: the reader has nothing to show.
    expect(lib.ready).toBe(false);
    expect(lib.needed.length).toBeGreaterThan(0);
    expect(body.notReady).toBe(body.features.filter((f) => !f.ready).length);
    // A feature nobody switched on never counts as not ready.
    for (const f of body.features) if (!f.inUse) expect(f.ready, f.id).toBe(true);
    for (const f of body.features)
      for (const m of f.needed) if (m.href) expect(linkProblem(m.href), m.href).toBeNull();
    expect(body.settings.some((s) => s.role === 'internal')).toBe(false);
    for (const s of body.settings) expect(s.startsAs, s.key).not.toBe('');
    expect(body.keys).toHaveLength(CREDENTIALS.length);
    // Every stored key has a state on Setup; on a fresh install none is set or checked.
    expect(body.keyStatus.map((k) => k.name).sort()).toEqual(CREDENTIALS.map((c) => c.name).sort());
    for (const k of body.keyStatus) {
      expect(k.set, k.name).not.toBe(true);
      expect(k.check, k.name).toBeNull();
    }
    expect(body.issued).toHaveLength(ISSUED_TOKENS.length);
  });

  it('needs a sign-in', async () => {
    const t = makeTestApp();
    await request(t.app).get('/api/v1/readiness').expect(401);
  });

  // Given Hardcover sync is on and no library was chosen in its settings (which means every English
  // one), when Setup is read, then a library is asked for only while there is no English library.
  it('Hardcover: no library chosen is not a missing step; no English library is', async () => {
    const t = makeTestApp();
    if (!t.database.ok) throw new Error('no database');
    const { db } = t.database;
    const auth = `Bearer ${t.newUserToken()}`;
    const hardcover = new HardcoverSync({
      db,
      tokens: new HardcoverTokenStore(db, t.config.dbDir),
      fetch: async () => {
        throw new Error('nothing is asked');
      },
    });
    const app = createApp({ config: t.config, database: t.database, version: 'test', hardcover });
    await request(app)
      .put('/api/v1/hardcover/settings')
      .set('Authorization', auth)
      .send({ enabled: true })
      .expect(200);
    const missing = async () => {
      const res = await request(app)
        .get('/api/v1/readiness')
        .set('Authorization', auth)
        .expect(200);
      const f = (
        res.body as { features: { id: string; inUse: boolean; needed: { id: string }[] }[] }
      ).features.find((x) => x.id === 'hardcover')!;
      expect(f.inUse).toBe(true);
      return f.needed.map((m) => m.id);
    };
    expect(await missing()).toContain('hardcover-libraries');
    db.prepare(
      `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at)
         VALUES ('en1', 'english', 'English', 'en', 1, 1, 1)`,
    ).run();
    expect(await missing()).toEqual(['hardcover-token']);
  });

  it('the cleanup: not ready until the content server is filled in; its Check is recorded', async () => {
    const { env, setup } = await makeCleanupEnv();
    envs.push(env);
    await setup();
    const token = env.userToken();
    const cleanupOf = async () =>
      (
        (
          await request(env.app)
            .get('/api/v1/readiness')
            .set('Authorization', `Bearer ${token}`)
            .expect(200)
        ).body as { features: { id: string; ready: boolean; needed: { id: string }[] }[] }
      ).features.find((f) => f.id === 'cleanup')!;
    // Switched off on a fresh install: never counted as not ready.
    expect((await cleanupOf()).ready).toBe(true);

    updateSettings(env.cleanupDb, {
      contentServerUrl: 'http://calibre.test:8080',
      calibreUsername: 'reader',
    });
    env.service.secrets.put('calibrePassword', 'pw');
    const s = stub((a) =>
      a.headers.Authorization
        ? new Response('{"library_map":{"x":"X"}}', { status: 200 })
        : new Response('', {
            status: 401,
            headers: { 'WWW-Authenticate': 'Digest realm="calibre", nonce="n", qop="auth"' },
          }),
    );
    const state = await env.service.checkSecret('calibrePassword', { fetchImpl: s.fetch });
    expect(state.passed).toBe(true);
    expect(env.service.secretChecks().calibrePassword?.passed).toBe(true);
    // Replaced: the old Check no longer counts.
    env.service.secrets.put('calibrePassword', 'pw2');
    expect(env.service.secretChecks().calibrePassword).toBeNull();
    // The Audiobookshelf key is checked by Audiobookshelf's own answer.
    updateSettings(env.cleanupDb, { audiobooks: { absUrl: 'http://abs.test' } } as never);
    env.service.secrets.put('absApiKey', 'k');
    const abs = await env.service.checkSecret('absApiKey', {
      absRefusal: async () => 'Audiobookshelf refused the key (401), so it was not saved',
    });
    expect(abs).toMatchObject({ passed: false, message: 'Audiobookshelf refused the key (401)' });
  });
});
