/**
 * Ids of another volume (wrong-volume/): the rules on real cases from the measurement
 * (2026-11-30, openBD's records of the libraries' ISBNs) and the pass end to end on a cleanup.db,
 * a stand-in for stage 4's snapshot and the real fetch queue.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import type { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { openbdRequest, openbdRequestIsbns } from '../src/cleanup/wrong-volume/openbd';
import { creditsDiffer } from '../src/cleanup/wrong-volume/kind';
import { WV_RULES_VERSION, WrongVolumePass, isbn13Of } from '../src/cleanup/wrong-volume/pass';
import {
  bookNumber,
  followedWrong,
  isbnMisfit,
  judgeIsbn,
  namedInRecord,
  parseOpenbd,
  recordKind,
  recordSharedByMates,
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

  it('rules 2: a record whose title the publisher gave several ISBNs of the series tells no volumes apart (ドラえもん)', () => {
    // openBD, 2026-12-13: ISBNs …140010-9 (volume 10), …140506-7 (26) and …140001-7 (1) all
    // answer 「ドラえもん 1」, 1979-03.
    const rec = { isbn: '9784091400109', title: 'ドラえもん 1' };
    expect(j('ドラえもん（10）', 'ドラえもん', rec.title).verdict).toBe('wrong');
    const mates = [
      { isbn: '9784091401014', number: 11, recordTitle: 'ドラえもん 1' },
      { isbn: '9784091400017', number: 1, recordTitle: 'ドラえもん 1' },
    ];
    expect(recordSharedByMates(rec, 1, mates)).toBe(true);
    // The series' real volume 1 holding that title is no sign of it, nor the same ISBN on
    // another book (the usual case: volume 1's ISBN copied onto every volume), nor a mate whose
    // record is its own.
    expect(recordSharedByMates(rec, 1, [mates[1]])).toBe(false);
    expect(
      recordSharedByMates(rec, 1, [{ isbn: rec.isbn, number: 11, recordTitle: 'ドラえもん 1' }]),
    ).toBe(false);
    expect(
      recordSharedByMates(rec, 1, [
        { isbn: '9784091401014', number: 11, recordTitle: 'ドラえもん 11' },
        { isbn: '9784091401021', number: null, recordTitle: 'ドラえもん 1' },
      ]),
    ).toBe(false);
  });

  it('rules 2: a book titled by its volume’s subtitle is named in the record’s own text', () => {
    // openBD, 2026-12-13: 9784040737492 「新米錬金術師の店舗経営. 04」, its text content
    // 「ちょっと困った訪問者\n新米錬金術師の店舗経営. 04 ちょっと困った訪問者」.
    const notes = 'ちょっと困った訪問者\n新米錬金術師の店舗経営. 04 ちょっと困った訪問者';
    expect(
      judgeIsbn(
        { title: 'ちょっと困った訪問者', series: null },
        { title: '新米錬金術師の店舗経営. 04' },
      ).why,
    ).toBe('the record is another book (no words in common)');
    expect(namedInRecord('ちょっと困った訪問者', notes)).toBe(true);
    expect(namedInRecord('遺された希望', '遺された希望')).toBe(true);
    // Another book's record never names it; a short title proves nothing; no text, no proof.
    expect(namedInRecord('まったく別の本', notes)).toBe(false);
    expect(namedInRecord('訪問者', notes)).toBe(false);
    expect(namedInRecord('ちょっと困った訪問者', null)).toBe(false);
    expect(namedInRecord('ちょっと困った訪問者', '')).toBe(false);
    const recs = parseOpenbd(
      JSON.stringify([
        {
          summary: { isbn: '9784040737492', title: '新米錬金術師の店舗経営. 04' },
          onix: { CollateralDetail: { TextContent: [{ TextType: '04', Text: notes }] } },
        },
      ]),
    );
    expect(recs.get('9784040737492')?.notes).toBe(notes);
  });

  it('reads openBD’s answer and builds its request', () => {
    const recs = parseOpenbd(
      JSON.stringify([
        { summary: { isbn: '9784000000017', title: 'X. 1', series: '電撃文庫' } },
        null,
      ]),
    );
    expect([...recs.values()]).toEqual([
      {
        isbn: '9784000000017',
        title: 'X. 1',
        label: '電撃文庫',
        publisher: null,
        credits: [],
        notes: '',
      },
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

describe('ids of another volume: the kind of edition (real cases)', () => {
  const m = (
    title: string,
    tags: string[],
    chars: number | null,
    record: { title: string; label: string | null; credits?: string[] | null },
    series: string | null = null,
  ) =>
    isbnMisfit(
      { title, series, tags, chars, authors: ['著者'], illustrators: ['絵師'] },
      { credits: ['著者', '漫画家'], ...record },
    );

  it('a novel holding its manga adaptation’s ISBN is wrong', () => {
    // 塩対応の佐藤さんが俺にだけ甘い 4 (100,721 characters) held 「@comic Vol.4」.
    expect(
      m('塩対応の佐藤さんが俺にだけ甘い 4', ['ライトノベル'], 100721, {
        title: '塩対応の佐藤さんが俺にだけ甘い@comic. Vol.4',
        label: '裏少年サンデーコミックス',
      }),
    ).toMatchObject({ verdict: 'wrong', kind: true });
    expect(
      m('神は遊戯に飢えている。4', ['ライトノベル'], 86685, {
        title: '神は遊戯に飢えている。 4',
        label: 'MFコミックス. アライブシリーズ',
      }).verdict,
    ).toBe('wrong');
  });

  it('a manga holding the novel’s ISBN is wrong, a manga-bunko edition is not', () => {
    expect(
      m('ポーション、わが身を助ける 第5話', ['マンガ'], 0, {
        title: 'ポーション、わが身を助ける. 5',
        label: 'ヒーロー文庫',
        credits: ['著者'],
      }).verdict,
    ).toBe('wrong');
    expect(recordKind({ title: '火の鳥. 1', label: '手塚治虫文庫全集' })).toBeNull();
    expect(
      recordKind({ title: '劇画「蟹工船」小林多喜二の世界', label: '講談社+α文庫' }),
    ).toBeNull();
    expect(recordKind({ title: 'カーマ・スートラ', label: 'まんがで読破' })).toBe('comic');
  });

  it('rules 2: a manga’s own 文庫 edition credits everyone the manga does; a novel’s record lacks the artist', () => {
    // openBD, 2026-12-13: のぞき屋 1 (小学館文庫) credits 山本, 英夫, 1968-; 凹村戦争 (ハヤカワ文庫)
    // 西島, 大介: the manga's own people, so the card keeps the ISBN (pass.ts judgeBook).
    const none: string[] = [];
    expect(
      creditsDiffer('manga', { authors: ['山本英夫'], illustrators: none }, ['山本, 英夫, 1968-']),
    ).toBe(false);
    expect(
      creditsDiffer('manga', { authors: ['西島大介'], illustrators: none }, ['西島, 大介']),
    ).toBe(false);
    // 小隊 (文春文庫) credits only the novelist; the manga credits its artist too: the novel's.
    expect(
      creditsDiffer('manga', { authors: ['砂川文次', '柏葉比呂樹'], illustrators: none }, [
        '砂川, 文次, 1990-',
      ]),
    ).toBe(true);
  });

  it('never from a title’s own words, a scan, or a book without a count', () => {
    // マンガ / 漫画 in a title are the story's words: the 電撃文庫 ISBN is the novel's.
    expect(
      m(
        'エロマンガ先生(9) 紗霧の新婚生活',
        ['ライトノベル'],
        90000,
        { title: 'エロマンガ先生. 9', label: '電撃文庫' },
        'エロマンガ先生',
      ).verdict,
    ).toBe('right');
    // 画像のみ: a scan of any book; its text edition's ISBN is right.
    expect(
      m('日本文法 口語篇・文語篇', ['画像のみ'], 0, {
        title: '日本文法 : 口語篇・文語篇',
        label: '講談社学術文庫',
      }).verdict,
    ).toBe('unknown');
    // A novel's tag but no count yet (a new arrival): not judged by its kind.
    expect(m('X', ['ライトノベル'], null, { title: 'X 1', label: 'MFコミックス' }).verdict).toBe(
      'unknown',
    );
  });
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
    tags?: string[];
    chars?: number;
    authors?: string[];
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
  /** openBD's labels (summary.series) by ISBN. */
  const LABELS: Record<string, string> = {};
  /** Stores' pages by URL (Natively, Amazon), served by the fetcher stand-in. */
  const PAGES: Record<string, string> = {};
  /** The people openBD's record credits (onix Contributor), by ISBN; default the book's author. */
  const CREDITS: Record<string, string[]> = {};
  let main: Database.Database;
  const snapshot = () => ({
    books: new Map(
      BOOKS.map((b) => [
        b.id,
        {
          uuid: b.uuid,
          calibreId: b.id,
          title: b.title,
          authors: b.authors ?? ['作者'],
          identifiers: { ...b.ids },
          tags: b.tags ?? [],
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
    // D3 (the book's own RanobeDB entry): none of these books has one.
    prepareSharedIds: async () => {},
    loadOnline: () => null,
    heldElsewhere: () => () => false,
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
    // The reader's index: each book's character count.
    main = new Database(':memory:');
    main.exec(`CREATE TABLE books (id TEXT PRIMARY KEY, char_count INTEGER, title TEXT, series_id INTEGER);
      CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE book_identifiers (book_id TEXT, type TEXT, value TEXT);
      CREATE TABLE book_sources (book_id TEXT, kind TEXT, library_id TEXT, calibre_uuid TEXT, missing_at INTEGER);`);
  });
  afterEach(() => {
    db.close();
    main.close();
  });
  const counted = (uuid: string, chars: number) => {
    main.prepare('INSERT INTO books (id, char_count) VALUES (?, ?)').run('r' + uuid, chars);
    main
      .prepare("INSERT INTO book_sources VALUES (?, 'calibre', ?, ?, NULL)")
      .run('r' + uuid, LIB, uuid);
  };

  const makePass = (scoped = false) =>
    new WrongVolumePass({
      scoped,
      db,
      main,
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
        // A store's own page (Natively's, Amazon's) as the site writes it.
        if (PAGES[c.url] !== undefined) {
          q.report(c.id, c.leaseToken, answer(PAGES[c.url]), clock);
          continue;
        }
        asked++;
        const isbns = /isbn=([^&]*)/.exec(c.body ?? '')?.[1].split(',') ?? [];
        const body = JSON.stringify(
          isbns.map((x) =>
            OPENBD[x]
              ? {
                  summary: { isbn: x, title: OPENBD[x], series: LABELS[x] },
                  onix: {
                    DescriptiveDetail: {
                      Contributor: (CREDITS[x] ?? ['作者']).map((n) => ({
                        PersonName: { content: n },
                      })),
                    },
                  },
                }
              : null,
          ),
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
    expect(p.state().progress.select).toMatchObject({ judgeable: 4, yours: 1 });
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
      // A book whose title prints no number is judged too since the series audit (2026-12-01),
      // for another book or part; its record is neither, so it stays.
      {
        calibre_uuid: 'y1',
        verdict: 'unknown',
        record_number: null,
        why: 'the book prints no number',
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
    // Every ISBN asked is kept (found or not), so the next run asks nothing (y1 is asked too since
    // the series audit).
    expect(db.prepare(`SELECT COUNT(*) AS n FROM openbd_records`).get()).toEqual({ n: 4 });
    p.again();
    await run(p, (ph) => ph === 'spot' || ph === 'done');
    expect(asked).toBe(1);
  });

  // 2026-12-22: a look that leaves nothing to write and nothing waiting stands in for the spot check.
  const openOther = (uuid: string) =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 0, ?, 'identifiers', '{}', '{}', 'test', '{}', 'auto', NULL, 'proposed', 'other:1', 1, 1)`,
      )
      .run(LIB, uuid);
  const ours = () =>
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id LIKE 'wrong-volume:%'`,
        )
        .get() as { n: number }
    ).n;

  it('a look that lists nothing can be switched On and approves the rules; nothing is written by it', async () => {
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x1', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    const p = makePass();
    p.setMode('analyse');
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.propose).toMatchObject({ proposed: 0, held: 0 });
    expect(p.emptyLook()).toBe(true);
    expect(p.status()).toMatchObject({ emptyLook: true, spot: { size: 0, passed: false } });
    expect(p.approvedRules()).toBeNull();
    p.setMode('on');
    expect(p.approvedRules()).toBe(WV_RULES_VERSION);
    expect(ours()).toBe(0);
    expect(makePass(true).emptyLook()).toBe(false);
    // The daily pass under those rules writes what the rules give a book, and only that.
    db.prepare(`DELETE FROM user_fields WHERE calibre_uuid = 'x1'`).run();
    const d = makePass(true);
    for (let i = 0; i < 500; i++) {
      const why = await d.forRun(7, ['x1'], true);
      if (why === null) break;
      if (why !== 'more') fetchAll();
    }
    expect(
      db
        .prepare(`SELECT calibre_uuid AS u, new_json, state FROM proposed_changes ORDER BY id`)
        .all(),
    ).toEqual([{ u: 'x1', new_json: JSON.stringify({ bookmeter: 'm1' }), state: 'applied' }]);
    // An On card after a rules change: its next look that lists nothing approves them.
    db.prepare(`UPDATE wrong_volume_state SET approved_rules = 1`).run();
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x1', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    p.again();
    expect(p.emptyLook()).toBe(false);
    await run(p, (ph) => ph === 'done');
    expect(p.state().mode).toBe('on');
    expect(p.approvedRules()).toBe(WV_RULES_VERSION);
  });

  it('a look whose only change waits behind another open change is no empty look', async () => {
    openOther('x1');
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.propose).toMatchObject({ proposed: 0, held: 1 });
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    db.prepare(`UPDATE wrong_volume_state SET mode = 'on', approved_rules = 1`).run();
    p.again();
    await run(p, (ph) => ph === 'done');
    expect(p.approvedRules()).toBe(1);
    expect(ours()).toBe(0);
  });

  it('a look that listed removals is never an empty look, before or after its write', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    expect(p.emptyLook()).toBe(false);
    for (const s of p.listSpot()) p.setVerdict(s.book.uuid, s.key, 'right');
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    expect(p.emptyLook()).toBe(false);
  });

  it('rules 2: never another volume by a title openBD gives another book of the series under another ISBN', async () => {
    // x1 holds …031, whose record is volume 3. A series-mate printing 5 holds another ISBN whose
    // record carries that same title: the publisher's records tell no volumes apart.
    main.exec(`INSERT INTO series VALUES (1, 'X物語');
      INSERT INTO books (id, title, series_id) VALUES ('bx1', 'X物語 1', 1), ('bm5', 'X物語 5', 1);
      INSERT INTO book_sources VALUES ('bx1', 'calibre', 'L', 'x1', NULL), ('bm5', 'calibre', 'L', 'm5', NULL);
      INSERT INTO book_identifiers VALUES ('bm5', 'isbn', '978-4-00-000077-7');`);
    db.prepare(
      `INSERT INTO openbd_records (isbn, found, title, credits, notes, read_at) VALUES ('9784000000777', 1, ?, '[]', '', 1)`,
    ).run(OPENBD['9784000000031']);
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' || ph === 'done');
    expect(
      db
        .prepare(
          `SELECT verdict, why, removals_json FROM wrong_volume_books WHERE calibre_uuid = 'x1'`,
        )
        .get(),
    ).toEqual({
      verdict: 'unknown',
      why: 'openBD gives several ISBNs of the series this same title',
      removals_json: null,
    });
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE calibre_uuid = 'x1'`).get(),
    ).toEqual({ n: 0 });
  });

  it('the daily pass judges a run’s books as the whole-library run does, lists them, and writes only under approved rules (one pipeline P1)', async () => {
    const rowsOf = (key: string) =>
      db
        .prepare(
          `SELECT calibre_uuid, verdict, record_number, why, removals_json FROM wrong_volume_books
           WHERE library_id = ? ORDER BY calibre_uuid`,
        )
        .all(key);
    const daily = makePass(true);
    const forRun = async (run: number, uuids: string[], write: boolean) => {
      for (let i = 0; i < 500; i++) {
        const why = await daily.forRun(run, uuids, write);
        if (why === null) return;
        if (why !== 'more') fetchAll();
      }
      throw new Error('the daily pass never finished');
    };
    // The whole-library run, up to its spot check.
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    const whole = rowsOf(LIB);
    const wholeNew = db
      .prepare(
        `SELECT calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1'`,
      )
      .all();
    // The daily pass over run 7's books (x1, x2, and z2 whose identifiers are yours): the same
    // verdicts for those books, under its own rows and its own analysis; the card's run untouched.
    expect(p.approvedRules()).toBe(null);
    // While the card's own run has a change of a book open, the daily pass holds its own.
    await forRun(6, ['x1'], false);
    expect(daily.daily()).toMatchObject({ run: 6, listed: 0, written: 0 });
    db.prepare(`DELETE FROM proposed_changes WHERE analysis_id = 'wrong-volume:1'`).run();
    await forRun(7, ['x1', 'x2', 'z2'], false);
    expect(rowsOf(LIB + '#new')).toEqual(
      (whole as { calibre_uuid: string }[]).filter((r) => ['x1', 'x2'].includes(r.calibre_uuid)),
    );
    expect(rowsOf(LIB)).toEqual(whole);
    expect(p.state().progress.phase).toBe('spot');
    expect(p.spotCounts().size).toBe(2);
    expect(
      db
        .prepare(
          `SELECT calibre_uuid, new_json, state FROM proposed_changes WHERE analysis_id = 'wrong-volume:new:7'`,
        )
        .all(),
    ).toEqual((wholeNew as object[]).map((r) => ({ ...r, state: 'proposed' })));
    expect(daily.daily()).toMatchObject({ run: 7, phase: 'done', books: 3, listed: 1, written: 0 });
    // The user passes the spot check and sets the card On: today's rules are the approved ones.
    for (const s of p.listSpot()) p.setVerdict(s.book.uuid, s.key, 'right');
    p.setMode('on');
    expect(p.approvedRules()).toBe(WV_RULES_VERSION);
    expect(p.status()).toMatchObject({
      rules: { version: WV_RULES_VERSION, approved: WV_RULES_VERSION },
    });
    // "Look again" on the card starts from nothing: the daily pass's listed change goes too.
    db.prepare(`UPDATE wrong_volume_state SET mode = 'analyse' WHERE library_id = ?`).run(LIB);
    p.again();
    expect(
      db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE state = 'proposed'`).get(),
    ).toEqual({ n: 0 });
    db.prepare(`UPDATE wrong_volume_state SET mode = 'off' WHERE library_id = ?`).run(LIB);
    // The next run, with nothing new: nothing listed is left, so nothing is judged or written.
    await forRun(8, [], true);
    expect(daily.daily()).toMatchObject({ run: 8, books: 0, listed: 0, written: 0 });
    // A run whose book holds another volume's ISBN, under approved rules: written.
    await forRun(9, ['x1'], true);
    expect(
      db
        .prepare(
          `SELECT calibre_uuid, new_json, state FROM proposed_changes WHERE analysis_id LIKE 'wrong-volume:new:%'`,
        )
        .all(),
    ).toEqual([
      { calibre_uuid: 'x1', new_json: JSON.stringify({ bookmeter: 'm1' }), state: 'applied' },
    ]);
    expect(daily.daily()).toMatchObject({ run: 9, phase: 'done', listed: 0, written: 1 });
    // The daily pass never takes the card's switch or its "Look again".
    expect(() => daily.setMode('on')).toThrow(/daily pass/);
    expect(() => daily.again()).toThrow(/daily pass/);
  });

  it('a change the daily pass listed and never wrote is judged again with the next run’s books', async () => {
    const daily = makePass(true);
    const forRun = async (run: number, uuids: string[], write: boolean) => {
      for (let i = 0; i < 500; i++) {
        const why = await daily.forRun(run, uuids, write);
        if (why === null) return;
        if (why !== 'more') fetchAll();
      }
    };
    await forRun(7, ['x1'], false);
    expect(daily.daily()).toMatchObject({ listed: 1, written: 0 });
    // Run 8 brings x2 only; x1's listed removal is made again under run 8 and written now.
    await forRun(8, ['x2'], true);
    expect(
      db.prepare(`SELECT analysis_id, calibre_uuid, state FROM proposed_changes ORDER BY id`).all(),
    ).toEqual([{ analysis_id: 'wrong-volume:new:8', calibre_uuid: 'x1', state: 'applied' }]);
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

  it('takes off the other kind of edition’s ISBN with the ids its listing gave in the same change', async () => {
    // K: a novel (120,000 characters) whose ISBN, 読書メーター id and honto id came in one change
    // from the manga's listing; its Amazon id came before and stays. S: a scan (画像のみ) of a
    // bunko book: never judged by its kind.
    BOOKS.push(
      {
        uuid: 'k1',
        id: 6,
        title: 'K物語',
        series: null,
        ids: { isbn: '9784000000079', bookmeter: 'mk', honto: 'hk', amazon_jp: 'B0K' },
        tags: ['ライトノベル'],
      },
      {
        uuid: 's1',
        id: 7,
        title: '日本文法',
        series: null,
        ids: { isbn: '9784000000086' },
        tags: ['画像のみ'],
      },
    );
    OPENBD['9784000000079'] = 'K物語 1';
    LABELS['9784000000079'] = 'MFコミックス';
    // The manga credits its artist, whom the novel doesn't.
    CREDITS['9784000000079'] = ['作者', '漫画家'];
    OPENBD['9784000000086'] = '日本文法';
    LABELS['9784000000086'] = '講談社学術文庫';
    try {
      counted('k1', 120000);
      counted('s1', 0);
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 6, 'k1', 'identifiers', ?, ?, 'bookmeter,isbn,honto', 'auto', 'applied', 'bookmeter-more:1', 1, 1)`,
      ).run(
        LIB,
        JSON.stringify({ amazon_jp: 'B0K' }),
        JSON.stringify({ amazon_jp: 'B0K', bookmeter: 'mk', isbn: '9784000000079', honto: 'hk' }),
      );
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      expect(
        db
          .prepare(
            `SELECT calibre_uuid, verdict, why, removals_json FROM wrong_volume_books WHERE calibre_uuid IN ('k1', 's1') ORDER BY calibre_uuid`,
          )
          .all(),
      ).toEqual([
        {
          calibre_uuid: 'k1',
          verdict: 'wrong',
          why: "a comic edition's ISBN (MFコミックス)",
          removals_json: JSON.stringify({
            isbn: '9784000000079',
            bookmeter: 'mk',
            honto: 'hk',
          }),
        },
        // The scan (画像のみ, no number in its title) is judged since every ISBN is (the series
        // audit, 2026-12-01) and left as it is: its record is no other book, part or volume.
        {
          calibre_uuid: 's1',
          verdict: 'unknown',
          why: 'the book prints no number',
          removals_json: null,
        },
      ]);
      const k = db
        .prepare(
          `SELECT new_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1' AND calibre_uuid = 'k1'`,
        )
        .get() as { new_json: string };
      expect(JSON.parse(k.new_json)).toEqual({ amazon_jp: 'B0K' });
    } finally {
      BOOKS.splice(-2);
      for (const x of ['9784000000079', '9784000000086']) {
        delete OPENBD[x];
        delete LABELS[x];
        delete CREDITS[x];
      }
    }
  });

  it('rules 4: takes off a 読書メーター listing of the other form with its store ids, and puts the book’s own in its place where proven', async () => {
    /** A listing's store list as 読書メーター serves it. */
    const stores = (urls: string[]) =>
      JSON.stringify({ resources: urls.map((url) => ({ alphabet_name: 'x', url })) });
    const save = (id: string, urls: string[]) => {
      const url = `https://bookmeter.com/api/v1/books/${id}/external_book_stores.json`;
      q.enqueue({ site: 'bookmeter', key: `stores:${id}`, url, priority: 0 }, null);
      PAGES[url] = stores(urls);
    };
    const kino = (isbn: string) => `https://www.kinokuniya.co.jp/f/dsg-01-${isbn}`;
    const hit = (
      id: string,
      title: string,
      authors: string[],
      registrations: number,
      listTitle?: string,
    ) => ({ id, title, authors, pages: null, registrations, listTitle });
    // Each book's saved 読書メーター answers (stage 4's facts).
    const ANSWERS: Record<string, ReturnType<typeof hit>[]> = {
      // 氷姫 2, a manga holding the novel's listing: the manga's listing (MFコミックス) is in the
      // answers beside the novel's; the search list's text is cut before the label.
      m1: [
        hit('n1', '氷姫 2 (電撃文庫)', ['皐月陽龍'], 900),
        hit('c1', '氷姫 2 (MFコミックス)', ['椀田 くろ'], 125, '氷姫 2 (MF…'),
      ],
      // 蟹船, a novel holding the まんがで読破 listing: its own listing names its Amazon id.
      t1: [
        hit('c2', '蟹船 (まんがで読破)', ['多喜二'], 1000),
        hit('n2', '蟹船', ['多喜二'], 60),
        hit('n3', '蟹船 (新潮文庫)', ['多喜二'], 6000),
      ],
      // カナ, the Kindle text of a novel holding the まんがで読破 listing: the only listing naming its
      // ISBN names a print book's Amazon page, not its own Kindle id: another edition, never added.
      t3: [hit('c6', 'カナ (まんがで読破)', ['多喜二'], 1000), hit('n6', 'カナ', ['多喜二'], 60)],
    };
    const before = BOOKS.length;
    const saved = (analysis as unknown as { bookmeterFacts?: unknown }).bookmeterFacts;
    try {
      BOOKS.push(
        {
          uuid: 'm1',
          id: 41,
          title: '氷姫 2',
          series: '氷姫',
          authors: ['椀田くろ', '皐月陽龍', 'みすみ'],
          ids: { bookmeter: 'n1', honto: 'h1', ebookjapan: '827719/A1', unext: 'u1' },
          tags: ['マンガ'],
        },
        {
          uuid: 't1',
          id: 42,
          title: '蟹船',
          series: null,
          authors: ['多喜二'],
          ids: { bookmeter: 'c2', amazon_jp: 'B00KANI000' },
          tags: ['小説'],
        },
        {
          uuid: 't3',
          id: 45,
          title: 'カナ',
          series: null,
          authors: ['多喜二'],
          ids: { bookmeter: 'c6', amazon_jp: 'B00KANA000', isbn: '9784000000147' },
          tags: ['小説'],
        },
        // Calibre names only the novelist on this manga: the novel's record credits everyone it
        // does, so its label alone is no proof, and its listing's BOOK☆WALKER page is not saved.
        {
          uuid: 'm2',
          id: 43,
          title: 'ヒモ',
          series: null,
          authors: ['暁雪'],
          ids: { bookmeter: 'n4' },
          tags: ['マンガ'],
        },
        // The listing names the book's own ISBN: judged by its ISBN alone (as before).
        {
          uuid: 't2',
          id: 44,
          title: '花嫁',
          series: null,
          authors: ['春場'],
          ids: { bookmeter: 'c5', isbn: '9784000000109' },
          tags: ['小説'],
        },
      );
      save('n1', [
        kino('9784000000093'),
        'https://honto.jp/ebook/pd_111.html',
        'https://ebookjapan.yahoo.co.jp/books/827719/A1',
      ]);
      // honto's id on the book is 'h1', not the list's 111: it stays.
      save('c2', [kino('9784000000116')]);
      save('n2', ['https://www.amazon.co.jp/dp/B00KANI000']);
      save('n3', ['https://www.amazon.co.jp/dp/4101084017']);
      save('n4', [kino('9784000000123')]);
      save('c5', [kino('9784000000109')]);
      save('c1', []);
      save('c6', [kino('9784000000130')]);
      save('n6', [kino('9784000000147'), 'https://www.amazon.co.jp/dp/4000000146']);
      OPENBD['9784000000130'] = 'カナ';
      LABELS['9784000000130'] = 'まんがで読破';
      CREDITS['9784000000130'] = ['多喜二', 'バンミカス'];
      OPENBD['9784000000147'] = 'カナ';
      LABELS['9784000000147'] = '新潮文庫';
      CREDITS['9784000000147'] = ['多喜二'];
      OPENBD['9784000000093'] = '氷姫 2';
      LABELS['9784000000093'] = '電撃文庫';
      CREDITS['9784000000093'] = ['皐月陽龍', 'みすみ'];
      OPENBD['9784000000116'] = '蟹船';
      LABELS['9784000000116'] = 'まんがで読破';
      CREDITS['9784000000116'] = ['多喜二', 'バンミカス'];
      OPENBD['9784000000123'] = 'ヒモ';
      LABELS['9784000000123'] = 'MF文庫J';
      CREDITS['9784000000123'] = ['暁雪'];
      OPENBD['9784000000109'] = '花嫁 1';
      LABELS['9784000000109'] = 'KCDX';
      CREDITS['9784000000109'] = ['春場'];
      fetchAll();
      counted('m1', 1200);
      counted('t1', 90000);
      counted('m2', 900);
      counted('t2', 80000);
      counted('t3', 90000);
      (analysis as unknown as { bookmeterFacts: unknown }).bookmeterFacts = (
        _l: string,
        u: string,
      ) => {
        const b = BOOKS.find((x) => x.uuid === u);
        if (!b || !ANSWERS[u]) return null;
        return {
          book: null,
          // Stage 4 decided the novelist alone for the manga (as on the books measured).
          input: {
            title: b.title,
            authors: u === 'm1' ? ['皐月陽龍'] : (b.authors ?? []),
            own: [b.title],
            // Stage 4's decided reading, as the real manga carry (the chosen rules' tier).
            ...(u === 'm1'
              ? { chosen: { series: '氷姫', ix: 2, fmt: 'manga', calTitle: b.title } }
              : {}),
          },
          kind: null,
          queryTitle: b.title,
          bookmeter: { hits: ANSWERS[u] },
          searchRequest: null,
          storeTitles: [],
          asin: null,
        };
      };
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      const rows = db
        .prepare(
          `SELECT calibre_uuid, verdict, why, removals_json, adds_json FROM wrong_volume_books
           WHERE calibre_uuid IN ('m1', 't1', 'm2', 't2', 't3') ORDER BY calibre_uuid`,
        )
        .all();
      expect(rows).toEqual([
        {
          calibre_uuid: 'm1',
          verdict: 'wrong',
          why: "its 読書メーター listing is the novel's (電撃文庫)",
          removals_json: JSON.stringify({ bookmeter: 'n1', ebookjapan: '827719/A1' }),
          adds_json: JSON.stringify({ bookmeter: 'c1' }),
        },
        {
          calibre_uuid: 'm2',
          verdict: 'unknown',
          why: 'nothing to judge',
          removals_json: null,
          adds_json: null,
        },
        {
          calibre_uuid: 't1',
          verdict: 'wrong',
          why: "its 読書メーター listing is the manga's (まんがで読破)",
          removals_json: JSON.stringify({ bookmeter: 'c2' }),
          adds_json: JSON.stringify({ bookmeter: 'n2' }),
        },
        // Its own ISBN's record credits only the book's author: kept, and so is its listing.
        expect.objectContaining({ calibre_uuid: 't2', removals_json: null, adds_json: null }),
        // The manga's listing goes; the print edition's is not put in its place.
        expect.objectContaining({
          calibre_uuid: 't3',
          verdict: 'wrong',
          removals_json: JSON.stringify({ bookmeter: 'c6' }),
          adds_json: null,
        }),
      ]);
      // The change puts the book's own listing in place of the novel's; the other ids stay.
      const m1 = db
        .prepare(
          `SELECT new_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1' AND calibre_uuid = 'm1'`,
        )
        .get() as { new_json: string };
      expect(JSON.parse(m1.new_json)).toEqual({ bookmeter: 'c1', honto: 'h1', unext: 'u1' });
      // Another book holds the manga's listing: nothing is put in its place.
      (analysis as unknown as { heldElsewhere: unknown }).heldElsewhere =
        () => (k: string, v: string) =>
          k === 'bookmeter' && v === 'c1';
      p.again();
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      expect(
        db
          .prepare(
            `SELECT removals_json, adds_json FROM wrong_volume_books WHERE calibre_uuid = 'm1'`,
          )
          .get(),
      ).toEqual({
        removals_json: JSON.stringify({ bookmeter: 'n1', ebookjapan: '827719/A1' }),
        adds_json: null,
      });
    } finally {
      BOOKS.splice(before);
      (analysis as unknown as { bookmeterFacts: unknown }).bookmeterFacts = saved;
      (analysis as unknown as { heldElsewhere: unknown }).heldElsewhere = () => () => false;
      for (const x of [
        '9784000000093',
        '9784000000116',
        '9784000000123',
        '9784000000109',
        '9784000000130',
        '9784000000147',
      ]) {
        delete OPENBD[x];
        delete LABELS[x];
        delete CREDITS[x];
      }
    }
  });

  it('takes off Amazon and Natively ids of the other kind of edition, proven by their credits', async () => {
    const natPage = (type: string, credits: string, isbn = '') =>
      `<div class="item-type">${type}</div><div class="author-display" title="${credits}"></div>` +
      (isbn ? `<div>ISBN13:</div><div>${isbn}</div>` : '');
    const amzPage = (title: string, authors: [string, string][], crumbs: string[]) =>
      `<span id="productTitle">${title}</span>` +
      authors
        .map(
          ([n, r]) =>
            `<span class="author notFaded"><a href="#">${n}</a><span class="a-color-secondary">(${r})</span></span>`,
        )
        .join('') +
      `<div id="wayfinding-breadcrumbs_feature_div"><ul>${crumbs.map((c) => `<li><a href="#">${c}</a></li>`).join('')}</ul></div>`;
    // N 1: a novel holding the manga's Kindle id and Natively page (both credit its artist).
    // N 2: a novel whose Natively page Natively types "Manga" but credits the novelist alone
    // (ランダム・ウォーカー): kept. N 3: a novel whose Amazon id link discovery saved with the
    // manga's title (MFC) and no page: the page is read, then it goes. N 4: a manga holding the
    // light novel's Kindle id (Amazon files it under ライトノベル).
    BOOKS.push(
      {
        uuid: 'n1',
        id: 11,
        title: 'N物語1',
        series: null,
        tags: ['ライトノベル'],
        ids: { amazon_jp: 'B0MANGA001', natively: 'natm000001' },
      },
      {
        uuid: 'n2',
        id: 12,
        title: 'N物語2',
        series: null,
        tags: ['ライトノベル'],
        ids: { natively: 'natl000002' },
      },
      {
        uuid: 'n3',
        id: 13,
        title: 'N物語3',
        series: null,
        tags: ['ライトノベル'],
        ids: { amazon_jp: 'B0MANGA003' },
      },
      {
        uuid: 'n4',
        id: 14,
        title: 'N物語4',
        series: null,
        tags: ['マンガ'],
        authors: ['漫画家', '作者'],
        ids: { amazon_jp: 'B0NOVEL004' },
      },
      // N 5: a manga whose Natively page says Manga, naming its 文庫 reprint's ISBN
      // (クレヨンしんちゃん in 双葉文庫名作シリーズ): its own kind, kept.
      {
        uuid: 'n5',
        id: 15,
        title: 'N物語5',
        series: null,
        tags: ['マンガ'],
        authors: ['漫画家'],
        ids: { natively: 'natm000005' },
      },
    );
    PAGES['https://learnnatively.com/book/natm000005/'] = natPage(
      'Manga',
      '漫画家',
      '9784000000905',
    );
    OPENBD['9784000000905'] = 'N物語 5';
    LABELS['9784000000905'] = '双葉文庫名作シリーズ';
    CREDITS['9784000000905'] = ['漫画家'];
    PAGES['https://learnnatively.com/book/natm000001/'] = natPage('Manga', '漫画家, 作者');
    // N 2's page credits the novelist alone but names the comic's ISBN (はたらく魔王さま! 2):
    // openBD's record of it decides.
    PAGES['https://learnnatively.com/book/natl000002/'] = natPage('Manga', '作者', '9784000000901');
    OPENBD['9784000000901'] = 'N物語 2';
    LABELS['9784000000901'] = '電撃コミックス';
    CREDITS['9784000000901'] = ['作者', '漫画家'];
    PAGES['https://www.amazon.co.jp/dp/B0MANGA001'] = amzPage(
      'N物語 1 (MFC)',
      [
        ['漫画家', '著'],
        ['作者', '原作'],
      ],
      ['Kindleストア', 'マンガ'],
    );
    PAGES['https://www.amazon.co.jp/dp/B0MANGA003'] = amzPage(
      'N物語 3 (MFC)',
      [
        ['漫画家', '著'],
        ['作者', '原作'],
      ],
      ['Kindleストア', 'マンガ'],
    );
    PAGES['https://www.amazon.co.jp/dp/B0NOVEL004'] = amzPage(
      'N物語 4 (オシリス文庫)',
      [['作者', '著']],
      ['Kindleストア', 'Kindle本', 'ライトノベル'],
    );
    try {
      for (const u of ['n1', 'n2', 'n3']) counted(u, 90000);
      counted('n4', 500);
      counted('n5', 300);
      // The pages stored before (stage 4's lookups), N 3's Amazon id only as a saved title.
      for (const [site, key, url] of [
        ['natively', 'natm000001', 'https://learnnatively.com/book/natm000001/'],
        ['natively', 'natl000002', 'https://learnnatively.com/book/natl000002/'],
        ['natively', 'natm000005', 'https://learnnatively.com/book/natm000005/'],
        ['amazon-dp', 'B0MANGA001', 'https://www.amazon.co.jp/dp/B0MANGA001'],
        ['amazon-dp', 'B0NOVEL004', 'https://www.amazon.co.jp/dp/B0NOVEL004'],
      ])
        q.enqueue({ site, key, url }, null, clock);
      fetchAll();
      db.prepare(
        `INSERT INTO link_discovery_picks (library_id, calibre_uuid, site, calibre_id, store_id, store_title, how, updated_at)
         VALUES (?, 'n3', 'amazon', 13, 'B0MANGA003', 'N物語 3 (MFC)', 'series', 1)`,
      ).run(LIB);
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      const rows = db
        .prepare(
          `SELECT calibre_uuid, verdict, why, removals_json FROM wrong_volume_books WHERE calibre_uuid LIKE 'n%' ORDER BY calibre_uuid`,
        )
        .all();
      expect(rows).toEqual([
        {
          calibre_uuid: 'n1',
          verdict: 'wrong',
          why: 'Amazon: a comic edition (MFC)',
          removals_json: JSON.stringify({ amazon_jp: 'B0MANGA001', natively: 'natm000001' }),
        },
        {
          calibre_uuid: 'n2',
          verdict: 'wrong',
          why: 'Natively: a comic edition (電撃コミックス)',
          removals_json: JSON.stringify({ natively: 'natl000002' }),
        },
        {
          calibre_uuid: 'n3',
          verdict: 'wrong',
          why: 'Amazon: a comic edition (MFC)',
          removals_json: JSON.stringify({ amazon_jp: 'B0MANGA003' }),
        },
        {
          calibre_uuid: 'n4',
          verdict: 'wrong',
          why: 'Amazon: a text edition (オシリス文庫)',
          removals_json: JSON.stringify({ amazon_jp: 'B0NOVEL004' }),
        },
        {
          calibre_uuid: 'n5',
          verdict: 'right',
          why: 'the same kind of edition',
          removals_json: null,
        },
      ]);
      // The ISBN N 2's page names was asked once, in one request.
      expect(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM fetch_requests WHERE site = 'openbd' AND body LIKE '%9784000000901%'`,
          )
          .get(),
      ).toEqual({ n: 1 });
      // N 3's page was asked by the pass (once).
      expect(
        db
          .prepare(
            `SELECT state FROM fetch_requests WHERE site = 'amazon-dp' AND key = 'B0MANGA003'`,
          )
          .get(),
      ).toEqual({ state: 'done' });
      const n1 = db
        .prepare(
          `SELECT new_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1' AND calibre_uuid = 'n1'`,
        )
        .get() as { new_json: string };
      expect(JSON.parse(n1.new_json)).toEqual({});
    } finally {
      BOOKS.splice(-5);
      for (const k of Object.keys(PAGES)) delete PAGES[k];
      delete OPENBD['9784000000901'];
      delete LABELS['9784000000901'];
      delete CREDITS['9784000000901'];
      for (const x of ['9784000000905']) {
        delete OPENBD[x];
        delete LABELS[x];
        delete CREDITS[x];
      }
    }
  });

  it('puts back an ISBN it took off that the rules now judge the book’s own (a 小説 under a comic label)', async () => {
    // G: 小説 機動戦士ガンダム 水星の魔女（1）, a novel whose own ISBN (printed under
    // 角川コミックス・エース) an earlier run took off; it holds no ISBN now.
    BOOKS.push({
      uuid: 'g1',
      id: 21,
      title: '小説 機動戦士ガンダム 水星の魔女（1）',
      series: null,
      tags: ['小説'],
      ids: { amazon_jp: 'B0GUNDAM01' },
      authors: ['高島雄哉'],
    });
    try {
      counted('g1', 150000);
      db.prepare(
        `INSERT INTO openbd_records (isbn, found, title, label, publisher, credits, read_at)
         VALUES ('9784041131466', 1, '小説機動戦士ガンダム水星の魔女 1', '角川コミックス・エース', 'KADOKAWA', NULL, 1)`,
      ).run();
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 21, 'g1', 'identifiers', ?, ?, 'wrong-volume', ?, 'auto', 'applied', 'wrong-volume:2', 1, 1)`,
      ).run(
        LIB,
        JSON.stringify({ amazon_jp: 'B0GUNDAM01', isbn: '9784041131466' }),
        JSON.stringify({ amazon_jp: 'B0GUNDAM01' }),
        JSON.stringify({ removed: { isbn: '9784041131466' } }),
      );
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      expect(p.state().progress.propose.restored).toBe(1);
      const g = db
        .prepare(
          `SELECT new_json, evidence_json FROM proposed_changes WHERE analysis_id = 'wrong-volume:1' AND calibre_uuid = 'g1'`,
        )
        .get() as { new_json: string; evidence_json: string };
      expect(JSON.parse(g.new_json)).toEqual({ amazon_jp: 'B0GUNDAM01', isbn: '9784041131466' });
      expect(JSON.parse(g.evidence_json)).toMatchObject({
        restored: 1,
        added: { isbn: '9784041131466' },
      });
      expect(
        p
          .listSpot()
          .filter((s) => s.key === 'restore')
          .map((s) => [s.book.calibreId, s.book.isbn]),
      ).toEqual([[21, '9784041131466']]);
      // Written, then never made again.
      db.prepare(
        `UPDATE proposed_changes SET state = 'applied' WHERE analysis_id = 'wrong-volume:1' AND calibre_uuid = 'g1'`,
      ).run();
      expect(p.restore(1)).toBe(0);
    } finally {
      BOOKS.splice(-1);
    }
  });

  it('rules 2: never puts back an ISBN it took off as another volume’s (D3) unless its record is the book’s volume', async () => {
    // 勇者、辞めます ～次の職場は魔王城～ (the title prints no number): D3 took off volume 2's
    // ISBN on 2026-12-02; a Look again judged it "the same kind of edition" and proposed it back.
    BOOKS.push({
      uuid: 'd3',
      id: 22,
      title: '勇者、辞めます ～次の職場は魔王城～',
      series: '勇者、辞めます',
      tags: ['ライトノベル'],
      ids: { amazon_jp: 'B0YUUSHA01' },
      authors: ['クオンタム'],
    });
    try {
      counted('d3', 120000);
      db.prepare(
        `INSERT INTO openbd_records (isbn, found, title, label, publisher, credits, notes, read_at)
         VALUES ('9784040744858', 1, '勇者、辞めます : 次の職場は魔王城. 2', '富士見ファンタジア文庫', 'KADOKAWA', '["クオンタム"]', '', 1)`,
      ).run();
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 22, 'd3', 'identifiers', ?, ?, 'wrong-volume', ?, 'auto', 'applied', 'wrong-volume:2', 1, 1)`,
      ).run(
        LIB,
        JSON.stringify({ amazon_jp: 'B0YUUSHA01', isbn: '9784040744858' }),
        JSON.stringify({ amazon_jp: 'B0YUUSHA01' }),
        JSON.stringify({ removed: { isbn: '9784040744858' }, recordNumber: 2, bookNumber: 0 }),
      );
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(p.state().progress.propose.restored).toBe(0);
      expect(
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM proposed_changes WHERE calibre_uuid = 'd3' AND state = 'proposed'`,
          )
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      BOOKS.splice(-1);
    }
  });

  it('an older fetcher never gets openBD’s requests', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'decide', '1.7.0');
    expect(asked).toBe(0);
    expect(p.state().progress.phase).toBe('ask');
  });

  it('rules 3: takes off a BOOK☆WALKER id whose own saved page is another author’s book', async () => {
    const bw = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
    const page = (title: string, credits: [string, string][], kw: string) =>
      `<script type="application/ld+json">${JSON.stringify({ name: title })}</script>` +
      `<meta name="keywords" content="${kw}">` +
      `<dl class="t-c-product-main-data__authors">${credits
        .map(([r, n]) => `<dt>${r}</dt><dd><a href="#">${n}</a></dd>`)
        .join('')}</dl>`;
    /** A page stage 4 saved (the fetch cache). */
    const save = (id: string, html: string) => {
      const url = `https://bookwalker.jp/de${id}/`;
      q.enqueue({ site: 'bookwalker', key: url, url, priority: 0 }, null);
      PAGES[url] = html;
    };
    const before = BOOKS.length;
    try {
      BOOKS.push(
        // 視線 by 石沢英太郎 holding 永嶋恵美's 視線 (stage 4 picked the page by its title).
        {
          uuid: 'a1',
          id: 31,
          title: '視線',
          series: null,
          authors: ['石沢英太郎'],
          ids: { bookwalker: bw(1), amazon_jp: 'B093GZ9CJW' },
        },
        // The same person under another form of a character: kept.
        {
          uuid: 'a2',
          id: 32,
          title: '神様ゲーム',
          series: null,
          authors: ['宮﨑柊羽'],
          ids: { bookwalker: bw(2) },
        },
        // The page names only the translator: nothing proven, kept.
        {
          uuid: 'a3',
          id: 33,
          title: 'ランボオ詩集',
          series: null,
          authors: ['ランボー'],
          ids: { bookwalker: bw(3) },
        },
        // Its page was never saved: not judged.
        {
          uuid: 'a4',
          id: 34,
          title: '砂の魚',
          series: null,
          authors: ['二一'],
          ids: { bookwalker: bw(4) },
        },
        // Calibre's author is the odd one out: the book's own Amazon record credits the page's.
        {
          uuid: 'a5',
          id: 35,
          title: 'グイン・サーガ143',
          series: null,
          authors: ['栗本薫'],
          ids: { bookwalker: bw(5) },
        },
      );
      save(
        bw(1),
        page('視線', [['著', '永嶋恵美']], '視線,シセン,永嶋恵美,光文社文庫,文芸・小説,電子書籍'),
      );
      save(
        bw(2),
        page(
          '神様ゲーム',
          [['著者', '宮崎柊羽']],
          '神様ゲーム,カミサマゲーム,宮崎柊羽,角川スニーカー文庫,ライトノベル,電子書籍',
        ),
      );
      save(
        bw(3),
        page(
          'ランボオ詩集',
          [['訳', '中原中也']],
          'ランボオ詩集,ランボオシシュウ,中原中也,文芸・小説,電子書籍',
        ),
      );
      save(
        bw(5),
        page(
          'グイン・サーガ143',
          [['著', '五代ゆう']],
          'グイン・サーガ143,グインサーガ,五代ゆう,ハヤカワ文庫JA,文芸・小説,電子書籍',
        ),
      );
      fetchAll();
      (analysis as unknown as { loadOnline: (l: string, u: string) => unknown }).loadOnline = (
        _l,
        u,
      ) => (u === 'a5' ? { amazon: { product: { authors: [{ name: '五代 ゆう' }] } } } : null);
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      const rows = db
        .prepare(
          `SELECT calibre_uuid, verdict, why, removals_json, ids_json FROM wrong_volume_books
           WHERE calibre_uuid LIKE 'a_' ORDER BY calibre_uuid`,
        )
        .all() as { calibre_uuid: string; verdict: string; removals_json: string | null }[];
      expect(rows.map((r) => [r.calibre_uuid, r.verdict, r.removals_json])).toEqual([
        ['a1', 'wrong', JSON.stringify({ bookwalker: bw(1) })],
        ['a2', 'unknown', null],
        ['a3', 'unknown', null],
        ['a4', 'unknown', null],
        ['a5', 'unknown', null],
      ]);
      expect(rows[0]).toMatchObject({
        why: "its BOOK☆WALKER page is another author's book (永嶋恵美)",
        ids_json: JSON.stringify({
          bookwalker: {
            title: '視線 (永嶋恵美; this book is by 石沢英太郎)',
            verdict: 'wrong',
            why: "its BOOK☆WALKER page is another author's book (永嶋恵美)",
          },
        }),
      });
      // The change takes off only that id.
      const props = db
        .prepare(
          `SELECT new_json, evidence_json FROM proposed_changes WHERE calibre_uuid = 'a1' AND state = 'proposed'`,
        )
        .all() as { new_json: string; evidence_json: string }[];
      expect(
        props.map((r) => [JSON.parse(r.new_json), JSON.parse(r.evidence_json).removed]),
      ).toEqual([[{ amazon_jp: 'B093GZ9CJW' }, { bookwalker: bw(1) }]]);
    } finally {
      BOOKS.splice(before);
      (analysis as unknown as { loadOnline: () => null }).loadOnline = () => null;
    }
  });
});
