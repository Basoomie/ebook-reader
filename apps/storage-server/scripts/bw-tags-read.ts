/**
 * BOOK☆WALKER's ジャンル tags, step 1 of 2: every saved book page a stage-4 record holds is parsed
 * again with parseBwDetail; the tags the record holds and the tags read now, one JSON line per
 * book. Reads the cleanup.db copy and the fetch cache only; asks and fetches nothing.
 *
 *   ts-node -T scripts/bw-tags-read.ts --db <cleanup.db copy> --cache <the fetch cache> --out <file.jsonl>
 */
import Database from 'better-sqlite3';
import { createWriteStream, promises as fs } from 'fs';
import path from 'path';
import { promisify } from 'util';
import { brotliDecompress, gunzipSync } from 'zlib';
import { parseBwDetail } from '../src/cleanup/stage4/parse';

const arg = (n: string) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const unbrotli = promisify(brotliDecompress);

async function main() {
  const db = new Database(arg('db'), { readonly: true, fileMustExist: true });
  const byUrl = new Map<string, { lib: string; uuid: string; stored: string[] }[]>();
  let records = 0;
  for (const r of db
    .prepare(`SELECT library_id, calibre_uuid, data FROM evidence_records WHERE kind = 'online'`)
    .iterate() as Iterable<{ library_id: string; calibre_uuid: string; data: Buffer }>) {
    records += 1;
    const d = (
      JSON.parse(gunzipSync(r.data).toString('utf8')) as {
        bookwalker?: { detail?: { url?: string; tags?: string[] } };
      }
    ).bookwalker?.detail;
    if (!d?.url) continue;
    const l = byUrl.get(d.url) ?? [];
    l.push({ lib: r.library_id, uuid: r.calibre_uuid, stored: d.tags ?? [] });
    byUrl.set(d.url, l);
  }
  const file = db.prepare(
    `SELECT cache_file FROM fetch_requests WHERE site = 'bookwalker' AND key = ?`,
  );
  const urls = [...byUrl.keys()];
  const books = [...byUrl.values()].reduce((n, l) => n + l.length, 0);
  console.log(`${records} records, ${books} with a page, ${urls.length} pages`);
  const out = createWriteStream(arg('out'));
  let at = 0;
  let missing = 0;
  const work = async () => {
    while (at < urls.length) {
      const url = urls[at++];
      if (at % 5000 === 0) console.log(at);
      const f = (file.get(url) as { cache_file: string | null } | undefined)?.cache_file;
      let html: string | null = null;
      if (f)
        try {
          html = (await unbrotli(await fs.readFile(path.join(arg('cache'), f)))).toString('utf8');
        } catch {
          html = null;
        }
      if (html === null) missing += 1;
      const d = html === null ? null : parseBwDetail(html);
      // Both lists together, as they were measured (2026-12-27/28).
      const page = d && {
        tags: [
          ...new Set([...(d.genreTags ?? []), ...d.tags].map((t) => t.trim()).filter((t) => t)),
        ],
      };
      const list =
        html && /<ul class="t-c-detail-about-genre__tag-list">([\s\S]*?)<\/ul>/.exec(html);
      const listed = list ? (list[1].match(/<a\b/g) ?? []).length : null;
      for (const b of byUrl.get(url)!)
        out.write(`${JSON.stringify({ ...b, url, tags: page?.tags ?? null, listed })}\n`);
    }
  };
  await Promise.all(Array.from({ length: 48 }, work));
  await new Promise<void>((r) => out.end(r));
  console.log(`done; pages that could not be read: ${missing}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
