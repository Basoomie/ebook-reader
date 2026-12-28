/**
 * Every book of a Calibre library as table rows, read from the server's own copy of its
 * metadata.db (calibre/snapshot.ts), never from the live file: the copy holds every book, the
 * ones without an EPUB too, which the reader's catalog leaves out.
 *
 * Runs on the export's thread (export-worker.ts); nothing here is called on the main thread.
 */
import Database from 'better-sqlite3';
import { parseCalibreDate } from '../calibre/ingest';
import { sharedId, sharedTag, sharedText } from './share';

/** A day (`YYYY-MM-DD`), kept apart from text so a spreadsheet can store a real date. */
export interface DayCell {
  day: string;
}
export type Cell = string | number | DayCell | null;

export interface LibrarySource {
  id: string;
  name: string;
  /** The server's copy of the library's metadata.db. */
  file: string;
  /** When the copy was made (ms). */
  copiedAt: number | null;
  /** The chosen books (Calibre id -> uuid); absent = every book of the library. */
  books?: { id: number; uuid: string }[];
}

interface CustomColumn {
  id: number;
  label: string;
  name: string;
  datatype: string;
  names: boolean;
  /** Values live in their own table with a link table (Calibre's "normalized"). */
  linked: boolean;
}

export interface TableShape {
  /** Custom columns with a value in at least one exported book, by label. */
  custom: { label: string; name: string }[];
  /** Identifier types found on the exported books, most used first. */
  idTypes: string[];
  descriptions: boolean;
  /** A copy for someone else (share.ts): nothing about the user's own copy. */
  share?: boolean;
}

/** Books read per query. */
export const BATCH = 500;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const HTML_TAG =
  /<(\/?)(p|br|div|span|b|i|u|s|em|strong|small|big|sub|sup|font|a|ul|ol|li|dl|dt|dd|h[1-6]|hr|blockquote|pre|code|center|img|table|thead|tbody|tr|td|th)(?:\s[^<>]*)?\/?>/gi;
const BREAKS = /^(br|p|div|li|dt|dd|h[1-6]|hr|blockquote|pre|tr)$/i;

/**
 * Calibre's description as plain text. Only real HTML tags go: a description that writes
 * 「<初回限定>」 keeps it. Text without HTML keeps its own line breaks.
 */
export function descriptionText(html: string): string {
  let tags = false;
  const plain = html
    .replace(/\r\n?/g, '\n')
    .replace(HTML_TAG, (_m, close: string, tag: string) => {
      tags = true;
      return BREAKS.test(tag) && (close || /^(br|hr)$/i.test(tag)) ? '\n' : '';
    })
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    });
  // Only the line breaks the tags left behind are tidied.
  return tags ? plain.replace(/\n{3,}/g, '\n\n').trim() : plain;
}

let zoneOf = '';
let dayFormat: Intl.DateTimeFormat;
/** The day a Calibre time falls on in `timeZone`, as Calibre and the reader show it. */
function dayIn(ms: number, timeZone: string): string {
  if (zoneOf !== timeZone) {
    dayFormat = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    zoneOf = timeZone;
  }
  const p = Object.fromEntries(dayFormat.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year.padStart(4, '0')}-${p.month}-${p.day}`;
}

/** "2026-12-26 02:14" in `timeZone`. */
export function stampIn(ms: number, timeZone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return `${dayIn(ms, timeZone)} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Calibre stores a comma inside a name as "|". */
const personName = (name: string) => name.replace(/\|/g, ',');

/** The value exactly as Calibre has it (never trimmed); nothing but spaces counts as empty. */
const text = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = String(v);
  return t.trim() === '' ? null : t;
};

export class LibraryRows {
  private readonly db: Database.Database;
  private readonly tables: Set<string>;
  private readonly customs: CustomColumn[];

