/**
 * The Discord status (docs/design/discord-status.md): what the server shows for what the readers
 * report, the routes, and the PC worker's own code against a stand-in Discord.
 */
import type { AddressInfo } from 'net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerApi } from '../../gpu-worker/src/api';
import { parseSettings } from '../../gpu-worker/src/config';
import { DiscordPresence } from '../../gpu-worker/src/discord';
import { memoryLogger } from '../../gpu-worker/src/log';
import { createToken } from '../src/db/tokens';
import { listUsers } from '../src/db/users';
import { DiscordStatus, type ReadingReport, titleLine } from '../src/discord-status/service';
import {
  DEFAULT_DISCORD_STATUS_SETTINGS,
  writeDiscordStatusSettings,
} from '../src/discord-status/settings';
import { fakeDiscord } from './helpers/fake-discord';
import { makeTestApp } from './helpers/test-app';
import { until } from './helpers/wait';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const ID = '123456789012345678';
const MINUTE = 60_000;

function database() {
  const t = makeTestApp();
  if (!t.database.ok) throw new Error('no database');
  const db = t.database.db;
  cleanups.push(() => db.close());
  const user = listUsers(db)[0].id;
  db.prepare(
    `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at)
     VALUES ('L', 'L', 'L', 'ja', 1, 0, 0)`,
  ).run();
  const add = db.prepare(
    `INSERT INTO books (id, library_id, title, added_at, created_at, updated_at)
     VALUES (?, 'L', ?, 0, 0, 0)`,
  );
  add.run('b1', 'また、同じ夢を見ていた');
  add.run('b2', '雪');
  return { ...t, db, user };
}

const reading = (over: Partial<ReadingReport> = {}): ReadingReport => ({
  bookId: 'b1',
  seconds: 600,
  chars: 2400,
  pages: null,
  wordRatio: null,
  paused: false,
  hidden: false,
  ...over,
});

function service(over = {}) {
  const { db, user } = database();
  const clock = { at: 1_000_000_000_000 };
  writeDiscordStatusSettings(db, {
    ...DEFAULT_DISCORD_STATUS_SETTINGS,
    enabled: true,
    applicationId: ID,
    ownerId: user,
    ...over,
  });
  const status = new DiscordStatus(db, () => clock.at);
  const shown = async () => (await status.next(null, 'idle', 0)).activity;
  return { status, user, clock, shown };
}

