/**
 * Bookmeter asked again for books without a link (src/cleanup/stage4/bookmeter-reask.ts): when a
 * book is due, and its requests' place on the queue. The pass itself runs in tests/wp20d-stage4.test.ts.
 */
import Database from 'better-sqlite3';
import { gunzipSync, gzipSync } from 'node:zlib';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { ensureStageRows, updateStage } from '../src/cleanup/stages';
import { makeTempDir } from './helpers/spawn-server';
import { describe, expect, it } from 'vitest';
import {
  bookmeterReaskKey,
  DAY_MS,
  emptyReask,
  lowerReaskRequests,
  plainTitle,
  reaskProven,
  recordReaskReview,
  REASK_PRIORITY,
  reaskDue,
  reaskNotTheBook,
  type BookmeterReask,
} from '../src/cleanup/stage4/bookmeter-reask';
import { bookmeterStores } from './helpers/stage4-fixture';

const now = Date.UTC(2026, 11, 23, 12);
const done = (at: number, extra: Partial<BookmeterReask> = {}): BookmeterReask => ({
  at,
  oneOff: false,
  phase: 'done',
  ...extra,
});

describe('Bookmeter asked again', () => {
  it('asks every answer stored more than a day before the first look once', () => {
    const r = emptyReask(now, true);
    expect(r.oneOffBefore).toBe(now - DAY_MS);
    expect(reaskDue(now - 30 * DAY_MS, undefined, r.oneOffBefore, 60, now)).toEqual({
      due: true,
      oneOff: true,
    });
    // Answered within the last day: the age rule only.
    expect(reaskDue(now - 3_600_000, undefined, r.oneOffBefore, 60, now).due).toBe(false);
  });

  it('asks again by age after that, and never with 0 days', () => {
    const before = now - DAY_MS;
    expect(reaskDue(now - 61 * DAY_MS, done(now - 59 * DAY_MS), before, 60, now).due).toBe(false);
    expect(reaskDue(now - 90 * DAY_MS, done(now - 60 * DAY_MS), before, 60, now)).toEqual({
      due: true,
      oneOff: false,
    });
    // An answer stored after the first look, 60 days old.
    expect(reaskDue(now - 60 * DAY_MS, undefined, now - 70 * DAY_MS, 60, now).due).toBe(true);
    expect(reaskDue(now - 400 * DAY_MS, undefined, before, 0, now).due).toBe(false);
  });

  it('never asks a book still waiting for its answers, nor one whose match is held', () => {
    const before = now - DAY_MS;
    const old = now - 400 * DAY_MS;
    expect(reaskDue(old, { at: old, oneOff: true, phase: 'search' }, before, 60, now).due).toBe(
      false,
    );
    expect(reaskDue(old, done(old, { held: true }), before, 60, now).due).toBe(false);
  });

  it('keys each ask by title and day, apart from the stored search', () => {
    expect(bookmeterReaskKey('魔法使いの旅 1', now)).toBe('search-jp:魔法使いの旅 1\n@2026-12-23');
  });

  it('never takes a match whose store list is another edition’s, nor a comic across editions cut into other volumes', () => {
    const list = bookmeterStores('9784797363371', '27693446');
    // The store list names another ISBN than the book holds (the copy check's Cat Shit One JP 愛蔵版).
    expect(reaskNotTheBook({ isbn: '9784797300000' }, list, true, 'x', 'x')).toMatch(/isbn/);
    // The same ISBN, or none held: the book's own.
    expect(reaskNotTheBook({ isbn: '9784797363371' }, list, false, 'x', 'x')).toBeNull();
    expect(reaskNotTheBook({}, list, false, 'x', 'x')).toBeNull();
    // A comic's 愛蔵版 and the plain listing.
    expect(reaskNotTheBook({}, list, true, 'Cat Shit One JP 愛蔵版', 'Cat Shit One JP')).toMatch(
      /cut into other volumes/,
    );
    // A text book: the edition words decide nothing here.
    expect(reaskNotTheBook({}, list, false, '銀河 新装版', '銀河')).toBeNull();
  });
});

