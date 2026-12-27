/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { CleanupBatch, CleanupCheck } from './cleanup-api';
import { CHECK_FAILING, CHECK_NAMES, checkFailing, failedChecksText } from './check-names';
import type { QuarantineStatus } from './quarantine-text';
import {
  asideLine,
  batchDid,
  batchDone,
  batchItemKind,
  batchItemsSubtitle,
  batchName,
  batchState,
  batchWorking,
  batchesSubtitle,
  checkRows,
  checksSubtitle,
  diskHint,
  fewerRowsWhy,
  keptRow,
  quarantineStats,
  quarantineSubtitle,
  titleFitBy,
  titleFitHow,
  trashAside,
  trashOwn,
  trashStats
} from './safety-text';
import { diskLine, type TrashFolder, type TrashStatus } from './trash-text';

const GB = 1024 ** 3;
const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function check(over: Partial<CleanupCheck>): CleanupCheck {
  return {
    name: 'login',
    label: 'Login',
    ok: true,
    detail: null,
    source: 'server',
    checkedAt: null,
    required: true,
    ...over
  };
}

function batch(over: Partial<CleanupBatch>): CleanupBatch {
  return {
    id: 'b1',
    stage: 1,
    libraryId: 'jp',
    kind: 'apply',
    undoOf: null,
    state: 'applied',
    itemCount: 7,
    snapshotSaved: true,
    createdAt: 1,
    claimedAt: 1,
    finishedAt: 2,
    ingestedAt: null,
    error: null,
    counts: {},
    ...over
  };
}

function folder(over: Partial<TrashFolder>): TrashFolder {
  return {
    folder: 'b',
    entries: 5,
    bytes: 314 * 1024 ** 2,
    due: 0,
    dueBytes: 0,
    deleted: 0,
    freed: 0,
    failed: 0,
    oldest: NOW - 2 * DAY,
    confirmedAt: null,
    removedAt: null,
    ...over
  };
}

function trash(over: Partial<TrashStatus> = {}): TrashStatus {
  return {
    mode: 'analyse',
    folder: 'manga-library',
    keepDays: 15,
    listedAt: 1,
    listing: null,
    pause: null,
    waiting: null,
    folders: [folder({})],
    run: { since: null, deleted: 0, freedBytes: 0, leftBytes: 0, etaSeconds: null },
    failures: [],
    disk: {
      pool: 'disk1',
      lastSyncSeconds: 0.2,
      syncingSeconds: null,
      behindSeconds: null,
      parity: { state: 'none' },
      error: null
    },
    ...over
  };
}

function quarantine(over: Partial<QuarantineStatus> = {}): QuarantineStatus {
  return {
    mode: 'on',
    keepDays: 30,
    listedAt: 1,
    listing: null,
    pause: null,
    waiting: null,
    folders: 805,
    bytes: 600.4 * GB,
    due: { folders: 0, bytes: 0 },
    kept: [],
    nextDueAt: NOW + DAY / 2,
    deleted: { folders: 741, freedBytes: 239.4 * GB },
    run: { since: null, deleted: 0, freedBytes: 0, leftBytes: 0, etaSeconds: null },
    failures: [],
    disk: trash().disk,
    ...over
  };
}

