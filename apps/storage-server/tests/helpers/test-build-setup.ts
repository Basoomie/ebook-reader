// Vitest global setup: transpile the server once before the test files start
// (tests/helpers/test-build.ts), not inside the first test that starts it.
import { ensureTestBuild } from './test-build';

export default function setup(): void {
  ensureTestBuild();
}
