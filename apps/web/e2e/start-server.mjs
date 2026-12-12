/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// The storage server for the fresh-install browser test: the built server (apps/storage-server/dist)
// on an empty database and empty data and cache folders in a new temp folder, no Calibre folder,
// no keys. It writes a device token for the test into that folder (`e2e-token.txt`), made with the
// server's own command line, the way a person makes one on the NAS.
import { spawn, spawnSync } from 'node:child_process';
import process from 'node:process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, '../../storage-server');
const root = process.env.E2E_DIR ?? mkdtempSync(path.join(tmpdir(), 'ttsu-e2e-'));
for (const d of ['data', 'db', 'cache']) mkdirSync(path.join(root, d), { recursive: true });

const env = {
  ...process.env,
  DATA_DIR: path.join(root, 'data'),
  DB_DIR: path.join(root, 'db'),
  CACHE_DIR: path.join(root, 'cache'),
  PORT: process.env.E2E_API_PORT ?? '3912',
  CORS_ORIGIN: process.env.E2E_WEB_ORIGIN ?? 'http://127.0.0.1:4912'
};
delete env.CALIBRE_DIR;
delete env.AUTH_TOKEN;

const cli = (args) => {
  const r = spawnSync(process.execPath, ['dist/cli.js', ...args], {
    cwd: serverDir,
    env,
    encoding: 'utf8'
  });
  if (r.status !== 0) throw new Error(`cli ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
};
// The command line makes the database (all migrations) and the first user on its own.
const out = cli(['token', 'create', 'e2e browser']);
const token = /ttsu_[A-Za-z0-9_-]+/.exec(out)?.[0];
if (!token) throw new Error(`no token in: ${out}`);
writeFileSync(path.join(here, '.e2e-token'), token);

const server = spawn(process.execPath, ['dist/index.js'], {
  cwd: serverDir,
  env,
  stdio: 'inherit'
});
const stop = () => {
  server.kill();
  if (!process.env.E2E_DIR) rmSync(root, { recursive: true, force: true });
  rmSync(path.join(here, '.e2e-token'), { force: true });
};
process.on('SIGTERM', () => (stop(), process.exit(0)));
process.on('SIGINT', () => (stop(), process.exit(0)));
server.on('exit', (code) => process.exit(code ?? 1));