describe('the safety checks', () => {
  const all = [
    check({ name: 'sidecar_online' }),
    check({ name: 'content_server' }),
    check({ name: 'trash_restore', required: false }),
    check({ name: 'lang_move_target', required: false, detail: 'english-library' }),
    check({ name: 'quarantine_writable', detail: '6,499 GB free' })
  ];
  const sidecar = {
    online: true,
    lastSeenAt: null,
    version: '1.7.0',
    calibredb: '9.18',
    serverVersion: '9.18.0',
    trashRestore: true,
    problem: null
  };

  it('says how they stand under the title', () => {
    expect(checksSubtitle(all)).toBe('All 5 pass · checked before every batch of changes');
    const one = [check({ name: 'sidecar_online', ok: false }), ...all.slice(1)];
    expect(checksSubtitle(one)).toBe(
      '1 of 5 fails · nothing is written to Calibre until it passes'
    );
    const two = [...one.slice(0, 1), check({ name: 'login', ok: false }), ...all.slice(2)];
    expect(checksSubtitle(two)).toBe('2 of 5 fail · nothing is written to Calibre until they pass');
    // An optional check that fails holds nothing.
    const optional = [
      ...all.slice(0, 2),
      check({ name: 'trash_restore', ok: false, required: false })
    ];
    expect(checksSubtitle(optional)).toBe('2 of 3 pass · checked before every batch of changes');
  });

  it('draws a row per check: the mark, the prototype’s name, "optional" first in the note', () => {
    const rows = checkRows(all, sidecar);
    expect(rows.map((r) => r.mark)).toEqual(['✓', '✓', '✓', '✓', '✓']);
    expect(rows[0]).toMatchObject({
      name: 'The helper that writes to Calibre is running',
      detail: 'calibredb 9.18'
    });
    expect(rows[1].detail).toBe('Calibre 9.18.0');
    expect(rows[2].detail).toBe('optional');
    expect(rows[3]).toMatchObject({
      name: 'The English library is set up the same way',
      detail: 'optional · english-library'
    });
    expect(rows[4].name).toBe('The safety folder can be written, with free space');
    // The name never carries "(optional)".
    expect(rows.some((r) => /optional/.test(r.name))).toBe(false);
  });

  it('says when the helper was last seen without the year: the time today, else its day too', () => {
    const now = Date.now();
    const today = checkRows(all, { ...sidecar, lastSeenAt: now })[0].detail;
    expect(today).toMatch(/^last seen \d{1,2}:\d{2}/);
    expect(today).not.toMatch(/today|\d{4}/);
    const old = checkRows(all, { ...sidecar, lastSeenAt: now - 40 * 86400000 })[0].detail;
    expect(old).toMatch(/^last seen \D+ \d{1,2}, \d{1,2}:\d{2}/);
    expect(old).not.toMatch(/\d{4}/);
  });

  it('marks a failing check red, an optional failing one amber, and names the helper’s trouble', () => {
    const rows = checkRows(
      [
        check({ name: 'sidecar_online', ok: false }),
        check({ name: 'trash_restore', ok: false, required: false, detail: 'the sidecar is old' })
      ],
      { ...sidecar, online: false, problem: 'the sidecar could not log in' }
    );
    expect(rows[0]).toMatchObject({ mark: '✗', tone: 'bad' });
    expect(rows[0].detail).toBe('not running · the helper that writes to Calibre could not log in');
    expect(rows[1]).toMatchObject({ mark: '!', tone: 'warn' });
    expect(rows[1].detail).toBe('optional · the helper that writes to Calibre is old');
  });
});

