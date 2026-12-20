/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';

describe('the test runner', () => {
  it("raises vitest's own limit on a worker's calls to it to an hour", () => {
    // tools/vitest-rpc-limit.mjs, loaded into this worker by vitest.config.ts: a busy PC must
    // never fail a suite whose tests all pass.
    expect((globalThis as { __vitestRpcLimitMs?: number }).__vitestRpcLimitMs).toBe(3_600_000);
  });
});
