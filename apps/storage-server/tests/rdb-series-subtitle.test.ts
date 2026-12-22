/**
 * Series from RanobeDB, rules 2 (2026-12-21): a number in the subtitle every entry of a series
 * carries is no volume's (魔王と聖女が導く冒険者ライフ ―魔法適性0だけど…― was written as volume 0),
 * and a look whose changes all wait for an EPUB still gets its spot check.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import {
  RDB_RULES_VERSION,
  RDB_SPOT_SIZE,
  RdbSeriesPass,
  emptyRdbProgress,
  type RdbProgress,
} from '../src/cleanup/rdb-series/pass';
import {
  RdbTally,
  decide,
  seriesSubtitle,
  withoutSeriesSubtitle,
  type RdbBook,
  type RdbList,
} from '../src/cleanup/rdb-series/rules';

const S = '魔王と聖女が導く冒険者ライフ';
const SUB = '―魔法適性0だけど極大魔力に覚醒しました―';
const list: RdbList = {
  sid: '11169',
  title: S,
  books: [
    { id: '29912', title: `${S} ${SUB}`, sort: 1 },
    { id: '30899', title: `${S}2 ${SUB}`, sort: 2 },
  ],
};
const hit = (bid: string) => ({ sid: '11169', bid, group: 'g' });
const v2: RdbBook = {
  uuid: 'v2',
  title: `${S}2 ${SUB}`,
  series: S,
  index: 2,
  hit: hit('30899'),
  authors: ['A'],
};
/** Volume 1 as the card wrote it on 2026-12-02: number 0, read from the subtitle. */
const v1: RdbBook = {
  uuid: 'v1',
  title: `${S} ${SUB}`,
  series: S,
  index: 0,
  hit: hit('29912'),
  authors: ['A'],
  wrote: { name: S, index: 0, fromName: null, fromIndex: null },
};
/** A second copy of volume 1 with no series (its 0 written full width). */
const copy: RdbBook = {
  uuid: 'copy',
  title: `${S} ―魔法適性０だけど極大魔力に覚醒しました―`,
  series: null,
  index: null,
  hit: hit('29912'),
  authors: ['A'],
};
const run = (books: RdbBook[], who: RdbBook, l = list) => {
  const t = new RdbTally();
  for (const b of books) t.add(b);
  return decide(who, t.library(), l);
};
const listOf = (...titles: string[]): RdbList => ({
  sid: 's',
  title: 'x',
  books: titles.map((title, i) => ({ id: String(i), title, sort: i + 1 })),
});

describe('the subtitle every entry of a series carries', () => {
  it('is found from its opening mark on, only when it holds a number', () => {
    expect(seriesSubtitle(list)).toBe(SUB);
    // A volume's own number or word before the shared words is not the subtitle's.
    expect(
      seriesSubtitle(
        listOf(
          'Only Sense Online 9 ―オンリーセンス・オンライン―',
          'Only Sense Online 19 ―オンリーセンス・オンライン―',
        ),
      ),
    ).toBeNull();
    expect(seriesSubtitle(listOf('ようこそ 2年生編1', 'ようこそ 3年生編1'))).toBeNull();
    expect(seriesSubtitle(listOf('X 1', 'X 11'))).toBeNull();
    expect(seriesSubtitle(listOf(`${S} ${SUB}`))).toBeNull();
    // One entry without it: no subtitle of the series.
    expect(seriesSubtitle(listOf(`${S} ${SUB}`, `${S}2 ${SUB}`, `${S} 外伝`))).toBeNull();
  });
  it('is set aside from a title whatever its spaces and width; other titles stay', () => {
    expect(withoutSeriesSubtitle(copy.title, SUB)).toBe(S);
    expect(withoutSeriesSubtitle(v2.title, SUB)).toBe(`${S}2`);
    expect(withoutSeriesSubtitle(`${S} 外伝`, SUB)).toBe(`${S} 外伝`);
    expect(withoutSeriesSubtitle(SUB, SUB)).toBe(SUB);
  });
});

describe('a number in the series’ subtitle is no volume’s', () => {
  it('the card’s own write of it goes to the book’s list place', () => {
    expect(run([v1, v2], v1)).toMatchObject({ outcome: 'onename', name: S, index: 1 });
  });
  it('volume 2 stays as it is', () => {
    expect(run([v1, v2], v2).outcome).toBe('same');
  });
  it('a copy with no series is never offered the subtitle’s number', () => {
    // While volume 1 sits on 0 the series' numbers don't follow the list: review, on 1.
    expect(run([v1, v2, copy], copy)).toMatchObject({ outcome: 'review', index: 1 });
    // Once volume 1 is on 1 it joins there.
    const fixed = { ...v1, index: 1, wrote: { ...v1.wrote!, index: 1 } };
    expect(run([fixed, v2, copy], copy)).toMatchObject({ outcome: 'join', name: S, index: 1 });
  });
  it('a 0 the card did not write, or that Calibre no longer holds as written, is left', () => {
    expect(run([{ ...v1, wrote: null }, v2], { ...v1, wrote: null }).outcome).toBe('same');
    const moved = { ...v1, index: 3 };
    expect(run([moved, v2], moved).outcome).toBe('same');
  });
  it('is left where no other book of the series sits on its list place, or one holds the place', () => {
    expect(run([v1], v1).outcome).toBe('same');
    const off = { ...v2, index: 5 };
    expect(run([v1, off], v1).outcome).toBe('same');
    const other: RdbBook = { uuid: 'o', title: `${S} 別の本`, series: S, index: 1, hit: null };
    expect(run([v1, v2, other], v1).outcome).toBe('same');
  });
});

