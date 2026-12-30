/**
 * Stage-5 rules 8 (2026-12-06): the library's stage 5 decided only stage 4's own books, so a book
 * a new-arrivals run added kept that run's decision through every rules deploy (415 manga-library
 * books kept the models' terms of 2026-11-30 and never got the catalogs' genres: FAIRY TAIL（36）,
 * PandoraHearts 22巻, citrus: 3). Each case failed before the fix.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { unitKeyOf } from '../src/cleanup/stage5/catalogs/store';
import { Stage5 } from '../src/cleanup/stage5/step';

const ML = 'manga-lib';
const AUTHORS = ['真島ヒロ'];

/** `arrFormat`: the format the arrivals run stored with its book's evidence. */
function setup(arrFormat: string | null = 'manga') {
  const db = new Database(':memory:');
  migrateCleanup(db);
  db.pragma('foreign_keys = OFF');
  // manga-lib is the move's target: every book of it is judged manga.
  db.prepare(
    `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
       to_library_id, to_calibre_id, to_uuid, state, moved_at)
     VALUES (1, 'b', 'jp', 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
  ).run(ML);
  const book = db.prepare(
    `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, state, updated_at)
     VALUES (?, ?, ?, ?, 'proposed', 0)`,
  );
  book.run(ML, 'own', 1, 'a4'); // stage 4's own analysis
  book.run(ML, 'arr', 2, 'arrivals:52'); // added by a new-arrivals run
  book.run(ML, 'old', 3, 'arrivals:7'); // another run's book, its stage 4 not proposed
  book.run(ML, 'cv', 4, 'arrivals:33'); // a picture book run 33 converted and identified
  // Another one, which stage 4 has looked up again under its own title: stage 4's own book now.
  book.run(ML, 'cv2', 5, 'a4');
  db.prepare(
    `INSERT INTO stage4_relook (library_id, calibre_uuid, reason, created_at, done_at, outcome)
     VALUES (?, 'cv2', 'converted-lookups', 1, 2, 'reopened')`,
  ).run(ML);
  db.prepare(
    `INSERT INTO calibre_arrival_files (id, pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, unit_id)
     VALUES (1, 'manga', 'x', 1, 0, 0, 0, 'epub', 7), (2, 'manga', 'y', 1, 0, 0, 0, 'epub', 8)`,
  ).run();
  db.prepare(
    `INSERT INTO calibre_arrival_batch_items (batch_id, file_id, position, state, calibre_uuid, updated_at)
     VALUES (1, 1, 0, 'added', 'cv', 1), (1, 2, 1, 'added', 'cv2', 1)`,
  ).run();
  db.prepare(`UPDATE stage4_books SET state = 'read' WHERE calibre_uuid = 'old'`).run();

  const evidence = (title: string) => ({
    evidence: {
      title,
      authors: AUTHORS,
      description: null,
      store_notes: [],
      store_categories: [],
      amazon_categories: [],
      ranobedb_tags: null,
      format: 'manga',
    },
    hash: 'h',
  });
  // The models' terms (dropped for a manga); the arrivals' run asked its stronger pair only.
  const said = {
    state: 'answered',
    answer: { genres: ['drama'], subjects: [], tags: [], anime: false, manga: false, dropped: 0 },
  };
  const asked: string[] = [];
  const runner = {
    register: () => undefined,
    evidenceOf: (_: unknown, k: string) =>
      k.endsWith(':own') || k.endsWith(':arr') || /:cv2?$/.test(k)
        ? {
            ...evidence('FAIRY TAIL（36）'),
            ...(k.endsWith(':arr')
              ? { evidence: { ...evidence('FAIRY TAIL（36）').evidence, format: arrFormat } }
              : {}),
            // A converted book's store record came from the placeholder title: never read.
            ...(/:cv2?$/.test(k)
              ? {
                  evidence: {
                    ...evidence('FAIRY TAIL（36）').evidence,
                    description: 'ドキドキのハーレムラブコメ',
                    amazon_categories: ['マンガ', 'ボーイズラブ'],
                  },
                }
              : {}),
          }
        : null,
    answerOf: (_: unknown, role: string, k: string) => {
      asked.push(`${k.split(':')[1]}:${role}`);
      const arrival = k.endsWith(':arr');
      return (arrival ? role.startsWith('upgrade') : !role.startsWith('upgrade')) ? said : null;
    },
  };
  Object.assign(runner, { answerOfAnyList: runner.answerOf });
  const results = new Map([
    [
      unitKeyOf('FAIRY TAIL', AUTHORS),
      {
        wiki: { title: 'FAIRY TAIL', genre: 'ファンタジー・少年漫画・バトル' },
        mal: { genres: ['Action', 'Adventure', 'Fantasy'], themes: [] },
        ani: { genres: ['Action', 'Adventure', 'Comedy', 'Fantasy'], tags: [] },
      },
    ],
  ]);
  const s5 = new Stage5({
    db,
    libraryId: ML,
    runner: runner as unknown as ConstructorParameters<typeof Stage5>[0]['runner'],
    analysis: {
      extrasAll: () =>
        new Map([
          [1, { series: 'FAIRY TAIL', comments: null }],
          [2, { series: 'FAIRY TAIL', comments: null }],
          [4, { series: 'FAIRY TAIL', comments: null }],
          [5, { series: 'FAIRY TAIL', comments: null }],
        ]),
    } as unknown as ConstructorParameters<typeof Stage5>[0]['analysis'],
    stage4Ai: { progress: () => ({ finishedAt: 1 }) } as unknown as ConstructorParameters<
      typeof Stage5
    >[0]['stage4Ai'],
    catalogs: {
      results: () => results,
      progress: () => ({ total: 1, done: 1 }),
    } as unknown as ConstructorParameters<typeof Stage5>[0]['catalogs'],
  });
  const p4 = { libraryId: ML, analysisId: 'a4', finishedAt: 1 };
  return { db, s5, p4, asked };
}

const own = (db: Database.Database, uuid: string) => {
  const r = db
    .prepare(`SELECT value_json, design FROM ai_values WHERE stage = 'calibre5' AND item_key = ?`)
    .get(`${ML}:${uuid}`) as { value_json: string; design: string } | undefined;
  return r
    ? {
        terms: Object.keys((JSON.parse(r.value_json) as { terms: object }).terms).sort(),
        design: r.design,
      }
    : null;
};

describe("stage 5 decides the new arrivals' books again", () => {
  it("a book a run added gets the catalogs' genres, from its run's answers (setup J)", async () => {
    const { db, s5, p4, asked } = setup();
    const priv = s5 as unknown as {
      decideStep: (
        a: unknown,
        b: Record<string, unknown>,
        c: () => boolean,
      ) => Promise<{ finished: boolean }>;
    };
    const p = { cursor: 0, decided: 0, asked: 0, oneModel: 0, droppedTerms: 0 };
    for (;;) if ((await priv.decideStep(p4, p, () => false)).finished) break;
    expect(own(db, 'own')).toEqual({ terms: ['action', 'adventure', 'fantasy'], design: 'E' });
    // Its run asked the stronger pair: what both gave is kept too, as on a novel (rules 19).
    expect(own(db, 'arr')).toEqual({
      terms: ['action', 'adventure', 'drama', 'fantasy'],
      design: 'J',
    });
    // A book whose run's stage 4 never proposed is left as it was.
    expect(own(db, 'old')).toBeNull();
    // The converted picture book: the catalogs alone (no harem, romcom or BL from its record),
    // and the models never asked for it.
    expect(own(db, 'cv')).toEqual({ terms: ['action', 'adventure', 'fantasy'], design: 'E' });
    expect(own(db, 'cv2')).toEqual({ terms: ['action', 'adventure', 'fantasy'], design: 'E' });
    expect(asked.filter((a) => /^cv2?:/.test(a))).toEqual([]);
    // Nor put on the list of books the models are asked about.
    const books = (s5 as unknown as { books: (p: unknown) => { calibre_uuid: string }[] }).books;
    expect(books.call(s5, p4).map((b) => b.calibre_uuid)).toEqual(['own']);
    expect(asked).toContain('arr:upgradePrimary');
    expect(asked.filter((a) => a.startsWith('arr:') && !a.includes('upgrade'))).toEqual([]);
    expect(p.decided).toBe(4);
  });
});

describe("an arrival's format its run did not know (rules 15)", () => {
  const decided = async (now: string | null, cls = 'auto', stored: string | null = null) => {
    const { db, s5, p4 } = setup(stored);
    if (now)
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 2, 'arr', 'format', 'null', ?, 'rules', '{}', ?, 'proposed', 'a4', 0, 0)`,
      ).run(ML, JSON.stringify(now), cls);
    const priv = s5 as unknown as {
      decideStep: (a: unknown, b: unknown, c: () => boolean) => Promise<{ finished: boolean }>;
    };
    const p = { cursor: 0, decided: 0, asked: 0, oneModel: 0, droppedTerms: 0 };
    for (;;) if ((await priv.decideStep(p4, p, () => false)).finished) break;
    return own(db, 'arr')?.terms;
  };
  // The catalogs', and the stronger pair's drama (rules 19).
  const stated = ['action', 'adventure', 'drama', 'fantasy'];

  it("is stage 4's of now: a manga gets the genres its catalogs state (ホタルの嫁入り 1-4)", async () => {
    expect(await decided('manga')).toEqual(stated);
  });
  it('a novel, an image-only book, a held guess or no format gets none of them', async () => {
    // Only what both models said of the book itself, as on a novel (rules 19).
    expect(await decided('novel')).toEqual(['drama']);
    expect(await decided('image-only')).toEqual(['drama']);
    expect(await decided('manga', 'review')).toEqual(['drama']);
    expect(await decided(null)).toEqual(['drama']);
  });
  it('a format its run knew stays the one read', async () => {
    expect(await decided('novel', 'auto', 'manga')).toEqual(stated);
  });
});

