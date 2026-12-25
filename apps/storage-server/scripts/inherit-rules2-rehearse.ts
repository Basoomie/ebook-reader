/**
 * Replaced books, rules 2 (the published date, the rating, every tag): the real pass
 * (inherit/pass.ts) in Preview on WORKING COPIES of cleanup.db and ttsu.db, with the reader's
 * copies of Calibre's metadata.db. Every replacement looked at under the earlier rules is looked
 * at again; each new proposal is listed with the old record it comes from and checked three ways:
 * the value is the old record's (read again from the index), the kept copy lacks it in the index,
 * and Calibre's copy agrees (a date or rating Calibre has means the write would skip it; a tag
 * Calibre has is a no-op). The slices are timed. Nothing is written to Calibre (the planner is
 * never called). Never point it at a live database: it writes the copy it is given.
 *
 *   npx ts-node --transpile-only scripts/inherit-rules2-rehearse.ts --db <working cleanup.db>
 *     --main <working ttsu.db> --meta <library id>=<metadata.db copy> [--meta …] --out <report.json>
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import { performance } from 'perf_hooks';
import { parseCalibreDate } from '../src/calibre/ingest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { INHERIT_ANALYSIS, InheritPass } from '../src/cleanup/inherit/pass';
import { migrate } from '../src/db/migrations';

const args = (n: string) =>
  process.argv.flatMap((a, i) => (a === `--${n}` ? [process.argv[i + 1]] : []));
const arg = (n: string) => args(n)[0];

function refuseLive(p: string | undefined) {
  if (!p || /^[\\/]{2}|^[A-Z]:[\\/]ttsu|appdata|[\\/]db[\\/]cleanup\.db$/i.test(p))
    throw new Error(`Refusing a path that may be live: ${p}`);
}

async function main() {
  refuseLive(arg('db'));
  refuseLive(arg('main'));
  const metas = new Map<string, Database.Database>();
  for (const m of args('meta')) {
    const [lib, file] = [m.slice(0, m.indexOf('=')), m.slice(m.indexOf('=') + 1)];
    refuseLive(file);
    metas.set(lib, new Database(file, { readonly: true }));
  }
  const db = new Database(arg('db')!);
  const main = new Database(arg('main')!);
  // As live (the timings mean nothing on a rollback-journal copy: every read locks the file).
  db.pragma('journal_mode = WAL');
  main.pragma('journal_mode = WAL');
  const quiet = console.log;
  console.log = () => undefined;
  try {
    migrateCleanup(db, { beforeAiMove: () => undefined });
    migrate(main);
  } finally {
    console.log = quiet;
  }
  const libs = (
    db.prepare('SELECT DISTINCT library_id AS l FROM calibre_inherits').all() as { l: string }[]
  ).map((r) => r.l);
  const report: Record<string, unknown> = {};
  for (const lib of libs) {
    const before = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE source = 'inherit' AND library_id = ?`,
        )
        .get(lib) as { n: number }
    ).n;
    const booksBefore = db
      .prepare('SELECT state, COUNT(*) AS n FROM calibre_inherits WHERE library_id = ? GROUP BY 1')
      .all(lib);
    const pass = new InheritPass(
      {
        db,
        main,
        batches: {
          stage2: { plan: async () => ({ batch: null, reason: 'rehearsal' }) },
          stage4: { plan: async () => ({ batch: null, reason: 'rehearsal' }) },
          stage5: { plan: async () => ({ batch: null, reason: 'rehearsal' }) },
        },
        queue: null,
        writeWait: () => 'rehearsal',
      },
      lib,
    );
    const liveMode = pass.state().mode;
    pass.setMode('analyse');
    const stepMs: number[] = [];
    for (;;) {
      const s = performance.now();
      const r = await pass.step();
      stepMs.push(Math.round((performance.now() - s) * 10) / 10);
      if (r !== 'more') break;
    }
    const rows = db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, field, stage, old_json, new_json, class, review_reason,
           json_extract(evidence_json, '$.title') AS title,
           json_extract(evidence_json, '$.inherit.fromCalibreId') AS from_id,
           json_extract(evidence_json, '$.inherit.fromUuid') AS from_uuid,
           json_extract(evidence_json, '$.from') AS from_all,
           json_extract(evidence_json, '$.again') AS again
         FROM proposed_changes WHERE source = 'inherit' AND library_id = ? AND analysis_id = ?
           AND state = 'proposed' ORDER BY calibre_id, field`,
      )
      .all(lib, INHERIT_ANALYSIS) as {
      id: number;
      calibre_id: number;
      calibre_uuid: string;
      field: string;
      stage: number;
      old_json: string;
      new_json: string;
      class: string;
      review_reason: string | null;
      title: string;
      from_id: number;
      from_uuid: string;
      from_all: string | null;
      again: number | null;
    }[];
    const book = main.prepare(
      `SELECT b.id, b.published_at, b.rating FROM book_sources s JOIN books b ON b.id = s.book_id
       WHERE s.library_id = ? AND s.kind = 'calibre' AND s.calibre_uuid = ?
       ORDER BY s.missing_at IS NULL DESC LIMIT 1`,
    );
    const tagsOf = main.prepare(
      'SELECT t.name FROM book_tags l JOIN tags t ON t.id = l.tag_id WHERE l.book_id = ?',
    );
    const olds = db.prepare(
      `SELECT u.removed_uuid AS u FROM undo_records u JOIN proposed_changes p ON p.id = u.change_id
       WHERE u.library_id = ? AND u.kept_uuid = ? AND u.restored_at IS NULL AND p.field = 'book'
         AND p.stage IN (1, 3) AND p.analysis_id LIKE 'arrivals:%'`,
    );
    const meta = metas.get(lib);
    const metaDate = meta?.prepare('SELECT pubdate FROM books WHERE id = ? AND uuid = ?');
    const metaRating = meta?.prepare(
      'SELECT r.rating FROM books_ratings_link l JOIN ratings r ON r.id = l.rating WHERE l.book = ?',
    );
    const metaTags = meta?.prepare(
      'SELECT t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag WHERE l.book = ?',
    );
    const counts: Record<string, number> = {};
    const wrong: unknown[] = [];
    const skips: unknown[] = [];
    const noop: unknown[] = [];
    const list: unknown[] = [];
    const tagBooks: Record<string, number> = {};
    for (const r of rows) {
      const key = `${r.again ? 'again' : 'first'} ${r.field} ${r.class}`;
      counts[key] = (counts[key] ?? 0) + 1;
      const kept = book.get(lib, r.calibre_uuid) as
        | { id: string; published_at: number | null; rating: number | null }
        | undefined;
      const oldUuids = (olds.all(lib, r.calibre_uuid) as { u: string }[]).map((o) => o.u);
      const oldBooks = oldUuids
        .map((u) => book.get(lib, u) as typeof kept)
        .filter((o): o is NonNullable<typeof kept> => !!o);
      const value = JSON.parse(r.new_json) as unknown;
      const low = (l: string[]) => new Set(l.map((t) => t.toLowerCase()));
      let ok = !!kept && oldBooks.length > 0;
      let calibre: unknown = undefined;
      if (r.field === 'pubdate') {
        ok &&= kept!.published_at === null && oldBooks.some((o) => o.published_at === value);
        const m = metaDate?.get(r.calibre_id, r.calibre_uuid) as { pubdate: string } | undefined;
        calibre = m ? parseCalibreDate(m.pubdate) : 'not in the copy';
        if (calibre !== null)
          skips.push({ id: r.calibre_id, title: r.title, field: r.field, calibre });
      } else if (r.field === 'rating') {
        ok &&= !(kept!.rating && kept!.rating > 0) && oldBooks.some((o) => o.rating === value);
        const m = metaRating?.get(r.calibre_id) as { rating: number } | undefined;
        calibre = m?.rating ?? null;
        if (m && m.rating > 0)
          skips.push({ id: r.calibre_id, title: r.title, field: r.field, calibre });
      } else if (r.field === 'tags') {
        const add = (value as { add: string[]; remove: string[] }).add;
        const keptTags = low((tagsOf.all(kept?.id) as { name: string }[]).map((t) => t.name));
        const oldTags = low(
          oldBooks.flatMap((o) => (tagsOf.all(o.id) as { name: string }[]).map((t) => t.name)),
        );
        ok &&=
          (value as { remove: string[] }).remove.length === 0 &&
          add.every((t) => oldTags.has(t.toLowerCase()) && !keptTags.has(t.toLowerCase()));
        const now = low(
          ((metaTags?.all(r.calibre_id) ?? []) as { name: string }[]).map((t) => t.name),
        );
        const there = add.filter((t) => now.has(t.toLowerCase()));
        if (there.length) noop.push({ id: r.calibre_id, title: r.title, already: there });
        if (r.again) for (const t of add) tagBooks[t] = (tagBooks[t] ?? 0) + 1;
      }
      if (r.again && !ok) wrong.push({ id: r.calibre_id, title: r.title, field: r.field, value });
      if (r.again)
        list.push({
          kept: r.calibre_id,
          old: r.from_all ? JSON.parse(r.from_all) : r.from_id,
          title: r.title,
          field: r.field,
          before: JSON.parse(r.old_json),
          value,
          class: r.class,
          reason: r.review_reason,
        });
    }
    const after = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE source = 'inherit' AND library_id = ?`,
        )
        .get(lib) as { n: number }
    ).n;
    // A second run proposes nothing more.
    db.prepare(
      `UPDATE calibre_inherit_state SET progress_json = json_remove(progress_json, '$.rules') WHERE library_id = ?`,
    ).run(lib);
    while ((await pass.step()) === 'more');
    const twice =
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM proposed_changes WHERE source = 'inherit' AND library_id = ?`,
          )
          .get(lib) as { n: number }
      ).n - after;
    report[lib] = {
      liveMode,
      replacements: booksBefore,
      replacementsAfter: pass.view(0, 0).books,
      inheritChangesBefore: before,
      proposedNow: after - before,
      proposedByASecondLook: twice,
      counts,
      booksWithANewValue: new Set((list as { kept: number }[]).map((l) => l.kept)).size,
      notTheOldRecordsValueOrNotLacking: wrong,
      calibreHasAValueTheWriteWouldSkip: skips,
      tagsCalibreAlreadyHas: noop,
      tagBooks: Object.entries(tagBooks).sort((a, b) => b[1] - a[1]),
      stepMs,
      list,
    };
  }
  fs.writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  for (const [lib, r] of Object.entries(report)) {
    const { list, tagBooks, ...rest } = r as Record<string, unknown>;
    console.log(lib, JSON.stringify(rest, null, 1), 'listed', (list as unknown[]).length);
    console.log('tags', JSON.stringify(tagBooks));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
