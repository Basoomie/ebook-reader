/**
 * English books part F: stage 5's decisions for an English book, pure.
 *
 *   own(book)   Haiku AND Luna per id (a term only when both give it); adaptations only when both
 *               say so AND the description or the categories state it (never guessed)
 *   format      part E's kept format decides which kinds a book gets: a novel, light novel or
 *               manga takes genres and tags, never subjects; nonfiction (and image-only) takes
 *               subjects, never genres or story tags; no kept format: no genre, subject or tag
 *               (a book whose kind nobody settled gets nothing rather than a guess)
 *   change      English labels added (EN_LABEL_LIST) with the format's label; the other English
 *               format labels come off; the import's tags come off (the user's answer (b),
 *               2026-12-07: only a tag that is one of the file's own subjects, on a book whose
 *               tags nobody changed since the import, never one of stage 5's labels, a custom
 *               tag or a workflow tag; recorded first, exact Undo). Nothing else is ever removed
 *               from an English book (Japanese stage 5's removals list is not used here).
 */
import { isCustomTag } from '../../settings';
import type { Format } from '../../stage4/rules-v3';
import type { Stage5Answer } from '../prompt';
import { BY_ID, FORMAT_TAGS, WORKFLOW_TAGS } from '../vocab';
import { EN_LABEL_IDS, EN_LABEL_LIST, enFormatLabel } from './labels';
import { subjectTagForms } from './file-subjects';

/**
 * 1 (2026-12-07): the first rules (stop 1). Raised whenever a rule changes (decided again from
 * the stored answers; nobody is asked again).
 */
/**
 * 2: with no decided format, the answers' own kind decides which kinds count
 * (`kindFromAnswers`; measured on the genre test's build half).
 */
export const EN5_RULES_VERSION = 2;

const ANIME_WORDS = /\banime\b/i;
const MANGA_WORDS = /\bmanga\b/i;

export interface EnOwnTerms {
  /** The ids both models gave, with the kinds the format allows. */
  ids: string[];
  /** Both models answered (else nothing from the models). */
  asked: boolean;
  /** Terms one model gave and the other didn't (for the report). */
  oneModel: number;
  /** Ids both models gave that the format left out (for the report). */
  formatDropped: string[];
}

const FICTION: ReadonlySet<Format> = new Set<Format>(['novel', 'light novel', 'manga']);

/** Which kinds a format allows (null: none). */
export function kindsOf(format: Format | null): ReadonlySet<string> {
  if (!format) return new Set();
  if (FICTION.has(format)) return new Set(['genre', 'tag', 'adaptation']);
  return new Set(['subject', 'adaptation']);
}

/**
 * The kind of a book part E left without a format, from both models' own answers: fiction when both
 * gave genres and neither a subject, nonfiction when both gave subjects and neither a genre; else
 * none (nothing counts).
 */
export function kindFromAnswers(
  primary: Stage5Answer | null,
  secondary: Stage5Answer | null,
): 'fiction' | 'nonfiction' | null {
  if (!primary || !secondary) return null;
  const genres = primary.genres.length > 0 && secondary.genres.length > 0;
  const anyGenre = primary.genres.length > 0 || secondary.genres.length > 0;
  const subjects = primary.subjects.length > 0 && secondary.subjects.length > 0;
  const anySubject = primary.subjects.length > 0 || secondary.subjects.length > 0;
  if (genres && !anySubject) return 'fiction';
  if (subjects && !anyGenre) return 'nonfiction';
  return null;
}

export function enOwnTerms(
  primary: Stage5Answer | null,
  secondary: Stage5Answer | null,
  format: Format | null,
  adaptationText: string,
): EnOwnTerms {
  const both: string[] = [];
  let oneModel = 0;
  if (primary && secondary) {
    for (const k of ['genres', 'subjects', 'tags'] as const) {
      const bs = new Set(secondary[k]);
      const as = new Set(primary[k]);
      for (const id of primary[k]) if (bs.has(id)) both.push(id);
      oneModel +=
        primary[k].filter((x) => !bs.has(x)).length + secondary[k].filter((x) => !as.has(x)).length;
    }
    if (primary.anime && secondary.anime && ANIME_WORDS.test(adaptationText)) both.push('anime');
    if (primary.manga && secondary.manga && MANGA_WORDS.test(adaptationText)) both.push('manga');
  }
  // No decided format: the answers' own kind (the format tag itself is still never added).
  const kind = format ? null : kindFromAnswers(primary, secondary);
  const allowed = kindsOf(
    format ?? (kind === 'fiction' ? 'novel' : kind === 'nonfiction' ? 'nonfiction' : null),
  );
  const ids: string[] = [];
  const formatDropped: string[] = [];
  for (const id of [...new Set(both)].sort()) {
    const kind = BY_ID.get(id)?.kind;
    if (kind && allowed.has(kind)) ids.push(id);
    else formatDropped.push(id);
  }
  return { ids, asked: !!(primary && secondary), oneModel, formatDropped };
}

