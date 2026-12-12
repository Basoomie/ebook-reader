// `pnpm e2e`: the fresh-install browser test (apps/web/e2e) on the built reader and server.
// Skipped on Windows: the test runner launches its own browser, and on Windows every new browser
// profile costs a failed Windows logon (see "Playwright / Windows lockout" in CLAUDE.md), so it
// runs in cloud sessions (Linux) only.
import { spawnSync } from 'node:child_process';

if (process.platform === 'win32') {
  console.log(
    'pnpm e2e: skipped on Windows (Windows lockout, see CLAUDE.md). Cloud sessions run it.'
  );
  process.exit(0);
}
const r = spawnSync('npx', ['playwright', 'test', '--trace', 'off'], {
  cwd: new URL('../apps/web/', import.meta.url),
  stdio: 'inherit'
});
process.exit(r.status ?? 1);