describe('the catalogs walk on a re-decide (rules 9)', () => {
  it("walks the books again, so a new arrival's work is looked up", () => {
    const { s5 } = setup();
    const priv = s5 as unknown as {
      next: (p: Record<string, unknown>, phase: string) => void;
      save: () => void;
    };
    priv.save = () => undefined;
    // A run that walked before: before the fix the walk never ran again, and PandoraHearts (added
    // by a new-arrivals run, decided only since rules 8) never had its work looked up.
    const p: Record<string, unknown> = { phase: 'models', cursor: 5, catalogsWalked: true };
    priv.next(p, 'catalogs');
    expect(p.catalogsWalked).toBe(false);
    expect(p.cursor).toBe(0);
  });
});

describe('a fiction format against nonfiction-only terms', () => {
  it('is held (殊能将之 読書日記: エッセイ and 評論 only), never on a book with a genre', async () => {
    const { fictionFormatShown } = await import('../src/cleanup/stage5/decide');
    expect(fictionFormatShown('novel', ['nf_essay', 'nf_criticism'])).toBeNull();
    expect(fictionFormatShown('light novel', ['nf_hobby'])).toBeNull();
    expect(fictionFormatShown('novel', ['mystery', 'nf_criticism'])).toBe('novel');
    expect(fictionFormatShown('novel', [])).toBe('novel');
    expect(fictionFormatShown('nonfiction', ['nf_criticism'])).toBe('nonfiction');
    expect(fictionFormatShown('manga', ['nf_history'])).toBe('manga');
  });
});
