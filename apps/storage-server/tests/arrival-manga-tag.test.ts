/**
 * New arrivals' manga outside the manga library (2026-12-08, run 58): stage 5 held every マンガ
 * of a manga a new-arrivals run added to japanese-library (マンガ only in the manga library), so
 * the move never took them (805 of the TMW collection's `Manga` folder). A book there may now get
 * マンガ, and only マンガ, when stage 4 decided manga, its source file sat under a manga folder and
 * the reader counted fewer than settings.move.arrivalMangaMaxChars characters. Each "now written"
 * case failed before the fix; each "still held" case is the guard (STEINS;GATE: a novel's scan).
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import {
  ARRIVAL_MANGA_KEEP_MS,
  ArrivalMangaCache,
  arrivalMangaBooks,
  underMangaFolder,
} from '../src/cleanup/stage5/arrival-manga';
import { stage5Holds } from '../src/cleanup/stage5/hold';
import { DEFAULT_TAG_LIST } from '../src/cleanup/stage5/tag-list';
import { migrate } from '../src/db/migrations';

const JP = 'jp-lib';
const ML = 'manga-lib';
const RULES = {
  folders: ['Manga', 'マンガ', '漫画', 'Comic', 'Comics', 'コミック'],
  maxChars: 2000,
};
const change = (add: string[], remove: string[] = []) => JSON.stringify({ add, remove });
const ev = (title: string) => JSON.stringify({ title });

function setup() {
  const c = new Database(':memory:');
  migrateCleanup(c);
  c.pragma('foreign_keys = OFF');
  c.prepare(
    `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
       to_library_id, to_calibre_id, to_uuid, state, moved_at)
     VALUES (1, 'b', ?, 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
  ).run(JP, ML);
  c.prepare(
    `INSERT INTO calibre_arrival_pairs (pair_key, pair_id, source, library_id, created_at)
     VALUES ('k|books/japanese', 'k', 'books/japanese', ?, 0)`,
  ).run(JP);
  const m = new Database(':memory:');
  migrate(m);
  m.pragma('foreign_keys = OFF');
  m.prepare(
    `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at)
     VALUES (?, 'japanese-library', 'japanese-library', 'ja', 1, 0, 0)`,
  ).run(JP);
  let id = 0;
  /** One book of japanese-library: stage 4's format, its arrival file, the reader's count. */
  const book = (
    uuid: string,
    o: {
      format?: string | null;
      rel?: string | null;
      outcome?: string;
      chars?: number | null;
      status?: string;
      fileBytes?: number;
    },
  ) => {
    id++;
    if (o.format !== null)
      c.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'format', 'null', ?, 'rules', '{}', 'auto', 'proposed', 'arrivals:58', 0, 0)`,
      ).run(JP, id, uuid, JSON.stringify(o.format ?? 'manga'));
    if (o.rel !== null)
      c.prepare(
        `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind,
           outcome, calibre_id, calibre_uuid, run_id)
         VALUES ('k|books/japanese', ?, ?, 0, 0, 0, 'epub', ?, ?, ?, 58)`,
      ).run(
        o.rel ?? `TMW eBook Collection Revived  2026/12/01/12/01 [EPUB]/Manga/${uuid}/v01.epub`,
        id,
        o.outcome ?? 'added',
        id,
        uuid,
      );
    m.prepare(
      `INSERT INTO books (id, library_id, title, added_at, created_at, updated_at)
       VALUES (?, ?, ?, 0, 0, 0)`,
    ).run(`b-${uuid}`, JP, uuid);
    m.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, calibre_id, file_size,
         created_at, updated_at)
       VALUES (?, ?, 'calibre', ?, ?, ?, 1000, 0, 0)`,
    ).run(`s-${uuid}`, `b-${uuid}`, JP, uuid, id);
    if (o.chars !== null)
      m.prepare(
        `INSERT INTO char_counts (book_id, status, source_key, spec, characters, attempts, counted_at, file_bytes)
         VALUES (?, ?, 'k', 'v1', ?, 0, 0, ?)`,
      ).run(`b-${uuid}`, o.status ?? 'ok', o.chars ?? 120, o.fileBytes ?? 1000);
  };
  return { c, m, book };
}

