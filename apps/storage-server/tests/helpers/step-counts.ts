/**
 * Every new arrivals step line a test's runs show must have a count on the bar (step-line.ts,
 * run-stall-alert.md): imported by the test files that run whole arrivals runs; the file fails
 * at its end if any step was shown with a total of 0.
 */
import { afterAll, expect } from 'vitest';
import { onStepWithoutCount } from '../../src/cleanup/arrivals/step-line';

const without: string[] = [];
onStepWithoutCount((phase, text) => {
  if (!without.includes(`${phase}: ${text}`)) without.push(`${phase}: ${text}`);
});

afterAll(() => {
  onStepWithoutCount(null);
  expect(without, 'new arrivals steps shown without a count on the bar').toEqual([]);
});
