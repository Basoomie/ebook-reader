/**
 * Picture books checked page by page (2026-12-24): outside the manga library stage 5 held every
 * マンガ and 画像のみ (the format alone can be a novel's scan called manga, or a manga called
 * image-only), so 134 picture books of japanese-library stayed without their label. A book whose
 * pages were looked at is listed in cleanup.db `checked_picture_labels`; only the change adding
 * exactly its label is written. Each "now written" case was held before; each "still held" case
 * is the guard.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import {
  addCheckedPictureLabels,
  checkedPictureLabels,
} from '../src/cleanup/stage5/checked-pictures';
import { stage5Holds } from '../src/cleanup/stage5/hold';
import { DEFAULT_TAG_LIST } from '../src/cleanup/stage5/tag-list';

const JP = 'jp-lib';
const ML = 'manga-lib';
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
  let id = 0;
  const book = (uuid: string, format: string) => {
    id++;
    c.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'format', 'null', ?, 'rules', '{}', 'auto', 'proposed', 'a', 0, 0)`,
    ).run(JP, id, uuid, JSON.stringify(format));
  };
  const holds = () => {
    const checked = checkedPictureLabels(c, JP);
    return stage5Holds(
      c,
      JP,
      listFieldPauses(c, JP, 5),
      DEFAULT_TAG_LIST,
      () => false,
      (u) => checked.get(u) ?? null,
    );
  };
  return { c, book, holds };
}

describe('picture books checked page by page: their label outside the manga library', () => {
  it('the list takes lines, says what it did, and is read per library', () => {
    const { c } = setup();
    const res = addCheckedPictureLabels(c, [
      '# a comment',
      '',
      `${JP} u1 manga`,
      `${JP} u2 image-only`,
      `${JP} u3 novel`,
      `${JP} u4`,
      `other u5 manga`,
    ]);
    expect(res).toMatchObject({ added: 3, changed: 0, same: 0 });
    expect(res.bad).toEqual([`${JP} u3 novel`, `${JP} u4`]);
    expect([...checkedPictureLabels(c, JP)]).toEqual([
      ['u1', 'manga'],
      ['u2', 'image-only'],
    ]);
    expect(addCheckedPictureLabels(c, [`${JP} u1 manga`, `${JP} u2 manga`])).toMatchObject({
      added: 0,
      changed: 1,
      same: 1,
    });
  });

  it('a checked manga is held as a book of the manga library; an unchecked one as before', () => {
    const { c, book, holds } = setup();
    book('manga', 'manga');
    book('scan', 'manga');
    // Before the list both were held (マンガ only in the manga library).
    expect(holds()('manga', change(['マンガ']), ev('累（7）'))).toBe(true);
    addCheckedPictureLabels(c, [`${JP} manga manga`]);
    const held = holds();
    expect(held('manga', change(['マンガ']), ev('累（7）'))).toBe(false);
    expect(held('manga', change(['マンガ', 'ミステリー・サスペンス']), ev('累（7）'))).toBe(false);
    // The STEINS;GATE case: stage 4 said manga, nobody found it one: held as before.
    expect(held('scan', change(['マンガ']), ev('STEINS;GATE 閉時曲線のエピグラフ'))).toBe(true);
    // Never without マンガ, never another format with it, never a format taken off, never on a
    // book named as another kind or without its title.
    expect(held('manga', change(['ミステリー・サスペンス']), ev('累（7）'))).toBe(true);
    expect(held('manga', change(['画像のみ']), ev('累（7）'))).toBe(true);
    expect(held('manga', change(['マンガ', '画像のみ']), ev('累（7）'))).toBe(true);
    expect(held('manga', change(['マンガ'], ['小説']), ev('累（7）'))).toBe(true);
    expect(held('manga', change(['マンガ']), ev('累 公式ファンブック'))).toBe(true);
    expect(held('manga', change(['マンガ']))).toBe(true);
  });

  it('a checked image-only book gets 画像のみ and nothing with it', () => {
    const { c, book, holds } = setup();
    book('mag', 'image-only');
    book('jumidoro', 'image-only');
    expect(holds()('mag', change(['画像のみ']), ev('PASH! 2027年 01月号'))).toBe(true);
    addCheckedPictureLabels(c, [`${JP} mag image-only`]);
    const held = holds();
    expect(held('mag', change(['画像のみ']), ev('PASH! 2027年 01月号'))).toBe(false);
    // Its title may name another kind: a picture book of pictures is what 画像のみ says.
    expect(held('mag', change(['画像のみ']), ev('まよチキ！ Illustrations 画集'))).toBe(false);
    // A right text format tag is never taken off for it (the user's "Leave the 318").
    expect(held('mag', change(['画像のみ'], ['ノンフィクション']), ev('日本の歴史366'))).toBe(true);
    expect(held('mag', change(['画像のみ'], ['needs-metadata']), ev('x'))).toBe(true);
    expect(held('mag', change(['画像のみ', '恋愛']), ev('x'))).toBe(true);
    expect(held('mag', change(['マンガ']), ev('x'))).toBe(true);
    // A manga stage 4 called image-only, not on the list: held as before.
    expect(held('jumidoro', change(['画像のみ']), ev('Jumidoro V02'))).toBe(true);
  });

  it('the manga library and text books are as before, listed or not', () => {
    const { c, book, holds } = setup();
    book('text', 'novel');
    addCheckedPictureLabels(c, [`${JP} text manga`, `${ML} m1 image-only`]);
    // A text book's change is not the manga group's: not held with no pause, as before.
    expect(holds()('text', change(['小説']), ev('x'))).toBe(false);
    const checked = checkedPictureLabels(c, ML);
    const ml = stage5Holds(
      c,
      ML,
      listFieldPauses(c, ML, 5),
      DEFAULT_TAG_LIST,
      () => false,
      (u) => checked.get(u) ?? null,
    );
    // 画像のみ stays held in the manga library (とらドラ！ (8)); マンガ is written there as before.
    expect(ml('m1', change(['画像のみ']), ev('x'))).toBe(true);
    expect(ml('m1', change(['マンガ']), ev('x'))).toBe(false);
  });
});
