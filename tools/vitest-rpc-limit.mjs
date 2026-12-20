// Loaded into every vitest worker (poolOptions.forks.execArgv in both apps' vitest.config.ts).
//
// Vitest's workers talk to its main process through birpc, whose every call has a fixed 60 s
// limit (`DEFAULT_TIMEOUT = 6e4`, no setting). When the PC is busy, an answer can take longer and
// the suite fails with every test passed ("[vitest-worker]: Timeout calling "onTaskUpdate"", seen
// 2026-12-15 with every test passing). A test must never fail because the PC is busy (the user,
// 2026-12-14), so as vitest's chunk loads, this raises that limit to an hour, like every other
// limit in the tests (storage-server tests/helpers/limits.ts), and records that it did:
// tests/test-limits.test.ts (server) and tests/vitest-rpc-limit.test.ts (web) fail if it stops
// working (another vitest version, a pool that ignores execArgv).
import { register } from 'node:module';

register('./vitest-rpc-limit-hooks.mjs', import.meta.url);
