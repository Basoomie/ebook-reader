/**
 * English books part E: stage 4 On of an English library (stage4/en/write.ts): part D's changes
 * as stage-4 proposals under their own analysis, the store ids never given where another book
 * holds them, the spot check, and the planner called only once it passed.
 */
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { pauseField } from '../src/cleanup/stage2-gate';
import { updateStage } from '../src/cleanup/stages';
import type { En4Change, EnStage4 } from '../src/cleanup/stage4/en/analysis';
import {
  amazonSeriesDoubt,
  drawEn4Spot,
  en4IdUrl,
  en4Proposals,
  En4Write,
  seriesValue,
} from '../src/cleanup/stage4/en/write';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib-en';

describe('English books part E: proposals from part D’s changes (pure)', () => {
  const book = {
    uuid: 'u1',
    calibreId: 1,
    identifiers: { isbn: '9780000000001' },
    authorsNow: ['A'],
  };
  it('makes title, authors, series and one identifiers change of the ids it adds', () => {
    const changes: En4Change[] = [
      { field: 'title', old: 'x', new: 'The Title', from: 'file', review: false, why: null },
      {
        field: 'authors',
        old: 'A',
        new: 'Jane Doe & John Roe',
        from: 'records',
        review: true,
        why: 'w',
      },
      { field: 'series', old: null, new: 'Saga [2]', from: 'goodreads', review: false, why: null },
      { field: 'asin', old: null, new: 'B000AAA', from: 'amazon', review: false, why: null },
      { field: 'goodreads', old: null, new: '123', from: 'goodreads', review: false, why: null },
      {
        field: 'isbn',
        old: '9780000000001',
        new: '9780000000002',
        from: 'ol',
        review: true,
        why: 'another',
      },
    ];
    const r = en4Proposals(book, changes, null, () => null);
    const by = (f: string) => r.rows.filter((x) => x.field === f);
    expect(by('title')[0]).toMatchObject({ new: 'The Title', auto: true });
    expect(by('authors')[0]).toMatchObject({
      new: ['Jane Doe', 'John Roe'],
      auto: false,
      why: 'w',
    });
    expect(by('series')[0]).toMatchObject({ new: { name: 'Saga', index: 2 }, auto: true });
    const ids = by('identifiers');
    expect(ids).toHaveLength(2);
    const auto = ids.find((x) => x.auto)!;
    expect(auto.new).toEqual({ isbn: '9780000000001', amazon: 'B000AAA', goodreads: '123' });
    expect(auto.evidence.added).toEqual({ amazon: 'B000AAA', goodreads: '123' });
    const rev = ids.find((x) => !x.auto)!;
    expect(rev.new).toEqual({ isbn: '9780000000002' });
  });

  it('takes the decided author list when it is the change', () => {
    const r = en4Proposals(
      book,
      [
        {
          field: 'authors',
          old: 'A',
          new: 'Simon & Schuster Kids',
          from: 'f',
          review: false,
          why: null,
        },
      ],
      { authors: { authors: ['Simon & Schuster Kids'], from: 'f' } } as never,
      () => null,
    );
    expect(r.rows[0].new).toEqual(['Simon & Schuster Kids']);
  });

  it('sends an id another book holds to review, and leaves out a paused one', () => {
    const changes: En4Change[] = [
      { field: 'asin', old: null, new: 'B1', from: 'amazon', review: false, why: null },
      { field: 'goodreads', old: null, new: '9', from: 'goodreads', review: false, why: null },
    ];
    const r = en4Proposals(book, changes, null, (kind) =>
      kind === 'amazon' ? { why: 'held', leaveOut: false } : { why: 'paused', leaveOut: true },
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      auto: false,
      why: 'held',
      new: { isbn: '9780000000001', amazon: 'B1' },
    });
    expect(r.held.map((h) => h.why)).toEqual(['held', 'paused']);
  });

  it('holds a series Amazon names or numbers otherwise (the rehearsal’s cases)', () => {
    // Beneath the Mask of Sanity: Goodreads' "The Bentley Books Book", Amazon's title says otherwise.
    const bentley = [
      {
        record: {
          source: 'amazon-dp',
          title: 'Beneath the Mask of Sanity (The Bentley Books Book 1)',
          series: '',
        },
      },
      { record: { source: 'goodreads', series: 'The Bentley Books Book', number: '1' } },
    ];
    expect(amazonSeriesDoubt('The Bentley Books Book', 1, bentley)).toBe(
      'Amazon names the series The Bentley Books',
    );
    expect(amazonSeriesDoubt('The Bentley Books', 1, bentley)).toBeNull();
    // Master Your Beliefs: Amazon's series field 7, its own title Book 8.
    const mastery = [
      {
        record: {
          source: 'amazon-dp',
          series: 'Mastery Series',
          number: '7',
          title: 'Master Your Beliefs (Mastery Series Book 8)',
        },
      },
    ];
    expect(amazonSeriesDoubt('Mastery', 7, mastery)).toBe('Amazon numbers it 8');
    // Spelling forms only, and Goodreads alone, never hold it.
    expect(
      amazonSeriesDoubt('Kunon the Sorcerer Can See', 3, [
        {
          record: {
            source: 'amazon-dp',
            series: 'Kunon the Sorcerer Can See (Light Novels)',
            number: '3',
          },
        },
      ]),
    ).toBeNull();
    expect(
      amazonSeriesDoubt('The Three-Body Problem', 1, [
        {
          record: {
            source: 'amazon-dp',
            series: 'The Three-Body Problem',
            number: '1',
            title: 'The Three-Body Problem (The Three-Body Problem Series Book 1)',
          },
        },
        { record: { source: 'goodreads', series: "Remembrance of Earth's Past", number: '1' } },
      ]),
    ).toBeNull();
    // A held series goes to review with Amazon's word.
    const r = en4Proposals(
      book,
      [
        {
          field: 'series',
          old: null,
          new: 'Mastery [7]',
          from: 'amazon-dp',
          review: false,
          why: null,
        },
      ],
      null,
      () => null,
      mastery,
    );
    expect(r.rows[0]).toMatchObject({ auto: false, why: 'Amazon numbers it 8' });
    expect(r.seriesHeld).toBe(true);
  });

  it('reads part D’s series form and the spot pages', () => {
    expect(seriesValue('A [3]')).toEqual({ name: 'A', index: 3 });
    expect(seriesValue('A [2.5]')).toEqual({ name: 'A', index: 2.5 });
    expect(seriesValue('A []')).toEqual({ name: 'A', index: null });
    expect(seriesValue('no number')).toBeNull();
    expect(en4IdUrl('amazon', 'B1')).toBe('https://www.amazon.com/dp/B1');
    expect(en4IdUrl('goodreads', '9')).toBe('https://www.goodreads.com/book/show/9');
  });

  it('draws in turn across the kinds, the same each time', () => {
    const c = [
      ...Array.from({ length: 30 }, (_, i) => ({ uuid: `a${i}`, kind: 'amazon', value: `A${i}` })),
      ...Array.from({ length: 5 }, (_, i) => ({ uuid: `g${i}`, kind: 'goodreads', value: `${i}` })),
      ...Array.from({ length: 30 }, (_, i) => ({ uuid: `i${i}`, kind: 'isbn', value: `${i}` })),
    ];
    const d = drawEn4Spot(c, 20, 's');
    expect(d).toHaveLength(20);
    expect(d.filter((x) => x.kind === 'goodreads')).toHaveLength(5);
    expect(d.slice(0, 3).map((x) => x.kind)).toEqual(['amazon', 'goodreads', 'isbn']);
    expect(drawEn4Spot(c, 20, 's')).toEqual(d);
  });
});

