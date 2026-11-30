/**
 * Ids of another volume (wrong-volume/): the rules on real cases from the measurement
 * (2026-11-30, openBD's records of the libraries' ISBNs) and the pass end to end on a cleanup.db,
 * a stand-in for stage 4's snapshot and the real fetch queue.
 */
import type Database from 'better-sqlite3';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import type { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { openbdRequest, openbdRequestIsbns } from '../src/cleanup/wrong-volume/openbd';
import { WrongVolumePass, isbn13Of } from '../src/cleanup/wrong-volume/pass';
import {
  bookNumber,
  followedWrong,
  judgeIsbn,
  parseOpenbd,
} from '../src/cleanup/wrong-volume/rules';
import { allowedUrl } from '../../cleanup-fetch/src/hosts';
import { makeTempDir } from './helpers/spawn-server';

describe('ids of another volume: the rules (real cases)', () => {
  const j = (title: string, series: string, record: string | null) =>
    judgeIsbn({ title, series }, record === null ? null : { title: record });

  it('another volume of the series is wrong', () => {
    // 幼なじみが絶対に負けないラブコメ 1 held volume 7's ISBN (found in the store-links spot check).
    expect(
      j(
        '幼なじみが絶対に負けないラブコメ',
        '幼なじみが絶対に負けないラブコメ',
        '幼なじみが絶対に負けないラブコメ. 7',
      ),
    ).toMatchObject({
      verdict: 'wrong',
      bookNumber: 1,
      recordNumber: 7,
    });
    expect(j('狼と香辛料IX 対立の町＜下＞', '狼と香辛料', '狼と香辛料. 19').verdict).toBe('wrong');
    expect(
      j('神さまのいない日曜日IX【電子特別版】', '神さまのいない日曜日', '神さまのいない日曜日 2')
        .verdict,
    ).toBe('wrong');
    // Ep./vol./Day numbers after 「. 」.
    expect(
      j(
        '86─エイティシックス─Ep.9 ─ヴァルキリィ・ハズ・ランデッド─',
        '86─エイティシックス─',
        '86-エイティシックス-. Ep.13',
      ).verdict,
    ).toBe('wrong');
  });

  it('the same volume is right', () => {
    expect(
      j('エロマンガ先生(9) 紗霧の新婚生活', 'エロマンガ先生', 'エロマンガ先生. 9').verdict,
    ).toBe('right');
    expect(
      j(
        'サクラダリセット6 BOY, GIRL and ──',
        'サクラダリセット',
        'サクラダリセット. 6 (BOY, GIRL and-)',
      ).verdict,
    ).toBe('right');
  });

  it('never wrong from a set record or a record that prints the book’s own number', () => {
    // NDL's set record: 9784048668859 is キノの旅 9.
    expect(
      j('キノの旅IX the Beautiful World', 'キノの旅', 'キノの旅 : the beautiful world [1]'),
    ).toMatchObject({
      verdict: 'unknown',
      why: 'a set record',
    });
    // 「第3夜2」 is the book's own volume 2 of 第三夜.
    expect(j('カラダ探し 第三夜 2', 'カラダ探し', 'カラダ探し 第3夜2').verdict).not.toBe('wrong');
    // 「第二の職業…3」: the subtitle's 二 is not the volume.
    expect(
      j(
        '転生賢者の異世界ライフ3 ～第二の職業を得て、世界最強になりました～',
        '転生賢者の異世界ライフ',
        '転生賢者の異世界ライフ : 第二の職業を得て、世界最強になりました 3',
      ).verdict,
    ).not.toBe('wrong');
  });

  it('can’t be told without a record, a book number or a record number', () => {
    expect(j('X物語2', 'X物語', null).why).toBe('not in openBD');
    expect(bookNumber('Y外伝', 'X物語')).toBeNull();
    expect(j('Y外伝', 'X物語', 'X物語. 3').verdict).toBe('unknown');
    expect(j('X物語2', 'X物語', 'まったく別の本').verdict).toBe('unknown');
  });

  it('an id followed the wrong ISBN only when its record is that same wrong volume', () => {
    expect(
      followedWrong('幼なじみが絶対に負けないラブコメ7', '幼なじみが絶対に負けないラブコメ', 7, 1),
    ).toBe(true);
    expect(
      followedWrong('幼なじみが絶対に負けないラブコメ1', '幼なじみが絶対に負けないラブコメ', 7, 1),
    ).toBe(false);
    expect(
      followedWrong('幼なじみが絶対に負けないラブコメ3', '幼なじみが絶対に負けないラブコメ', 7, 1),
    ).toBe(false);
    expect(followedWrong(null, 'X', 7, 1)).toBe(false);
  });

  it('reads openBD’s answer and builds its request', () => {
    const recs = parseOpenbd(
      JSON.stringify([
        { summary: { isbn: '9784000000017', title: 'X. 1', series: '電撃文庫' } },
        null,
      ]),
    );
    expect([...recs.values()]).toEqual([
      { isbn: '9784000000017', title: 'X. 1', label: '電撃文庫', publisher: null },
    ]);
    expect(parseOpenbd('not json').size).toBe(0);
    const r = openbdRequest(['9784000000031', '9784000000017', '9784000000017'], -4);
    expect(r).toMatchObject({
      site: 'openbd',
      method: 'POST',
      body: 'isbn=9784000000017,9784000000031',
    });
    expect(openbdRequestIsbns(r.body ?? null)).toEqual(['9784000000017', '9784000000031']);
    expect(allowedUrl(r.url)).not.toBeNull();
    expect(isbn13Of('4-04-866885-0')).toBe('9784048668859');
    expect(isbn13Of('978-4-04-866885-9')).toBe('9784048668859');
    expect(isbn13Of('B07SGP24NP')).toBeNull();
  });
});

const LIB = 'L';
const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

describe('ids of another volume: the pass', () => {
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);

  type B = {
    uuid: string;
    id: number;
    title: string;
    series: string | null;
    ids: Record<string, string>;
  };
  // X 1 holds volume 3's ISBN and the Natively page stage 4 found by it (volume 3's); X 2 holds
  // its own; X 3's ISBN openBD doesn't know; Y 1 (no number its title prints) is never asked;
  // Z 2 holds another volume's ISBN but its identifiers are yours.
  const BOOKS: B[] = [
    {
      uuid: 'x1',
      id: 1,
      title: 'X物語',
      series: 'X物語',
      ids: { isbn: '9784000000031', natively: 'nat3', bookmeter: 'm1' },
    },
    { uuid: 'x2', id: 2, title: 'X物語2', series: 'X物語', ids: { isbn: '9784000000024' } },
    { uuid: 'x3', id: 3, title: 'X物語3', series: 'X物語', ids: { isbn: '9784000000999' } },
    { uuid: 'y1', id: 4, title: 'Y外伝', series: 'X物語', ids: { isbn: '9784000000055' } },
    { uuid: 'z2', id: 5, title: 'Z物語2', series: 'Z物語', ids: { isbn: '9784000000062' } },
  ];
  const OPENBD: Record<string, string> = {
    '9784000000031': 'X物語. 3',
    '9784000000024': 'X物語. 2',
    '9784000000055': 'X物語. 5',
    '9784000000062': 'Z物語. 4',
  };
  const snapshot = () => ({
    books: new Map(
      BOOKS.map((b) => [
        b.id,
        {
          uuid: b.uuid,
          calibreId: b.id,
          title: b.title,
          authors: ['作者'],
          identifiers: { ...b.ids },
        },
      ]),
    ),
  });
  const analysis = {
    loadSnapshot: () => snapshot(),
    snapshotStamp: () => 1,
    snapshotBook: (_l: string, u: string) =>
      snapshot().books.get(BOOKS.find((b) => b.uuid === u)?.id ?? -1) ?? null,
    calibreExtras: (_l: string, id: number) => {
      const b = BOOKS.find((x) => x.id === id);
      return b ? { series: b.series, seriesIndex: null, comments: null } : null;
    },
  } as unknown as Stage4Analysis;

  beforeEach(() => {
    dir = makeTempDir('wrong-volume-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'z2', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    // Natively's own pages (stage 4's sitemap index): nat3 is volume 3.
    db.prepare(
      `INSERT INTO natively_books (natively_id, url, title, listed_at) VALUES ('nat3', 'https://learnnatively.com/book/nat3/', 'X物語 3', 1)`,
    ).run();
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    asked = 0;
  });
  afterEach(() => db.close());

  const makePass = () =>
    new WrongVolumePass({
      db,
      analysis,
      queue: q,
      batches: {
        plan: async (_lib: string, o: { analysisId: string }) => {
          const n = (
            db
              .prepare(
                `SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id = ? AND state = 'proposed'`,
              )
              .get(o.analysisId) as { n: number }
          ).n;
          if (!n) return { batch: null, reason: 'Nothing left to write' };
          db.prepare(`UPDATE proposed_changes SET state = 'applied' WHERE analysis_id = ?`).run(
            o.analysisId,
          );
          return { batch: { id: 'b1' }, reason: null };
        },
      } as never,
      libraryId: LIB,
      writeWait: () => null,
    });

  let asked = 0;
  /** The fetcher: openBD (an older fetcher never gets these requests). */
  const fetchAll = (version = '1.8.0') => {
    for (let i = 0; i < 20; i++) {
      const got = q.claim(tick(), 0, version).requests;
      if (!got.length) return;
      for (const c of got) {
        asked++;
        const isbns = /isbn=([^&]*)/.exec(c.body ?? '')?.[1].split(',') ?? [];
        const body = JSON.stringify(
          isbns.map((x) => (OPENBD[x] ? { summary: { isbn: x, title: OPENBD[x] } } : null)),
        );
        q.report(c.id, c.leaseToken, answer(body), clock);
      }
    }
  };
  const run = async (p: WrongVolumePass, until: (phase: string) => boolean, version?: string) => {
    for (let i = 0; i < 500; i++) {
      if (until(p.state().progress.phase)) return;
      const r = await p.step();
      if (r === 'idle') return;
      if (r === 'wait') fetchAll(version);
    }
  };

  it('takes off another volume’s ISBN and the Natively id that followed it; checks and writes', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    expect(asked).toBe(1);
    expect(p.state().progress.select).toMatchObject({ judgeable: 3, yours: 1 });
    expect(
      db
        .prepare(
          `SELECT calibre_uuid, verdict, record_number, why, removals_json FROM wrong_volume_books ORDER BY calibre_uuid`,
        )
        .all(),
    ).toEqual([
      {
        calibre_uuid: 'x1',
        verdict: 'wrong',
        record_number: 3,
        why: 'the record is volume 3',
        removals_json: JSON.stringify({ isbn: '9784000000031', natively: 'nat3' }),
      },
      {
        calibre_uuid: 'x2',
        verdict: 'right',
        record_number: 2,
        why: 'the same volume',
        removals_json: null,
      },
      {
        calibre_uuid: 'x3',
        verdict: 'unknown',
        record_number: null,
        why: 'not in openBD',
        removals_json: null,
      },
    ]);
    const props = db
      .prepare(
        `SELECT calibre_uuid, new_json, evidence_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1'`,
      )
      .all() as { calibre_uuid: string; new_json: string; evidence_json: string }[];
    expect(
      props.map((r) => [
        r.calibre_uuid,
        JSON.parse(r.new_json),
        JSON.parse(r.evidence_json).removed,
      ]),
    ).toEqual([['x1', { bookmeter: 'm1' }, { isbn: '9784000000031', natively: 'nat3' }]]);
    expect(p.status()).toMatchObject({ spot: { size: 2, open: 2, passed: false } });
    expect(() => p.setMode('on')).toThrow(/spot check/);
    for (const s of p.listSpot()) p.setVerdict(s.book.uuid, s.key, 'right');
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    expect(
      db.prepare(`SELECT state FROM proposed_changes WHERE analysis_id = 'wrong-volume:1'`).all(),
    ).toEqual([{ state: 'applied' }]);
    // Every ISBN asked is kept (found or not), so the next run asks nothing.
    expect(db.prepare(`SELECT COUNT(*) AS n FROM openbd_records`).get()).toEqual({ n: 3 });
    p.again();
    await run(p, (ph) => ph === 'spot' || ph === 'done');
    expect(asked).toBe(1);
  });

  it('never undoes the user’s Undo, and leaves a book changed in Calibre since', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot');
    db.prepare(
      `UPDATE proposed_changes SET state = 'undone' WHERE analysis_id = 'wrong-volume:1'`,
    ).run();
    p.again();
    await run(p, (ph) => ph === 'spot' || ph === 'done');
    expect(
      db.prepare(`SELECT outcome FROM wrong_volume_books WHERE calibre_uuid = 'x1'`).get(),
    ).toEqual({
      outcome: 'undone',
    });
    // Renamed in Calibre to volume 3: the ISBN is its own now.
    const was = BOOKS[0].title;
    BOOKS[0].title = 'X物語3';
    db.prepare(`DELETE FROM proposed_changes`).run();
    try {
      p.again();
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(
        db.prepare(`SELECT verdict FROM wrong_volume_books WHERE calibre_uuid = 'x1'`).get(),
      ).toEqual({
        verdict: 'right',
      });
    } finally {
      BOOKS[0].title = was;
    }
  });

  it('an older fetcher never gets openBD’s requests', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'decide', '1.7.0');
    expect(asked).toBe(0);
    expect(p.state().progress.phase).toBe('ask');
  });
});
