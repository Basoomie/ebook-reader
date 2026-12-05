/**
 * Ids on several books: two editions of one work decided on the list (shared-ids/choices.ts,
 * 2026-12-05). The 化物語（上） case: the 3-part digital edition (d) and the 講談社BOX print
 * edition (p) hold the print ids; link discovery found the Kindle ids for both.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { SharedIdsPass } from '../src/cleanup/shared-ids/pass';
import { choiceChange, idFromLink } from '../src/cleanup/shared-ids/choices';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'L';
const WHY = 'Two editions of one work, or a collection and a work in it, hold it';

describe('editions on the list: pasted links', () => {
  it('reads the stores whose pages name one edition, and ISBNs', () => {
    expect(idFromLink('https://bookmeter.com/books/11072380')).toEqual({
      key: 'bookmeter',
      value: '11072380',
    });
    expect(idFromLink('https://www.amazon.co.jp/化物語-上/dp/b01gteb2r0/ref=x')).toEqual({
      key: 'amazon_jp',
      value: 'B01GTEB2R0',
    });
    expect(idFromLink('https://bookwalker.jp/de6886FF8F-39d2-443f-8595-c99bf99c181c/?x=1')).toEqual(
      { key: 'bookwalker', value: '6886ff8f-39d2-443f-8595-c99bf99c181c' },
    );
    expect(idFromLink('https://ranobedb.org/book/17860')).toEqual({
      key: 'ranobedb',
      value: '17860',
    });
    expect(idFromLink('https://learnnatively.com/book/ccf4fc09e3/')).toEqual({
      key: 'natively',
      value: 'ccf4fc09e3',
    });
    expect(idFromLink(' 978-4-06-283602-9 ')).toEqual({ key: 'isbn', value: '9784062836029' });
    // A wrong check digit, another site, a search page: nothing.
    expect(idFromLink('9784062836028')).toBeNull();
    expect(idFromLink('https://honto.jp/ebook/pd_27929515.html')).toBeNull();
    expect(idFromLink('https://bookmeter.com/search?keyword=化物語')).toBeNull();
  });
});

describe('editions on the list: one book’s change', () => {
  const set = ['d', 'p'];
  it('takes off what is chosen for the other book and puts on what is chosen for this one', () => {
    const c = choiceChange(
      { bookmeter: '580220', isbn: '9784062836029', natively: 'ccf4fc09e3', google: 'G' },
      'd',
      [
        { key: 'bookmeter', value: '580220', books: set, owners: ['p'] },
        { key: 'isbn', value: '9784062836029', books: set, owners: ['p'] },
        { key: 'natively', value: 'ccf4fc09e3', books: set, owners: ['d'] },
        { key: 'amazon_jp', value: 'B01GTEB2R0', books: set, owners: ['d'] },
        { key: 'bookmeter', value: '11072380', books: set, owners: ['d'] },
      ],
    );
    expect(c.ids).toEqual({
      natively: 'ccf4fc09e3',
      google: 'G',
      amazon_jp: 'B01GTEB2R0',
      bookmeter: '11072380',
    });
    expect(c.removed).toEqual({ bookmeter: '580220', isbn: '9784062836029' });
    expect(c.added).toEqual({ amazon_jp: 'B01GTEB2R0', bookmeter: '11072380' });
    expect(c.conflicts).toEqual([]);
  });

  it('never puts an id over another value of its key that nobody chose away', () => {
    const c = choiceChange({ amazon_jp: 'B000000000' }, 'd', [
      { key: 'amazon_jp', value: 'B01GTEB2R0', books: set, owners: ['d'] },
    ]);
    expect(c.ids).toEqual({ amazon_jp: 'B000000000' });
    expect(c.added).toEqual({});
    expect(c.conflicts).toEqual([{ key: 'amazon_jp', value: 'B01GTEB2R0', holds: 'B000000000' }]);
  });

  it('a book outside the choice’s set is never touched; "none of them" takes it off all', () => {
    const ch = [{ key: 'isbn', value: '1', books: set, owners: [] as string[] }];
    expect(choiceChange({ isbn: '1' }, 'x', ch).removed).toEqual({});
    expect(choiceChange({ isbn: '1' }, 'p', ch).removed).toEqual({ isbn: '1' });
  });
});

describe('editions on the list: choosing and writing', () => {
  let dir: string;
  let db: Database.Database;
  let main: Database.Database;
  let q: FetchQueue;
  const planned: string[] = [];
  let ids: Record<string, Record<string, string>>;

  const holdersOf = (_l: string, key: string, value: string) =>
    Object.entries(ids)
      .filter(([, v]) => v[key] === value)
      .map(([u]) => u);
  const analysis = {
    loadSnapshot: () => ({}),
    holdersOf,
    snapshotBook: (_l: string, u: string) =>
      ids[u]
        ? { uuid: u, calibreId: u.charCodeAt(0), title: `化物語（上）${u}`, identifiers: ids[u] }
        : null,
    calibreExtras: () => ({ series: '物語', seriesIndex: 1 }),
  } as unknown as Stage4Analysis;

  beforeEach(() => {
    dir = makeTempDir('sid-editions-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    main = new Database(':memory:');
    main.exec(`
      CREATE TABLE books (id INTEGER PRIMARY KEY, char_count INTEGER);
      CREATE TABLE book_sources (book_id INTEGER, kind TEXT, library_id TEXT, calibre_uuid TEXT, missing_at INTEGER);
      INSERT INTO books VALUES (1, 126546), (2, 243640), (3, 5000);
      INSERT INTO book_sources VALUES (1, 'calibre', 'L', 'd', NULL), (2, 'calibre', 'L', 'p', NULL), (3, 'calibre', 'L', 'x', NULL);
    `);
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    planned.length = 0;
    const print = {
      bookmeter: '580220',
      isbn: '9784062836029',
      natively: 'ccf4fc09e3',
      rakuten: 'rb/4173912',
    };
    ids = { d: { ...print, google: 'CUc' }, p: { ...print }, x: { honto: 'H' } };
    const g = db.prepare(
      `INSERT INTO shared_ids_groups (library_id, key, value, holders_json, outcome, why, updated_at)
       VALUES (?, ?, ?, '["d","p"]', 'review', ?, 1)`,
    );
    for (const [k, v] of Object.entries(print)) g.run(LIB, k, v, WHY);
    // Another review reason: not a set of two editions.
    db.prepare(
      `INSERT INTO shared_ids_groups (library_id, key, value, holders_json, outcome, why, updated_at)
       VALUES (?, 'honto', 'H', '["x","y"]', 'review', 'No record shows whose it is', 1)`,
    ).run(LIB);
    const ld = db.prepare(
      `INSERT INTO link_discovery_picks (library_id, calibre_uuid, site, calibre_id, store_id, store_title, how, state, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, 'record', 'clash', 1)`,
    );
    for (const u of ['d', 'p']) {
      ld.run(LIB, u, 'amazon', 'B01GTEB2R0', '化物語（上）');
      ld.run(LIB, u, 'ranobedb', '17860', '化物語(上)');
    }
  });
  afterEach(() => {
    db.close();
    main.close();
  });

  const makePass = () =>
    new SharedIdsPass({
      db,
      main,
      analysis,
      queue: q,
      batches: {
        plan: async (_lib: string, o: { analysisId: string }) => {
          const rows = db
            .prepare(
              `SELECT id, calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = ? AND state = 'proposed'`,
            )
            .all(o.analysisId) as { id: number; calibre_uuid: string; new_json: string }[];
          if (!rows.length) return { batch: null, reason: 'Nothing left to write' };
          for (const r of rows) {
            db.prepare(`UPDATE proposed_changes SET state = 'applied' WHERE id = ?`).run(r.id);
            ids[r.calibre_uuid] = JSON.parse(r.new_json);
          }
          planned.push(o.analysisId);
          return { batch: { id: `b${planned.length}` }, reason: null };
        },
      } as never,
      libraryId: LIB,
      stage4Done: () => true,
      writeWait: () => null,
    });

  const drive = async (p: SharedIdsPass) => {
    for (let i = 0; i < 50; i++) {
      const r = await p.step();
      if (r === 'idle') return;
    }
  };

  const DP = ['d', 'p'];
  const chooseKaro = (p: SharedIdsPass) => {
    const c = p.choices;
    c.choose({ key: 'bookmeter', value: '580220', books: DP, owners: ['p'] });
    c.choose({ key: 'isbn', value: '9784062836029', books: DP, owners: ['p'] });
    c.choose({ key: 'rakuten', value: 'rb/4173912', books: DP, owners: ['p'] });
    c.choose({ key: 'natively', value: 'ccf4fc09e3', books: DP, owners: ['d'] });
    c.choose({ key: 'amazon_jp', value: 'B01GTEB2R0', books: DP, owners: ['d'] });
    c.add({ link: 'https://bookmeter.com/books/11072380', books: DP, owners: ['d'] });
  };

  it('lists the set with its lengths, the ids they hold and the ids found for both', () => {
    const p = makePass();
    const s = p.choices.sets(0, 10);
    expect(s.total).toBe(1);
    expect(s.items[0].books.map((b) => [b.uuid, b.chars])).toEqual([
      ['d', 126546],
      ['p', 243640],
    ]);
    expect(s.items[0].ids.map((i) => [i.key, i.value, i.origin, i.holders, i.owners])).toEqual([
      ['amazon_jp', 'B01GTEB2R0', 'found', [], null],
      ['bookmeter', '580220', 'held', ['d', 'p'], null],
      ['isbn', '9784062836029', 'held', ['d', 'p'], null],
      ['natively', 'ccf4fc09e3', 'held', ['d', 'p'], null],
      ['rakuten', 'rb/4173912', 'held', ['d', 'p'], null],
      ['ranobedb', '17860', 'found', [], null],
    ]);
  });

  it('refuses a choice outside the set, a set not on the list and an id a book outside holds', () => {
    const c = makePass().choices;
    expect(() =>
      c.choose({ key: 'isbn', value: '9784062836029', books: DP, owners: ['x'] }),
    ).toThrow(/not one of the set/);
    expect(() => c.choose({ key: 'honto', value: 'H', books: ['x', 'y'], owners: ['x'] })).toThrow(
      /not a set/,
    );
    expect(() => c.choose({ key: 'isbn', value: '978', books: DP, owners: ['d'] })).toThrow(
      /Not an id of these books/,
    );
    ids.x.bookmeter = '11072380';
    expect(() =>
      c.add({ link: 'https://bookmeter.com/books/11072380', books: DP, owners: ['d'] }),
    ).toThrow(/outside this set/);
    expect(() => c.add({ link: 'https://example.com/1', books: DP, owners: ['d'] })).toThrow(
      /Paste a link/,
    );
  });

  it('writes each book’s chosen ids through one batch; the list then shows them as chosen', async () => {
    const p = makePass();
    chooseKaro(p);
    const before = p.choices.sets(0, 10).items[0].ids;
    expect(before.filter((i) => i.owners).every((i) => i.status === 'to-write')).toBe(true);
    expect(before.filter((i) => i.owners)).toHaveLength(6);
    p.choices.startWrite();
    await drive(p);
    expect(planned).toEqual(['shared-ids-choice:1']);
    const props = db
      .prepare(
        `SELECT calibre_uuid, evidence_json FROM proposed_changes WHERE analysis_id = 'shared-ids-choice:1' ORDER BY calibre_uuid`,
      )
      .all() as { calibre_uuid: string; evidence_json: string }[];
    expect(props.map((r) => [r.calibre_uuid, JSON.parse(r.evidence_json)])).toEqual([
      [
        'd',
        {
          removed: { bookmeter: '580220', isbn: '9784062836029', rakuten: 'rb/4173912' },
          added: { amazon_jp: 'B01GTEB2R0', bookmeter: '11072380' },
          chosen: true,
        },
      ],
      ['p', { removed: { natively: 'ccf4fc09e3' }, added: {}, chosen: true }],
    ]);
    expect(ids.d).toEqual({
      natively: 'ccf4fc09e3',
      google: 'CUc',
      amazon_jp: 'B01GTEB2R0',
      bookmeter: '11072380',
    });
    expect(ids.p).toEqual({ bookmeter: '580220', isbn: '9784062836029', rakuten: 'rb/4173912' });
    const after = p.choices.sets(0, 10).items[0].ids;
    // ranobedb was not chosen: still to decide; every chosen id as chosen.
    expect(after.filter((i) => i.owners).every((i) => i.status === 'as-chosen')).toBe(true);
    expect(after.find((i) => i.key === 'ranobedb')).toMatchObject({ owners: null, status: null });
    expect(p.choices.progress()).toMatchObject({ phase: 'done', books: { proposed: 2 } });
  });

  it('respects Undo, yours and another open change of the book’s ids', async () => {
    const p = makePass();
    chooseKaro(p);
    p.choices.startWrite();
    await drive(p);
    db.prepare(
      `UPDATE proposed_changes SET state = 'undone', updated_at = ? WHERE calibre_uuid = 'd'`,
    ).run(Date.now() + 1000);
    ids.d = { bookmeter: '580220', isbn: '9784062836029', natively: 'ccf4fc09e3' };
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'p', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    ids.p = { natively: 'ccf4fc09e3' };
    p.choices.startWrite();
    await drive(p);
    expect(p.choices.progress().books).toMatchObject({ undone: 1, yours: 1, proposed: 0 });
    // A choice of d changed after the Undo: d is written again.
    db.prepare('DELETE FROM user_fields').run();
    p.choices.choose(
      { key: 'rakuten', value: 'rb/4173912', books: DP, owners: [] },
      Date.now() + 5000,
    );
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, source, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, 112, 'p', 'identifiers', 'x', 'auto', 'proposed', 'stage4-other', 1, 1)`,
    ).run(LIB);
    p.choices.startWrite();
    await drive(p);
    expect(p.choices.progress().books).toMatchObject({ proposed: 1, held: 1 });
  });

  it('no pass puts a chosen-away id back on the book (Stage4Analysis.chosenAway)', () => {
    const p = makePass();
    chooseKaro(p);
    const a = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main,
      calibreDir: '',
      cacheDir: dir,
      queue: q,
    });
    const d = a.chosenAway(LIB, 'd');
    expect(d('bookmeter', '580220')).toBe(true);
    expect(d('isbn', '9784062836029')).toBe(true);
    expect(d('bookmeter', '11072380')).toBe(false);
    expect(d('natively', 'ccf4fc09e3')).toBe(false);
    const pp = a.chosenAway(LIB, 'p');
    expect(pp('amazon_jp', 'B01GTEB2R0')).toBe(true);
    expect(pp('natively', 'ccf4fc09e3')).toBe(true);
    expect(a.chosenAway(LIB, 'x')('isbn', '9784062836029')).toBe(false);
    expect(a.heldElsewhere(LIB, 'p')('bookmeter', '11072380')).toBe(true);
    // Read again when a choice changes.
    p.choices.choose(
      { key: 'natively', value: 'ccf4fc09e3', books: DP, owners: ['d', 'p'] },
      Date.now() + 9000,
    );
    expect(a.chosenAway(LIB, 'p')('natively', 'ccf4fc09e3')).toBe(false);
  });
});
