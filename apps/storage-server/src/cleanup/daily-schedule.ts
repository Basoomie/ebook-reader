/**
 * One daily schedule for the books' and the audiobooks' new arrivals (the user, 2026-12-25: "one
 * shared schedule"). Before, each had its own four values; with books on the server's clock
 * (Arizona) and audiobooks on Los Angeles time, the same "05:00" was an hour apart in winter.
 *
 * The values live in `arrivals` (time, quietStart, quietEnd, timeZone). `audiobooks.arrivals*` are
 * the same values under their old names, so a page that still shows them reads and changes the one
 * schedule; they are never stored.
 */
import { clockNow, hhmm, inWindow } from './audio/arrivals-schedule';

export interface DailySchedule {
  time: string;
  quietStart: string;
  quietEnd: string;
  /** IANA name; empty: the server's. */
  timeZone: string;
}

export interface AudioScheduleNames {
  arrivalsTime: string;
  arrivalsQuietStart: string;
  arrivalsQuietEnd: string;
  arrivalsTimeZone: string;
}

export const AUDIO_SCHEDULE_KEYS = [
  'arrivalsTime',
  'arrivalsQuietStart',
  'arrivalsQuietEnd',
  'arrivalsTimeZone',
] as const;

export const scheduleOf = (s: DailySchedule): DailySchedule => ({
  time: s.time,
  quietStart: s.quietStart,
  quietEnd: s.quietEnd,
  timeZone: s.timeZone,
});

export const fromAudioNames = (a: AudioScheduleNames): DailySchedule => ({
  time: a.arrivalsTime,
  quietStart: a.arrivalsQuietStart,
  quietEnd: a.arrivalsQuietEnd,
  timeZone: a.arrivalsTimeZone,
});

export const toAudioNames = (s: DailySchedule): AudioScheduleNames => ({
  arrivalsTime: s.time,
  arrivalsQuietStart: s.quietStart,
  arrivalsQuietEnd: s.quietEnd,
  arrivalsTimeZone: s.timeZone,
});

const DAY = 1440;
const clock = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * The two earlier schedules as one: the books' time and time zone, and no run inside either's
 * no-run hours, winter and summer (the audiobooks' guard the nightly backup, which follows Los
 * Angeles time: midnight there is 01:00 in Arizona in winter and 00:00 in summer).
 */
export function joinSchedules(books: DailySchedule, audio: DailySchedule): DailySchedule {
  const quiet = new Array<boolean>(DAY).fill(false);
  const year = 2026;
  for (const at of [Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)]) {
    const mine = clockNow(at, books.timeZone || undefined).minutes;
    for (const s of [books, audio]) {
      const ahead = mine - clockNow(at, s.timeZone || undefined).minutes;
      for (let m = 0; m < DAY; m++)
        if (inWindow(m, hhmm(s.quietStart), hhmm(s.quietEnd)))
          quiet[(((m + ahead) % DAY) + DAY) % DAY] = true;
    }
  }
  if (!quiet.includes(true)) return scheduleOf(books);
  // One window holds them all: everything but the longest stretch that is free.
  let free = { start: 0, length: 0 };
  for (let start = 0; start < DAY; start++) {
    if (quiet[start] || !quiet[(start + DAY - 1) % DAY]) continue;
    let length = 0;
    while (length < DAY && !quiet[(start + length) % DAY]) length++;
    if (length > free.length) free = { start, length };
  }
  // The whole day quiet: no window can say that without stopping every run; keep the books'.
  if (free.length === 0) return scheduleOf(books);
  return {
    time: books.time,
    quietStart: clock((free.start + free.length) % DAY),
    quietEnd: clock(free.start),
    timeZone: books.timeZone,
  };
}
