/**
 * Stage 5's planner hold (2026-12-06, manga books without a format tag): which stage-5 `tags`
 * changes a paused field holds back.
 *
 * Stage 5's gate pauses two TERM SETS, genres (genres and subjects) and tags (story tags), for
 * each group (text books: the plain names; manga and image-only books: `manga:<set>`). Stage 5
 * itself leaves those terms out of a book's change; the format tag, adaptations and the approved
 * removals are not part of either set. The planner used to read the set's name `tags` as the
 * Calibre field `tags` and held every change of a paused group whole: no manga book got its
 * format tag (manga-library: every new arrivals run's stage 5 "written 0, held all").
 *
 * Now a change is held only when it ADDS a term of a set paused for its book's group (also one
 * whose label isn't stage 5's, to be safe), so a change proposed before a pause still never writes
 * a paused term. Any other pause on the field `tags` (failures, the review alarm) holds every
 * change, as before.
 *
 * A manga or image-only book whose group has a paused set gets only what was checked for it
 * (2026-12-06, every change the fix frees read book by book): its マンガ tag added and the
 * approved removals. A change that takes another format tag off (manga-library: 42 comics such
 * as できるかなV3 and やめてみた would have become 画像のみ, art books マンガ), adds 画像のみ
 * (とらドラ！(8), さくら荘 3 and 7: manga that stage 4 called image-only), a text format, or an
 * adaptation (not measured for manga) is held for review. マンガ itself only in the manga library
 * (every book of it was moved or imported as manga or image-only), and not on a book whose title
 * names another kind (夏目友人帳公式ファンブック); in another library such a book is judged
 * manga by stage 4's format alone, which can be a novel's scan (STEINS;GATE 閉時曲線のエピグラフ
 * in japanese-library: both models said manga), so only the approved removals are written there.
 */
const NOT_MANGA_TITLE =
  /ファンブック|ガイドブック|公式ガイド|スターティングガイド|画集|アートワーク|art ?works?|設定資料|表紙集|イラスト集|ビジュアルブック|visual ?book|写真集|ムック/i;

/** The title in a stage-5 change's evidence (null when absent or unreadable). */
function titleOf(evidenceJson: string | null | undefined): string | null {
  if (!evidenceJson) return null;
  try {
    const t = (JSON.parse(evidenceJson) as { title?: unknown }).title;
    return typeof t === 'string' ? t : null;
  } catch {
    return null;
  }
}
import type Database from 'better-sqlite3';
import { inManga, isMangaLibrary, mangaBooks, pausesByGroup } from '../format-gate';
import type { FieldPause } from '../stage2-gate';
import { effectiveVocab, type TagListSetting } from './tag-list';
import { BY_ID, FORMAT_TAGS, type Kind } from './vocab';

const GATE_REASONS: ReadonlySet<FieldPause['reason']> = new Set(['gate', 'no_labels']);

/** Every label stage 5 can add, by its kind (stage 5's vocabulary and "Tags you can pick"). */
export function stage5LabelKinds(tagList: TagListSetting): Map<string, Kind> {
  const out = new Map<string, Kind>();
  for (const t of BY_ID.values()) out.set(t.ja.toLowerCase(), t.kind);
  for (const t of effectiveVocab(tagList).byId.values())
    if (!out.has(t.ja.toLowerCase())) out.set(t.ja.toLowerCase(), t.kind);
  return out;
}

/** Whether a change adding `add` writes a term of a paused set. */
export function addsPausedTerm(
  add: readonly string[],
  sets: ReadonlySet<string>,
  kinds: ReadonlyMap<string, Kind>,
): boolean {
  if (sets.size === 0) return false;
  for (const l of add) {
    const k = kinds.get(l.toLowerCase());
    if (k === undefined) return true;
    if ((k === 'genre' || k === 'subject') && sets.has('genres')) return true;
    if (k === 'tag' && sets.has('tags')) return true;
  }
  return false;
}

/** The planner's hold for one library's stage-5 changes: (book, the change's new_json) → held. */
export function stage5Holds(
  db: Database.Database,
  libraryId: string,
  pauses: FieldPause[],
  tagList: TagListSetting,
): (uuid: string, newJson: string, evidenceJson?: string | null) => boolean {
  const gate = pauses.filter((p) => GATE_REASONS.has(p.reason));
  if (pauses.some((p) => !GATE_REASONS.has(p.reason) && p.field === 'tags')) return () => true;
  if (gate.length === 0) return () => false;
  const groups = pausesByGroup(gate);
  const text = new Set(groups.text);
  const manga = new Set(groups.manga);
  const differ = text.size !== manga.size || [...text].some((f) => !manga.has(f));
  const books = differ || manga.size > 0 ? mangaBooks(db, libraryId) : null;
  const mangaLibrary = manga.size > 0 && isMangaLibrary(db, libraryId);
  const kinds = stage5LabelKinds(tagList);
  const mangaLabel = FORMAT_TAGS.manga.ja.toLowerCase();
  const formatLabels = new Set<string>();
  for (const [l, k] of kinds) if (k === 'format') formatLabels.add(l);
  for (const t of Object.values(FORMAT_TAGS)) formatLabels.add(t.ja.toLowerCase());
  return (uuid, newJson, evidenceJson) => {
    const isManga = !!books && inManga(books, uuid);
    const sets = isManga ? manga : text;
    if (sets.size === 0) return false;
    let change: { add: string[]; remove: string[] };
    try {
      const v = JSON.parse(newJson) as { add?: string[]; remove?: string[] };
      change = { add: v.add ?? [], remove: v.remove ?? [] };
    } catch {
      return true;
    }
    if (isManga) {
      if (change.remove.some((l) => formatLabels.has(l.toLowerCase()))) return true;
      if (change.add.some((l) => l.toLowerCase() !== mangaLabel)) return true;
      if (change.add.length > 0) {
        if (!mangaLibrary) return true;
        const title = titleOf(evidenceJson);
        if (title === null || NOT_MANGA_TITLE.test(title)) return true;
      }
    }
    return addsPausedTerm(change.add, sets, kinds);
  };
}