describe('a batch of changes', () => {
  it('is named by what it does', () => {
    expect(batchName(batch({ stage: 1 }))).toBe('Remove identical copies');
    expect(batchName(batch({ stage: 3 }))).toBe('Remove copies with the same text');
    expect(batchName(batch({ stage: 2 }))).toBe('Details from the book’s own file');
    expect(batchName(batch({ stage: 4 }))).toBe('Details from the stores');
    expect(batchName(batch({ stage: 5 }))).toBe('Genres and tags');
    expect(batchName(batch({ stage: 10 }))).toBe('Your own changes');
    expect(batchName(batch({ stage: 12 }))).toBe('Books without an EPUB');
    expect(batchName(batch({ stage: 11, moveKind: 'manga' }), { manga: 'manga-library' })).toBe(
      'Move to manga-library'
    );
    expect(batchName(batch({ stage: 11, moveKind: 'manga' }))).toBe('Move to the manga library');
    expect(
      batchName(batch({ stage: 11, moveKind: 'language' }), { english: 'english-library' })
    ).toBe('Move to english-library');
    expect(batchName(batch({ stage: 4, kind: 'undo' }))).toBe('Undo: Details from the stores');
  });

  it('has the prototype’s six states, and no Undo while it waits or is being written', () => {
    const states = (['planned', 'claimed', 'applied', 'partial', 'failed', 'undone'] as const).map(
      (state) => batchState(batch({ state }))
    );
    expect(states).toEqual([
      { text: 'Waiting to be written', tone: 'run' },
      { text: 'Being written', tone: 'run' },
      { text: 'Done', tone: 'ok' },
      { text: 'Partly done', tone: 'warn' },
      { text: 'Failed', tone: 'bad' },
      { text: 'Undone', tone: '' }
    ]);
    expect(batchWorking(batch({ state: 'planned' }))).toBe(true);
    expect(batchWorking(batch({ state: 'claimed' }))).toBe(true);
    expect(batchWorking(batch({ state: 'partial' }))).toBe(false);
  });

  it('says what it did', () => {
    expect(batchDid(batch({ counts: { removed: 7 } }))).toBe('7 copies removed');
    expect(batchDid(batch({ counts: { removed: 1 } }))).toBe('1 copy removed');
    expect(batchDid(batch({ stage: 2, counts: { written: 14 } }))).toBe('14 changes written');
    expect(batchDid(batch({ stage: 4, counts: { written: 1 } }))).toBe('1 change written');
    expect(batchDid(batch({ stage: 11, counts: { removed: 755, failed: 4 } }))).toBe(
      '755 moved · 4 failed'
    );
    expect(batchDid(batch({ stage: 12, counts: { written: 3, removed: 2 } }))).toBe('5 written');
    expect(batchDid(batch({ counts: { skipped: 1 }, itemCount: 1 }))).toBe('1 skipped');
    expect(
      batchDid(
        batch({ stage: 4, state: 'claimed', finishedAt: null, counts: { written: 4, pending: 8 } })
      )
    ).toBe('4 changes written · 8 to go');
    expect(batchDid(batch({ stage: 4, kind: 'undo', counts: { restored: 3 } }))).toBe(
      '3 changes put back'
    );
    expect(batchDid(batch({ kind: 'undo', counts: { restored: 2 } }))).toBe('2 brought back');
    expect(batchDid(batch({ counts: {}, itemCount: 1 }))).toBe('1 entry');
    expect(batchDone(batch({ counts: { skipped: 1 } }))).toBe(0);
  });

  it('opens as changes, copies or books, and names where its safety copy is', () => {
    expect(batchItemKind(batch({ stage: 1 }))).toBe('copies');
    expect(batchItemKind(batch({ stage: 3 }))).toBe('copies');
    expect(batchItemKind(batch({ stage: 5 }))).toBe('changes');
    expect(batchItemKind(batch({ stage: 10 }))).toBe('changes');
    expect(batchItemKind(batch({ stage: 11 }))).toBe('books');
    expect(batchItemKind(batch({ stage: 12 }))).toBe('books');
    expect(batchItemsSubtitle(batch({ id: '1265', itemCount: 7 }))).toBe(
      '7 entries · its safety copy is in calibre-quarantine/1265/'
    );
    expect(batchItemsSubtitle(batch({ kind: 'undo', itemCount: 1 }))).toBe('1 entry');
    expect(batchesSubtitle(1265)).toBe(
      '1,265 batches in all · each one can be opened, and undone while its safety copy is kept'
    );
    expect(batchesSubtitle(0)).toBe('No batch yet');
    expect(batchesSubtitle(null)).toBe('');
  });
});