/** The tags of an English book: what to add and what to remove. */
export interface EnTagChange {
  add: string[];
  remove: string[];
  /** The removed tags that were the import's (recorded before the write). */
  imported: string[];
}

const WORKFLOW = new Set(WORKFLOW_TAGS.map((t) => t.toLowerCase()));
const OUR_LABELS = new Set([
  ...[...BY_ID.values()].map((t) => t.en.toLowerCase()),
  ...[...BY_ID.values()].map((t) => t.ja.toLowerCase()),
]);

/**
 * The import's tags of a book: Calibre tags that are one of the file's own subjects (whole or a
 * comma part), never one of stage 5's labels (either language), a custom tag or a workflow tag.
 * The caller passes only books whose tags nobody changed since the import.
 */
export function importTags(
  current: readonly string[],
  fileSubjects: readonly string[],
  customTags: readonly string[],
): string[] {
  const forms = subjectTagForms(fileSubjects);
  return current.filter((t) => {
    const k = t.trim().toLowerCase();
    return (
      forms.has(k) &&
      !OUR_LABELS.has(k) &&
      !EN_LABEL_IDS.has(k) &&
      !WORKFLOW.has(k) &&
      !isCustomTag(t, [...customTags])
    );
  });
}

export function enTagChange(
  ids: readonly string[] | null,
  format: Format | null,
  current: readonly string[],
  customTags: readonly string[],
  /** The labels the cleanup added before (a label the user removed since is never added again). */
  addedBefore: readonly string[],
  /** The import's tags to take off (importTags; empty when the book's tags were changed since). */
  imported: readonly string[],
): EnTagChange {
  const have = new Set(current.map((t) => t.toLowerCase()));
  const removedByUser = new Set(
    addedBefore.map((t) => t.toLowerCase()).filter((t) => !have.has(t)),
  );
  const labels = new Set<string>();
  if (ids)
    for (const id of ids) {
      const l = EN_LABEL_LIST.label(id);
      if (l) labels.add(l);
    }
  const formatLabel = ids && format ? enFormatLabel(format) : null;
  if (formatLabel) labels.add(formatLabel);
  const add = [...labels]
    .filter((l) => !have.has(l.toLowerCase()) && !removedByUser.has(l.toLowerCase()))
    .sort();
  const formatLabels = new Set(
    (Object.keys(FORMAT_TAGS) as Format[])
      .map((f) => enFormatLabel(f))
      .filter((x): x is string => !!x)
      .map((x) => x.toLowerCase()),
  );
  const keep = (t: string) => isCustomTag(t, [...customTags]) || WORKFLOW.has(t.toLowerCase());
  const otherFormat = (t: string) =>
    formatLabel !== null &&
    formatLabels.has(t.toLowerCase()) &&
    t.toLowerCase() !== formatLabel.toLowerCase();
  const imp = new Set(imported.map((t) => t.toLowerCase()));
  const remove: string[] = [];
  const importedOut: string[] = [];
  for (const t of current) {
    if (keep(t)) continue;
    if (otherFormat(t)) remove.push(t);
    else if (imp.has(t.toLowerCase()) && !labels.has(t)) {
      remove.push(t);
      importedOut.push(t);
    }
  }
  return { add, remove, imported: importedOut };
}

/**
 * The change of one decided book. A book both models haven't answered is never changed: no format
 * tag added, no import tag taken off with nothing in its place.
 */
export function en5BookChange(
  result: { ids: readonly string[] | null; format: Format | null; asked: boolean },
  current: readonly string[],
  customTags: readonly string[],
  addedBefore: readonly string[],
  imported: readonly string[],
): EnTagChange {
  if (!result.asked) return { add: [], remove: [], imported: [] };
  return enTagChange(result.ids, result.format, current, customTags, addedBefore, imported);
}