describe('what shows', () => {
  it('shows the title, the session speed and a clock that counts active reading', async () => {
    const { status, user, clock, shown } = service();
    status.report('d1', user, reading());
    expect(await shown()).toEqual({
      details: 'また、同じ夢を見ていた',
      state: '14,400 字/時',
      startedAt: clock.at - 600_000,
    });
  });

  it('leaves the speed out at first or when switched off; shows words and pages', async () => {
    const { status, user, shown } = service();
    status.report('d1', user, reading({ seconds: 299 }));
    expect((await shown())?.state).toBeUndefined();
    status.report('d1', user, reading({ wordRatio: 0.2 }));
    expect((await shown())?.state).toBe('48 wpm');
    status.report('d1', user, reading({ pages: 32 }));
    expect((await shown())?.state).toBe('32 pages');
    const off = service({ showSpeed: false });
    off.status.report('d1', off.user, reading());
    expect((await off.shown())?.state).toBeUndefined();
  });

  it('never sends a hidden title', async () => {
    const titles = async (title: string, over: Partial<ReadingReport>) => {
      const s = service({ title });
      s.status.report('d1', s.user, reading(over));
      return JSON.stringify(await s.status.next(null, 'idle', 0));
    };
    expect(await titles('unblurred', { hidden: true })).not.toContain('夢');
    expect(await titles('never', { hidden: false })).not.toContain('夢');
    expect(await titles('unblurred', { bookId: null })).toContain('"Reading"');
    expect(await titles('unblurred', { bookId: 'gone' })).toContain('"Reading"');
    expect(await titles('always', { hidden: true })).toContain('夢');
  });

  it('shows a cover once it is found, and never the cover of a hidden title', async () => {
    const { db, user } = database();
    const set = (over: object) =>
      writeDiscordStatusSettings(db, {
        ...DEFAULT_DISCORD_STATUS_SETTINGS,
        enabled: true,
        applicationId: ID,
        ownerId: user,
        showCover: true,
        ...over,
      });
    set({});
    let found: string | null = null;
    let tell = () => {};
    const covers = {
      get: (_id: string, wake: () => void) => {
        tell = wake;
        return found;
      },
    };
    const status = new DiscordStatus(db, Date.now, () => covers);
    status.report('d1', user, reading());
    const first = await status.next(null, 'idle', 0);
    expect(first.activity).not.toHaveProperty('cover');
    const held = status.next(first.rev, 'shown', 60);
    found = 'https://m.media-amazon.com/images/I/1.jpg';
    tell();
    expect((await held).activity?.cover).toBe(found);

    const cover = async () => (await status.next(null, 'shown', 0)).activity?.cover;
    status.report('d1', user, reading({ hidden: true }));
    expect(await cover()).toBeUndefined();
    status.report('d1', user, reading());
    set({ title: 'never' });
    expect(await cover()).toBeUndefined();
    set({ showCover: false });
    expect(await cover()).toBeUndefined();
  });

  it('gives every title a line Discord takes', () => {
    expect(titleLine('雪')).toBe('「雪」');
    expect(titleLine('  ')).toBe('Reading');
    expect(titleLine('a\n b')).toBe('a b');
    expect(titleLine('あ'.repeat(128))).toBe('あ'.repeat(128));
    // Never half a character (each 𠮷 is two units).
    const cut = titleLine('𠮷'.repeat(100));
    expect(cut).toBe(`${'𠮷'.repeat(63)}…`);
  });

  it('keeps a short pause, and drops a long pause, a silent device and a closed book', async () => {
    const { status, user, clock, shown } = service();
    status.report('d1', user, reading());
    const before = await shown();
    clock.at += 30_000;
    status.report('d1', user, reading({ paused: true }));
    clock.at += 4 * MINUTE;
    // Repeating the pause doesn't start it again, and Discord's own clock is left alone.
    status.report('d1', user, reading({ paused: true }));
    expect(await shown()).toEqual(before);
    clock.at += MINUTE;
    expect(await shown()).toBeNull();

    status.report('d1', user, reading());
    clock.at += 179_000;
    expect(await shown()).not.toBeNull();
    clock.at += 1000;
    expect(await shown()).toBeNull();

    status.report('d1', user, reading());
    status.report('d1', user, null);
    expect(await shown()).toBeNull();
  });

  it('shows the device read on last, and the other once it ends', async () => {
    const { status, user, clock, shown } = service();
    status.report('d1', user, reading());
    clock.at += 1000;
    status.report('d2', user, reading({ bookId: 'b2' }));
    clock.at += 1000;
    status.report('d1', user, reading({ paused: true }));
    expect((await shown())?.details).toBe('「雪」');
    status.report('d2', user, null);
    expect((await shown())?.details).toBe('また、同じ夢を見ていた');
  });

  it('answers a held request when a silent device runs out', async () => {
    const { db, user } = database();
    writeDiscordStatusSettings(db, {
      ...DEFAULT_DISCORD_STATUS_SETTINGS,
      enabled: true,
      applicationId: ID,
      ownerId: user,
      updateSeconds: 15,
      expireSeconds: 30,
    });
    let skipped = 0;
    const status = new DiscordStatus(db, () => Date.now() + skipped);
    status.report('d1', user, reading());
    const first = await status.next(null, 'idle', 0);
    skipped = 29_900;
    const next = await status.next(first.rev, 'shown', 60);
    expect(next.activity).toBeNull();
  });

  it('shows only the reading of the user who switched it on', async () => {
    const { status, shown } = service();
    expect(status.report('d1', 'someone-else', reading())).toBe(false);
    expect(await shown()).toBeNull();
  });
});

/** The app on a real port, its tokens, and the PC worker's loop against the stand-in Discord. */
async function whole() {
  const { app, db, user, newUserToken } = database();
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const device = newUserToken();
  const workerToken = createToken(db, user, 'pc', Date.now(), 'worker').token;
  const as = (method: 'get' | 'put' | 'post', path: string, body?: object, token = device) =>
    request(url)[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body);
  const startWorker = (pipe: string) => {
    const api = new ServerApi(parseSettings({ serverUrl: url, token: workerToken }));
    const log = memoryLogger();
    // eslint-disable-next-line no-restricted-syntax -- how long the server holds a question: meant to pass
    const presence = new DiscordPresence({ api, log, pipe, retryMs: 20, waitSeconds: 1 });
    const done = presence.run();
    const stop = async () => {
      presence.stop();
      await done;
    };
    cleanups.push(stop);
    return { stop, log };
  };
  const on = async () => {
    await until(
      'the PC worker in touch',
      async () => (await as('get', '/discord-status')).body.helper.online,
    );
    return as('put', '/discord-status', { applicationId: ID, enabled: true });
  };
  return { as, startWorker, on, workerToken };
}

