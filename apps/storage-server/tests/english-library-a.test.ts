/**
 * English books part A (english-library-plan.md section 1.1; Q1, Q2, Q18 (a)): the libraries
 * the cleanup works on are a list in settings (cleanup.db 62 writes today's derived list once),
 * each library's language comes from the reader's library record, and a rule set per language
 * decides what runs: Japanese every stage as before, a language without rules stage 1 and the
 * safety checks only. The gate and the shared pauses are per language group (Japanese's rows as
 * before).
 */
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listLibraries, updateLibrary } from '../src/calibre/libraries';
import {
  CLEANUP_MIGRATIONS,
  CLEANUP_SCHEMA_VERSION,
  LIBRARIES_LIST_VERSION,
  migrateCleanup,
} from '../src/cleanup/cleanup-db';
import { gateParts, saveGatePart } from '../src/cleanup/gate-parts';
import {
  JA_RULES,
  EN_RULES,
  NO_RULES,
  hasStage,
  rulesForLanguage,
} from '../src/cleanup/lang/rules';
import { JAPANESE_SCOPE, pauseScopeOf, setRuleCodeResolver } from '../src/cleanup/lang/scope';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { listFieldPauses, pauseField, resumeField } from '../src/cleanup/stage2-gate';
import { STAGE3_RULES_VERSION } from '../src/cleanup/stage3';
import { STAGE4_RULES_VERSION } from '../src/cleanup/stage4/stage4-rules';
import { STAGE4_PROMPT_VERSION, STAGE4_SPEC } from '../src/cleanup/stage4/ai-prompt';
import { STAGE5_RULES_VERSION } from '../src/cleanup/stage5/decide';
import { STAGE5_PROMPT_VERSION, STAGE5_SPEC } from '../src/cleanup/stage5/prompt';
import { getStage, setStageMode } from '../src/cleanup/stages';
import { healthyHeartbeat, makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';

/** A cleanup.db at the version before the list (61), in memory. */
function beforeList(): Database.Database {
  const db = new Database(':memory:');
  for (const m of CLEANUP_MIGRATIONS.filter((x) => x.version < LIBRARIES_LIST_VERSION)) {
    db.exec(m.sql);
    db.pragma(`user_version = ${m.version}`);
  }
  return db;
}

const libsRow = (db: Database.Database) =>
  db.prepare("SELECT value_json FROM settings WHERE key = 'libraries'").get() as
    | { value_json: string }
    | undefined;

describe('cleanup.db 62: the libraries list', () => {
  it('writes the derived list once, in order', () => {
    expect(CLEANUP_SCHEMA_VERSION).toBeGreaterThanOrEqual(LIBRARIES_LIST_VERSION);
    const db = beforeList();
    migrateCleanup(db, { cleanupLibraries: () => ['J', 'M'] });
    expect(JSON.parse(libsRow(db)!.value_json)).toEqual(['J', 'M']);
    expect(getSettings(db).libraries).toEqual(['J', 'M']);
  });

  it('never replaces a list already there, and writes nothing without the reader’s libraries', () => {
    const db = beforeList();
    db.prepare(
      "INSERT INTO settings (key, value_json, updated_at) VALUES ('libraries', '[\"X\"]', 1)",
    ).run();
    migrateCleanup(db, { cleanupLibraries: () => ['J', 'M'] });
    expect(getSettings(db).libraries).toEqual(['X']);
    const bare = beforeList();
    migrateCleanup(bare);
    expect(libsRow(bare)).toBeUndefined();
    expect(getSettings(bare).libraries).toBeNull();
  });

  it('validates the list', () => {
    const db = beforeList();
    migrateCleanup(db);
    expect(() => updateSettings(db, { libraries: [] })).toThrow(/at least one/);
    expect(() => updateSettings(db, { libraries: ['a', 'a'] })).toThrow();
    expect(updateSettings(db, { libraries: ['b', 'a'] }).libraries).toEqual(['b', 'a']);
    expect(updateSettings(db, { libraries: null }).libraries).toBeNull();
  });
});

describe('the rule sets', () => {
  it('Japanese is today’s code: its keys and versions are the constants themselves', () => {
    expect(JA_RULES.code).toBe('ja');
    expect(JA_RULES.stages).toEqual([2, 3, 4, 5]);
    expect(JA_RULES.passes && JA_RULES.arrivals).toBe(true);
    expect(JA_RULES.pauseScope).toBe('');
    expect(JA_RULES.ai).toEqual({
      stage4: STAGE4_SPEC.stage,
      stage5: STAGE5_SPEC.stage,
      prompt4: STAGE4_PROMPT_VERSION,
      prompt5: STAGE5_PROMPT_VERSION,
    });
    expect(JA_RULES.versions).toEqual({
      stage3: STAGE3_RULES_VERSION,
      stage4: STAGE4_RULES_VERSION,
      stage5: STAGE5_RULES_VERSION,
    });
    // The keys the live cleanup.db holds today.
    expect([STAGE4_SPEC.stage, STAGE5_SPEC.stage]).toEqual(['calibre4', 'calibre5']);
  });

  it('picks the rules by the language’s primary subtag; no language gets stage 1 only, English stages 2 and 3 and the import (part C)', () => {
    expect(rulesForLanguage('ja')).toBe(JA_RULES);
    expect(rulesForLanguage('ja-JP')).toBe(JA_RULES);
    expect(rulesForLanguage('en-US')).toBe(EN_RULES);
    expect(rulesForLanguage('fr')).toBe(NO_RULES);
    expect(rulesForLanguage(null)).toBe(NO_RULES);
    expect(hasStage(NO_RULES, 1)).toBe(true);
    for (const st of [2, 3, 4, 5]) expect(hasStage(NO_RULES, st)).toBe(false);
    expect(NO_RULES.passes || NO_RULES.arrivals).toBe(false);
    // Part C: English has stages 2 and 3 and the import; part D stage 4 (Preview only); stage 5
    // and the passes not yet.
    for (const st of [1, 2, 3, 4]) expect(hasStage(EN_RULES, st)).toBe(true);
    for (const st of [5]) expect(hasStage(EN_RULES, st)).toBe(false);
    expect(EN_RULES.arrivals).toBe(true);
    expect(EN_RULES.passes).toBe(false);
    expect(EN_RULES.ai).toBeNull();
  });
});

describe('the gate and the shared pauses per language group', () => {
  afterEach(() => setRuleCodeResolver(null));

  it('keeps Japanese’s rows as before and another language’s apart', () => {
    const db = beforeList();
    migrateCleanup(db);
    setRuleCodeResolver((lib) => (lib === 'E' ? 'en' : 'ja'));
    expect(pauseScopeOf('J')).toBe(JAPANESE_SCOPE);
    expect(pauseScopeOf('E')).toBe('lang:en');
    pauseField(db, 'J', 2, 'title', 'gate', 'below');
    pauseField(db, 'E', 2, 'authors', 'gate', 'below');
    const rows = db
      .prepare('SELECT library_id, field FROM stage_field_pauses ORDER BY field')
      .all() as { library_id: string; field: string }[];
    expect(rows).toEqual([
      { library_id: 'lang:en', field: 'authors' },
      { library_id: '', field: 'title' },
    ]);
    expect(listFieldPauses(db, 'J', 2).map((p) => p.field)).toEqual(['title']);
    expect(listFieldPauses(db, 'M', 2).map((p) => p.field)).toEqual(['title']);
    expect(listFieldPauses(db, 'E', 2).map((p) => p.field)).toEqual(['authors']);
    resumeField(db, 'E', 2);
    expect(listFieldPauses(db, 'J', 2).map((p) => p.field)).toEqual(['title']);
    expect(listFieldPauses(db, 'E', 2)).toEqual([]);

    saveGatePart(db, 2, 'books', 'J', { n: 1 });
    saveGatePart(db, 2, 'books', 'M', { n: 2 });
    saveGatePart(db, 2, 'books', 'E', { n: 3 });
    expect(gateParts(db, 2, 'books', 'M').map((p) => p.libraryId)).toEqual(['M', 'J']);
    expect(gateParts(db, 2, 'books', 'E').map((p) => p.libraryId)).toEqual(['E']);
    expect(gateParts(db, 2, 'books').length).toBe(3);
  });

  it('without a resolver every library is in the Japanese group (tools, older callers)', () => {
    expect(pauseScopeOf('anything')).toBe('');
  });
});

describe('an English library in the cleanup: stages 1-3 and the import (part C), nothing else', () => {
  let env: CleanupEnv;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const libOf = (folder: string) => listLibraries(env.db).find((l) => l.folder === folder)!.id;
  const E = () => libOf('english-library');
  const M = () => libOf('manga-library');

  beforeAll(async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    const english = env.root.library('english-library');
    const manga = env.root.library('manga-library');
    await env.lib.addBook({ title: 'A', authors: ['作者'] });
    await english.addBook({ title: 'English book', authors: ['Author'] });
    await manga.addBook({ title: 'M', authors: ['作者'] });
    await made.setup();
    for (const [lib, folder, lang] of [
      [english, 'english-library', 'en'],
      [manga, 'manga-library', 'ja'],
    ] as const) {
      lib.age();
      await env.indexer.checkLibrary(listLibraries(env.db).find((l) => l.folder === folder)!);
      updateLibrary(env.db, libOf(folder), { language: lang, enabled: true });
    }
    await request(env.app)
      .post('/api/v1/cleanup-apply/heartbeat')
      .set(auth(env.applyToken()))
      .send({
        ...healthyHeartbeat(),
        libraries: ['japanese-library', 'manga-library', 'english-library'],
      })
      .expect(200);
  }, 120_000);

  afterAll(async () => {
    await env?.close();
  });

  const put = (body: unknown) =>
    request(env.app).put('/api/v1/cleanup/settings').set(auth(env.userToken())).send(body);

  it('derives the list as before while it is unset', () => {
    expect(getSettings(env.cleanupDb).libraries).toBeNull();
    expect(env.service.cleanupLibraries()).toEqual([env.libraryId(), M()]);
    expect(env.service.targetLibrary()).toBe(env.libraryId());
  });

  it('adds the English library; the first of the list is the default', async () => {
    await put({ libraries: [env.libraryId(), M(), E()] }).expect(200);
    expect(env.service.cleanupLibraries()).toEqual([env.libraryId(), M(), E()]);
    expect(env.service.targetLibrary()).toBe(env.libraryId());
    const st = await request(env.app)
      .get(`/api/v1/cleanup/status?library=${E()}`)
      .set(auth(env.userToken()))
      .expect(200);
    expect(st.body.rules.stages).toEqual([1, 2, 3, 4]);
    expect(st.body.rules.passes).toBe(false);
    expect(st.body.rules.arrivals).toBe(true);
    expect(st.body.rules.note).toBe(
      'The cleanup has no rules for stage 5 of English books yet: only stages 1, 2, 3 and 4 (stage 4 as Preview only), new arrivals and the safety checks run in this library',
    );
    const ja = await request(env.app)
      .get(`/api/v1/cleanup/status?library=${M()}`)
      .set(auth(env.userToken()))
      .expect(200);
    expect(ja.body.rules).toEqual({
      stages: [1, 2, 3, 4, 5],
      passes: true,
      arrivals: true,
      note: null,
    });
  });

  it('runs stages 1-3 there and stage 4 as Preview (part D): stage 5 and the passes are refused', async () => {
    const parts = env.service.lp(E());
    expect(parts.analysis).not.toBeNull();
    expect(parts.analysis2).not.toBeNull();
    expect(parts.analysis3).not.toBeNull();
    // Part D: the English stage 4, never the Japanese analysis.
    expect(parts.en4).not.toBeNull();
    expect([parts.analysis4, parts.stage5, parts.inherit]).toEqual([null, null, null]);
    await request(env.app)
      .put(`/api/v1/cleanup/stages/1?library=${E()}`)
      .set(auth(env.userToken()))
      .send({ mode: 'analyse' })
      .expect(200);
    expect(getStage(env.cleanupDb, E(), 1).mode).toBe('analyse');
    const r5 = await request(env.app)
      .put(`/api/v1/cleanup/stages/5?library=${E()}`)
      .set(auth(env.userToken()))
      .send({ mode: 'analyse' })
      .expect(409);
    expect(r5.body.error.message).toBe(
      'Stage 5 has no rules for English books yet: only stages 1, 2, 3 and 4 and the safety checks run in this library',
    );
    expect(getStage(env.cleanupDb, E(), 5).mode).toBe('off');
    // Stage 4: Preview yes, On no (part E).
    const r4 = await request(env.app)
      .put(`/api/v1/cleanup/stages/4?library=${E()}`)
      .set(auth(env.userToken()))
      .send({ mode: 'on' })
      .expect(409);
    expect(r4.body.error.message).toBe(
      'Stage 4 of this library is Preview only for now: its writes come with the AI check',
    );
    expect(getStage(env.cleanupDb, E(), 4).mode).toBe('off');
    expect(env.service.noRulesFor(E(), 2)).toBeNull();
    expect(env.service.noRulesFor(E(), 3)).toBeNull();
    expect(env.service.noArrivalsFor(E())).toBeNull();
    expect(env.service.noPassesFor(E(), 'Calibre’s trash')).toMatch(/no rules for English books/);
    // Japanese libraries are untouched by the English library's rules.
    expect(env.service.lp(env.libraryId()).analysis2).not.toBeNull();
    expect(env.service.lp(M()).analysis4).not.toBeNull();
  });

  it('takes an import pair into the English library (part C)', async () => {
    const arrivals = getSettings(env.cleanupDb).arrivals;
    const pairs = [{ id: 'en', source: 'books/english', libraryId: E() }];
    expect(env.service.arrivalPairsRefusal({ pairs })).toBeNull();
    await put({ arrivals: { ...arrivals, pairs } }).expect(200);
    expect(getSettings(env.cleanupDb).arrivals.pairs.map((p) => p.libraryId)).toEqual([E()]);
    await put({ arrivals: { ...arrivals, pairs: [] } }).expect(200);
  });

  it('refuses a library the reader has off, the move’s target while the move runs, and an empty list', async () => {
    updateLibrary(env.db, E(), { enabled: false });
    await put({ libraries: [env.libraryId(), M(), E()] }).expect(200); // already in the list
    await put({ libraries: [env.libraryId(), M()] }).expect(200);
    await put({ libraries: [env.libraryId(), M(), E()] }).expect(400);
    updateLibrary(env.db, E(), { enabled: true });
    await put({ libraries: [] }).expect(400);
    env.cleanupDb.prepare("UPDATE calibre_move_state SET mode = 'analyse'").run();
    const r = await put({ libraries: [env.libraryId()] }).expect(400);
    expect(r.body.error.message).toMatch(/move/i);
    env.cleanupDb.prepare("UPDATE calibre_move_state SET mode = 'off'").run();
    await put({ libraries: [env.libraryId()] }).expect(200);
    // Taking a library off keeps its state.
    setStageMode(env.cleanupDb, M(), 1, 'analyse');
    await put({ libraries: [env.libraryId(), M(), E()] }).expect(200);
    expect(getStage(env.cleanupDb, M(), 1).mode).toBe('analyse');
  });

  it('a list naming the English library first makes it the default (no folder default left)', async () => {
    await put({ libraries: [E(), env.libraryId()] }).expect(200);
    expect(env.service.targetLibrary()).toBe(E());
    await put({ libraries: [env.libraryId(), M(), E()] }).expect(200);
    expect(env.service.targetLibrary()).toBe(env.libraryId());
  });
});
