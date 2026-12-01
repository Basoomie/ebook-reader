/**
 * A stand-in for the NAS's /proc (disk1-paced-deletes.md): `spl/kstat/zfs/<pool>/txgs`,
 * `mdstat` (Unraid's key=value form) and `uptime`, kept moving like the real ones: a new
 * transaction group every `everyMs`, each committed group's sync taking `syncSeconds`, and a
 * parity check none, running or paused. The server's DiskPace and the sidecar's own look both
 * read it through ZFS_PROC_DIR / their procDir. The header and numbers follow the NAS's files
 * as read on 2026-12-01.
 */
import fs from 'fs';
import path from 'path';
import { makeTempDir } from './spawn-server';

export interface FakeProc {
  dir: string;
  set(o: Partial<FakeProcState>): void;
  /** Writes the files once now (a step of the clock). */
  tick(): void;
  stop(): void;
  state(): FakeProcState;
}

export interface FakeProcState {
  pool: string;
  txg: number;
  /** Seconds since "boot". */
  uptime: number;
  syncSeconds: number;
  /** A group syncing for this long now (null: none). */
  syncingSeconds: number | null;
  parity: 'none' | 'running' | 'paused';
  /** Stop committing (the stall): the open group stays open, nothing commits. */
  stalled: boolean;
  /** When the stall began (uptime): the committed groups end there. */
  stalledAt?: number | null;
}

const HEADER =
  'txg      birth            state ndirty       nread        nwritten     reads    writes   otime        qtime        wtime        stime';

export function writeProc(dir: string, s: FakeProcState): void {
  const ns = (x: number) => Math.round(x * 1e9);
  const rows: string[] = [HEADER];
  // Five committed groups 5 s apart, the last ending just now; then the syncing one, then open.
  const gap = 5;
  const first = s.txg - 5;
  const end = s.stalled && typeof s.stalledAt === 'number' ? s.stalledAt : s.uptime;
  for (let i = 0; i < 5; i++) {
    const t = first + i;
    const birth = end - (5 - i) * gap - s.syncSeconds - 0.01;
    rows.push(
      [t, ns(birth), 'C', 0, 0, 0, 0, 0, ns(gap), 2000, 6000, ns(s.syncSeconds)].join('  '),
    );
  }
  if (s.syncingSeconds !== null) {
    const birth = s.uptime - s.syncingSeconds - gap;
    rows.push([s.txg, ns(birth), 'S', 0, 0, 0, 0, 0, ns(gap), 2000, 4000, 0].join('  '));
    rows.push([s.txg + 1, ns(s.uptime - 1), 'O', 0, 0, 0, 0, 0, 0, 0, 0, 0].join('  '));
  } else rows.push([s.txg, ns(s.uptime - 1), 'O', 0, 0, 0, 0, 0, 0, 0, 0, 0].join('  '));
  const zfs = path.join(dir, 'spl', 'kstat', 'zfs', s.pool);
  fs.mkdirSync(zfs, { recursive: true });
  fs.writeFileSync(path.join(zfs, 'txgs'), rows.join('\n') + '\n');
  const md = [
    'sbName=/boot/config/super.dat',
    'mdState=STARTED',
    `mdResyncAction=${s.parity === 'none' ? 'check P' : 'check P'}`,
    'mdResyncSize=23437770700',
    'mdResyncCorr=1',
    `mdResync=${s.parity === 'running' ? 23437770700 : 0}`,
    `mdResyncPos=${s.parity === 'none' ? 0 : 87624}`,
    `mdResyncDt=${s.parity === 'running' ? 5 : 0}`,
    `mdResyncDb=${s.parity === 'running' ? 1000 : 0}`,
  ];
  fs.writeFileSync(path.join(dir, 'mdstat'), md.join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'uptime'), `${s.uptime.toFixed(2)} 6058.32\n`);
}

/** A moving stand-in; `everyMs` 0 = moves only on tick(). */
export function startFakeProc(o: Partial<FakeProcState> & { everyMs?: number } = {}): FakeProc {
  const dir = makeTempDir('fake-proc');
  const s: FakeProcState = {
    pool: o.pool ?? 'disk1',
    txg: o.txg ?? 3713204,
    uptime: o.uptime ?? 1664.47,
    syncSeconds: o.syncSeconds ?? 0.03,
    syncingSeconds: o.syncingSeconds ?? null,
    parity: o.parity ?? 'none',
    stalled: o.stalled ?? false,
  };
  const tick = () => {
    s.uptime += 5;
    if (s.stalled) {
      s.syncingSeconds = (s.syncingSeconds ?? 0) + 5;
    } else s.txg += 1;
    writeProc(dir, s);
  };
  writeProc(dir, s);
  const every = o.everyMs ?? 50;
  const timer = every > 0 ? setInterval(tick, every) : null;
  timer?.unref();
  return {
    dir,
    set: (x) => {
      if (x.stalled && !s.stalled)
        x = { ...x, stalledAt: s.uptime, syncingSeconds: x.syncingSeconds ?? 0 };
      if (x.stalled === false) x = { ...x, stalledAt: null, syncingSeconds: null };
      Object.assign(s, x);
      writeProc(dir, s);
    },
    tick,
    stop: () => {
      if (timer) clearInterval(timer);
    },
    state: () => ({ ...s }),
  };
}
