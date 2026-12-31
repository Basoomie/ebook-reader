/**
 * The checked books are read only when measuring (src/cleanup/measuring.ts). A test of the scoring
 * itself turns that on; every other test runs as the app does.
 */
import { afterEach } from 'vitest';

/** On for the whole test file. */
export function measureInThisFile(): void {
  process.env.CLEANUP_MEASURE = '1';
}

/** On until the running test ends (the file calls `offAfterEach` once). */
export const measureInThisTest = measureInThisFile;

export function offAfterEach(): void {
  afterEach(() => {
    delete process.env.CLEANUP_MEASURE;
  });
}
