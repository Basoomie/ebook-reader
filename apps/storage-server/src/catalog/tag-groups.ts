/**
 * The Tags tab with one tag across languages (2026-12-07; tag-terms.ts). A book's tag links go to
 * groups as follows:
 *
 * - a tag that is no stage-5 label: its own group (gid = the tag's id), as before;
 * - a label: the term's group (gid = termGid(term), negative), every label of the term together;
 *   a book carrying both labels of one term counts once;
 * - a label the guard keeps from its term on that book (an English "Business" on a Nonfiction
 *   book): a group of its own named like the label (gid = the tag's id, `plain`).
 *
 * In a view whose labels are all of one language the groups, names and numbers are exactly those
 * of the tags before (a term has only that label there); the name a mixed view shows is decided
 * by the setting "Tag names when the view mixes languages" (termGroupName).
 */
import type Database from 'better-sqlite3';
import { globalSetting } from '../sync/global-setting';
import type { SqlCondition } from './search-sql';
import {
  DEFAULT_TAG_LABEL_MODE,
  TAG_TERMS,
  TERM_INDEX,
  guardedSql,
  isTagLabelMode,
  labelView,
  termGroupName,
  termOfGroupName,
  type LabelCounts,
  type TagLabelMode,
  type TagTerm,
  type TermLang,
} from './tag-terms';

/** The synced setting's key (`global:tagLabelsMixed`), kept equal to the web app's. */
export const TAG_LABELS_KEY = 'tagLabelsMixed';

/** The user's "Tag names when the view mixes languages" (default: both labels). */
export function tagLabelModeOf(db: Database.Database, userId: string): TagLabelMode {
  const raw = globalSetting(db, userId, TAG_LABELS_KEY);
  if (raw === null) return DEFAULT_TAG_LABEL_MODE;
  if (isTagLabelMode(raw)) return raw;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isTagLabelMode(parsed) ? parsed : DEFAULT_TAG_LABEL_MODE;
  } catch {
    return DEFAULT_TAG_LABEL_MODE;
  }
}

/** A term's group id: negative, so it never meets a tag's id. */
export function termGid(index: number): number {
  return -(index + 1);
}

/** The term of a term group id, or undefined for a tag's own id. */
export function termOfGid(gid: number | null): TagTerm | undefined {
  return gid !== null && gid < 0 ? TAG_TERMS[-gid - 1] : undefined;
}

export function termGidOf(term: TagTerm): number {
  return termGid(TERM_INDEX.get(term.id) as number);
}

interface LabelTag {
  index: number;
  lang: TermLang;
  guard: string | null;
  raises: string | null;
}

const GUARD_BIT: Record<string, number> = { nf: 1, fic: 2 };

/** The library's tags that are stage-5 labels, by tag id (term_labels joined to tags). */
export function labelTags(db: Database.Database): Map<number, LabelTag> {
  const out = new Map<number, LabelTag>();
  for (const [id, term, lang, guard, raises] of db
    .prepare(
      `SELECT t.id, l.term, l.lang, l.guard, l.raises FROM term_labels l JOIN tags t ON t.name = l.label`,
    )
    .raw()
    .all() as [number, string, TermLang, string | null, string | null][]) {
    const index = TERM_INDEX.get(term);
    if (index !== undefined) out.set(id, { index, lang, guard, raises });
  }
  return out;
}

/**
 * Receives one link of a book to a group. `lang`: the label's language (term groups); `plain`: a
 * guarded label's own group; `again`: the book is already in this term's group through its other
 * label (count the label, not the book).
 */
export type TagLinkSink = (
  gid: number,
  bookId: string,
  link: { lang: TermLang | null; plain: boolean; again: boolean },
) => void;

/**
 * Walks every book-to-tag link (book_tags) and gives each its group. The guard needs every tag of
 * the book, so the English labels (a few, English books only) are given after the walk.
 */
export function walkTagLinks(db: Database.Database, sink: TagLinkSink): void {
  const labels = labelTags(db);
  const raised = new Map<string, number>();
  const later: [string, number, LabelTag][] = [];
  // Each term's Japanese tags: one, or two while books are not all renamed yet (tag-names.ts).
  const japaneseTags = new Map<number, number[]>();
  const englishTags = new Map<number, number[]>();
  for (const [id, label] of labels) {
    const of = label.lang === 'ja' ? japaneseTags : englishTags;
    of.set(label.index, [...(of.get(label.index) ?? []), id]);
  }
  const has = db.prepare('SELECT 1 FROM book_tags WHERE book_id = ? AND tag_id = ?');
  const hasEarlier = (bookId: string, tagId: number, ids: readonly number[]): boolean => {
    for (const id of ids) {
      if (id === tagId) return false;
      if (has.get(bookId, id) !== undefined) return true;
    }
    return false;
  };
  for (const [bookId, tagId] of db
    .prepare('SELECT book_id, tag_id FROM book_tags')
    .raw()
    .iterate() as IterableIterator<[string, number]>) {
    const label = labels.get(tagId);
    if (!label) {
      sink(tagId, bookId, { lang: null, plain: false, again: false });
      continue;
    }
    if (label.raises) raised.set(bookId, (raised.get(bookId) ?? 0) | GUARD_BIT[label.raises]);
    if (label.lang === 'ja') {
      const ids = japaneseTags.get(label.index)!;
      // The links are read by `iterate`: a second statement may run beside it, never a write.
      const again = ids.length > 1 && hasEarlier(bookId, tagId, ids);
      sink(termGid(label.index), bookId, { lang: 'ja', plain: false, again });
    } else {
      later.push([bookId, tagId, label]);
    }
  }
  if (later.length === 0) return;
  for (const [bookId, tagId, label] of later) {
    if (label.guard && ((raised.get(bookId) ?? 0) & GUARD_BIT[label.guard]) !== 0) {
      sink(tagId, bookId, { lang: null, plain: true, again: false });
      continue;
    }
    const before = [
      ...(japaneseTags.get(label.index) ?? []),
      ...(englishTags.get(label.index) ?? []),
    ];
    const again = hasEarlier(bookId, tagId, before);
    sink(termGid(label.index), bookId, { lang: 'en', plain: false, again });
  }
}

