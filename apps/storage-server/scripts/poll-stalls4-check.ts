/**
 * The server's stalls, part 4 (2026-11-30): on a copy of a Calibre metadata.db snapshot, the
 * batch planner's sliced reads (stage 2's books, stage 4's extras) are compared with one whole
 * read as the code read it before (kept below as it was), key order included; then timings:
 * the whole read, and the sliced read's longest step without a turn of the event loop.
 *   npx ts-node --transpile-only scripts/poll-stalls4-check.ts <copy of a snapshot>
 * Read-only.
 */
import Database from 'better-sqlite3';
import {
  plannerSnapshot,
  readStage2Snapshot,
  readStage2SnapshotAsync,
  type Stage2Book,
  type Stage2Snapshot,
} from '../src/cleanup/stage2-snapshot';
import {
  readStage4Extras,
  readStage4ExtrasAsync,
  type Stage4Extras,
} from '../src/cleanup/stage4/snapshot4';

const file = process.argv[2];

const has = (db: Database.Database, name: string) =>
  !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);

/** readStage2Snapshot before part 4, unchanged. */
function wholeStage2(f: string): Stage2Snapshot {
  const db = new Database(f, { readonly: true, fileMustExist: true });
  try {
    const books = new Map<number, Stage2Book>();
    const rows = db
      .prepare(
        `SELECT b.id, b.uuid, b.title, b.sort, b.author_sort, b.has_cover, b.path, b.last_modified,
                (SELECT d.name FROM data d WHERE d.book = b.id AND d.format = 'EPUB' LIMIT 1) AS epub
         FROM books b WHERE b.uuid IS NOT NULL AND b.uuid <> '' ORDER BY b.id`,
      )
      .all() as {
      id: number;
      uuid: string;
      title: string | null;
      sort: string | null;
      author_sort: string | null;
      has_cover: number | null;
      path: string;
      last_modified: string | null;
      epub: string | null;
    }[];
    for (const r of rows) {
      books.set(r.id, {
        calibreId: r.id,
        uuid: r.uuid,
        title: r.title ?? '',
        titleSort: r.sort,
        authors: [],
        authorSort: r.author_sort,
        tags: [],
        hasCover: r.has_cover === 1,
        path: r.path,
        filePath: r.epub !== null ? `${r.path}/${r.epub}.epub` : null,
        lastModified: r.last_modified,
        identifiers: {},
        publisher: null,
        languages: [],
        illustrators: null,
      });
    }
    const names: Stage2Snapshot['names'] = {
      author: new Map(),
      publisher: new Map(),
      illustrator: new Map(),
    };
    for (const a of db
      .prepare(
        `SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id`,
      )
      .all() as { book: number; name: string }[]) {
      books.get(a.book)?.authors.push(a.name.replace(/\|/g, ','));
    }
    for (const a of db.prepare('SELECT name FROM authors').all() as { name: string }[]) {
      const n = a.name.replace(/\|/g, ',');
      names.author.set(n.toLowerCase(), n);
    }
    for (const t of db
      .prepare(
        `SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag ORDER BY t.name`,
      )
      .all() as { book: number; name: string }[]) {
      books.get(t.book)?.tags.push(t.name);
    }
    if (has(db, 'identifiers')) {
      for (const i of db.prepare('SELECT book, type, val FROM identifiers').all() as {
        book: number;
        type: string;
        val: string;
      }[]) {
        const b = books.get(i.book);
        if (b) b.identifiers[i.type.toLowerCase()] = i.val;
      }
    }
    if (has(db, 'publishers')) {
      for (const p of db
        .prepare(
          `SELECT l.book, p.name FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher`,
        )
        .all() as { book: number; name: string }[]) {
        const b = books.get(p.book);
        if (b && b.publisher === null) b.publisher = p.name;
      }
      for (const p of db.prepare('SELECT name FROM publishers').all() as { name: string }[]) {
        names.publisher.set(p.name.toLowerCase(), p.name);
      }
    }
    if (has(db, 'books_languages_link') && has(db, 'languages')) {
      for (const l of db
        .prepare(
          `SELECT l.book, g.lang_code FROM books_languages_link l JOIN languages g ON g.id = l.lang_code
           ORDER BY l.book, l.item_order`,
        )
        .all() as { book: number; lang_code: string }[]) {
        books.get(l.book)?.languages.push(l.lang_code);
      }
    }
    let illustratorColumn = false;
    if (has(db, 'custom_columns')) {
      const col = db.prepare(`SELECT id FROM custom_columns WHERE label = 'illustrator'`).get() as
        | { id: number }
        | undefined;
      const value = col ? `custom_column_${col.id}` : null;
      const link = col ? `books_custom_column_${col.id}_link` : null;
      if (value && link && has(db, value) && has(db, link)) {
        illustratorColumn = true;
        for (const b of books.values()) b.illustrators = [];
        for (const v of db
          .prepare(
            `SELECT l.book, v.value FROM ${link} l JOIN ${value} v ON v.id = l.value ORDER BY l.id`,
          )
          .all() as { book: number; value: string }[]) {
          books.get(v.book)?.illustrators?.push(v.value);
        }
        for (const v of db.prepare(`SELECT value FROM ${value}`).all() as { value: string }[]) {
          names.illustrator.set(v.value.toLowerCase(), v.value);
        }
      }
    }
    return { books, names, illustratorColumn };
  } finally {
    db.close();
  }
}

