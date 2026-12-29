/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Calibre metadata editing from the reader (design calibre-metadata-editing.md): the server's
 * shapes (apps/storage-server/src/cleanup/edits/).
 */

export interface SeriesValue {
  name: string | null;
  index: number | null;
}

/** A book's editable values as the server keeps them. */
export interface EditValues {
  title: string;
  sort: string;
  authors: string[];
  author_sort: string;
  illustrator: string[];
  series: SeriesValue;
  publisher: string | null;
  /** ms (noon UTC of the day), null = none. */
  pubdate: number | null;
  languages: string[];
  /** 1-10 half stars, null = none. */
  rating: number | null;
  description: string | null;
  tags: string[];
  identifiers: Record<string, string>;
}

export type EditField = keyof EditValues | 'cover';

export type EditState = 'waiting' | 'writing' | 'written' | 'shown' | 'not_written';

export interface FieldStatus {
  field: string;
  changeId: number;
  state: EditState;
  reason: string | null;
  value: unknown;
  savedAt: number;
}

export interface EditForm {
  calibreId: number;
  hasCover: boolean;
  values: EditValues;
  unconfirmed: { field: string; reason: string | null }[];
  yours: { field: string; source: string; since: number }[];
  status: FieldStatus[];
  writer: { ready: boolean; wait: string | null };
}

export interface SharedRename {
  field: string;
  from: string;
  to: string;
  books: number;
}

export interface SaveResult {
  batchId: string | null;
  changed: string[];
  confirmed: string[];
  status?: FieldStatus[];
}

export interface HistoryEntry {
  id: string;
  at: number;
  who: 'you' | 'cleanup' | 'calibre' | 'shared_rename' | 'confirm' | 'copied';
  stage: number | null;
  via: string | null;
  field: string;
  old: unknown;
  new: unknown;
  state: 'done' | 'undone' | 'waiting' | 'not_written';
  reason: string | null;
  cause: string | null;
  undo: { possible: boolean; why: string | null; to: unknown };
}

export interface SeriesPair {
  name: string;
  books: number;
  onlySeries: boolean;
}

export interface SeriesView {
  libraryId: string;
  name: string;
  books: {
    bookId: string;
    calibreId: number;
    title: string;
    index: number | null;
    firstAuthor: string;
    unconfirmed: string | null;
    yours: string[];
  }[];
  pairs: SeriesPair[];
}

/** Book covers: a picture the book's cover had, kept by the server (oldest first). */
export interface EarlierCover {
  sha256: string;
  width: number | null;
  height: number | null;
  bytes: number;
  firstAt: number;
  lastAt: number;
  /** Calibre's cover now (its exact bytes). */
  current: boolean;
  /** Looks like the cover now (another file of the same picture, e.g. another size). */
  same: boolean;
}

export interface EarlierCovers {
  current: { width: number; height: number } | null;
  covers: EarlierCover[];
}

export type CoverStore = 'amazon' | 'bookwalker';

/** Book covers: one store's picture, fetched by the server through its fetch queue. */
export interface StoreCover {
  store: CoverStore;
  id: string;
  state: 'waiting' | 'ready' | 'none' | 'failed';
  reason: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  same: boolean;
}

export type TagGroupId = 'format' | 'genre' | 'subject' | 'tag' | 'adaptation' | 'yours';

/** A tag of "Tags you can pick": its Japanese and English names (either may be missing). */
export interface TagListTag {
  /** The name the lists show (the Japanese one, else the English one). */
  label: string;
  builtIn: boolean;
  /** Absent for your own Calibre tags (patterns). */
  id?: string;
  ja?: string | null;
  en?: string | null;
  /** What the tag means, as the cleanup's AI models are told. */
  hint?: string | null;
  /** The names it had before: books may still have them. */
  former?: { ja?: string[]; en?: string[] };
  /** You moved it out of the group it started in. */
  moved?: boolean;
  /** The names the catalog sites use for it, as the cleanup reads them. */
  sites?: TagSiteNames;
  /** You changed those names (else they are matched automatically). */
  sitesSet?: boolean;
}

/** The names each catalog site uses for one tag. */
export interface TagSiteNames {
  ranobedb?: string[];
  mal?: string[];
  aniGenre?: string[];
  aniTag?: string[];
  mangaupdates?: string[];
  kakuyomu?: string[];
}

export interface TagPair {
  from: string;
  to: string;
}

/** A renamed tag on the books that carry its earlier name (GET /calibre-tags/:id/rename). */
export interface TagRename {
  /** The earlier names books still have, and the name each becomes. */
  pairs: TagPair[];
  libraries: { id: string; name: string; books: number }[];
  books: number;
  /** Books Calibre can't rewrite: their titles are too long for its folders. */
  tooLong: number;
  /** Stands for the very books shown: a rename starts only for them. */
  key: string;
  job: TagRenameJob | null;
  /** Why Calibre can't be written now. */
  wait: string | null;
}

export interface TagRenameJob {
  id: number;
  state: 'running' | 'stopping' | 'stopped' | 'done' | 'undoing' | 'undone';
  pairs: TagPair[];
  total: number;
  done: number;
  renamed: number;
  left: number;
  undone: number;
  undoTotal: number;
  error: string | null;
  reasons: string[];
}

/**
 * One change to the list (`edit`: a tag's id, with its new names or group for a tag you added,
 * and for any tag `sites`: the names the catalog sites use for it, null = matched automatically).
 */
export interface TagListChange {
  group: TagGroupId;
  add?: string;
  remove?: string;
  edit?: string;
  ja?: string;
  en?: string;
  hint?: string;
  sites?: TagSiteNames | null;
}

export interface TagList {
  groups: { id: TagGroupId; title: string; tags: TagListTag[] }[];
  /** The library's tags that match the user's own tag patterns (TMW-collection-* → each). */
  yoursInLibrary: string[];
}
