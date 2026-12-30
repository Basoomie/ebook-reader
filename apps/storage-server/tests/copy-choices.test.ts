import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { classifyArrivals, type ClassifyInput } from '../src/cleanup/audio/arrivals-classify';
import { audioCopyReason } from '../src/cleanup/audio/copy-reasons';
import { releaseHeld, reopenSkippedStep } from '../src/cleanup/arrivals/choices';
import { namesFromFile } from '../src/cleanup/arrivals/run';
import { copyReason } from '../src/cleanup/arrivals/reasons';
import { migrateCleanup } from '../src/cleanup/cleanup-db';

const verdict = (keep: string | null, by: string, names: string[] = []) => ({
  newKey: -1,
  otherKey: 7,
  cls: 'duplicate',
  keep,
  best: {
    keep: null,
    by,
    reason: 'r',
    measures: names.map((name) => ({ name, winner: 'tradeoff', detail: '' })),
  },
});

describe('files skipped before the user’s rules of 2026-12-30', () => {
  it('asks about each-better, adds another edition, leaves a beaten copy, and looks once', () => {
    const db = new Database(':memory:');
    migrateCleanup(db);
    const add = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, dev, ino, first_seen_at,
         seen_at, kind, format, outcome, calibre_id, facts_json)
       VALUES ('p', ?, 1, 1, 1, ?, 1, 1, 'epub', 'epub', 'duplicate', 7, ?)`,
    );
    const put = (name: string, ino: number, ...v: unknown[]) =>
      add.run(name, ino, JSON.stringify({ compared: true, verdicts: v }));
    put('each', 1, verdict(null, 'tradeoff', ['images', 'cover']));
    put('edition', 2, verdict(null, 'tradeoff', ['artwork']));
    put('beaten', 3, verdict('other', 'tie'), verdict(null, 'tradeoff', ['images']));
    const step = () =>
      reopenSkippedStep(db, {
        libraryId: 'lib',
        runId: 1,
        pairKeys: ['p'],
        books: new Map([[7, { uuid: 'u7', title: 'T' }]]),
      });
    expect(step()).toEqual({ done: true, asked: 1, added: 1 });
    expect(step()).toEqual({ done: true, asked: 0, added: 0 });
    expect(
      db.prepare('SELECT rel_path, outcome FROM calibre_arrival_files ORDER BY id').all(),
    ).toEqual([
      { rel_path: 'each', outcome: 'better_review' },
      { rel_path: 'edition', outcome: 'new' },
      { rel_path: 'beaten', outcome: 'duplicate' },
    ]);
    expect(db.prepare('SELECT kind, calibre_id FROM calibre_arrival_reviews').all()).toEqual([
      { kind: 'better_copy', calibre_id: 7 },
    ]);
  });
});

describe('why a copy was not added', () => {
  it('lets a better copy held for your reading data through, once', () => {
    const db = new Database(':memory:');
    migrateCleanup(db);
    const file = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, detail)
       VALUES ('p', ?, 1, 1, 1, 1, 'epub', 'better_review', ?)`,
    );
    const review = db.prepare(
      `INSERT INTO calibre_arrival_reviews (review_key, kind, file_id, calibre_id, calibre_uuid, detail_json, run_id, created_at)
       VALUES (?, 'better_copy', ?, 7, 'u7', ?, 1, 1)`,
    );
    for (const [rel, cls] of [
      ['better', 'duplicate'],
      ['unsure', 'review'],
    ]) {
      const id = file.run(rel, 'Better than Calibre book 7, which has your reading data');
      review.run(rel, id.lastInsertRowid, JSON.stringify({ pair: { cls } }));
    }
    const o = { runId: 2, pairKeys: ['p'], books: new Map([[7, { uuid: 'u7' }]]) };
    expect(releaseHeld(db, o)).toBe(1);
    expect(releaseHeld(db, o)).toBe(0);
    expect(
      db.prepare('SELECT rel_path, outcome FROM calibre_arrival_files ORDER BY id').all(),
    ).toEqual([
      { rel_path: 'better', outcome: 'better' },
      { rel_path: 'unsure', outcome: 'better_review' },
    ]);
    expect(db.prepare('SELECT review_key FROM calibre_arrival_reviews').all()).toEqual([
      { review_key: 'unsure' },
    ]);
    db.close();
  });

  it('reads a title and author from a file name, never a sentence as a name', () => {
    expect(namesFromFile('[谷川流] 涼宮ハルヒ劇場')).toEqual({
      title: '涼宮ハルヒ劇場',
      author: '谷川流',
    });
    expect(namesFromFile('[話すとなると、ためらうのである] 犯人は二人')).toEqual({
      title: '犯人は二人',
      author: null,
    });
    expect(namesFromFile('犯人は二人')).toEqual({ title: '犯人は二人', author: null });
  });

  it('names the reason for books and audiobooks', () => {
    const row = (best: unknown) => ({
      outcome: 'duplicate',
      calibre_id: 7,
      detail: '',
      best: JSON.stringify(best),
    });
    expect(copyReason(row({ by: 'tie', measures: [] })).reason).toBe('tied');
    expect(
      copyReason(row({ by: 'measures', measures: [{ name: 'cover', winner: 'b' }] })).why,
    ).toBe('Same text, and your copy has a bigger cover.');
    expect(audioCopyReason('identical', []).reason).toBe('identical');
    expect(audioCopyReason('duplicate', [{ rule: 'tie' }]).reason).toBe('tied');
    expect(audioCopyReason('duplicate', [{ rule: 5 }]).why).toContain('bitrate');
  });
});

describe('audiobooks: Keep both', () => {
  it('links the new copy beside the library’s', () => {
    const copy = (key: string, fileId: number) => ({
      id: fileId,
      key,
      bookKey: 'b',
      kind: 'file' as const,
      fileIds: [fileId],
      ai: false,
      excluded: false,
      group: null,
    });
    const file = (id: number, root: 'torrents' | 'library') => ({
      id,
      root,
      rel: `f${id}`,
      size: 1,
      mtimeMs: 0,
      dev: 1,
      ino: id,
      sha: null,
      startOk: true,
      endOk: true,
    });
    const input: ClassifyInput = {
      units: [{ key: 'u', name: 'n', copyKeys: ['have', 'new'] }],
      copies: new Map([
        ['have', copy('have', 1)],
        ['new', copy('new', 2)],
      ]) as ClassifyInput['copies'],
      files: new Map([
        [1, file(1, 'library')],
        [2, file(2, 'torrents')],
      ]),
      decisions: new Map(),
      baseline: new Set(),
      present: new Set(['1']),
      everLinked: new Set(),
      addAnyway: new Set(),
      keepBoth: new Set(['new']),
      readerMade: new Set(),
      now: 10_000,
      settleMs: 0,
    };
    expect(classifyArrivals(input).outcomes[0]).toMatchObject({ outcome: 'new', link: ['new'] });
  });
});