/** readStage4Extras before part 4, unchanged. */
function wholeStage4(f: string): Map<number, Stage4Extras> {
  const db = new Database(f, { readonly: true, fileMustExist: true });
  try {
    const out = new Map<number, Stage4Extras>();
    for (const r of db.prepare('SELECT id, series_index FROM books').all() as {
      id: number;
      series_index: number | null;
    }[]) {
      out.set(r.id, { series: null, seriesIndex: r.series_index, comments: null });
    }
    for (const r of db
      .prepare('SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series')
      .all() as { book: number; name: string }[]) {
      const e = out.get(r.book);
      if (e) e.series = r.name;
    }
    for (const r of db.prepare('SELECT book, text FROM comments').all() as {
      book: number;
      text: string | null;
    }[]) {
      const e = out.get(r.book);
      if (e) e.comments = r.text;
    }
    for (const e of out.values()) if (e.series === null) e.seriesIndex = null;
    return out;
  } finally {
    db.close();
  }
}

/** Maps as their entries in order, so key order counts too. */
const text = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) => (x instanceof Map ? { map: [...x.entries()] } : x));

/** Longest time between two turns of the event loop while `run` goes on. */
async function longestStep<T>(
  run: () => Promise<T>,
): Promise<{ value: T; ms: number; total: number }> {
  let last = performance.now();
  let ms = 0;
  let going = true;
  const tick = () => {
    const now = performance.now();
    ms = Math.max(ms, now - last);
    last = now;
    if (going) setImmediate(tick);
  };
  setImmediate(tick);
  const t = performance.now();
  const value = await run();
  const total = performance.now() - t;
  going = false;
  return { value, ms, total };
}

async function main() {
  const time = <T>(f: () => T): [T, number] => {
    const t = performance.now();
    const v = f();
    return [v, performance.now() - t];
  };
  const [old2, oldMs2] = time(() => wholeStage2(file));
  const [new2, newMs2] = time(() => readStage2Snapshot(file));
  const a2 = await longestStep(() => readStage2SnapshotAsync(file));
  const same2 = text(old2) === text(new2) && text(old2) === text(a2.value);
  console.log(
    `stage 2 books ${old2.books.size}: same ${same2}; whole ${oldMs2.toFixed(0)} ms, sliced in one go ${newMs2.toFixed(0)} ms, sliced async ${a2.total.toFixed(0)} ms with the longest step ${a2.ms.toFixed(1)} ms`,
  );
  const [old4, oldMs4] = time(() => wholeStage4(file));
  const [new4, newMs4] = time(() => readStage4Extras(file));
  const a4 = await longestStep(() => readStage4ExtrasAsync(file));
  const same4 = text(old4) === text(new4) && text(old4) === text(a4.value);
  console.log(
    `stage 4 extras ${old4.size}: same ${same4}; whole ${oldMs4.toFixed(0)} ms, sliced in one go ${newMs4.toFixed(0)} ms, sliced async ${a4.total.toFixed(0)} ms with the longest step ${a4.ms.toFixed(1)} ms`,
  );
  const p1 = await longestStep(() => plannerSnapshot(file));
  const p2 = await longestStep(() => plannerSnapshot(file));
  console.log(
    `planner snapshot: first ${p1.total.toFixed(0)} ms (longest step ${p1.ms.toFixed(1)} ms), again ${p2.total.toFixed(1)} ms, same object ${p1.value === p2.value}, same books ${text(p1.value.snap) === text(old2)}`,
  );
  if (!same2 || !same4) process.exitCode = 1;
}

void main();
