/**
 * Every book whose own text stage 5's rules 14 call the novel of an anime (`novelOfAnime`), with
 * the sentence, where its アニメ化 comes from now, and the tag in Calibre's terms; and every book
 * that keeps アニメ化 though its text speaks of a novelization. Reads a cleanup.db copy only.
 *
 *   ts-node -T scripts/novelization-scan.ts --db <cleanup.db copy> --out <file.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import { novelOfAnime } from '../src/cleanup/stage5/decide';
import { adaptationText, type Stage5Item } from '../src/cleanup/stage5/evidence';

const arg = (n: string) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const db = new Database(arg('db'), { readonly: true, fileMustExist: true });
const value = db.prepare(
  `SELECT value_json v, primary_json p, secondary_json s FROM ai_values
   WHERE stage = 'calibre5' AND field = 'own' AND item_key = ?`,
);
let items = 0;
const novel = [];
for (const r of db
  .prepare(`SELECT item_key k, evidence e FROM ai_items WHERE stage = 'calibre5'`)
  .iterate() as Iterable<{ k: string; e: Buffer }>) {
  items += 1;
  const e = JSON.parse(gunzipSync(r.e).toString('utf8')) as Stage5Item;
  const text = adaptationText(e);
  if (!novelOfAnime(text)) continue;
  const v = value.get(r.k) as { v: string; p: string | null; s: string | null } | undefined;
  const says = (j: string | null | undefined) =>
    j ? (JSON.parse(j) as { anime?: boolean }).anime === true : null;
  novel.push({
    k: r.k,
    title: e.title,
    format: e.format,
    now: v ? ((JSON.parse(v.v) as { terms: Record<string, string[]> }).terms.anime ?? null) : null,
    models: [says(v?.p), says(v?.s)],
    lines: text
      .split(/\n|(?<=[。！!？?])/)
      .filter((l) => novelOfAnime(l))
      .map((l) => l.trim()),
  });
}
writeFileSync(arg('out'), JSON.stringify(novel, null, 1));
console.log(
  `${items} books; the novel of an anime by their text: ${novel.length}; アニメ化 from the models alone now: ` +
    `${novel.filter((x) => x.now?.join() === 'models').length}`,
);
