/**
 * How work grows with its size, for the tests that guard a speed promise ("runs at the library's
 * size in well under a second"). The bug those promises catch is a method whose work grows with
 * the square of the size (every item against every other). A clock can't tell that from a busy PC
 * (the user, 2026-12-15: tests must never depend on how busy the PC is); this measure can:
 *
 * - CPU time, not the clock: the time this process itself spent working, which other programs'
 *   load barely changes (waiting for a turn on a busy PC is not counted).
 * - A ratio, not a limit: the same work at size n and at 8n, on the same PC, minutes apart. Work
 *   that grows with the size takes about 8 times as long (n log n about 10); work that grows with
 *   its square, 64. A slow or busy PC scales both runs, so the ratio stays.
 * - The least of three measurements at each size: a pause only ever adds time.
 */
export const GROWTH_FACTOR = 8;
/** Above this, the work grows faster than n log n: 64 for a square, 10 for n log n. */
export const GROWTH_LIMIT = 24;

/** Windows counts CPU time in 15.6 ms ticks: a measurement repeats the work past this. */
const MEASURE_MS = 150;

/** CPU milliseconds one run of `work` takes, repeated until the total is easy to read. */
async function cpuMsPerRun(work: () => unknown): Promise<number> {
  const before = process.cpuUsage();
  let runs = 0;
  let used = 0;
  do {
    await work();
    runs++;
    const u = process.cpuUsage(before);
    used = (u.user + u.system) / 1000;
  } while (used < MEASURE_MS);
  return used / runs;
}

async function leastOf3(work: () => unknown): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < 3; i++) best = Math.min(best, await cpuMsPerRun(work));
  return best;
}

/**
 * How many times more CPU `run` takes at GROWTH_FACTOR times the size `n`. `make(n)` builds the
 * input outside the measured time.
 */
export async function growth<T>(
  make: (n: number) => T,
  run: (input: T) => unknown,
  n: number,
): Promise<number> {
  const small = make(n);
  const big = make(n * GROWTH_FACTOR);
  await run(small); // the first run compiles the code: not counted
  const a = await leastOf3(() => run(small));
  const b = await leastOf3(() => run(big));
  return b / a;
}