describe('new arrivals: マンガ for a manga outside the manga library', () => {
  it('a folder name is one path segment, in any case and width', () => {
    const rel = (p: string) => underMangaFolder(p, RULES.folders);
    expect(rel('TMW/12/01 [EPUB]/Manga/abc/v01.epub')).toBe(true);
    expect(rel('x/manga/v01.epub')).toBe(true);
    expect(rel('x/ＭＡＮＧＡ/v01.epub')).toBe(true);
    expect(rel('漫画/作品/v01.epub')).toBe(true);
    // Never a part of a name, nor the file's own name.
    expect(rel('x/Manga Art Book/v01.epub')).toBe(false);
    expect(rel('x/Light Novel/abc/Manga.epub')).toBe(false);
    expect(rel('x/Novel/v01.epub')).toBe(false);
  });

  it('only books with all three facts', () => {
    const { c, m, book } = setup();
    book('ok', {});
    book('ok-better', { outcome: 'better' });
    book('novel-scan', { rel: 'TMW/12/01 [EPUB]/Novel/abc/v01.epub' });
    book('image-only', { format: 'image-only' });
    book('no-format', { format: null });
    book('by-hand', { rel: null });
    book('text', { chars: 2000 });
    book('uncounted', { chars: null });
    book('count-failed', { status: 'error', chars: null });
    book('other-file', { fileBytes: 999 });
    book('identical', { outcome: 'identical' });
    const all = [
      'ok',
      'ok-better',
      'novel-scan',
      'image-only',
      'no-format',
      'by-hand',
      'text',
      'uncounted',
      'count-failed',
      'other-file',
      'identical',
    ];
    expect([...arrivalMangaBooks(c, m, JP, all, RULES)].sort()).toEqual(['ok', 'ok-better']);
    // Nothing without the reader's database or the folders.
    expect(arrivalMangaBooks(c, null, JP, all, RULES).size).toBe(0);
    expect(arrivalMangaBooks(c, m, JP, all, { ...RULES, folders: [] }).size).toBe(0);
    // A file of another library's pair is never this library's.
    expect(arrivalMangaBooks(c, m, 'other-lib', all, RULES).size).toBe(0);
  });

  it('the hold writes マンガ alone for those books, and holds everything else as before', () => {
    const { c, m, book } = setup();
    book('ok', {});
    book('novel-scan', { rel: 'x/Novel/v01.epub' });
    const yes = arrivalMangaBooks(c, m, JP, ['ok', 'novel-scan'], RULES);
    const held = stage5Holds(c, JP, listFieldPauses(c, JP, 5), DEFAULT_TAG_LIST, (u) => yes.has(u));
    const BOOK = ev('ゆるキャン△ 1');
    // Before the fix this was held (マンガ only in the manga library).
    expect(held('ok', change(['マンガ']), BOOK)).toBe(false);
    expect(held('ok', change(['マンガ'], ['needs-metadata']), BOOK)).toBe(false);
    // As a book of the manga library (the user's A1): マンガ with its terms; never without マンガ,
    // never 画像のみ, another format tag, コミカライズ or a format swap.
    expect(held('ok', change(['マンガ', '恋愛', '幼なじみ']), BOOK)).toBe(false);
    expect(held('ok', change(['恋愛']), BOOK)).toBe(true);
    expect(held('ok', change(['画像のみ']), BOOK)).toBe(true);
    expect(held('ok', change(['マンガ', '画像のみ']), BOOK)).toBe(true);
    expect(held('ok', change(['マンガ', 'コミカライズ']), BOOK)).toBe(true);
    expect(held('ok', change(['マンガ'], ['小説']), BOOK)).toBe(true);
    // Never on a book named as another kind, nor without its title.
    expect(held('ok', change(['マンガ']), ev('夏目友人帳公式ファンブック'))).toBe(true);
    expect(held('ok', change(['マンガ']))).toBe(true);
    // The STEINS;GATE case: stage 4 said manga, the folder doesn't: held as before.
    expect(held('novel-scan', change(['マンガ']), ev('STEINS;GATE 閉時曲線のエピグラフ'))).toBe(
      true,
    );
    // The manga group's pauses hold its terms here as in the manga library.
    const paused = stage5Holds(
      c,
      JP,
      [{ field: 'manga:genres', reason: 'gate' } as never],
      DEFAULT_TAG_LIST,
      (u) => yes.has(u),
    );
    expect(paused('ok', change(['マンガ', '恋愛']), BOOK)).toBe(true);
    expect(paused('ok', change(['マンガ']), BOOK)).toBe(false);
    // Without the arrivals' facts (the default) nothing changes.
    const before = stage5Holds(c, JP, listFieldPauses(c, JP, 5), DEFAULT_TAG_LIST);
    expect(before('ok', change(['マンガ']), BOOK)).toBe(true);
  });

  it('the settings: defaults, saved values, and refused ones', () => {
    const { c } = setup();
    const s = getSettings(c);
    expect(s.move.arrivalMangaMaxChars).toBe(2000);
    expect(s.move.arrivalMangaFolders).toEqual(RULES.folders);
    updateSettings(c, {
      move: { ...s.move, arrivalMangaFolders: [' 漫画 '], arrivalMangaMaxChars: 500 },
    });
    expect(getSettings(c).move.arrivalMangaFolders).toEqual(['漫画']);
    expect(getSettings(c).move.arrivalMangaMaxChars).toBe(500);
    expect(() =>
      updateSettings(c, { move: { ...s.move, arrivalMangaFolders: ['a/b'] } }),
    ).toThrow();
  });

  it('the planner reads in slices and keeps each answer for a while', async () => {
    const { c, m, book } = setup();
    const uuids: string[] = [];
    for (let i = 0; i < 120; i++) {
      book(`m${i}`, i % 3 === 0 ? { chars: 5000 } : {});
      uuids.push(`m${i}`);
    }
    const direct = arrivalMangaBooks(c, m, JP, uuids, RULES);
    expect(direct.size).toBe(80);
    let t = 1000;
    const cache = new ArrivalMangaCache();
    const first = await cache.books(c, m, JP, uuids, RULES, () => t);
    expect([...first].sort()).toEqual([...direct].sort());
    // The answer is kept: the facts gone, the same books within the keep time, none after it.
    c.prepare('DELETE FROM calibre_arrival_files').run();
    t += ARRIVAL_MANGA_KEEP_MS - 1;
    expect((await cache.books(c, m, JP, uuids, RULES, () => t)).size).toBe(80);
    t += 1;
    expect((await cache.books(c, m, JP, uuids, RULES, () => t)).size).toBe(0);
    // Other rules are other answers.
    expect((await cache.books(c, m, JP, uuids, { ...RULES, maxChars: 10 }, () => t)).size).toBe(0);
  });
});