describe('removed books, kept for a while', () => {
  it('gives the safety folder’s three figures and the line under the title', () => {
    expect(quarantineStats(quarantine(), NOW)).toEqual([
      { n: '805', label: 'batch folders kept (600.4 GB)' },
      { n: 'in 1 day', label: 'the next one is deleted' },
      { n: '741', label: 'folders deleted so far (239.4 GB freed)' }
    ]);
    expect(quarantineSubtitle(quarantine())).toBe(
      '600.4 GB kept in 805 folders · nothing is due for deleting yet'
    );
    const due = quarantine({ due: { folders: 3, bytes: 2 * GB }, nextDueAt: null });
    expect(quarantineStats(due, NOW)[1]).toEqual({
      n: '3',
      label: 'due for deleting now (2.0 GB)'
    });
    expect(quarantineSubtitle(due)).toBe(
      '600.4 GB kept in 805 folders · 3 folders are due for deleting (2.0 GB)'
    );
    // Never listed: nothing is made up.
    expect(quarantineSubtitle(quarantine({ listedAt: null }))).toBe(
      'The safety folder has not been listed yet'
    );
    expect(quarantineSubtitle(null)).toBe('');
    expect(
      quarantineStats(
        quarantine({ nextDueAt: NOW + 12 * DAY, deleted: { folders: 0, freedBytes: 0 } }),
        NOW
      )
    ).toEqual([
      { n: '805', label: 'batch folders kept (600.4 GB)' },
      { n: 'in 12 days', label: 'the next one is deleted' }
    ]);
  });

  it('gives Calibre’s trash in figures', () => {
    expect(trashStats(trash(), NOW)).toEqual([
      { n: '5', label: 'removed books (314.0 MB)' },
      { n: '2 days', label: 'since the oldest was removed' },
      { n: '13 days', label: 'until a removed book is deleted' }
    ]);
    const due = trash({
      folders: [
        folder({ due: 4, dueBytes: 2 * GB, oldest: NOW - 20 * DAY, deleted: 10, freed: GB }),
        folder({ folder: 'f', entries: 2, bytes: GB, oldest: null })
      ]
    });
    expect(trashStats(due, NOW)).toEqual([
      { n: '5', label: 'removed books (314.0 MB)' },
      { n: '2', label: 'removed formats (1.0 GB)' },
      { n: '20 days', label: 'since the oldest was removed' },
      { n: '4', label: 'older than 15 days (2.0 GB)' },
      { n: '10', label: 'deleted so far (1.0 GB freed)' }
    ]);
  });

  it('gives the page’s row its sentence and its figure', () => {
    expect(keptRow(true, quarantine(), null)).toEqual({
      what: `A removed copy is kept in a safety folder for ${quarantine().keepDays} days, then deleted for good.`,
      figure: '600.4 GB kept'
    });
    // Not listed yet: no figure is made up.
    expect(keptRow(true, quarantine({ listedAt: null }), null).figure).toBe('');
    expect(keptRow(true, null, null).figure).toBe('');
    const other = keptRow(false, null, trash());
    expect(other.what).toContain(
      'Calibre’s own trash for this library: 5 removed books (314.0 MB)'
    );
    expect(other.figure).toBe('314.0 MB kept');
    // A set-aside folder is not the trash's own, and removed formats are not books.
    const mixed = keptRow(
      false,
      null,
      trash({
        folders: [
          folder({}),
          folder({ folder: 'f', entries: 2, bytes: GB, oldest: null }),
          folder({ folder: 'old-2026-11-30', entries: 1204, bytes: 88.1 * GB, oldest: null })
        ]
      })
    );
    expect(mixed.what).toContain('5 removed books');
    expect(keptRow(false, null, null)).toEqual({
      what: 'Calibre’s own trash for this library.',
      figure: ''
    });
    expect(keptRow(false, null, trash({ folders: [] })).figure).toBe('Nothing kept');
  });

  it('says why a library has fewer rows than the first one', () => {
    expect(fewerRowsWhy('Japanese', [])).toBeNull();
    expect(fewerRowsWhy('Japanese', ['titles', 'once'])).toEqual({
      lead: 'Fewer rows than Japanese, and why.',
      text: 'No “Shortened titles”: no title here had to be shortened. No “Finished one-time jobs”: the repair of converted books had nothing to repair here.'
    });
  });

  it('keeps the folders Calibre set aside apart, each with what it holds', () => {
    const s = trash({
      folders: [
        folder({}),
        folder({ folder: 'old-2026-11-30', entries: 1204, bytes: 88.1 * GB, oldest: null }),
        folder({ folder: 'old-b', entries: 1, bytes: GB, confirmedAt: 5, deleted: 3, freed: GB })
      ]
    });
    expect(trashOwn(s).map((f) => f.folder)).toEqual(['b']);
    expect(trashAside(s).map((f) => f.folder)).toEqual(['old-2026-11-30', 'old-b']);
    expect(asideLine(trashAside(s)[0])).toBe('1,204 books · 88.1 GB');
    expect(asideLine(trashAside(s)[1])).toBe(
      '1 book · 1.0 GB · 3 deleted so far (1.0 GB freed) · to delete'
    );
    // A set-aside folder is never counted with the trash's own books.
    expect(trashStats(s, NOW)[0]).toEqual({ n: '5', label: 'removed books (314.0 MB)' });
  });

  it('says the disk’s state in the panel’s last line', () => {
    expect(diskHint(diskLine(trash().disk))).toBe(
      'Disk: last write took 0.2 s. Deleting waits whenever the disk is slow or a parity check runs.'
    );
    const parity = diskLine({
      ...trash().disk,
      parity: { state: 'running', action: 'check P', percent: 12.6 }
    });
    expect(diskHint(parity)).toBe(
      'Disk: last write took 0.2 s · parity check running at 12 %. Deleting waits whenever the disk is slow or a parity check runs.'
    );
    expect(diskHint(diskLine({ ...trash().disk, error: 'cannot read /proc' }))).toBe(
      'Disk state: cannot read /proc. Deleting waits whenever the disk is slow or a parity check runs.'
    );
    expect(diskHint(null)).toBe('');
  });
});