describe('English books part E: the On path on a cleanup database', () => {
  function setup() {
    const s = initCleanupDatabase(makeTempDir('en4-write'));
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    const calibre: Record<
      string,
      { identifiers: Record<string, string>; authors: string[]; title: string }
    > = {
      u1: { identifiers: {}, authors: ['A'], title: 'One' },
      u2: { identifiers: {}, authors: ['B'], title: 'Two' },
      u3: { identifiers: { amazon: 'B-HELD' }, authors: ['C'], title: 'Three' },
    };
    const put = (uuid: string, id: number, changes: En4Change[]) =>
      db
        .prepare(
          `INSERT INTO en4_books (library_id, calibre_uuid, calibre_id, state, decision_json, changes_json, updated_at)
           VALUES (?, ?, ?, 'decided', '{}', ?, 0)`,
        )
        .run(LIB, uuid, id, JSON.stringify(changes));
    const id = (field: 'asin' | 'goodreads' | 'isbn', v: string): En4Change => ({
      field,
      old: null,
      new: v,
      from: 'x',
      review: false,
      why: null,
    });
    put('u1', 1, [
      id('asin', 'B-ONE'),
      id('goodreads', '11'),
      { field: 'title', old: 'One', new: 'One!', from: 'f', review: false, why: null },
    ]);
    // u2 would take the Amazon id u3 holds; its Goodreads id is its own.
    put('u2', 2, [id('asin', 'B-HELD'), id('goodreads', '22')]);
    put('u3', 3, []);
    updateStage(db, LIB, 4, {
      progress: {
        libraryId: LIB,
        phase: 'done',
        finishedAt: 100,
        en4ai: { runId: 'r', phase: 'done', finishedAt: 200 },
      },
    });
    const en4 = {
      progress: () => ({ libraryId: LIB, phase: 'done', finishedAt: 100 }),
      needsWork: () => false,
      readBooks: async () => {},
      calibreNow: (u: string) => ({
        title: calibre[u].title,
        authors: calibre[u].authors,
        series: null,
        seriesIndex: null,
        publisher: null,
        identifiers: calibre[u].identifiers,
        illustrators: null,
      }),
      identifierHolders: () => {
        const m = new Map<string, Set<string>>();
        for (const [u, c] of Object.entries(calibre))
          for (const [k, v] of Object.entries(c.identifiers))
            m.set(`${k}\n${v.toLowerCase()}`, new Set([u]));
        return m;
      },
      labelsFile: () => null,
    } as unknown as EnStage4;
    const planned: string[] = [];
    const w = new En4Write({
      db,
      libraryId: LIB,
      en4,
      aiDone: () => true,
      plan: async (_lib, o) => {
        planned.push(o.analysisId);
        return { batch: null, reason: null };
      },
    });
    return { db, w, planned };
  }

  it('proposes, draws the spot check and writes only after it passed', async () => {
    const { db, w, planned } = setup();
    expect(w.needsPropose()).toBe(true);
    const p = await w.propose();
    expect(p?.analysisId).toBe(`en4:${LIB}:1`);
    expect(w.needsPropose()).toBe(false);
    const rows = db
      .prepare(
        `SELECT calibre_uuid, field, class, new_json, review_reason FROM proposed_changes WHERE stage = 4 ORDER BY id`,
      )
      .all() as {
      calibre_uuid: string;
      field: string;
      class: string;
      new_json: string;
      review_reason: string | null;
    }[];
    // u1: its two ids in one automatic change, and the title; u2: the held id to review, its own
    // Goodreads id automatic.
    expect(rows.map((r) => `${r.calibre_uuid} ${r.field} ${r.class}`)).toEqual([
      'u1 title auto',
      'u1 identifiers auto',
      'u2 identifiers review',
      'u2 identifiers auto',
    ]);
    expect(rows[2].review_reason).toMatch(/Another book/);
    expect(JSON.parse(rows[3].new_json)).toEqual({ goodreads: '22' });
    expect(p?.held.elsewhere).toBe(1);
    // The spot check: the three ids added automatically (none labeled).
    expect(w.spotCounts()).toEqual({ size: 3, right: 0, wrong: 0, open: 3 });
    expect(w.spotPassed()).toBe(false);
    expect((await w.write()).reason).toMatch(/spot check/);
    expect(planned).toEqual([]);
    for (const s of w.listSpot()) w.setVerdict(s.uuid, s.kind, 'right');
    expect(w.spotPassed()).toBe(true);
    await w.write();
    expect(planned).toEqual([`en4:${LIB}:1`]);
    // A wrong mark closes it again.
    const one = w.listSpot()[0];
    w.setVerdict(one.uuid, one.kind, 'wrong');
    expect(w.spotPassed()).toBe(false);
  });

  it('proposes again after a new pause, keeping the marks of ids still proposed', async () => {
    const { db, w } = setup();
    await w.propose();
    for (const s of w.listSpot()) w.setVerdict(s.uuid, s.kind, 'right');
    pauseField(db, LIB, 4, 'asin', 'gate', 'below', 1);
    expect(w.needsPropose()).toBe(true);
    const p = await w.propose();
    expect(p?.analysisId).toBe(`en4:${LIB}:2`);
    expect(p?.held.paused).toBe(2);
    // Only the Goodreads ids are left in the check, still marked.
    expect(w.listSpot().map((s) => [s.kind, s.verdict])).toEqual([
      ['goodreads', 'right'],
      ['goodreads', 'right'],
    ]);
    const n = db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = 4`).get() as {
      n: number;
    };
    expect(n.n).toBe(3);
  });

  it('counts a change of a field that is yours apart, never as one it would write', async () => {
    // Live 2026-12-07: book 203's identifiers were the user's; the trigger skipped its automatic
    // row, but the card said "Would write 433" with 432 left.
    const { db, w } = setup();
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since)
       VALUES (?, 'u1', 'identifiers', '{}', 'edit', 1)`,
    ).run(LIB);
    const p = await w.propose();
    const states = db
      .prepare(
        `SELECT calibre_uuid, field, state FROM proposed_changes WHERE stage = 4 ORDER BY id`,
      )
      .all() as { calibre_uuid: string; field: string; state: string }[];
    expect(states.map((r) => `${r.calibre_uuid} ${r.field} ${r.state}`)).toEqual([
      'u1 title proposed',
      'u1 identifiers skipped',
      'u2 identifiers proposed',
      'u2 identifiers proposed',
    ]);
    expect(p?.auto).toEqual({ title: 1, identifiers: 1 });
    expect(p?.review).toEqual({ identifiers: 1 });
    expect(p?.held.yours).toBe(1);
    expect(p?.books).toBe(2);
    expect(w.progress()?.auto).toEqual({ title: 1, identifiers: 1 });
    // What On would write equals what is left to write.
    expect(Object.values(p!.auto).reduce((a, x) => a + x, 0)).toBe(w.status().remaining);
  });

  it('never adds an id again after an Undo took it back', async () => {
    const { db, w } = setup();
    await w.propose();
    db.prepare(
      `UPDATE proposed_changes SET state = 'undone' WHERE calibre_uuid = 'u1' AND field = 'identifiers'`,
    ).run();
    updateStage(db, LIB, 4, {
      progress: {
        libraryId: LIB,
        phase: 'done',
        finishedAt: 101,
        en4ai: { runId: 'r', phase: 'done', finishedAt: 201 },
        en4write: w.progress(),
      },
    });
    const p = await w.propose();
    expect(p?.held.undone).toBe(2);
    const u1 = db
      .prepare(
        `SELECT field FROM proposed_changes WHERE calibre_uuid = 'u1' AND state = 'proposed'`,
      )
      .all() as { field: string }[];
    expect(u1.map((r) => r.field)).toEqual(['title']);
  });
});