describe('lowerReaskRequests', () => {
  it('moves only queued requests that asked-again books alone wait on behind every other lookup', () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE fetch_requests (id INTEGER PRIMARY KEY, state TEXT, priority INTEGER);
      CREATE TABLE fetch_waiters (library_id TEXT, calibre_uuid TEXT, step TEXT, request_id INTEGER, ready INTEGER);`);
    const req = db.prepare('INSERT INTO fetch_requests (id, state, priority) VALUES (?, ?, ?)');
    const wait = db.prepare("INSERT INTO fetch_waiters VALUES (?, 'u', 's', ?, 0)");
    req.run(1, 'queued', -1); // the look again's own search
    wait.run('L#reask', 1);
    req.run(2, 'queued', -1); // a store list another pass waits on too
    wait.run('L#reask', 2);
    wait.run('L', 2);
    req.run(3, 'done', -1); // answered: left as it is
    wait.run('L#reask', 3);
    req.run(4, 'queued', -4); // another pass's alone
    wait.run('L', 4);
    req.run(5, 'queued', -1); // both libraries' looks again
    wait.run('L#reask', 5);
    wait.run('M#reask', 5);
    expect(lowerReaskRequests(db, REASK_PRIORITY)).toBe(2);
    const prio = (id: number) =>
      (
        db.prepare('SELECT priority FROM fetch_requests WHERE id = ?').get(id) as {
          priority: number;
        }
      ).priority;
    expect([1, 2, 3, 4, 5].map(prio)).toEqual([REASK_PRIORITY, -1, -1, -4, REASK_PRIORITY]);
    // Below every other pass's priority.
    expect(REASK_PRIORITY).toBeLessThan(-6);
    expect(lowerReaskRequests(db, REASK_PRIORITY)).toBe(0);
  });
});

describe('reaskProven: written without a review only when proven the book’s', () => {
  const hit = (id: string, title: string, authors: string[]) => ({
    id,
    title,
    authors,
    pages: null,
  });
  const x = (h: ReturnType<typeof hit>, stores: Record<string, string>, proof?: string[]) =>
    ({
      at: 0,
      oneOff: true,
      phase: 'done',
      hits: [h],
      accepted: { id: h.id, reason: 'r' },
      stores,
      ...(proof ? { proof } : {}),
    }) as BookmeterReask;

  it('takes a store list that names the book’s own BOOK☆WALKER id or ISBN', () => {
    const h = hit('1', '未踏召喚://ブラッドサイン(9) (電撃文庫)', ['鎌池 和馬']);
    const st = { bookwalker: 'bw-1', isbn: '9784049121667', honto: '29367058' };
    expect(reaskProven(x(h, st, ['bookwalker']), { bookwalker: 'bw-1' }, 'x', ['y'])).toBe(true);
    // Stored before the proof was kept: read from the store ids.
    expect(reaskProven(x(h, st), { bookwalker: 'bw-1' }, 'x', ['y'])).toBe(true);
    expect(reaskProven(x(h, st), { isbn: '4049121668' }, 'x', ['y'])).toBe(true);
  });

  it('takes the book’s own title and author when only the Bookmeter id is added', () => {
    const h = hit('2', '時間管理の極意 (アースパブリッシング)', ['＜編＞地球ブログ']);
    expect(reaskProven(x(h, {}), {}, '時間管理の極意', ['<編>地球ブログ'])).toBe(true);
    const h2 = hit('3', '大嫌い彼氏　後編', ['新矢 イチ']);
    expect(reaskProven(x(h2, {}), {}, '大嫌い彼氏 後編', ['新矢イチ'])).toBe(true);
  });

  it('leaves for a review every match the review found wrong', () => {
    // Another book of the series: the bracket is the title.
    const h1 = hit('4', '読む世界遺産: 日本編【法隆寺・完全版】 日本の世界遺産', ['佳那 塁']);
    expect(reaskProven(x(h1, {}), {}, '読む世界遺産 日本編【法隆寺・西院】', ['佳那塁'])).toBe(
      false,
    );
    // Another book with the same main title.
    const h2 = hit('5', 'スタア 性転のへきれき', ['桜沢ゆう']);
    expect(reaskProven(x(h2, {}), {}, 'スタア: 今日から女付き人になりなさい', ['桜沢ゆう'])).toBe(
      false,
    );
    // Another edition.
    const h3 = hit('6', '来ちゃった人: みさと編　後編　R版', ['さくらさく']);
    expect(reaskProven(x(h3, {}), {}, '来ちゃった人: みさと編 後編', ['さくらさく'])).toBe(false);
    // An omnibus matched to its first volume, whose ids it would add.
    const h4 = hit('7', 'レベル無限の契約者~神剣とスキルで世界最強~', ['わたがし大五郎']);
    const st4 = { bookwalker: 'bw-v1', isbn: '9784864725484' };
    expect(
      reaskProven(
        x(h4, st4),
        { amazon_jp: 'B07Q1CL1G2' },
        '【合本版1-3巻】レベル無限の契約者～神剣とスキルで世界最強～',
        ['わたがし大五郎'],
      ),
    ).toBe(false);
    // A free text given a print edition's ISBN, same title and author.
    const h5 = hit('8', '邪宗門', ['芥川竜之介']);
    expect(reaskProven(x(h5, { isbn: '9784000000000' }), {}, '邪宗門', ['芥川竜之介'])).toBe(false);
    // Another author.
    const h6 = hit('9', '古事記 (少年少女世界名作全集)', ['桂木 寛子']);
    expect(reaskProven(x(h6, {}), {}, '古事記', ['太安万侶'])).toBe(false);
  });

  it('compares titles with one trailing label set aside, nothing else', () => {
    expect(plainTitle('執愛戦略　〜今夜も彼の身体に溺れて〜 (濃蜜ラブルージュ)')).toBe(
      plainTitle('執愛戦略 〜今夜も彼の身体に溺れて〜'),
    );
    expect(plainTitle('王妃のプライド2【８】')).not.toBe(plainTitle('王妃のプライド2 8'));
  });
});

describe('recordReaskReview', () => {
  it('marks held matches only, and never while a pass goes through the books', () => {
    const s0 = initCleanupDatabase(makeTempDir('reask-review'));
    if (!s0.ok) throw new Error(s0.error);
    const db = s0.db;
    const L = 'lib-1';
    ensureStageRows(db, L);
    const put = db.prepare(
      "INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at) VALUES (?, ?, 'online', 1, ?, 0)",
    );
    const ev = (held: boolean) =>
      gzipSync(JSON.stringify({ bookmeter: { reask: { phase: 'done', held, oneOff: true } } }));
    put.run(L, 'held', ev(true));
    put.run(L, 'done', ev(false));
    const read = (u: string) =>
      JSON.parse(
        gunzipSync(
          (
            db
              .prepare(
                'SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ?',
              )
              .get(L, u) as { data: Buffer }
          ).data,
        ).toString('utf8'),
      ).bookmeter.reask;
    const marks = [
      { uuid: 'held', right: false, why: 'another edition' },
      { uuid: 'done', right: true, why: 'x' },
      { uuid: 'missing', right: true, why: 'x' },
    ];
    updateStage(db, L, 4, { progress: { bookmeterReask: { phase: 'scan' } } });
    expect(() => recordReaskReview(db, L, marks, 5)).toThrow(/going through the books/);
    expect(read('held').reviewed).toBeUndefined();
    updateStage(db, L, 4, { progress: { bookmeterReask: { phase: 'answers' } } });
    expect(recordReaskReview(db, L, marks, 5)).toEqual({ marked: 1, notHeld: ['done', 'missing'] });
    expect(read('held').reviewed).toEqual({ right: false, why: 'another edition', at: 5 });
    expect(read('done').reviewed).toBeUndefined();
    db.close();
  });
});
