/**
 * Sidecar 1.8.3 (2026-11-29): Calibre's content server stalled 12 minutes, then refused every call
 * of the long-lived calibredb helper ("The username/password combination is incorrect") while a
 * new calibredb logged in with the same password, and a stage-3 batch of 63 failed. The helper
 * now starts again after a refused or lost connection; a refused call (nothing done by Calibre)
 * is asked once more, a lost one never (it may still happen).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { Calibredb } from '../../cleanup-apply/src/calibredb';
import { CalibredbHelper } from '../../cleanup-apply/src/calibredb-helper';

const FAKE = path.resolve(__dirname, 'fixtures', 'wp20a', 'fake-stale-helper.cjs');
const login = {
  contentServerUrl: 'http://calibre:8081',
  libraryId: 'japanese-library',
  username: 'ttsu',
  password: 'secret',
};

describe('the calibredb helper after a refused or lost connection (sidecar 1.8.3)', () => {
  const helpers: CalibredbHelper[] = [];
  afterEach(() => {
    for (const h of helpers.splice(0)) h.stop();
  });

  function setup(extra: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-helper-reset-'));
    const log = path.join(dir, 'calls.log');
    const refuse = path.join(dir, 'refuse');
    const lost = path.join(dir, 'lost');
    const notes: string[] = [];
    const helper = new CalibredbHelper({
      program: process.execPath,
      args: [FAKE],
      startTimeoutMs: 3_600_000,
      env: { FAKE_HELPER_LOG: log, FAKE_REFUSE_FLAG: refuse, FAKE_LOST_FLAG: lost, ...extra },
      log: (m) => notes.push(m),
    });
    helpers.push(helper);
    const db = new Calibredb({ program: process.execPath, timeoutMs: 3_600_000, helper });
    const calls = () =>
      fs
        .readFileSync(log, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(' ') as [string, string]);
    return { db, refuse, lost, calls, notes };
  }

  it('a refused login: a new helper is started and the call asked once more', async () => {
    const { db, refuse, calls, notes } = setup();
    fs.writeFileSync(refuse, '');
    const r = await db.run('list', login, [
      '--fields',
      'title',
      '--search',
      'id:1',
      '--for-machine',
    ]);
    expect(r.code).toBe(0);
    const c = calls();
    expect(c.map((x) => x[1])).toEqual(['list', 'list']);
    expect(c[0][0]).not.toBe(c[1][0]);
    expect(notes.join('\n')).toMatch(/started again \(the content server refused its login\)/);
    // The next call stays on the new helper.
    await db.run('list', login, ['--fields', 'title', '--search', 'id:2', '--for-machine']);
    expect(calls()[2][0]).toBe(c[1][0]);
  });

  it('a lost connection: the call is not sent again, the next call goes through a new helper', async () => {
    const { db, lost, calls, notes } = setup();
    fs.writeFileSync(lost, '');
    const r = await db.run('remove', login, ['47847']);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/timed out/);
    expect(calls().map((x) => x[1])).toEqual(['remove']);
    expect(notes.join('\n')).toMatch(/started again \(its connection was lost\)/);
    const next = await db.run('list', login, [
      '--fields',
      'title',
      '--search',
      'id:47847',
      '--for-machine',
    ]);
    expect(next.code).toBe(0);
    const c = calls();
    expect(c.map((x) => x[1])).toEqual(['remove', 'list']);
    expect(c[0][0]).not.toBe(c[1][0]);
  });

  it('a refusal again on the new helper is the answer (a wrong password stays an error)', async () => {
    const { db, calls } = setup({ FAKE_REFUSE_ALWAYS: '1' });
    const r = await db.run('list', login, [
      '--fields',
      'title',
      '--search',
      'id:1',
      '--for-machine',
    ]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/username\/password combination is incorrect/);
    expect(calls().map((x) => x[1])).toEqual(['list', 'list']);
  });
});
