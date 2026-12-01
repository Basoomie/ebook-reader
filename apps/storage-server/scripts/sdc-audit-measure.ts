/**
 * The series audit's id rules (2026-12-01), measured library-wide, read only: every book with an
 * ISBN judged by the new judgeIsbn against its stored openBD record (rules D), and every value on
 * 2+ books split by length (rule C). Reads the reader's snapshot copies of metadata.db, ttsu.db and
 * cleanup.db. Bundle with esbuild (better-sqlite3 external) and run in ttsu-storage:
 *   docker exec -i ttsu-storage node - < sdc-audit-measure.cjs
 */
import Database from 'better-sqlite3';
import {
  anotherBook,
  judgeIsbn,
  otherSubtitle,
  recordPartVolume,
  partVolume,
} from '../src/cleanup/wrong-volume/rules';
import { clusters, type SidBook } from '../src/cleanup/shared-ids/rules';

const LIBS: Record<string, string> = {
  jl: '6efee4ba-c851-4f7b-9804-998f52a5d024',
  ml: 'd14fd244-7ce4-4406-8e72-96f0477e1091',
};
const cleanup = new Database('/db/cleanup.db', { readonly: true, fileMustExist: true });
const main = new Database('/db/ttsu.db', { readonly: true, fileMustExist: true });
const cp = (s: string | null) => (s == null ? s : Buffer.from(String(s), 'utf8').toString('utf8'));
const rec = cleanup.prepare('SELECT title FROM openbd_records WHERE isbn = ? AND found = 1');

for (const [name, lib] of Object.entries(LIBS)) {
  const s = new Database(`/cache/calibre/${lib}.db`, { readonly: true, fileMustExist: true });
  const chars = new Map(
    (
      main
        .prepare(
          `SELECT bs.calibre_uuid u, b.char_count n FROM book_sources bs JOIN books b ON b.id = bs.book_id
         WHERE bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL`,
        )
        .all(lib) as { u: string; n: number | null }[]
    ).map((r) => [r.u, r.n]),
  );
  const books = (
    s
      .prepare(
        `SELECT b.id, b.uuid, b.title, b.series_index x, se.name ser FROM books b
       LEFT JOIN books_series_link l ON l.book = b.id LEFT JOIN series se ON se.id = l.series`,
      )
      .all() as { id: number; uuid: string; title: string; x: number; ser: string | null }[]
  ).map((b) => ({
    ...b,
    title: cp(b.title) as string,
    ser: cp(b.ser),
    ids: {} as Record<string, string>,
  }));
  const byId = new Map(books.map((b) => [b.id, b]));
  for (const r of s.prepare('SELECT book, type, val FROM identifiers').iterate() as Iterable<{
    book: number;
    type: string;
    val: string;
  }>) {
    const b = byId.get(r.book);
    if (b) b.ids[r.type] = cp(r.val) as string;
  }
  console.log(`\n==== ${name}: ${books.length} books`);

  // D
  const whys = new Map<string, number>();
  const out: string[] = [];
  let judged = 0;
  for (const b of books) {
    const isbn = b.ids.isbn?.replace(/[^\dX]/gi, '');
    if (!isbn) continue;
    const r = rec.get(isbn.length === 13 ? isbn : isbn) as { title: string } | undefined;
    if (!r?.title) continue;
    judged++;
    const rt = cp(r.title) as string;
    const j = judgeIsbn(
      { title: b.title, series: b.ser, chars: chars.get(b.uuid) ?? null },
      { title: rt },
    );
    if (j.verdict !== 'wrong') continue;
    const kind = anotherBook(b.title, rt, chars.get(b.uuid) ?? null)
      ? 'another book'
      : recordPartVolume(rt) && partVolume(b.title)
        ? 'another part or volume'
        : otherSubtitle(b.title, b.ser, rt)
          ? 'another subtitle'
          : 'another volume (as before)';
    whys.set(kind, (whys.get(kind) ?? 0) + 1);
    if (kind !== 'another volume (as before)')
      out.push(
        `${kind} | ${b.id} | ${b.title.slice(0, 50)} | ${b.ser ?? '-'} #${b.x} | ${isbn} <- ${rt.slice(0, 70)}`,
      );
  }
  console.log(
    `D: ${judged} ISBNs with a record judged; wrong by kind: ${[...whys].map(([k, n]) => `${k} ${n}`).join(', ')}`,
  );
  for (const l of out) console.log('  ' + l);

  // C
  const sid = (b: (typeof books)[number]): SidBook => ({
    uuid: b.uuid,
    calibreId: b.id,
    titles: [b.title],
    series: b.ser,
    index: b.ser ? b.x : null,
    evidence: {},
    printedIsbns: [],
    chars: chars.get(b.uuid) ?? null,
  });
  for (const t of ['isbn', 'amazon_jp', 'bookwalker', 'natively', 'bookmeter', 'ranobedb']) {
    const holders = new Map<string, (typeof books)[number][]>();
    for (const b of books)
      if (b.ids[t]) (holders.get(b.ids[t]) ?? holders.set(b.ids[t], []).get(b.ids[t])!).push(b);
    let split = 0;
    for (const [, l] of holders) {
      if (l.length < 2) continue;
      const sb = l.map(sid);
      const before = clusters(
        sb.map((x) => ({ ...x, chars: null })),
        () => null,
      ).length;
      const after = clusters(sb, () => null).length;
      if (after > before) {
        split++;
      }
    }
    console.log(`C: ${t}: values on 2+ books newly split by length: ${split}`);
  }
}