describe('a shortened title', () => {
  it('says how it was shortened and by which step', () => {
    expect(titleFitHow({ step: 'cut', rules: ['clean', 'label', 'cut'] })).toBe('Cut with …');
    expect(titleFitHow({ step: 'shortened', rules: ['wave-subtitle'] })).toBe(
      'Shortened: subtitle dropped'
    );
    expect(titleFitHow({ step: 'shortened', rules: ['clean', 'colon-subtitle'] })).toBe(
      'Shortened: subtitle dropped'
    );
    expect(titleFitHow({ step: 'shortened', rules: ['bonus-note'] })).toBe(
      'Shortened: label dropped'
    );
    expect(titleFitHow({ step: 'shortened', rules: ['label', 'wave-subtitle'] })).toBe(
      'Shortened: subtitle and label dropped'
    );
    expect(titleFitHow({ step: 'shortened', rules: ['clean'] })).toBe('Shortened');
    expect(titleFitBy({ stage: 0, state: 'added' })).toBe('when the book was added');
    expect(titleFitBy({ stage: 2, state: 'applied' })).toBe('by details from the book’s own file');
    expect(titleFitBy({ stage: 4, state: 'proposed' })).toBe(
      'by details from the stores · not written yet'
    );
    expect(titleFitBy({ stage: 5, state: 'undone' })).toBe('by genres and tags · undone');
  });
});

describe('the alert of a failing safety check', () => {
  it('says what is wrong, not the check’s name', () => {
    const one = check({ name: 'sidecar_online' });
    expect(failedChecksText([one])).toBe(
      'A safety check failed: the helper that writes to Calibre is not running.'
    );
    expect(failedChecksText([check({ name: 'content_server' }), one])).toBe(
      '2 safety checks failed, the first: Calibre cannot be reached.'
    );
    // Every named check has its sentence; one not listed is named by its own label.
    expect(Object.keys(CHECK_FAILING).sort()).toEqual(Object.keys(CHECK_NAMES).sort());
    expect(checkFailing(check({ name: 'new_check', label: 'Something new' }))).toBe(
      'the check “Something new” did not pass'
    );
    expect(failedChecksText([])).toBe('');
  });
});
