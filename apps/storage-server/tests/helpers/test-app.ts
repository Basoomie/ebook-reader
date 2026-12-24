import path from 'path';
import { createApp } from '../../src/app';
import {
  CalibreConfig,
  DEFAULT_CALIBRE,
  DEFAULT_COUNTS_CONFIG,
  DEFAULT_SEARCH_CONFIG,
  DEFAULT_PAIRING_CONFIG,
  DEFAULT_SYNC_CONFIG,
  DEFAULT_UPLOAD_CONFIG,
  DEFAULT_ATTACHMENT_CONFIG,
  DEFAULT_FONT_CONFIG,
  DEFAULT_LOG_CONFIG,
  DEFAULT_AUDIO,
  ServerConfig,
} from '../../src/config';
import { DatabaseState, initDatabase } from '../../src/db/database';
import { createToken } from '../../src/db/tokens';
import { listUsers } from '../../src/db/users';
import { makeTempDir } from './spawn-server';
import { hangLimits } from './limits';

export const LEGACY_TOKEN = 'legacy-token';

/** Every time limit an hour (helpers/limits.ts); a test's own overrides are kept as given. */
export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    ...hangLimits(defaultTestConfig()),
    ...overrides,
  };
}

function defaultTestConfig(): ServerConfig {
  return {
    dataRoot: makeTempDir('data'),
    authToken: LEGACY_TOKEN,
    port: 0,
    corsOrigins: '*',
    dbDir: makeTempDir('db'),
    snapshotTime: { hour: 3, minute: 0 },
    snapshotKeep: 7,
    calibre: testCalibreConfig(),
    pairing: { ...DEFAULT_PAIRING_CONFIG },
    sync: { ...DEFAULT_SYNC_CONFIG },
    counts: { ...DEFAULT_COUNTS_CONFIG, background: false },
    search: { ...DEFAULT_SEARCH_CONFIG },
    uploads: { ...DEFAULT_UPLOAD_CONFIG },
    fonts: { ...DEFAULT_FONT_CONFIG },
    attachments: { ...DEFAULT_ATTACHMENT_CONFIG },
    logs: { ...DEFAULT_LOG_CONFIG },
    audio: { ...DEFAULT_AUDIO, dir: null },
  };
}

/** Calibre settings for tests: no settle wait, no rate limit, writable fixtures allowed. */
export function testCalibreConfig(overrides: Partial<CalibreConfig> = {}): CalibreConfig {
  return {
    ...hangLimits(DEFAULT_CALIBRE),
    dir: null,
    diskDir: null,
    cacheDir: makeTempDir('cache'),
    settleSeconds: 0,
    requireReadonly: false,
    thumbPerSecond: 0,
    // The picture reader's pass runs only in its own tests.
    pagesBackground: false,
    pagesPauseMs: 0,
    ...overrides,
  };
}

/**
 * `seedDefaults`: the server's once-per-user records ("Planned"); off by default so
 * tests see only the records they write.
 */
export function makeTestApp(
  overrides: Partial<ServerConfig> = {},
  database?: DatabaseState,
  { seedDefaults = false }: { seedDefaults?: boolean } = {},
): {
  app: ReturnType<typeof createApp>;
  config: ServerConfig;
  database: DatabaseState;
  newUserToken: (label?: string) => string;
} {
  const config = testConfig(overrides);
  const state = database ?? initDatabase(config.dbDir, config.dataRoot);
  const app = createApp({ config, database: state, version: '9.9.9-test', seedDefaults });
  return {
    app,
    config,
    database: state,
    newUserToken: (label = 'test device') => {
      if (!state.ok) throw new Error('database not available');
      const [owner] = listUsers(state.db);
      return createToken(state.db, owner.id, label).token;
    },
  };
}

export function unavailableDatabase(reason = 'test: no database'): DatabaseState {
  return { ok: false, error: reason };
}

export { path };
