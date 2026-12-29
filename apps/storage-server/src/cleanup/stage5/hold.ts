/**
 * Stage 5's planner hold (2026-12-06, manga books without a format tag): which stage-5 `tags`
 * changes the planner holds back.
 *
 * Stage 5's gate pauses two TERM SETS, genres (genres and subjects) and tags (story tags), for
 * each group (text books: the plain names; manga and image-only books: `manga:<set>`). A change
 * is held when it ADDS a term of a set paused for its book's group (also one whose label isn't
 * stage 5's, to be safe). Any other pause on the field `tags` (failures, the review alarm) holds
 * every change.
 *
 * A manga or image-only book gets only what was checked for it, paused or not (2026-12-06, every
 * change read book by book): マンガ added and the approved removals; a change that takes another
 * format tag off (42 comics of manga-library would have become 画像のみ), adds 画像のみ (とらドラ！
 * (8): manga that stage 4 called image-only), a text format or コミカライズ (a manga is the comic)
 * is held for review. マンガ only in the manga library (every book of it was moved or imported as
 * manga or image-only), never on a book whose title names another kind (夏目友人帳公式ファンブック).
 * Genres, story tags and the anime adaptation (decided from the sources only, `mangaOwn`) only in
 * the manga library too: in another library a book is judged manga by stage 4's format alone,
 * which can be a novel's scan (STEINS;GATE 閉時曲線のエピグラフ in japanese-library: both models
 * said manga), so only the approved removals are written there. Except a new arrival the three
 * facts of arrival-manga.ts call manga (stage 4's format, a manga folder, almost no text): it is
 * held as a book of the manga library (2026-12-08, the user's A1), so the move takes it tagged.
 */
import type Database from 'better-sqlite3';
import { inManga, isMangaLibrary, mangaBooks, pausesByGroup } from '../format-gate';
import type { FieldPause } from '../stage2-gate';
import { effectiveVocab, KIND_OF, userTags, type TagListSetting } from './tag-list';
import { NOT_A_STORY_TITLE } from './decide';
import { BY_ID, FORMAT_TAGS, type Kind } from './vocab';
import { ruleCodeOf } from '../lang/scope';
import { EN_FORMAT_LABELS, EN_LABEL_KINDS } from './en/labels';
import type { CheckedLabel } from './checked-pictures';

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
  /**
   * New arrivals' manga outside the manga library (arrival-manga.ts): a book this says yes to is
   * held as a book of the manga library when its change adds マンガ.
   */
  arrivalManga: (uuid: string) => boolean = () => false,
  /**
   * Picture books checked page by page (checked-pictures.ts): outside the manga library a book
   * found manga is held as a book of the manga library when its change adds マンガ, and a book
   * found image-only gets the change that adds 画像のみ and nothing else.
   */
  checked: (uuid: string) => CheckedLabel | null = () => null,
): (uuid: string, newJson: string, evidenceJson?: string | null) => boolean {
  const gate = pauses.filter((p) => GATE_REASONS.has(p.reason));
  if (pauses.some((p) => !GATE_REASONS.has(p.reason) && p.field === 'tags')) return () => true;
  const groups = pausesByGroup(gate);
  const text = new Set(groups.text);
  const manga = new Set(groups.manga);
  const books = mangaBooks(db, libraryId);
  const mangaLibrary = isMangaLibrary(db, libraryId);
  const kinds = stage5LabelKinds(tagList);
  const mine = new Set<string>();
  for (const t of userTags(tagList)) for (const n of [t.ja, t.en]) if (n) mine.add(n.toLowerCase());
  for (const t of userTags(tagList))
    if (t.en && !kinds.has(t.en.toLowerCase())) kinds.set(t.en.toLowerCase(), KIND_OF[t.group]);
  // English books part F: an English library's changes add the English labels; their kinds are
  // known (else every one would count as unknown and be held whenever any set is paused).
  if (ruleCodeOf(libraryId) === 'en')
    for (const [l, k] of EN_LABEL_KINDS) if (!kinds.has(l)) kinds.set(l, k);
  const mangaLabel = FORMAT_TAGS.manga.ja.toLowerCase();
  const imageLabel = FORMAT_TAGS['image-only'].ja.toLowerCase();
  const comicLabel = (BY_ID.get('manga')?.ja ?? 'コミカライズ').toLowerCase();
  const formatLabels = new Set<string>();
  for (const [l, k] of kinds) if (k === 'format') formatLabels.add(l);
  for (const t of Object.values(FORMAT_TAGS)) formatLabels.add(t.ja.toLowerCase());
  if (ruleCodeOf(libraryId) === 'en') for (const l of EN_FORMAT_LABELS) formatLabels.add(l);
  return (uuid, newJson, evidenceJson) => {
    const isManga = inManga(books, uuid);
    const sets = isManga ? manga : text;
    if (!isManga && sets.size === 0) return false;
    let change: { add: string[]; remove: string[] };
    try {
      const v = JSON.parse(newJson) as { add?: string[]; remove?: string[] };
      change = { add: v.add ?? [], remove: v.remove ?? [] };
    } catch {
      return true;
    }
    if (isManga) {
      if (change.remove.some((l) => formatLabels.has(l.toLowerCase()))) return true;
      if (change.add.length > 0) {
        // A new arrival the three facts call manga (arrival-manga.ts) is held as a book of the
        // manga library: マンガ with the terms decided for it from the sources, the checks below
        // as there (the user's A1, 2026-12-08: the move then takes it with its tags).
        if (!mangaLibrary) {
          const found = checked(uuid);
          // Checked image-only: exactly 画像のみ, nothing with it (the format tags it holds were
          // held above; a term beside it is a manga's term on a book that is none).
          if (
            found === 'image-only' &&
            change.remove.length === 0 &&
            change.add.length === 1 &&
            change.add[0].toLowerCase() === imageLabel
          )
            return false;
          if (
            !(
              change.add.some((l) => l.toLowerCase() === mangaLabel) &&
              (arrivalManga(uuid) || found === 'manga')
            )
          )
            return true;
        }
        const title = titleOf(evidenceJson);
        if (title === null || NOT_A_STORY_TITLE.test(title)) return true;
        for (const l of change.add) {
          const x = l.toLowerCase();
          if (x === mangaLabel) continue;
          if (x === comicLabel || formatLabels.has(x)) return true;
          const k = kinds.get(x);
          if (k !== 'genre' && k !== 'subject' && k !== 'tag' && k !== 'adaptation') return true;
        }
      }
    }
    // The user's tags are asked in their own question and measured on their own (your-tags.ts):
    // a pause of the stage's own genres or tags is no verdict on them.
    return addsPausedTerm(
      change.add.filter((l) => !mine.has(l.toLowerCase())),
      sets,
      kinds,
    );
  };
}
