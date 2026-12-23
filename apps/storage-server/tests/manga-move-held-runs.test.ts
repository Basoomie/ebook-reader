/**
 * The manga move's held books, whatever run held them (2026-12-23): a held book nobody decided
 * is decided again from what the reader says now and joins the card's run, so the card lists it
 * and a book whose hold is gone moves; a held book no longer tagged is set aside; a file the
 * counter found incomplete has its own hold. Before, a new-arrivals run's held books
 * (`move:arrivals:<run>`) were never listed nor decided again.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listLibraries } from '../src/calibre/libraries';
import { MOVE_STAGE } from '../src/cleanup/field-stages';
import { UNTAGGED_REASON } from '../src/cleanup/move/pass';
import {
  decideMove,
  waitsForCount,
  type MoveCandidate,
  type ReaderFacts,
} from '../src/cleanup/move/select';
import { type CleanupEnv, makeCleanupEnv } from './helpers/cleanup-env';

function candidate(uuid: string, over: Partial<MoveCandidate> = {}): MoveCandidate {
  return {
    calibreId: Number(uuid.replace(/\D/g, '')) || 1,
    uuid,
    title: `終わりのセラフ ${uuid}`,
    authors: ['山本ヤマト'],
    lastModified: null,
    path: `a/${uuid}`,
    epubPath: `a/${uuid}/b.epub`,
    epubSize: 100,
    formats: ['EPUB'],
    tags: ['マンガ'],
    matched: ['マンガ'],
    series: null,
    ...over,
  };
}

const facts = (chars: number | null, over: Partial<ReaderFacts> = {}): ReaderFacts => ({
  sourceId: 's',
  bookId: 'b',
  chars,
  noCount: chars === null ? 'count_failed' : null,
  countError: chars === null ? 'Unable to find valid body content while parsing EPUB' : null,
  hasData: false,
  ...over,
});

describe('the incomplete-file hold', () => {
  it('holds a file the counter found lacking a listed file, as final', () => {
    const d = decideMove(
      candidate('u1'),
      facts(null, { countError: 'item images/08_X10000_000035_1_187_001.jpg not found' }),
      5000,
    );
    expect(d.hold).toBe('incomplete');
    expect(d.detail).toBe('Missing: images/08_X10000_000035_1_187_001.jpg');
    expect(waitsForCount(d)).toBe(false);
    // Any other failure stays "the count failed".
    const other = decideMove(candidate('u1'), facts(null), 5000);
    expect(other).toMatchObject({ hold: 'no_count', detail: 'The count failed' });
  });
});

describe('held books of every run', () => {
  let env: CleanupEnv;
  let lib = '';
  const target = 'manga-target';
  const row = (uuid: string) =>
    env.cleanupDb
      .prepare(
        `SELECT id, analysis_id, class, state, review_reason, decided_by,
           json_extract(evidence_json, '$.hold') AS hold, json_extract(evidence_json, '$.chars') AS chars
         FROM proposed_changes WHERE stage = ? AND calibre_uuid = ?`,
      )
      .all(MOVE_STAGE, uuid) as {
      id: number;
      analysis_id: string;
      class: string;
      state: string;
      review_reason: string | null;
      decided_by: string | null;
      hold: string | null;
      chars: number | null;
    }[];

  beforeEach(async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    await made.setup();
    await env.indexer.discover();
    lib = listLibraries(env.db).find((l) => l.folder === 'japanese-library')!.id;
  });
  afterEach(async () => {
    await env.close();
  });

  it("decides a run's undecided held book again in the card's run, and lists it there", () => {
    const pass = env.service.move;
    const held = (u: string) => decideMove(candidate(u), facts(null), 5000);
    pass.propose(lib, target, 'move:arrivals:7', [held('u1'), held('u2'), held('u3')]);
    expect(pass.heldList(lib, 2).total).toBe(0);

    // u1 is counted since (0 characters), u2 still fails, u3 was kept by you.
    const u3 = row('u3')[0].id;
    pass.choose(u3, 'keep');
    const r = pass.propose(lib, target, 'move:2', [
      decideMove(candidate('u1'), facts(0), 5000),
      held('u2'),
      held('u3'),
    ]);
    expect(r).toMatchObject({ auto: 1, held: { no_count: 1 }, already: 1 });

    expect(row('u1')).toEqual([
      expect.objectContaining({
        analysis_id: 'move:2',
        class: 'auto',
        state: 'proposed',
        hold: null,
        chars: 0,
      }),
    ]);
    expect(row('u2')).toEqual([
      expect.objectContaining({ analysis_id: 'move:2', class: 'review', hold: 'no_count' }),
    ]);
    // Your "Keep it here" is never decided again.
    expect(row('u3')).toEqual([
      expect.objectContaining({ analysis_id: 'move:arrivals:7', state: 'kept', decided_by: 'you' }),
    ]);
    const list = pass.heldList(lib, 2);
    expect(list.books.map((b) => b.uuid)).toEqual(['u2']);

    // The same decision in a later round writes nothing.
    const stamp = () =>
      env.cleanupDb
        .prepare('SELECT updated_at AS t FROM proposed_changes WHERE id = ?')
        .get(row('u2')[0].id) as { t: number };
    const t0 = stamp().t;
    pass.propose(lib, target, 'move:2', [held('u2')], t0 + 60_000);
    expect(stamp().t).toBe(t0);
  });

  it('never decides again a book that has another open or finished move row', () => {
    const pass = env.service.move;
    pass.propose(lib, target, 'move:arrivals:7', [decideMove(candidate('u4'), facts(0), 5000)]);
    const r = pass.propose(lib, target, 'move:2', [decideMove(candidate('u4'), facts(0), 5000)]);
    expect(r).toMatchObject({ auto: 0, already: 1 });
    expect(row('u4')).toEqual([
      expect.objectContaining({ analysis_id: 'move:arrivals:7', class: 'auto' }),
    ]);
  });

  it('sets aside a held book the library no longer has tagged, never one you decided', () => {
    const pass = env.service.move;
    const held = (u: string) =>
      decideMove(candidate(u), facts(20000, { noCount: null, countError: null }), 5000);
    pass.propose(lib, target, 'move:arrivals:10', [held('u5'), held('u6'), held('u7')]);
    pass.choose(row('u7')[0].id, 'keep');
    const n = (
      pass as unknown as { setAsideUntagged(lib: string, tagged: Set<string>): number }
    ).setAsideUntagged(lib, new Set(['u6']));
    expect(n).toBe(1);
    expect(row('u5')).toEqual([
      expect.objectContaining({ state: 'skipped', review_reason: UNTAGGED_REASON }),
    ]);
    expect(row('u6')).toEqual([expect.objectContaining({ state: 'proposed', class: 'review' })]);
    expect(row('u7')).toEqual([expect.objectContaining({ state: 'kept' })]);
    // Tagged again, it is proposed again.
    const r = pass.propose(lib, target, 'move:3', [held('u5')]);
    expect(r).toMatchObject({ held: { real_text: 1 } });
  });
});