const REPORT = { visit: 'v1', ...reading() };

describe('switching it on', () => {
  it('refuses while something is missing and says what; keeps out other tokens', async () => {
    const { as, startWorker, on, workerToken } = await whole();
    const refused = await as('put', '/discord-status', { enabled: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.missing).toEqual([
      'Paste your Discord application ID.',
      expect.stringContaining('PC worker'),
    ]);
    expect((await as('post', '/now-reading', REPORT)).body.on).toBe(false);
    expect((await as('put', '/discord-status', { applicationId: 'abc' })).status).toBe(400);
    expect((await as('put', '/discord-status', { expireSeconds: 60 })).status).toBe(400);
    expect((await as('post', '/worker/discord/next', {})).status).not.toBe(200);
    expect((await as('get', '/discord-status', undefined, workerToken)).status).not.toBe(200);
    const discord = await fakeDiscord();
    cleanups.push(discord.close);
    startWorker(discord.pipe);
    // Covers come from the library cleanup's saved answers; this server has no cleanup.
    await until(
      'the PC worker in touch',
      async () => (await as('get', '/discord-status')).body.helper.covers,
    );
    const noCovers = await as('put', '/discord-status', { showCover: true });
    expect(noCovers.status).toBe(409);
    expect(noCovers.body.error.missing).toEqual([expect.stringContaining('library cleanup')]);
    // Every device hears of the switch with its next sync.
    await as('post', '/devices/register', {});
    expect((await as('get', '/sync')).body.discordStatus).toBe(false);
    expect((await on()).body.settings.enabled).toBe(true);
    expect((await as('get', '/sync')).body.discordStatus).toBe(true);
  });

  it('checks the ID with Discord without showing anything', async () => {
    const { as, startWorker, on } = await whole();
    expect((await as('post', '/discord-status/check')).body.ok).toBe(false);
    const discord = await fakeDiscord();
    startWorker(discord.pipe);
    await on();
    expect((await as('post', '/discord-status/check')).body).toMatchObject({ ok: true });
    await as('put', '/discord-status', { applicationId: '9'.repeat(18) });
    expect((await as('post', '/discord-status/check')).body.message).toContain('doesn’t know');
    expect(discord.statuses).toEqual([]);
    await discord.close();
    expect((await as('post', '/discord-status/check')).body.message).toContain('isn’t open');
  });
});

describe('the PC worker', () => {
  it('shows, updates and clears the status in Discord', async () => {
    const { as, startWorker, on } = await whole();
    const discord = await fakeDiscord();
    cleanups.push(discord.close);
    const worker = startWorker(discord.pipe);
    await on();
    const before = Date.now();
    await as('post', '/now-reading', REPORT);
    await until('the status in Discord', () => discord.now() !== null);
    expect(discord.now()).toMatchObject({
      details: 'また、同じ夢を見ていた',
      state: '14,400 字/時',
      status_display_type: 2,
    });
    // Whole seconds, the unit Discord documents.
    expect(Math.abs(discord.now()!.timestamps.start - (before / 1000 - 600))).toBeLessThan(60);
    await as('post', '/now-reading', { ...REPORT, chars: 3000 });
    await until('the status in Discord', () => discord.now()?.state === '18,000 字/時');
    await until(
      'the helper’s state',
      async () => (await as('get', '/discord-status')).body.helper.state === 'shown',
    );
    await as('post', '/now-reading', { visit: 'v1', ended: true });
    await until('the status in Discord', () => discord.now() === null);
    // Switching off clears it, and so does stopping the worker.
    await as('post', '/now-reading', REPORT);
    await until('the status in Discord', () => discord.now() !== null);
    await as('put', '/discord-status', { enabled: false });
    await until('the status in Discord', () => discord.now() === null);
    await on();
    await as('post', '/now-reading', REPORT);
    await until('the status in Discord', () => discord.now() !== null);
    await worker.stop();
    await until('the status in Discord', () => discord.now() === null);
  });

  it('shows the status once Discord opens, and again after it restarts', async () => {
    const { as, startWorker, on } = await whole();
    const gone = await fakeDiscord();
    await gone.close();
    startWorker(gone.pipe);
    await on();
    await as('post', '/now-reading', REPORT);
    await until(
      'the helper’s state',
      async () => (await as('get', '/discord-status')).body.helper.state === 'discord_closed',
    );
    const opened = await fakeDiscord('normal', gone.pipe);
    await until('the status in Discord', () => opened.now() !== null);
    await opened.close();
    const restarted = await fakeDiscord('normal', gone.pipe);
    cleanups.push(restarted.close);
    await until('the status in Discord', () => restarted.now() !== null);
  });

  it('shows the cover, and keeps the status when Discord refuses the picture', async () => {
    const cover = 'https://m.media-amazon.com/images/I/1.jpg';
    for (const mode of ['normal', 'no pictures'] as const) {
      const discord = await fakeDiscord(mode);
      cleanups.push(discord.close);
      const api = {
        discordNext: async ({ known }: { known: string | null }) => {
          // The server holds the question while nothing changes.
          if (known) await new Promise((r) => setTimeout(r, 20));
          return {
            rev: 'r1',
            applicationId: ID,
            activity: { details: 'また、同じ夢を見ていた', cover, startedAt: 0 },
            serverNow: Date.now(),
            expireSeconds: 180,
            check: null,
          };
        },
        discordChecked: async () => {},
      };
      const presence = new DiscordPresence({ api, log: memoryLogger(), pipe: discord.pipe });
      const done = presence.run();
      await until('the status in Discord', () => discord.now() !== null);
      expect(discord.now()?.assets).toEqual(mode === 'normal' ? { large_image: cover } : undefined);
      presence.stop();
      await done;
    }
  });

  it('outlives a Discord that answers garbage', async () => {
    const { as, startWorker, on } = await whole();
    const discord = await fakeDiscord('garbage');
    cleanups.push(discord.close);
    startWorker(discord.pipe);
    await on();
    await as('post', '/now-reading', REPORT);
    await until('another try at Discord', () => discord.connections >= 2);
    expect((await as('get', '/discord-status')).body.helper.online).toBe(true);
  });
});

it('keeps the clock still while only the speed changes, and corrects it when it is off', async () => {
  const discord = await fakeDiscord();
  cleanups.push(discord.close);
  // By the reports: a few ms around a whole second, then a pause of 40 s taken off, then a new book.
  const base = 1_700_000_000_000;
  const starts: [string, number][] = [
    ['本を読む', base],
    ['本を読む', base - 8],
    ['本を読む', base + 9],
    ['本を読む', base + 40_000],
    ['次の本', base + 40_900],
  ];
  let calls = 0;
  const presence = new DiscordPresence({
    log: memoryLogger(),
    pipe: discord.pipe,
    retryMs: 20,
    api: {
      discordChecked: async () => {},
      discordNext: async () => {
        const i = Math.min(calls, starts.length - 1);
        // Nothing new: the server holds the question.
        if (calls >= starts.length) await new Promise((r) => setTimeout(r, 20));
        calls += 1;
        return {
          rev: `r${i}`,
          applicationId: discord.known,
          // `serverNow` is the server's clock; here it is the PC's own.
          activity: { details: starts[i][0], state: `${i} 字/時`, startedAt: starts[i][1] },
          serverNow: Date.now(),
          expireSeconds: 3600,
          check: null,
        };
      },
    },
  });
  const done = presence.run();
  await until('every status in Discord', () => discord.statuses.length >= starts.length);
  presence.stop();
  await done;
  const sent = discord.statuses.slice(0, starts.length).map((s) => s!.timestamps.start);
  expect(sent.every(Number.isInteger)).toBe(true);
  expect(sent[1]).toBe(sent[0]);
  expect(sent[2]).toBe(sent[0]);
  expect(sent[3] - sent[0]).toBeGreaterThanOrEqual(40);
  expect(sent[4]).toBeGreaterThanOrEqual(sent[3]);
});

it('clears the status when the server stays away', async () => {
  const discord = await fakeDiscord();
  cleanups.push(discord.close);
  let calls = 0;
  const presence = new DiscordPresence({
    log: memoryLogger(),
    pipe: discord.pipe,
    retryMs: 20,
    api: {
      discordChecked: async () => {},
      discordNext: async () => {
        calls += 1;
        if (calls > 1) throw new Error('away');
        return {
          rev: 'r1',
          applicationId: discord.known,
          activity: { details: '本を読む', startedAt: 0 },
          serverNow: 0,
          expireSeconds: 0.2,
          check: null,
        };
      },
    },
  });
  const done = presence.run();
  await until('the status in Discord', () => discord.statuses.length === 2);
  expect(discord.now()).toBeNull();
  presence.stop();
  await done;
});
