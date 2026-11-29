/**
 * WP22a: the Japanese identical check (stop 1). Two rehearsal copies of one snapshot, one run on
 * main's code and one on this branch's, are compared decision by decision, by stable keys (the
 * analysis ids differ between runs):
 *   stage 1  each file's class (root + path)
 *   stage 2  each book's class and files (book key)
 *   stage 3  each group's outcome, deciding rule and every member's role (by its copies' keys)
 *   stage 4  each unit's class, source, store record and review reason (unit key)
 *   stage 5  every value of stage "audio5" (item, field): value, source, flagged
 * plus each stage's counts. Read only; written to compile against main as well.
 *
 *   node dist/cli.js cleanup audio-compare <a/cleanup.db> <b/cleanup.db> [--out diff.json]
 */
import Database from 'better-sqlite3';
import fs from 'fs';

type Rows = Map<string, string>;

function stageProgress(db: Database.Database, n: number): Record<string, unknown> {
  const r = db.prepare('SELECT progress_json FROM audio_stages WHERE stage = ?').get(n) as
    | { progress_json: string }
    | undefined;
  return r ? (JSON.parse(r.progress_json) as Record<string, unknown>) : {};
}

function collect(db: Database.Database): Record<string, Rows> {
  const id = (n: number) => (stageProgress(db, n).analysisId as string | undefined) ?? '';
  const out: Record<string, Rows> = {};
  const put = (k: string, rows: { k: string; v: unknown }[]) => {
    out[k] = new Map(rows.map((r) => [r.k, JSON.stringify(r.v)]));
  };
  // The Japanese rows only (WP22a's English rows have their own library).
  const jp = (col: string) =>
    db.prepare(`SELECT 1 FROM pragma_table_info('audio_files') WHERE name = 'library'`).get()
      ? `${col}.library = 'japanese'`
      : '1';
  put(
    'stage1',
    (
      db
        .prepare(
          `SELECT f.root || ':' || f.rel_path AS k, c.class, c.ai_original, c.group_sha256
           FROM audio_identity c JOIN audio_files f ON f.id = c.file_id
           WHERE c.analysis_id = ? AND ${jp('f')}`,
        )
        .all(id(1)) as Record<string, unknown>[]
    ).map((r) => ({ k: String(r.k), v: [r.class, r.ai_original, r.group_sha256] })),
  );
  put(
    'stage2',
    (
      db
        .prepare(
          `SELECT b.book_key AS k, b.multi_class, b.file_count, b.total_seconds,
             (SELECT group_concat(f.rel_path, '|') FROM audio_book_files bf
              JOIN audio_files f ON f.id = bf.file_id WHERE bf.book_id = b.id ORDER BY bf.position) AS files
           FROM audio_books b WHERE b.analysis_id = ?`,
        )
        .all(id(2)) as Record<string, unknown>[]
    ).map((r) => ({ k: String(r.k), v: [r.multi_class, r.file_count, r.total_seconds, r.files] })),
  );
  put(
    'stage3',
    (
      db
        .prepare(
          `SELECT g.id, g.outcome, g.rule, g.kind,
             (SELECT group_concat(c.copy_key || '=' || m.role, '|') FROM audio_dup_members m
              JOIN audio_dup_copies c ON c.id = m.copy_id WHERE m.group_id = g.id ORDER BY c.copy_key) AS members
           FROM audio_dup_groups g WHERE g.analysis_id = ?`,
        )
        .all(id(3)) as Record<string, unknown>[]
    ).map((r) => ({ k: String(r.members), v: [r.kind, r.outcome, r.rule] })),
  );
  put(
    'stage4',
    (
      db
        .prepare(
          `SELECT unit_key AS k, kind, class, source, store_id, review_reason
           FROM audio_online_units WHERE analysis_id = ?`,
        )
        .all(id(4)) as Record<string, unknown>[]
    ).map((r) => ({ k: String(r.k), v: [r.kind, r.class, r.source, r.store_id, r.review_reason] })),
  );
  put(
    'stage5',
    (
      db
        .prepare(
          `SELECT item_key || '#' || field AS k, value_json, source, flagged FROM ai_values
           WHERE stage = 'audio5'`,
        )
        .all() as Record<string, unknown>[]
    ).map((r) => ({ k: String(r.k), v: [r.value_json, r.source, r.flagged] })),
  );
  return out;
}

export async function runAudioCompare(args: string[]): Promise<number> {
  const [a, b] = args.filter((x) => !x.startsWith('--'));
  const outIdx = args.indexOf('--out');
  const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
  if (!a || !b) {
    console.error('Usage: cleanup audio-compare <a/cleanup.db> <b/cleanup.db> [--out diff.json]');
    return 2;
  }
  const da = new Database(a, { readonly: true, fileMustExist: true });
  const dbb = new Database(b, { readonly: true, fileMustExist: true });
  const ra = collect(da);
  const rb = collect(dbb);
  const report: Record<string, unknown> = {};
  let differences = 0;
  for (const k of Object.keys(ra)) {
    const A = ra[k];
    const B = rb[k];
    const onlyA = [...A.keys()].filter((x) => !B.has(x));
    const onlyB = [...B.keys()].filter((x) => !A.has(x));
    const changed = [...A.keys()].filter((x) => B.has(x) && A.get(x) !== B.get(x));
    differences += onlyA.length + onlyB.length + changed.length;
    report[k] = {
      rowsA: A.size,
      rowsB: B.size,
      onlyA: onlyA.length,
      onlyB: onlyB.length,
      changed: changed.length,
      examples: [
        ...onlyA.slice(0, 5).map((x) => ({ only: 'a', key: x, a: A.get(x) })),
        ...onlyB.slice(0, 5).map((x) => ({ only: 'b', key: x, b: B.get(x) })),
        ...changed.slice(0, 10).map((x) => ({ key: x, a: A.get(x), b: B.get(x) })),
      ],
    };
  }
  const counts: Record<string, unknown> = {};
  for (let n = 1; n <= 5; n++) {
    const ca = JSON.stringify(stageProgress(da, n).counts ?? null);
    const cb = JSON.stringify(stageProgress(dbb, n).counts ?? null);
    counts[`stage${n}`] = ca === cb ? 'identical' : { a: ca, b: cb };
    if (ca !== cb) differences++;
  }
  report.counts = counts;
  report.differences = differences;
  const text = JSON.stringify(report, null, 1);
  if (outFile) fs.writeFileSync(outFile, text);
  console.log(text.slice(0, 4000));
  console.log(differences === 0 ? 'IDENTICAL' : `DIFFERENT: ${differences} difference(s)`);
  da.close();
  dbb.close();
  return differences === 0 ? 0 : 1;
}