  constructor(private readonly source: LibrarySource) {
    this.db = new Database(source.file, { readonly: true, fileMustExist: true });
    this.tables = new Set(
      (
        this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
          name: string;
        }[]
      ).map((r) => r.name),
    );
    this.customs = this.readCustomColumns();
  }

  close(): void {
    this.db.close();
  }

  private readCustomColumns(): CustomColumn[] {
    if (!this.tables.has('custom_columns')) return [];
    const rows = this.db
      .prepare(
        'SELECT id, label, name, datatype, display, normalized FROM custom_columns ORDER BY id',
      )
      .all() as {
      id: number;
      label: string;
      name: string;
      datatype: string;
      display: string;
      normalized: number;
    }[];
    return rows
      .filter(
        (r) =>
          this.tables.has(`custom_column_${r.id}`) &&
          (!r.normalized || this.tables.has(`books_custom_column_${r.id}_link`)),
      )
      .map((r) => {
        let names = false;
        try {
          names = (JSON.parse(r.display) as { is_names?: boolean }).is_names === true;
        } catch {
          // No display settings: a plain list.
        }
        return {
          id: r.id,
          label: r.label,
          name: r.name,
          datatype: r.datatype,
          names,
          linked: r.normalized === 1,
        };
      });
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM books').get() as { n: number }).n;
  }

  /** The size of every book file, all formats, as Calibre recorded it (no covers, no trash). */
  bytes(): number {
    return (
      this.db.prepare('SELECT COALESCE(SUM(uncompressed_size), 0) AS n FROM data').get() as {
        n: number;
      }
    ).n;
  }

  /** The exported books' ids in Calibre's order, and the chosen ones the copy doesn't hold. */
  bookIds(): { ids: number[]; missing: { id: number; uuid: string }[] } {
    const chosen = this.source.books;
    if (!chosen) {
      return {
        ids: this.db.prepare('SELECT id FROM books ORDER BY id').pluck().all() as number[],
        missing: [],
      };
    }
    const uuidOf = this.db.prepare('SELECT uuid FROM books WHERE id = ?').pluck();
    const ids: number[] = [];
    const missing: { id: number; uuid: string }[] = [];
    for (const b of chosen) {
      if (uuidOf.get(b.id) === b.uuid) ids.push(b.id);
      else missing.push(b);
    }
    return { ids: ids.sort((a, b) => a - b), missing };
  }

  /** Which custom columns and identifier types the given books use. */
  usage(ids: readonly number[]): { custom: CustomColumn[]; idTypes: Map<string, number> } {
    const idTypes = new Map<string, number>();
    const used = new Set<number>();
    for (let i = 0; i < ids.length; i += BATCH) {
      const chunk = ids.slice(i, i + BATCH);
      const list = chunk.map(() => '?').join(',');
      if (this.tables.has('identifiers')) {
        for (const r of this.db
          .prepare(
            `SELECT type, COUNT(*) AS n FROM identifiers WHERE book IN (${list}) GROUP BY type`,
          )
          .all(...chunk) as { type: string; n: number }[]) {
          idTypes.set(r.type, (idTypes.get(r.type) ?? 0) + r.n);
        }
      }
      for (const c of this.customs) {
        if (used.has(c.id)) continue;
        const table = c.linked ? `books_custom_column_${c.id}_link` : `custom_column_${c.id}`;
        if (
          this.db
            .prepare(`SELECT 1 FROM ${table} WHERE book IN (${list}) AND value IS NOT NULL LIMIT 1`)
            .get(...chunk)
        ) {
          used.add(c.id);
        }
      }
    }
    return { custom: this.customs.filter((c) => used.has(c.id)), idTypes };
  }

  /** The rows of up to BATCH books, in the order of `headerOf(shape)`. */
  rows(ids: readonly number[], shape: TableShape, timeZone: string): Cell[][] {
    const list = ids.map(() => '?').join(',');
    const all = <T>(sql: string) => this.db.prepare(sql).all(...ids) as T[];
    const grouped = (needs: string, sql: string): Map<number, string[]> => {
      const out = new Map<number, string[]>();
      if (!this.tables.has(needs)) return out;
      for (const r of all<{ book: number; v: unknown }>(sql)) {
        const v = text(r.v);
        if (v === null) continue;
        const at = out.get(r.book);
        if (at) at.push(v);
        else out.set(r.book, [v]);
      }
      return out;
    };
    const linked = (table: string, column: string, value = 'name', order = 'l.id') =>
      grouped(
        `books_${table}_link`,
        `SELECT l.book, v.${value} AS v FROM books_${table}_link l
           JOIN ${table} v ON v.id = l.${column} WHERE l.book IN (${list}) ORDER BY l.book, ${order}`,
      );
    const words = (v: unknown): string | null =>
      text(shape.share && typeof v === 'string' ? sharedText(v) : v);
    const books = all<{
      id: number;
      uuid: string | null;
      title: string;
      sort: string | null;
      author_sort: string | null;
      series_index: number | null;
      pubdate: string | null;
      timestamp: string | null;
      last_modified: string | null;
    }>(
      `SELECT id, uuid, title, sort, author_sort, series_index, pubdate, timestamp, last_modified
         FROM books WHERE id IN (${list}) ORDER BY id`,
    );
    const authors = linked('authors', 'author');
    const tags = linked('tags', 'tag', 'name', 'v.name');
    const series = linked('series', 'series');
    const publishers = linked('publishers', 'publisher');
    const ratings = linked('ratings', 'rating', 'rating');
    const languages = linked('languages', 'lang_code', 'lang_code');
    const formats = grouped(
      'data',
      `SELECT book, format AS v FROM data WHERE book IN (${list}) ORDER BY book, format`,
    );
    const comments = shape.descriptions
      ? grouped('comments', `SELECT book, text AS v FROM comments WHERE book IN (${list})`)
      : new Map<number, string[]>();
    const identifiers = new Map<string, string>();
    if (this.tables.has('identifiers')) {
      for (const r of all<{ book: number; type: string; val: string }>(
        `SELECT book, type, val FROM identifiers WHERE book IN (${list})`,
      )) {
        if (shape.share && !sharedId(r.type, r.val)) continue;
        identifiers.set(`${r.book} ${r.type}`, r.val);
      }
    }
    const custom = shape.custom.map(({ label }) => {
      const column = this.customs.find((c) => c.label === label);
      return column ? this.customCells(column, list, ids, timeZone) : new Map<number, Cell>();
    });
    const day = (value: string | null): Cell => {
      const ms = parseCalibreDate(value);
      return ms === null ? null : { day: dayIn(ms, timeZone) };
    };
    const copied = this.source.copiedAt === null ? null : stampIn(this.source.copiedAt, timeZone);

    return books.map((b) => {
      const inSeries = series.get(b.id)?.[0] ?? null;
      const rating = Number(ratings.get(b.id)?.[0] ?? 0);
      const comment = comments.get(b.id)?.[0];
      const tagged = tags.get(b.id)?.filter((t) => !shape.share || sharedTag(t));
      return [
        words(b.title),
        authors.get(b.id)?.map(personName).join(' & ') ?? null,
        inSeries,
        inSeries === null ? null : (b.series_index ?? 1),
        ...custom.map((c) => c.get(b.id) ?? null),
        publishers.get(b.id)?.[0] ?? null,
        day(b.pubdate),
        languages.get(b.id)?.map(languageName).join(', ') ?? null,
        tagged?.length ? tagged.join(', ') : null,
        // Calibre keeps half stars as 1-10.
        ...(shape.share
          ? []
          : [rating > 0 ? rating / 2 : null, formats.get(b.id)?.join(', ') ?? null]),
        ...(shape.descriptions ? [comment ? words(descriptionText(comment)) : null] : []),
        ...shape.idTypes.map((t) => text(identifiers.get(`${b.id} ${t}`))),
        words(b.sort),
        text(b.author_sort),
        ...(shape.share
          ? []
          : [day(b.timestamp), day(b.last_modified), this.source.name, b.id, text(b.uuid), copied]),
      ];
    });
  }

  private customCells(
    c: CustomColumn,
    list: string,
    ids: readonly number[],
    timeZone: string,
  ): Map<number, Cell> {
    const isSeries = c.linked && c.datatype === 'series';
    const sql = c.linked
      ? `SELECT l.book, v.value${isSeries ? ', l.extra' : ''}
           FROM books_custom_column_${c.id}_link l JOIN custom_column_${c.id} v ON v.id = l.value
          WHERE l.book IN (${list}) ORDER BY l.book, l.id`
      : `SELECT book, value FROM custom_column_${c.id} WHERE book IN (${list})`;
    const values = new Map<number, Cell[]>();
    for (const r of this.db.prepare(sql).all(...ids) as {
      book: number;
      value: unknown;
      extra?: number | null;
    }[]) {
      let cell: Cell;
      switch (c.datatype) {
        case 'int':
        case 'float':
          cell = typeof r.value === 'number' ? r.value : text(r.value);
          break;
        case 'rating':
          cell = Number(r.value) > 0 ? Number(r.value) / 2 : null;
          break;
        case 'bool':
          cell = r.value === null ? null : r.value ? 'Yes' : 'No';
          break;
        case 'datetime': {
          const ms = parseCalibreDate(r.value);
          cell = ms === null ? null : { day: dayIn(ms, timeZone) };
          break;
        }
        case 'comments':
          cell = text(descriptionText(String(r.value ?? '')));
          break;
        case 'series':
          cell =
            r.extra === null || r.extra === undefined ? text(r.value) : `${r.value} [${r.extra}]`;
          break;
        default:
          cell = text(c.names ? personName(String(r.value ?? '')) : r.value);
      }
      if (cell === null) continue;
      const at = values.get(r.book);
      if (at) at.push(cell);
      else values.set(r.book, [cell]);
    }
    return new Map(
      [...values].map(([book, cells]) => [
        book,
        cells.length === 1 ? cells[0] : cells.join(c.names ? ' & ' : ', '),
      ]),
    );
  }
}

/** The column names, in the order of `LibraryRows.rows`. */
export function headerOf(shape: TableShape): string[] {
  return [
    'Title',
    'Authors',
    'Series',
    'Series number',
    ...shape.custom.map((c) => c.name),
    'Publisher',
    'Published',
    'Languages',
    'Tags',
    ...(shape.share ? [] : ['Rating (stars)', 'Formats']),
    ...(shape.descriptions ? ['Description'] : []),
    ...shape.idTypes.map((t) => `ID: ${t}`),
    'Title sort',
    'Author sort',
    ...(shape.share
      ? []
      : ['Added', 'Changed', 'Library', 'Calibre ID', 'Calibre UUID', 'Read from Calibre']),
  ];
}
