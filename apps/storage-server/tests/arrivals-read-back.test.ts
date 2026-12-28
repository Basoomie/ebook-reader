/**
 * A new-arrivals run's "Read back what was written": every kind of value it writes is compared
 * with Calibre's metadata.db (until 2026-12-27 only titles and tags were).
 */
import type Database from 'better-sqlite3';
import { beforeAll, describe, expect, it } from 'vitest';
import { readBack, type WrittenChange } from '../src/cleanup/arrivals/read-back';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { CalibreRoot, type LibraryFixture } from './helpers/calibre-fixture';
import { addStage2Tables, setStage2Fields } from './helpers/stage2-fixture';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib';
const T0 = Date.parse('2026-12-27T10:00:00Z');
const MODIFIED = '2026-12-27 10:00:00+00:00';

let db: Database.Database;
let lib: LibraryFixture;
let changeId = 0;

beforeAll(async () => {
  const state = initCleanupDatabase(makeTempDir('read-back'));
  if (!state.ok) throw new Error(state.error);
  db = state.db;
  db.pragma('foreign_keys = OFF');
  lib = new CalibreRoot().library('main');
  addStage2Tables(lib);
  const book = {
    title: '題名',
    authors: ['Ａ子', 'bob'],
    authorSort: 'Aこ & bob',
    series: { name: '長い 名', index: 3 },
    tags: ['マンガ', 'ホラー'],
    comments: '説明\n',
    publisher: '出版社',
    lastModified: MODIFIED,
  };
  for (const uuid of ['right', 'bare'])
    await lib.addBook({ ...book, uuid, cover: uuid === 'bare' ? 'none' : 'jpeg' });
  setStage2Fields(lib, 1, {
    identifiers: { isbn: '9784000000000', asin: 'B000000000' },
    languages: ['jpn'],
    illustrators: ['絵師'],
  });
});

/** A change the run wrote, with the write's own record of it. */
function wrote(
  field: string,
  value: unknown,
  o: { uuid?: string; at?: number; after?: string; undo?: unknown; batch?: string } = {},
): WrittenChange {
  const id = ++changeId;
  const uuid = o.uuid ?? 'right';
  const at = o.at ?? T0;
  db.prepare(
    `INSERT INTO field_undo (batch_id, change_id, library_id, calibre_id, calibre_uuid, field,
       old_json, new_json, last_modified_after, created_at)
     VALUES (?, ?, ?, 1, ?, ?, 'null', ?, ?, ?)`,
  ).run(
    o.batch ?? `b${id}`,
    id,
    LIB,
    uuid,
    field,
    JSON.stringify(o.undo ?? value),
    o.after ?? MODIFIED,
    at,
  );
  return {
    id,
    calibre_id: 1,
    calibre_uuid: uuid,
    field,
    new_json: JSON.stringify(value),
    updated_at: at,
  };
}

const check = (rows: WrittenChange[]) => readBack(db, LIB, lib.dbFile, rows);
const fresh = () => db.prepare('DELETE FROM field_undo').run();

describe("the run's read-back", () => {
  const kinds: [field: string, asWritten: unknown, other: unknown][] = [
    ['title', '題名', '別の題名'],
    // Calibre keeps the spelling of a name it already has.
    ['authors', ['Ａ子', 'Bob'], ['Ａ子']],
    ['author_sort', 'Aこ & bob', 'bob & Aこ'],
    ['identifiers', { asin: 'B000000000', isbn: '9784000000000' }, { isbn: '9784000000000' }],
    ['publisher', '出版社', '別の社'],
    ['languages', ['jpn'], ['eng']],
    ['illustrator', ['絵師'], ['別の絵師']],
    // A full-width space is stored as a plain one.
    ['series', { name: '長い　名', index: 3 }, { name: '長い　名', index: 4 }],
    ['description', '説明', '別の説明'],
    ['tags', { add: ['マンガ'], remove: ['SF'] }, { add: ['SF'], remove: [] }],
  ];

  it.each(kinds)('%s: as written passes, anything else is listed', async (field, same, other) => {
    fresh();
    expect(await check([wrote(field, same)])).toEqual({ fields: 1, same: 1, differ: [], stale: 0 });
    fresh();
    expect(await check([wrote(field, other)])).toEqual({
      fields: 1,
      same: 0,
      differ: [{ calibreId: 1, field }],
      stale: 0,
    });
  });

  it('a cover must be there', async () => {
    fresh();
    const r = await check([wrote('cover', {}), wrote('cover', {}, { uuid: 'bare' })]);
    expect([r.fields, r.same, r.differ.length]).toEqual([2, 1, 1]);
  });

  it('a book no longer in Calibre is listed', async () => {
    fresh();
    expect((await check([wrote('authors', ['Ａ子'], { uuid: 'gone' })])).differ).toHaveLength(1);
  });

  it('tags are judged by what the write really changed', async () => {
    fresh();
    // ホラー was to come off, but the user's own tag stayed: the write removed nothing.
    const r = await check([
      wrote('tags', { add: [], remove: ['ホラー'] }, { undo: { added: [], removed: [] } }),
    ]);
    expect(r.same).toBe(1);
  });

  it('a value written again since is judged by the last write only', async () => {
    fresh();
    const first = wrote('identifiers', { isbn: '1' });
    const last = wrote(
      'identifiers',
      { isbn: '9784000000000', asin: 'B000000000' },
      { at: T0 + 1000 },
    );
    expect(await check([first, last])).toMatchObject({ fields: 1, same: 1, differ: [] });
    // One batch's title and authors on one book are both the run's.
    fresh();
    const both = [
      wrote('authors', ['Ａ子', 'bob'], { batch: 'x' }),
      wrote('author_sort', 'Aこ & bob', { batch: 'x', at: T0 + 5 }),
    ];
    expect(await check(both)).toMatchObject({ fields: 2, same: 2 });
    // An author sort written later (stage 4) leaves the authors to be checked.
    fresh();
    const later = [wrote('authors', ['誰か']), wrote('author_sort', 'Aこ & bob', { at: T0 + 5 })];
    expect((await check(later)).differ).toEqual([{ calibreId: 1, field: 'authors' }]);
  });

  it('a copy from before the write is told from a wrong value', async () => {
    fresh();
    const r = await check([
      wrote('authors', ['新しい'], { after: '2026-12-27 10:05:00+00:00' }),
      wrote('title', '別の題名'),
    ]);
    expect([r.differ.length, r.stale]).toEqual([2, 1]);
  });
});
