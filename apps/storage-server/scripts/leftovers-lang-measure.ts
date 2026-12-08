/**
 * Cleanup leftovers, item 5: what stage 2's fill of an empty language gives for every book's
 * stored file facts (as if Calibre had no language), with Calibre's language now beside it. Run
 * with two builds and diff the outputs: only the guard's books may differ.
 *
 *   npx ts-node --transpile-only scripts/leftovers-lang-measure.ts --cleanup c.db
 *     --cache <folder holding calibre/<library>.db> --out x.json
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { gunzipSync } from 'zlib';
import { proposeStage2, type CalibreFacts, type FileFacts } from '../src/cleanup/stage2-rules';

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : '';
};
const db = new Database(arg('--cleanup'), { readonly: true, fileMustExist: true });
const out: Record<
  string,
  { id: number | null; title: string; fill: string[] | null; now: string[] }
> = {};
const libs = db
  .prepare(`SELECT DISTINCT library_id FROM evidence_records WHERE kind = 'file'`)
  .all() as { library_id: string }[];
for (const { library_id: lib } of libs) {
  let cal: Database.Database | null = null;
  try {
    cal = new Database(path.join(arg('--cache'), 'calibre', `${lib}.db`), {
      readonly: true,
      fileMustExist: true,
    });
  } catch {
    continue;
  }
  const langOf = cal.prepare(
    `SELECT l.lang_code FROM books b JOIN books_languages_link bl ON bl.book = b.id
     JOIN languages l ON l.id = bl.lang_code WHERE b.uuid = ? ORDER BY bl.item_order`,
  );
  const idOf = cal.prepare(`SELECT id FROM books WHERE uuid = ?`);
  for (const r of db
    .prepare(
      `SELECT calibre_uuid u, data FROM evidence_records WHERE library_id = ? AND kind = 'file'`,
    )
    .iterate(lib) as Iterable<{ u: string; data: Buffer }>) {
    let file: FileFacts | null = null;
    try {
      file = JSON.parse(gunzipSync(r.data).toString()).file ?? null;
    } catch {
      continue;
    }
    if (!file) continue;
    const id = (idOf.get(r.u) as { id: number } | undefined)?.id ?? null;
    if (id == null) continue;
    const facts: CalibreFacts = {
      title: file.title ?? '',
      titleSort: null,
      authors: [],
      authorSort: null,
      tags: [],
      hasCover: true,
      cover: null,
      identifiers: {},
      publisher: null,
      languages: [],
      illustrators: null,
    };
    let fill: string[] | null = null;
    try {
      const p = proposeStage2(facts, file).find((x) => x.field === 'languages');
      fill = (p?.new as string[] | undefined) ?? null;
    } catch {
      fill = null;
    }
    out[`${lib}|${r.u}`] = {
      id,
      title: file.title ?? '',
      fill,
      now: (langOf.all(r.u) as { lang_code: string }[]).map((x) => x.lang_code),
    };
  }
  cal.close();
}
writeFileSync(arg('--out'), JSON.stringify(out));
console.log(`books ${Object.keys(out).length}`);
