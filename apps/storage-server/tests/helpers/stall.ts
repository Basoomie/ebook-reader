// How long the main thread worked without a break, in its own CPU time: a test of "the server
// never freezes" that a busy PC can't fail. A timer every few milliseconds notes the thread's
// CPU time; the most it grew between two ticks is the longest stretch of work that held every
// other request back. Time the PC gave other programs is not counted (the wall clock would).
const cpuMs = (): number => {
  const p = process as unknown as { threadCpuUsage?: () => NodeJS.CpuUsage };
  // threadCpuUsage: Node 23.9+ (this thread only). The process's CPU time counts worker threads
  // too, so it can only make the check stricter.
  const u = p.threadCpuUsage ? p.threadCpuUsage() : process.cpuUsage();
  return (u.user + u.system) / 1000;
};

/** Starts watching; `stop()` gives the longest stretch of work, in CPU milliseconds. */
export function watchMainThread(everyMs = 10): { stop: () => number } {
  let last = cpuMs();
  let longest = 0;
  const timer = setInterval(() => {
    const now = cpuMs();
    longest = Math.max(longest, now - last);
    last = now;
  }, everyMs);
  return {
    stop() {
      clearInterval(timer);
      return Math.max(longest, cpuMs() - last);
    },
  };
}
