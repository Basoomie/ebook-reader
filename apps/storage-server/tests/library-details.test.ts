/**
 * What the code once knew about one set of libraries lives with the data or in Settings
 * (cleanup.db 92): other libraries, other books and a new install work the same way.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { CLEANUP_MIGRATIONS, migrateCleanup } from '../src/cleanup/cleanup-db';
import { isMangaLibrary, mapMangaLabels } from '../src/cleanup/format-gate';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { mapLabeledIds } from '../src/cleanup/stage2-gate';
import { belowBars, labelsUnreadable, RULES_SCORES, scoreSet } from '../src/cleanup/stage5/gate';
import { isRemovedTag } from '../src/cleanup/stage5/vocab';
import { scoreEn5 } from '../src/cleanup/stage5/en/gate';
import { enTagChange } from '../src/cleanup/stage5/en/decide';
import { dropRefused, reviewHolds, settleReviewHolds } from '../src/cleanup/stage5/en/holds';
import { getStage } from '../src/cleanup/stages';
import { makeTempDir } from './helpers/spawn-server';
import { measureInThisTest, offAfterEach } from './helpers/measuring';

function newDb(upTo = Infinity): Database.Database {
  const db = new Database(':memory:');
  if (upTo === Infinity) migrateCleanup(db);
  else
    for (const m of CLEANUP_MIGRATIONS.filter((x) => x.version <= upTo)) {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    }
  return db;
}
const change = (db: Database.Database, uuid: string, state: string, evidence: unknown) =>
  Number(
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (5, 'E', 1, ?, 'tags', '[]', '{}', 'rules', ?, 'review', ?, 'en5:E:1', 1, 1)`,
      )
      .run(uuid, JSON.stringify(evidence), state).lastInsertRowid,
  );
const file = (db: Database.Database, id: number, uuid: string, sha: string) => {
  db.pragma('foreign_keys = OFF');
  const cols = db.prepare('PRAGMA table_info(calibre_arrival_files)').all() as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
  }[];
  const set: Record<string, unknown> = {
    id,
    calibre_uuid: uuid,
    sha256: sha,
    outcome: 'added',
    kind: 'epub',
  };
  for (const c of cols)
    if (c.notnull && c.dflt_value === null && !(c.name in set))
      set[c.name] = c.type === 'TEXT' ? `x${id}` : id;
  db.prepare(
    `INSERT INTO calibre_arrival_files (${Object.keys(set).join(',')}) VALUES (${Object.keys(set)
      .map(() => '?')
      .join(',')})`,
  ).run(...Object.values(set));
};

offAfterEach();

describe('a new install names no library, tag or book', () => {
  it('starts with no tag list, no manga library and no labels', () => {
    const s = getSettings(newDb());
    expect([s.customTags, s.takeOffTags, s.move.targetLibraryId]).toEqual([[], [], null]);
    expect(isRemovedTag('curated')).toBe(false);
    const db = newDb();
    getStage(db, 'A', 1);
    expect(mapLabeledIds(db, 'A', ['1', '2']).size).toBe(0);
  });
  it('a tag is taken off only while it is listed', () => {
    const db = newDb();
    updateSettings(db, { takeOffTags: ['Curated'] });
    getSettings(db);
    expect(isRemovedTag('curated')).toBe(true);
    updateSettings(db, { takeOffTags: [] });
    getSettings(db);
    expect(isRemovedTag('curated')).toBe(false);
  });
});

describe('the upgrade keeps what the data says, whatever the libraries are called', () => {
  it('labels, the manga library, the marks and the values in Review', () => {
    const db = newDb(91);
    db.pragma('foreign_keys = OFF');
    getStage(db, 'old', 1);
    getStage(db, 'other', 1);
    db.prepare(
      `UPDATE calibre_move_state SET progress_json = json_object('targetId', 'comics')`,
    ).run();
    db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid, to_library_id, to_calibre_id, to_uuid, state, moved_at, kind)
       VALUES (1, 'b', 'old', 20, 'u20', 'comics', 7, 'm7', 'moved', 1, 'manga')`,
    ).run();
    change(db, 'u1', 'proposed', { labeledWrong: ['war', 'nf_psych'] });
    change(db, 'u2', 'kept', { labeledWrong: ['war'] });
    change(db, 'u3', 'proposed', {});
    file(db, 1, 'u1', 'sha1');
    for (const m of CLEANUP_MIGRATIONS.filter((x) => x.version === 92)) db.exec(m.sql);
    db.pragma('user_version = 92');
    expect(getSettings(db).move).toMatchObject({
      targetLibraryId: 'comics',
      tags: ['マンガ', '画像のみ'],
    });
    expect(getSettings(db).takeOffTags).toHaveLength(7);
    // The labels count in the library they were made in; the same numbers elsewhere are other books.
    expect([...mapLabeledIds(db, 'old', ['10', '20'])]).toEqual([['10', 10]]);
    expect([...mapLabeledIds(db, 'other', ['10'])]).toEqual([]);
    expect([...mapMangaLabels(db, 'comics', ['n5', '20'])]).toEqual([
      ['mn5', 5],
      ['m20', 7],
    ]);
    // Taking the first library out of the cleanup gives its numbers to nobody else.
    db.prepare("DELETE FROM stages WHERE library_id = 'old'").run();
    expect([...mapLabeledIds(db, 'other', ['10'])]).toEqual([]);
    expect([...reviewHolds(db, 'E', 'u1').held].sort()).toEqual(['nf_psych', 'war']);
    expect([...reviewHolds(db, 'E', 'u2').no]).toEqual(['war']);
    // The same file added again, in any library, still waits.
    file(db, 2, 'u9', 'sha1');
    expect(reviewHolds(db, 'New', 'u9').held.size).toBe(2);
  });
});

describe('a value in Review', () => {
  it('kept: never proposed again; applied: waits no more, for a second copy too', () => {
    const db = newDb();
    file(db, 1, 'u1', 's');
    file(db, 2, 'u2', 's');
    const id = change(db, 'u1', 'proposed', { held: ['war'] });
    settleReviewHolds(db, id, 'keep');
    expect([...reviewHolds(db, 'E', 'u1').no]).toEqual(['war']);
    expect([...reviewHolds(db, 'E', 'u2').no]).toEqual(['war']);
    settleReviewHolds(db, id, 'apply');
    expect(reviewHolds(db, 'E', 'u1').no.size + reviewHolds(db, 'E', 'u2').no.size).toBe(0);
  });
});

describe('a tag turned down in Review', () => {
  it('leaves every change still waiting for the book, and is not renamed', () => {
    const db = newDb();
    const say = (uuid: string, json: object) => {
      const id = change(db, uuid, 'proposed', {});
      db.prepare('UPDATE proposed_changes SET new_json = ? WHERE id = ?').run(
        JSON.stringify(json),
        id,
      );
      return id;
    };
    const read = (id: number) => {
      const r = db.prepare('SELECT new_json AS j FROM proposed_changes WHERE id = ?').get(id);
      return r ? JSON.parse((r as { j: string }).j) : null;
    };
    const mixed = say('u1', { add: ['Family', 'Magic'], remove: ['家族', '魔法'] });
    const alone = say('u2', { add: ['Family'], remove: [] });
    const other = say('u3', { add: ['Family'], remove: [] });
    const no = db.prepare(
      `INSERT INTO review_holds (library_id, calibre_uuid, term, state, at) VALUES ('E', ?, 'family', 'no', 1)`,
    );
    no.run('u1');
    no.run('u2');
    expect(dropRefused(db, 'E')).toBe(2);
    expect(read(mixed)).toEqual({ add: ['Magic'], remove: ['家族', '魔法'] });
    expect(read(alone)).toBeNull();
    expect(read(other)).toEqual({ add: ['Family'], remove: [] });
    const renamed = enTagChange(
      [],
      null,
      ['家族', '魔法'],
      [],
      ['家族', '魔法'],
      [],
      new Set(['family']),
    );
    expect(renamed).toMatchObject({ add: ['Magic'], remove: ['家族', '魔法'] });
  });
});

describe('a library without checked books', () => {
  const none = scoreSet(
    {},
    () => null,
    () => true,
  );
  it('is judged by the rules’ own scores, never by nothing', () => {
    const bars = getSettings(newDb()).gate.stage5;
    const few = { min: 20, scores: RULES_SCORES.text };
    const own = belowBars({ genres: none, tags: none }, bars, few);
    const high = belowBars({ genres: none, tags: none }, { ...bars, genresRight: 99 }, few);
    expect(high.length).toBeGreaterThan(own.length);
    const g = scoreEn5(
      new Map(),
      () => null,
      { genresRight: 95, genresFound: 85, tagsRight: 95, tagsFound: 70 },
      20,
    );
    expect(g.held_fields).toEqual({ genres: false, tags: true });
  });
  it('a labels file that is broken, or named and missing, still stops the writes', () => {
    measureInThisTest();
    const f = path.join(makeTempDir('labels'), 'x.json');
    expect(labelsUnreadable(f, false)).toBe(false);
    expect(labelsUnreadable(f, true)).toBe(true);
    fs.writeFileSync(f, '{');
    expect(labelsUnreadable(f, false)).toBe(true);
  });
});

it('a library chosen for manga is a manga library before its first move', () => {
  const db = newDb();
  expect(isMangaLibrary(db, 'X')).toBe(false);
  updateSettings(db, { move: { ...getSettings(db).move, targetLibraryId: 'X' } });
  expect(isMangaLibrary(db, 'X')).toBe(true);
});
