/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { diskLine, dueTotal, folderLine, trashBar, type TrashStatus } from './trash-text';
import { switchBar } from './audio-switch-text';
import type { AudioSwitchStatus } from './cleanup-api';

const GB = 1024 ** 3;

function status(over: Partial<TrashStatus> = {}): TrashStatus {
  return {
    mode: 'on',
    folder: 'manga-library',
    keepDays: 13,
    listedAt: 1,
    listing: null,
    pause: null,
    waiting: null,
    folders: [
      {
        folder: 'b',
        entries: 2301,
        bytes: 120.5 * GB,
        due: 2282,
        dueBytes: 118 * GB,
        deleted: 0,
        freed: 0,
        failed: 0,
        oldest: Date.now() - 20 * 86_400_000,
        confirmedAt: null,
        removedAt: null
      },
      {
        folder: 'old-b-2026-11-29',
        entries: 18727,
        bytes: 300 * GB,
        due: 0,
        dueBytes: 0,
        deleted: 0,
        freed: 0,
        failed: 0,
        oldest: null,
        confirmedAt: null,
        removedAt: null
      }
    ],
    run: { since: 1, deleted: 10, freedBytes: 2 * GB, leftBytes: 118 * GB, etaSeconds: 7200 },
    failures: [],
    disk: {
      pool: 'disk1',
      lastSyncSeconds: 0.3,
      syncingSeconds: null,
      behindSeconds: 2,
      parity: { state: 'paused', action: 'check P', percent: 0.37 },
      error: null
    },
    ...over
  };
}

describe("Calibre's trash card", () => {
  it('says what each folder holds and what is due, in plain words', () => {
    const s = status();
    expect(folderLine(s.folders[0], 13)).toBe(
      'Removed books: 2,301 (120.5 GB) · 2,282 older than 13 days (118.0 GB)'
    );
    expect(folderLine(s.folders[1], 13)).toBe(
      'Renamed aside: old-b-2026-11-29: 18,727 (300.0 GB) · kept until you choose to delete it'
    );
    expect(dueTotal(s)).toEqual({ entries: 2282, bytes: 118 * GB });
  });

  it('the bar by bytes with time left, and disk1 in one line', () => {
    expect(trashBar(status())).toEqual({
      label: 'Deleted 2.0 GB of 120.0 GB',
      fraction: 2 / 120,
      eta: 'about 2 h left'
    });
    expect(trashBar(status({ mode: 'analyse' }))).toBeNull();
    // Nothing left to delete: no full bar that reads as if something were running.
    expect(
      trashBar(
        status({
          run: { since: 1, deleted: 10, freedBytes: 2 * GB, leftBytes: 0, etaSeconds: null }
        })
      )
    ).toBeNull();
    expect(diskLine(status().disk)).toBe(
      'disk1: last write took 0.3 s · parity check paused at 0.4 %'
    );
    expect(
      diskLine({
        ...status().disk,
        syncingSeconds: 125,
        parity: { state: 'running', action: null, percent: 34.2 }
      })
    ).toBe('disk1: writing for 2 min · last write took 0.3 s · parity check running at 34 %');
    expect(diskLine({ ...status().disk, error: "disk1's state can't be read (ENOENT)" })).toBe(
      "Disk state: disk1's state can't be read (ENOENT)"
    );
  });

  it("the switch's deletion bar counts bytes with the pace's time left", () => {
    const s = {
      state: 'running',
      progress: {
        action: 'delete',
        phase: 'delete',
        current: {
          step: 'deleting english-old',
          done: 10 * GB,
          total: 73.4 * GB,
          startedAt: 0,
          unit: 'bytes',
          etaSeconds: 3600
        }
      }
    } as unknown as AudioSwitchStatus;
    const bar = switchBar(s)!;
    expect(bar.label).toMatch(/deleting english-old: 10\.0 GB of 73\.4 GB$/);
    expect(bar.eta).toBe('about 1 h left');
  });
});