describe('the spot check of a look whose changes wait for an EPUB', () => {
  const LIB = 'L';
  function setup(books: { uuid: string; epub: boolean; outcome: string }[]) {
    const db = new Database(':memory:');
    migrateCleanup(db);
    const put = db.prepare(
      `INSERT INTO rdb_series_books (library_id, calibre_uuid, calibre_id, title, tkey, cal_series, cal_index,
         sid, bid, grp, outcome, name, idx, why, proposed, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, 's', ?, 'g', ?, 'Series', ?, NULL, NULL, 1)`,
    );
    books.forEach((b, i) =>
      put.run(LIB, b.uuid, i + 1, `Series ${i + 1}`, `k${i}`, `b${i}`, b.outcome, i + 1),
    );
    const byUuid = new Map(books.map((b, i) => [b.uuid, { ...b, id: i + 1 }]));
    const pass = new RdbSeriesPass({
      db,
      libraryId: LIB,
      analysis: {
        loadSnapshot: () => undefined,
        snapshotBook: (_l: string, u: string) => {
          const b = byUuid.get(u);
          return b ? { calibreId: b.id, uuid: u, filePath: b.epub ? `${u}.epub` : null } : null;
        },
        calibreExtras: () => ({ series: null, seriesIndex: null }),
      } as never,
      queue: {} as never,
      batches: {} as never,
      stage4Done: () => true,
      writeWait: () => null,
    });
    const p: RdbProgress = {
      ...emptyRdbProgress(1, LIB),
      phase: 'propose',
      rules: RDB_RULES_VERSION,
    };
    const inner = pass as unknown as {
      save(p: RdbProgress): void;
      proposeStep(st: unknown, p: RdbProgress): string;
      spotStep(st: unknown, p: RdbProgress): string;
    };
    for (let i = 0; i < 1000 && p.phase === 'propose'; i++) inner.proposeStep(pass.state(), p);
    if (p.phase === 'spot') inner.spotStep(pass.state(), p);
    inner.save(p);
    const open = () =>
      (db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes`).get() as { n: number }).n;
    return { db, pass, p, open };
  }

  it('is drawn from them: marked right, On is allowed, the rules are approved, nothing is proposed', () => {
    const { pass, p, open } = setup([
      { uuid: 'a', epub: false, outcome: 'join' },
      { uuid: 'b', epub: false, outcome: 'join' },
      { uuid: 'c', epub: false, outcome: 'move' },
    ]);
    expect(p.phase).toBe('spot');
    expect(p.propose).toMatchObject({ proposed: 0, noepub: 3 });
    expect(pass.spotCounts()).toMatchObject({ size: 3, open: 3 });
    expect(pass.spotWaiting()).toBe(3);
    expect(pass.listSpot().map((x) => x.book?.proposal)).toEqual(['noepub', 'noepub', 'noepub']);
    expect(() => pass.setMode('on')).toThrow(/spot check/);
    for (const u of ['a', 'b']) pass.setVerdict(u, 'right');
    expect(() => pass.setMode('on')).toThrow(/spot check/);
    pass.setVerdict('c', 'right');
    pass.setMode('on');
    expect(pass.state().mode).toBe('on');
    expect(pass.approvedRules()).toBe(RDB_RULES_VERSION);
    expect(open()).toBe(0);
  });
  it('one marked wrong keeps On refused', () => {
    const { pass } = setup([
      { uuid: 'a', epub: false, outcome: 'join' },
      { uuid: 'b', epub: false, outcome: 'join' },
    ]);
    pass.setVerdict('a', 'right');
    pass.setVerdict('b', 'wrong');
    expect(() => pass.setMode('on')).toThrow(/spot check/);
    expect(pass.approvedRules()).toBeNull();
  });
  it('the changes to write come first; the waiting ones only fill it up to its size', () => {
    const few = setup([
      { uuid: 'w', epub: true, outcome: 'onename' },
      { uuid: 'a', epub: false, outcome: 'join' },
      { uuid: 'b', epub: false, outcome: 'join' },
    ]);
    expect(few.open()).toBe(1);
    expect(few.pass.listSpot().map((x) => x.uuid)[0]).toBe('w');
    expect(few.pass.spotCounts().size).toBe(3);
    expect(few.pass.spotWaiting()).toBe(2);
    const many = setup([
      ...Array.from({ length: RDB_SPOT_SIZE + 5 }, (_, i) => ({
        uuid: `w${String(i).padStart(2, '0')}`,
        epub: true,
        outcome: 'join',
      })),
      { uuid: 'a', epub: false, outcome: 'join' },
    ]);
    expect(many.pass.spotCounts().size).toBe(RDB_SPOT_SIZE);
    expect(many.pass.spotWaiting()).toBe(0);
  });
  it('a look with nothing to change draws none, as before', () => {
    const { p, pass } = setup([{ uuid: 'a', epub: true, outcome: 'same' }]);
    expect(p.phase).toBe('done');
    expect(pass.spotCounts().size).toBe(0);
    expect(() => pass.setMode('on')).toThrow(/spot check/);
  });
});
