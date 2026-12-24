/**
 * Test servers run with no time limit a busy PC can reach (helpers/limits.ts; the user,
 * 2026-12-14: a test fails only for a bug, never because the PC is busy). A new product default
 * named …Timeout… or …Stall… is raised for tests automatically; this fails if one slips past.
 */
/* eslint-disable no-restricted-syntax -- short limits here are data for the helper; nothing runs under them */
import { describe, expect, it } from 'vitest';
import { DEFAULT_AUDIO, DEFAULT_AUDIO_MERGE, DEFAULT_TTS, DEFAULT_WORKER } from '../src/config';
import { hangLimits, shortLimits } from './helpers/limits';
import { testCalibreConfig, testConfig } from './helpers/test-app';
import { HANG_MS, TEST_HANG_MS } from './helpers/wait';

describe('time limits in tests', () => {
  it('the product has short limits, which tests must not run under', () => {
    expect(shortLimits(DEFAULT_AUDIO)).toContain('clip.timeoutSeconds');
    expect(shortLimits(testConfig({ search: { regexTimeoutSeconds: 5 } }))).toEqual([
      'search.regexTimeoutSeconds',
    ]);
  });

  it('every test server runs with hour-long limits', () => {
    expect(shortLimits(testConfig())).toEqual([]);
    expect(shortLimits(testCalibreConfig())).toEqual([]);
    for (const defaults of [DEFAULT_AUDIO, DEFAULT_AUDIO_MERGE, DEFAULT_TTS, DEFAULT_WORKER]) {
      expect(shortLimits(hangLimits(defaults))).toEqual([]);
    }
  });

  it('raises a limit to an hour in its own unit and leaves everything else', () => {
    expect(
      hangLimits({
        timeoutSeconds: 5,
        stallMinutes: 0.5,
        deadlineMs: 10,
        requestTimeoutMs: 100,
        pollSeconds: 1,
        nested: { batchStallMinutes: 2, keep: 'x' },
        list: [1],
        zero: { timeoutSeconds: 0 },
      }),
    ).toEqual({
      timeoutSeconds: 3600,
      stallMinutes: 60,
      deadlineMs: 10,
      requestTimeoutMs: 3_600_000,
      pollSeconds: 1,
      nested: { batchStallMinutes: 60, keep: 'x' },
      list: [1],
      zero: { timeoutSeconds: 0 },
    });
  });

  it("raises vitest's own limit on a worker's calls to it to an hour", () => {
    // tools/vitest-rpc-limit.mjs, loaded into this worker by vitest.config.ts.
    expect((globalThis as { __vitestRpcLimitMs?: number }).__vitestRpcLimitMs).toBe(3_600_000);
  });

  it('gives a test and a hook an hour, so only a hang reaches their limit', ({ task }) => {
    // vitest.config.ts: a heavy test took over 5 minutes on a busy PC with no bug (2026-12-21).
    expect(task.timeout).toBeGreaterThanOrEqual(3_600_000);
    const worker = (globalThis as { __vitest_worker__?: { config: { hookTimeout: number } } })
      .__vitest_worker__;
    expect(worker?.config.hookTimeout).toBeGreaterThanOrEqual(3_600_000);
  });

  it("a wait in a test gives up only after nearly an hour, inside the test's own limit", () => {
    expect(HANG_MS).toBeGreaterThanOrEqual(50 * 60_000);
    expect(HANG_MS).toBeLessThan(TEST_HANG_MS);
    expect(TEST_HANG_MS).toBeGreaterThanOrEqual(3_600_000);
  });

  it.runIf(process.platform === 'win32')(
    'asks Windows again for a free port it stumbled over',
    () => {
      // tools/vitest-free-port.mjs, loaded into this worker by vitest.config.ts.
      const { TCP } = (
        process as unknown as { binding(n: string): { TCP: typeof Object } }
      ).binding('tcp_wrap');
      const socket = TCP.prototype as unknown as Record<'listen' | 'connect', { name: string }>;
      expect([socket.listen.name, socket.connect.name]).toEqual(['askAgain', 'askAgain']);
    },
  );
});
