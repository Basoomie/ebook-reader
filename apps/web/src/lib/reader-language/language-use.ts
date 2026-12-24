/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { getLibraryStore } from '$lib/library/library-db';
import { LibraryApi } from '$lib/library/api';
import { getSyncEngine } from '$lib/sync/sync-service';
import { BOOK_SHOW_WITH_KIND } from './show-with';

/** What removing a language touches, said before it is removed. */
export interface LanguageUse {
  /** Books in the language on the library server; null: not connected, 'failed': no answer. */
  inLibrary: number | null | 'failed';
  /** Books shown with its settings ("Show with"). */
  shownWith: number;
}

const ANSWER_WITHIN_SECONDS = 5;

export async function languageUse(language: string): Promise<LanguageUse> {
  const [inLibrary, shownWith] = await Promise.all([
    booksIn(language).catch(() => 'failed' as const),
    booksShownWith(language).catch(() => 0)
  ]);
  return { inLibrary, shownWith };
}

async function booksIn(language: string): Promise<number | null> {
  const connection = await getLibraryStore().getConnection();
  if (!connection) return null;
  const api = new LibraryApi(connection.serverUrl, connection.token, ANSWER_WITHIN_SECONDS);
  return api.count({ q: `lang:${language}` });
}

async function booksShownWith(language: string): Promise<number> {
  const records = await (await getSyncEngine()).getAll(BOOK_SHOW_WITH_KIND);
  return records.filter((r) => r.deletedAt === null && r.data?.language === language).length;
}
