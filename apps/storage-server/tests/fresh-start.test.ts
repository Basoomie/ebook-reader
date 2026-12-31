/**
 * Libraries deleted and started fresh, with the same books or others, give the same result (the
 * user, 2026-12-30). The hand-checked books of one set of libraries therefore decide nothing in
 * the app: whether their files are there, name every book wrong, or never existed.
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioLabelsReader, ebookLabelsReader } from '../src/cleanup/audio-stage3-inputs';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { loadEnLabels } from '../src/cleanup/en/stage2-gate';
import { loadEnPairs } from '../src/cleanup/en/stage3-gate';
import { loadMangaLabels } from '../src/cleanup/format-gate';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { listFieldPauses, loadGold } from '../src/cleanup/stage2-gate';
import { loadPictureLabels } from '../src/cleanup/stage3';
import { loadGatePairs } from '../src/cleanup/stage3-gate';
import { evaluateEn4AiGate } from '../src/cleanup/stage4/en/ai-gate';
import { evaluateEn4Gate } from '../src/cleanup/stage4/en/gate';
import { loadEnGenreLabels } from '../src/cleanup/stage5/en/gate';
import { labelsUnreadable, loadGenreLabels } from '../src/cleanup/stage5/gate';
import { makeTempDir } from './helpers/spawn-server';

const FILES = {
  'gold800.json': { 1: { t: 'x', au: ['y'] } },
  'genre-labels.json': { genres: { 1: [['war'], []] }, tags: {} },
  'manga-labels.json': { books: { n1: { fmt: 'manga' } }, genres: {}, tags: {} },
  'stage3-pairs.json': { pairs: [{ key: 'k', a: 1, b: 2 }] },
  'manga-picture-pairs.json': { pairs: [{ aUuid: 'a', bUuid: 'b', truth: 'stay' }] },
  'english/books.json': { sha: { id: 'e1', half: 'held', title: 'x', authors: ['y'] } },
  'english/genre-labels.json': { books: { sha: { id: 'e1', half: 'held', genres: [[], []] } } },
  'english/pairs.json': { pairs: [{ aSha256: 'a', bSha256: 'b' }] },
  'audio/labels.json': { pairs: [], books: [] },
  'audio/ebook-pairs.json': { books: [] },
};

/** What the app takes from a database folder and its settings. */
function seen(dbDir: string, named: boolean) {
  const db = new Database(':memory:');
  migrateCleanup(db);
  const dir = path.join(dbDir, 'cleanup', 'reference-sample');
  if (named)
    updateSettings(db, {
      gate: {
        ...getSettings(db).gate,
        labeledBooksFile: path.join(dir, 'gold800.json'),
        genreLabelsFile: path.join(dir, 'genre-labels.json'),
        audiobookPairsFile: path.join(dir, 'audio', 'labels.json'),
      },
      ai: { ...getSettings(db).ai, labeledOnly: true },
    });
  const f = (name: string) => path.join(dir, name);
  const en = f('english/books.json');
  evaluateEn4Gate(db, 'E', en, 1);
  evaluateEn4AiGate(db, 'E', en, 1);
  const s = getSettings(db);
  return {
    files: [
      loadGold(f('gold800.json')).gold,
      loadGenreLabels(f('genre-labels.json')),
      labelsUnreadable(f('genre-labels.json'), s.gate.genreLabelsFile !== ''),
      loadMangaLabels(f('manga-labels.json')).labels,
      loadGatePairs(f('stage3-pairs.json')).pairs,
      loadPictureLabels(f('manga-picture-pairs.json')).pairs,
      loadEnLabels(en).labels,
      loadEnGenreLabels(f('english/genre-labels.json')),
      loadEnPairs(f('english/pairs.json')).pairs,
      audioLabelsReader(db, dbDir)().text,
      ebookLabelsReader(db, dbDir)().text,
    ],
    missing: [audioLabelsReader(db, dbDir)().missing, ebookLabelsReader(db, dbDir)().missing],
    onlyLabeled: s.ai.labeledOnly,
    paused: listFieldPauses(db, 'E', 4).map((p) => p.field),
  };
}

describe('checked books decide nothing in the app', () => {
  it('with their files, with the files named in Settings, and without any, all is the same', () => {
    const none = makeTempDir('fresh-none');
    const full = makeTempDir('fresh-full');
    for (const [name, data] of Object.entries(FILES)) {
      const file = path.join(full, 'cleanup', 'reference-sample', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data));
    }
    const fresh = seen(none, false);
    expect(fresh.files.filter(Boolean)).toEqual([]);
    expect(fresh.missing).toEqual([true, true]);
    expect(seen(full, false)).toEqual(fresh);
    expect(seen(full, true)).toEqual(fresh);
  });

  it('the English fields never proven good enough are held from the start', () => {
    const db = new Database(':memory:');
    migrateCleanup(db);
    evaluateEn4Gate(db, 'E', null, 1);
    evaluateEn4AiGate(db, 'E', null, 1);
    expect(listFieldPauses(db, 'E', 4).map((p) => p.field)).toEqual(['illustrators', 'publisher']);
  });
});
