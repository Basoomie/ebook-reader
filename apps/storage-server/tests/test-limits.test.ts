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
});
