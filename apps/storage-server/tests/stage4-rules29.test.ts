/**
 * Stage-4 rules 29 (series audit rows 3 and 11): a book's store ids were held when the sources
 * named its series differently (〈小市民〉シリーズ vs 小市民シリーズ) though they agreed on its
 * volume, and when the file's title ended in 「。」 and the stores' didn't (このすば 3).
 */
import { describe, expect, it } from 'vitest';
import { evidenceStoreIds } from '../src/cleanup/stage4/proposals';
import { sameIdentity, type RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { cleanupRunner, makeAiCore } from './helpers/ai-env';
import { makeTempDir } from './helpers/spawn-server';

describe('sameIdentity', () => {
  it('equal titles are the same book', () => {
    expect(sameIdentity('春期限定いちごタルト事件', '春期限定いちごタルト事件')).toBe(true);
  });
  it('a trailing 「。」 on one side is set aside', () => {
    expect(
      sameIdentity(
        'この素晴らしい世界に祝福を! 3 よんでますよ、ダクネスさん。',
        'この素晴らしい世界に祝福を! 3 よんでますよ、ダクネスさん',
      ),
    ).toBe(true);
  });
  it('any other difference is another book', () => {
    expect(sameIdentity('ダクネスさん。', 'めぐみんさん')).toBe(false);
    expect(sameIdentity('作品 2', '作品 3')).toBe(false);
    expect(sameIdentity('。', '')).toBe(false);
    expect(sameIdentity(null, 'x')).toBe(false);
  });
});

const record = {
  amazon: { product: { asin: 'B000000001' } },
  ranobedb: { book: { id: 42 } },
  bookwalker: {},
} as unknown as RefRecord;
const decision = (ix: boolean, volumeSure: boolean, t = true): Stage4Decision =>
  ({
    values: { t: 'x', se: 'S', ix: 2, kind: 'full' },
    auto: { t, au: true, fmt: true, ix },
    trace: {
      amazonIdentified: true,
      ranobedbIdentified: true,
      volumeSure,
      cleaned: { file: 'x', amazon: null, ranobedb: null, bookwalker: null },
    },
  }) as unknown as Stage4Decision;
const ids = (d: Stage4Decision) =>
  Object.fromEntries(
    evidenceStoreIds(d, record, { t: 'x', se: 'S' }, null, null).filter(([, v]) => v != null),
  );

describe('the store-id gate', () => {
  it('a number not confirmed and no agreed volume keeps the ids out (as before)', () => {
    expect(ids(decision(false, false))).toEqual({});
  });
  it('the volume two sources agree on lets the ids in', () => {
    expect(ids(decision(false, true))).toEqual({ amazon_jp: 'B000000001', ranobedb: '42' });
  });
  it('never without a confirmed title', () => {
    expect(ids(decision(false, true, false))).toEqual({});
  });
});

describe('the store-id gate by kind', () => {
  const withKind = (kind: string) => {
    const d = decision(false, true);
    return { ...d, values: { ...d.values, kind } } as unknown as Stage4Decision;
  };
  it('a special edition of the volume takes its ids', () => {
    expect(ids(withKind('special edition'))).toEqual({ amazon_jp: 'B000000001', ranobedb: '42' });
  });
  it('a 合本, a sample or a bonus never takes them by the agreed volume', () => {
    for (const k of ['omnibus', 'sample', 'bonus']) expect(ids(withKind(k))).toEqual({});
  });
});

describe('the decide step reaches the books new-arrivals runs added (rules 29)', () => {
  it("decides the runs' books and converted books with the analysis's, never on lookups made under the converter's title", () => {
    const s = initCleanupDatabase(makeTempDir('r29-arrivals'));
    const db = s.db;
    const book = db.prepare(
      `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, 0, 1)`,
    );
    book.run('lib', 'own', 3, 'an1', 'proposed');
    book.run('lib', 'arr', 1, 'arrivals:7', 'proposed');
    book.run('lib', 'conv', 2, 'arrivals:23', 'proposed');
    book.run('lib', 'err', 4, 'arrivals:7', 'error');
    book.run('other', 'else', 5, 'arrivals:7', 'proposed');
    book.run('lib', 'conv2', 6, 'an1', 'proposed');
    // Looked up as "in": held out until it is looked up again under its own title.
    book.run('lib', 'conv-in', 7, 'arrivals:23', 'proposed');
    // Moved here from another library, still under that library's analysis.
    book.run('lib', 'conv-moved', 8, 'an-other', 'proposed');
    book.run('lib', 'moved', 9, 'an-other', 'proposed');
    const batch = Number(
      db
        .prepare(
          `INSERT INTO calibre_arrival_batches (library_id, kind, state, item_count, created_at, updated_at)
           VALUES ('lib', 'add', 'done', 2, 1, 1)`,
        )
        .run().lastInsertRowid,
    );
    for (const [n, uuid] of ['conv', 'conv2', 'conv-in', 'conv-moved'].entries()) {
      const unit = Number(
        db
          .prepare(
            `INSERT INTO calibre_arrival_units (pair_key, kind, rel_path, signature, first_seen_at, changed_at, seen_at, state, identify_json, created_at, updated_at)
             VALUES ('p', 'folder', ?, 's', 1, 1, 1, 'converted', '{}', 1, 1)`,
          )
          .run(`u${n}`).lastInsertRowid,
      );
      const f = Number(
        db
          .prepare(
            `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, unit_id)
             VALUES ('p', ?, 1, 1, 1, 1, 'epub', ?)`,
          )
          .run(`f${n}`, unit).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO calibre_arrival_batch_items (batch_id, file_id, position, state, calibre_id, calibre_uuid, updated_at)
         VALUES (?, ?, ?, 'added', ?, ?, 1)`,
      ).run(batch, f, n, n + 2, uuid);
    }
    const step = new Stage4Ai({
      db,
      libraryId: 'lib',
      runner: cleanupRunner(db, makeAiCore().core),
      analysis: {
        loadOnline: (_lib: string, uuid: string) => ({
          query: { title: uuid === 'conv-in' ? 'in' : '本' },
        }),
      } as never,
    });
    const p = { analysisId: 'an1', libraryId: 'lib', finishedAt: 1 };
    const books = (withArrivals: boolean) =>
      (
        step as unknown as {
          books(p: unknown, after: number, limit: number, w: boolean): { calibre_uuid: string }[];
        }
      )
        .books(p, 0, 100, withArrivals)
        .map((r) => r.calibre_uuid);
    expect(books(false)).toEqual(['own', 'conv2']);
    expect(books(true)).toEqual(['arr', 'conv', 'own', 'conv2', 'conv-moved']);
  });
});
