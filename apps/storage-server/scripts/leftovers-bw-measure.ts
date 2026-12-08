/**
 * Cleanup leftovers, item 1 (stop 0): text books whose held BOOK☆WALKER page the judge calls
 * another book (clearlyNotTheBook, as the repick uses it for manga), and what that page reaches
 * today: Calibre's bookwalker id, Calibre's description, open or applied stage-4 changes.
 *
 *   npx ts-node --transpile-only scripts/leftovers-bw-measure.ts --cleanup c.db --ttsu t.db --out x.json
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import {
  clearlyNotTheBook,
  bwFacts,
  textPageNotTheBook,
  type BookFacts,
} from '../src/cleanup/stage4/record-judge';
import { isMangaBook, isMangaLibrary } from '../src/cleanup/format-gate';

const arg = (k: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : '';
};
const blob = (b: Buffer | null): any => (b ? JSON.parse(gunzipSync(b).toString()) : null);
const db = new Database(arg('--cleanup'), { readonly: true, fileMustExist: true });
const tt = new Database(arg('--ttsu'), { readonly: true, fileMustExist: true });

const out: any = { libraries: {} };
const all: any[] = [];
const libs = db.prepare(`SELECT DISTINCT library_id FROM stage4_books`).all() as {
  library_id: string;
}[];
for (const { library_id: lib } of libs) {
  const mangaLib = isMangaLibrary(db, lib);
  const books = db
    .prepare(
      `SELECT calibre_uuid, calibre_id, labeled FROM stage4_books WHERE library_id = ? AND state = 'proposed'`,
    )
    .all(lib) as { calibre_uuid: string; calibre_id: number; labeled: number }[];
  const online = db.prepare(
    `SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = 'online'`,
  );
  const ref = db.prepare(
    `SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = 'reffile'`,
  );
  const cal = tt.prepare(
    `SELECT b.id, b.description, b.title FROM book_sources s JOIN books b ON b.id = s.book_id
     WHERE s.library_id = ? AND s.calibre_uuid = ? AND s.missing_at IS NULL`,
  );
  const bwId = tt.prepare(
    `SELECT value FROM book_identifiers WHERE book_id = ? AND type = 'bookwalker'`,
  );
  const changes = db.prepare(
    `SELECT field, state, source, class FROM proposed_changes
     WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND state IN ('proposed','applied')`,
  );
  const st = {
    proposed: books.length,
    withPage: 0,
    text: 0,
    manga: 0,
    notBook: 0,
    notBookLabeled: 0,
    setAside: 0,
    setAsideLabeled: 0,
    hitsSetAside: 0,
    calibreBwIsPage: 0,
    calibreDescIsPage: 0,
    changesFromBw: {} as Record<string, number>,
  };
  const samples: any[] = [];
  for (const b of books) {
    const ev = blob((online.get(lib, b.calibre_uuid) as any)?.data ?? null);
    const cur = ev?.bookwalker?.detail;
    if (!cur?.url) continue;
    st.withPage++;
    const manga = isMangaBook(db, lib, b.calibre_uuid, mangaLib);
    if (manga) {
      st.manga++;
      continue;
    }
    st.text++;
    const f = blob((ref.get(lib, b.calibre_uuid) as any)?.data ?? null)?.file;
    const facts: BookFacts = {
      title: f?.opf_title || ev.query.title,
      text: `${f?.front_text ?? ''}\n${f?.colophon_text ?? ''}`,
      textBook: ev.query.text_book,
    };
    if (!clearlyNotTheBook(facts, ev.query.title, bwFacts(cur))) continue;
    st.notBook++;
    if (b.labeled) st.notBookLabeled++;
    const authors = (ev.query.author ?? '').split(/\s*[&,，、]\s*/u).filter(Boolean);
    const aside = textPageNotTheBook(
      facts,
      ev.query.title,
      { ...bwFacts(cur), credits: cur.credits ?? null },
      { titles: [facts.title, ev.query.title], authors },
    );
    if (aside) st.setAside++;
    if (aside && b.labeled) st.setAsideLabeled++;
    const pageId = /bookwalker\.jp\/de([0-9a-f-]{36})/.exec(cur.url)?.[1] ?? null;
    const c = cal.get(lib, b.calibre_uuid) as any;
    const ids = c ? (bwId.all(c.id) as { value: string }[]).map((x) => x.value) : [];
    const idHit = !!pageId && ids.includes(pageId);
    const desc = (s: string | null | undefined) =>
      (s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    const descHit =
      !!c?.description &&
      !!cur.description &&
      desc(c.description).includes(desc(cur.description).slice(0, 60));
    if (idHit) st.calibreBwIsPage++;
    if (descHit) st.calibreDescIsPage++;
    for (const ch of changes.all(lib, b.calibre_uuid) as any[]) {
      if (!/bookwalker/.test(ch.source ?? '')) continue;
      const k = `${ch.field}:${ch.state}:${ch.class}`;
      st.changesFromBw[k] = (st.changesFromBw[k] ?? 0) + 1;
    }
    if (aside && (idHit || descHit)) st.hitsSetAside++;
    all.push({
      lib,
      uuid: b.calibre_uuid,
      id: b.calibre_id,
      aside,
      idHit,
      descHit,
      labeled: !!b.labeled,
      file: facts.title,
      query: ev.query.title,
      author: ev.query.author,
      front: facts.text.replace(/\s+/g, ' ').slice(0, 300),
      page: cur.title,
      pageDesc: (cur.description ?? '').replace(/\s+/g, ' ').slice(0, 300),
      pageCredits: (cur.credits ?? []).map((c: any) => `${c.role}:${c.name}`).join(' / '),
      pageUrl: cur.url,
    });
    if (idHit || descHit || samples.length < 400)
      samples.push({
        id: b.calibre_id,
        query: ev.query.title,
        file: facts.title,
        page: cur.title,
        idHit,
        descHit,
        labeled: !!b.labeled,
      });
  }
  out.libraries[lib] = { ...st, samples };
  console.log(lib, JSON.stringify(st));
}
writeFileSync(arg('--out'), JSON.stringify(out, null, 1));
writeFileSync(arg('--out').replace(/\.json$/, '-all.json'), JSON.stringify(all));
