/**
 * The user's own tags as terms of the reader (2026-12-28; tag-terms.ts `applyUserTerms`): a tag
 * added to "Tags you can pick" (the cleanup's setting `tagList`, in cleanup.db) with a Japanese
 * and an English name is one tag in the Library under both names, like the vocabulary's.
 *
 * Read from the list as Settings shows it (`tagListView`: the same list the web app is given by
 * GET /calibre-tags, so both sides pair the same tags), when the server starts and right after
 * the list is changed. Nothing is written to Calibre or to cleanup.db; ttsu.db's `term_labels`
 * gets the tags' rows. A failure leaves the vocabulary alone.
 */
import type Database from 'better-sqlite3';
import { getSettings } from '../cleanup/settings';
import { tagListView } from '../cleanup/stage5/tag-list';
import { applyUserTerms, type UserTermInput } from './tag-terms';

/** The tags the user added, from the cleanup's settings (their own Calibre tag patterns are no tags). */
export function userTermsOf(cleanup: Database.Database): UserTermInput[] {
  const out: UserTermInput[] = [];
  for (const group of tagListView(getSettings(cleanup).tagList, []).groups) {
    if (group.id === 'yours') continue;
    for (const tag of group.tags) {
      if (!tag.id) continue;
      // A tag the app started with: only one the user renamed or moved.
      if (tag.builtIn && !tag.former && !tag.moved) continue;
      out.push({
        id: tag.id,
        group: group.id,
        ja: tag.ja ?? null,
        en: tag.en ?? null,
        ...(tag.builtIn ? { start: true } : {}),
        ...(tag.former ? { former: tag.former } : {}),
      });
    }
  }
  return out;
}

/**
 * Makes the reader's terms follow the list (`cleanup` null: no cleanup database, so the
 * vocabulary alone). Returns whether anything changed. Never throws.
 */
export function syncUserTerms(
  main: Database.Database,
  cleanup: Database.Database | null,
  logError: (message: string, err: unknown) => void = (m, err) => console.error(m, err),
): boolean {
  let terms: UserTermInput[] = [];
  try {
    if (cleanup) terms = userTermsOf(cleanup);
  } catch (err) {
    logError('Error: could not read the tags you added; they count as plain tags:', err);
  }
  try {
    return applyUserTerms(main, terms);
  } catch (err) {
    logError('Error: could not set the tags you added as shared tags:', err);
    return false;
  }
}
