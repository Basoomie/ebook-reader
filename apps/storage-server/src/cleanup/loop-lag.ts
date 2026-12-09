/**
 * How late the server's main thread answers: the longest event-loop delay of the last 10 seconds
 * (two 5-second windows; one long block is what makes a health check time out, so not a percentile). Disk-heavy background work waits while it is high, so
 * the server keeps answering (its health check allows 5 s; run 66 on 2026-12-09 read while the
 * main thread was already busy 21 s of 30 and the NAS restarted the server in a loop).
 */
import { monitorEventLoopDelay, type IntervalHistogram } from 'perf_hooks';

const WINDOW_MS = 5_000;

let histogram: IntervalHistogram | null = null;
let timer: NodeJS.Timeout | null = null;
let last = 0;
let current = 0;

function start(): void {
  if (histogram) return;
  histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  timer = setInterval(() => {
    if (!histogram) return;
    last = current;
    current = histogram.max / 1e6;
    histogram.reset();
  }, WINDOW_MS);
  timer.unref();
}

/** The main thread's lag now (ms): the longest delay of the last two windows and the one filling. */
export function loopLagMs(): number {
  start();
  // The window being filled counts too, once it holds delays (a long block shows at once).
  const now = histogram && histogram.count > 0 ? histogram.max / 1e6 : 0;
  return Math.max(last, current, now);
}

/** Stops the monitor (tests). */
export function stopLoopLag(): void {
  if (timer) clearInterval(timer);
  histogram?.disable();
  histogram = null;
  timer = null;
  last = current = 0;
}
