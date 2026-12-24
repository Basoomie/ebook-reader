/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BookmarkItem, BookmarkPlace } from '$lib/notes/bookmarks';
import { carriedPage, chapterAt, type ContentsEntry } from './page-list';

/**
 * Named bookmarks in the picture reader (docs/design/picture-reader.md 5.2): the same
 * records as the text reader's (kind "bookmark"), with the page they name. Making, renaming
 * or using one never moves the saved place.
 */

export interface PageBookmark {
  id: string;
  name: string;
  /** The page in the book as it is now (from 0). */
  page: number;
  createdAt: number;
}

/** The book's bookmarks that name a page, in page order. */
export function pageBookmarks(items: readonly BookmarkItem[], pageCount: number): PageBookmark[] {
  if (pageCount < 1) return [];
  return items
    .filter((b) => typeof b.page === 'number' && typeof b.pageCount === 'number')
    .map((b) => ({
      id: b.id,
      name: b.name,
      // A changed file: the same page for the same page count, else the same fraction.
      page: carriedPage(b.page as number, b.pageCount as number, pageCount),
      createdAt: b.createdAt
    }))
    .sort((a, b) => a.page - b.page || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

/** What a bookmark of this page stores. */
export function pageBookmarkPlace(page: number, pageCount: number): BookmarkPlace {
  return { pos: 0, text: '', before: '', after: '', page, pageCount };
}

/** The name offered for a new bookmark: the chapter and the page as the reader shows it. */
export function defaultPageBookmarkName(
  contents: readonly ContentsEntry[],
  page: number
): { name: string; chapter: string | null } {
  const chapter = chapterAt(contents, page)?.label.trim() || null;
  const label = `Page ${page + 1}`;
  return { name: chapter ? `${chapter} · ${label}` : label, chapter };
}