/**
 * The names of term groups in a view: each term group's labels counted (`labels`), the view's
 * label languages from them. Sets `name` on each term row.
 */
export function nameTermRows(
  rows: { gid: number | null; name: string | null; labels?: LabelCounts }[],
  mode: TagLabelMode,
  only: TermLang | null,
): void {
  const total: LabelCounts = { ja: 0, en: 0 };
  for (const r of rows) {
    if (r.labels) {
      total.ja += r.labels.ja;
      total.en += r.labels.en;
    }
  }
  const view = labelView(total, mode, only);
  for (const r of rows) {
    const term = termOfGid(r.gid);
    if (term) r.name = termGroupName(term, r.labels ?? { ja: 0, en: 0 }, view);
  }
}

/** The group a name (and the plain flag) names: a term's, or a tag's own by name. */
export type TagGroupKey = { term: TagTerm } | { name: string; plain: boolean };

export function tagGroupKey(name: string, plain = false): TagGroupKey {
  if (!plain) {
    const term = termOfGroupName(name);
    if (term) return { term };
  }
  return { name, plain };
}

/**
 * Membership of a book `b` in a tag group, by its key: a term's (any label the guard lets count),
 * a guarded label's own group, or a tag by name (as before).
 */
export function tagMemberSql(key: TagGroupKey): SqlCondition {
  if ('term' in key) {
    return {
      sql: `b.id IN (SELECT bt.book_id FROM term_labels l CROSS JOIN tags t ON t.name = l.label
                       CROSS JOIN book_tags bt ON bt.tag_id = t.id
                      WHERE l.term = ? AND NOT ${guardedSql('l', 'bt.book_id')})`,
      params: [key.term.id],
    };
  }
  if (key.plain) {
    return {
      sql: `b.id IN (SELECT bt.book_id FROM term_labels l CROSS JOIN tags t ON t.name = l.label
                       CROSS JOIN book_tags bt ON bt.tag_id = t.id
                      WHERE l.label = ? AND ${guardedSql('l', 'bt.book_id')})`,
      params: [key.name],
    };
  }
  return {
    sql: 'b.id IN (SELECT book_id FROM book_tags WHERE tag_id = (SELECT id FROM tags WHERE name = ?))',
    params: [key.name],
  };
}

/**
 * The same membership as a check on one book `b` (EXISTS): for statements run once per book or
 * series (the card tiles' first volumes), where tagMemberSql's list would be built again on every
 * run (a card of ファンタジー took 5 s on the live copy that way).
 */
export function tagMemberExistsSql(key: TagGroupKey): SqlCondition {
  if ('term' in key) {
    return {
      sql: `EXISTS (SELECT 1 FROM book_tags bt CROSS JOIN tags t ON t.id = bt.tag_id
                      CROSS JOIN term_labels l ON l.label = t.name
                     WHERE bt.book_id = b.id AND l.term = ? AND NOT ${guardedSql('l', 'bt.book_id')})`,
      params: [key.term.id],
    };
  }
  if (key.plain) {
    return {
      sql: `EXISTS (SELECT 1 FROM book_tags bt CROSS JOIN tags t ON t.id = bt.tag_id
                      CROSS JOIN term_labels l ON l.label = t.name
                     WHERE bt.book_id = b.id AND l.label = ? AND ${guardedSql('l', 'bt.book_id')})`,
      params: [key.name],
    };
  }
  return {
    sql: 'EXISTS (SELECT 1 FROM book_tags x WHERE x.book_id = b.id AND x.tag_id = (SELECT id FROM tags WHERE name = ?))',
    params: [key.name],
  };
}

/** How many links a tag group's books have (for SMALL_SET; an upper bound for terms). */
export function tagLinkCount(db: Database.Database, key: TagGroupKey): number {
  if ('term' in key) {
    return (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM term_labels l CROSS JOIN tags t ON t.name = l.label
             CROSS JOIN book_tags bt ON bt.tag_id = t.id WHERE l.term = ?`,
        )
        .get(key.term.id) as { n: number }
    ).n;
  }
  return (
    db
      .prepare(
        'SELECT COUNT(*) AS n FROM book_tags WHERE tag_id = (SELECT id FROM tags WHERE name = ?)',
      )
      .get(key.name) as { n: number }
  ).n;
}

/** A row's key, to compare with the names a caller asks for (Recently viewed's `names`). */
export function rowKey(row: { gid: number | null; name: string | null; plain?: boolean }): string {
  const term = termOfGid(row.gid);
  if (term) return `t:${term.id}`;
  return `${row.plain ? 'p' : 'n'}:${row.name ?? ''}`;
}

export function nameKey(name: string): string {
  const key = tagGroupKey(name);
  return 'term' in key ? `t:${key.term.id}` : `n:${name}`;
}
