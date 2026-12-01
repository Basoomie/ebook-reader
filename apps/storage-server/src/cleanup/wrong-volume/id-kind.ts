/**
 * An Amazon or Natively id against the book's kind of edition, from the id's own stored record
 * (kind.ts has the rule; `.tmp-e2e/sdc/nk-report.md` the measurement). Shared by Ids of another
 * volume (which takes such ids off) and every pass that adds ids (which never adds one): store
 * links, link discovery, stage 4.
 *
 * Records: a Natively id from its stored book page, else from a stored series page that lists it
 * (natively_kinds keeps what was read); an Amazon id from its stored product page (title, credits,
 * category), else the title another pass saved for it (link discovery's picks, store links' Kindle
 * searches; no credits then).
 */
import type Database from 'better-sqlite3';
import { parseAmazonDp } from '../stage4/parse';
import type { FetchQueue } from '../stage4/queue';
import {
  amazonKind,
  kindVerdict,
  kindWhy,
  mixedLabel,
  nativelyKind,
  parseNativelyKind,
  parseNativelySeriesKinds,
  tailLabel,
  type KindBookPeople,
  type KindVerdict,
} from './kind';
import { openbdRead, openbdRecord } from './openbd';
import { recordKind } from './rules';

/** The book: its kind of edition, its authors and its illustrators. */
export type IdKindBook = KindBookPeople;

export interface IdKind {
  verdict: KindVerdict;
  /** The record's title as read (a store title, Natively's page). */
  title: string | null;
  why: string | null;
}

interface NativelyRow {
  type: string | null;
  credits: string[];
  isbn13: string | null;
}

const copy = (s: string | null): string | null =>
  s === null ? null : Buffer.from(s, 'utf8').toString('utf8');

/** Natively's book pages and series pages into natively_kinds (a page wins over a series entry). */
export function absorbNativelyPage(
  db: Database.Database,
  id: string,
  html: string,
): NativelyRow | null {
  const k = parseNativelyKind(html);
  if (!k) return null;
  db.prepare(
    `INSERT INTO natively_kinds (natively_id, type, credits, isbn13, source, read_at) VALUES (?, ?, ?, ?, 'page', ?)
     ON CONFLICT (natively_id) DO UPDATE SET type = excluded.type, credits = excluded.credits,
       isbn13 = excluded.isbn13, source = 'page', read_at = excluded.read_at`,
  ).run(id, k.type, JSON.stringify(k.credits), k.isbn13, Date.now());
  return k;
}

export function absorbNativelySeries(db: Database.Database, html: string): number {
  const entries = parseNativelySeriesKinds(html);
  const put = db.prepare(
    `INSERT INTO natively_kinds (natively_id, type, credits, isbn13, source, read_at) VALUES (?, ?, ?, NULL, 'series', ?)
     ON CONFLICT (natively_id) DO UPDATE SET type = excluded.type, credits = excluded.credits,
       read_at = excluded.read_at WHERE natively_kinds.source = 'series'`,
  );
  const now = Date.now();
  db.transaction(() => {
    for (const e of entries) put.run(e.id, e.type, JSON.stringify(e.credits), now);
  })();
  return entries.length;
}

export class IdKinds {
  constructor(
    private readonly db: Database.Database,
    private readonly queue: FetchQueue,
  ) {}

  /** A Natively id's type, credits and ISBN, from what was stored (null: never read). */
  natively(id: string): NativelyRow | null {
    const db = this.db;
    const known = db
      .prepare('SELECT type, credits, isbn13 FROM natively_kinds WHERE natively_id = ?')
      .get(id) as { type: string | null; credits: string; isbn13: string | null } | undefined;
    if (known)
      return {
        type: known.type,
        credits: JSON.parse(known.credits) as string[],
        isbn13: known.isbn13,
      };
    const page = db
      .prepare(
        "SELECT id FROM fetch_requests WHERE site = 'natively' AND key = ? AND state = 'done' ORDER BY id DESC LIMIT 1",
      )
      .get(id) as { id: number } | undefined;
    const body = page ? this.queue.readAnswer(page.id) : null;
    if (body) {
      const k = absorbNativelyPage(db, id, body.toString('utf8'));
      if (k) return k;
    }
    // A series page store links read lists it (its Natively part's pick).
    for (const s of db
      .prepare(
        "SELECT DISTINCT source FROM series_links_books WHERE part = 'natively' AND value = ? AND source IS NOT NULL",
      )
      .all(id) as { source: string }[]) {
      const r = db
        .prepare(
          "SELECT id FROM fetch_requests WHERE site = 'natively' AND key = ? AND state = 'done' ORDER BY id DESC LIMIT 1",
        )
        .get(`series:${s.source}`) as { id: number } | undefined;
      const b = r ? this.queue.readAnswer(r.id) : null;
      if (b) absorbNativelySeries(db, b.toString('utf8'));
    }
    const after = db
      .prepare('SELECT type, credits, isbn13 FROM natively_kinds WHERE natively_id = ?')
      .get(id) as { type: string | null; credits: string; isbn13: string | null } | undefined;
    return after
      ? { type: after.type, credits: JSON.parse(after.credits) as string[], isbn13: after.isbn13 }
      : null;
  }

  /** An Amazon id's title, credits and category, from its stored product page or a saved title. */
  amazon(
    asin: string,
  ): { title: string; credits: string[] | null; category: string | null; page: boolean } | null {
    const db = this.db;
    const r = db
      .prepare(
        "SELECT id FROM fetch_requests WHERE site = 'amazon-dp' AND key = ? AND state = 'done' ORDER BY id DESC LIMIT 1",
      )
      .get(asin) as { id: number } | undefined;
    const body = r ? this.queue.readAnswer(r.id) : null;
    if (body) {
      try {
        const d = parseAmazonDp(body);
        if (d.title)
          return {
            title: copy(d.title) ?? '',
            credits: d.authors.map((a) => copy(a.name) ?? ''),
            category: copy(d.breadcrumbs.join(' › ')),
            page: true,
          };
      } catch {
        // an unreadable page: as if not stored
      }
    }
    const saved =
      (db
        .prepare(
          "SELECT store_title AS t FROM link_discovery_picks WHERE site = 'amazon' AND store_id = ? LIMIT 1",
        )
        .get(asin) as { t: string } | undefined) ??
      (db
        .prepare(
          "SELECT title AS t FROM series_links_books WHERE part = 'amazon' AND value = ? AND title IS NOT NULL LIMIT 1",
        )
        .get(asin) as { t: string } | undefined);
    return saved?.t ? { title: saved.t, credits: null, category: null, page: false } : null;
  }

  /** A Natively id against the book. */
  nativelyKind(book: IdKindBook, id: string): IdKind & { askIsbn: string | null } {
    const n = this.natively(id);
    if (!n) return { verdict: null, title: null, why: null, askIsbn: null };
    // The page's own ISBN record decides first when it gives a kind (Natively types some light
    // novels "Manga"; their ISBN is the novel's label with the novelist alone credited). Either
    // one saying the book's own kind is enough: manga reprinted in 文庫 editions carry a novel
    // label on Natively's Manga pages (クレヨンしんちゃん in 双葉文庫名作シリーズ, COCOON in
    // 秋田文庫; run 3's Preview, 2026-12-01).
    const rec = n.isbn13 ? openbdRecord(this.db, n.isbn13) : null;
    const rk = rec ? recordKind(rec) : null;
    const tk = nativelyKind(n.type);
    const own = book.kind === 'text' ? 'text' : book.kind === 'manga' ? 'comic' : null;
    const kind = own && (rk === own || tk === own) ? own : (rk ?? tk);
    const credits = rk && rec?.credits ? rec.credits : n.credits;
    const v = kindVerdict(book, {
      source: rk ? 'openbd' : 'natively',
      kind,
      credits,
      mixed: rk ? mixedLabel(rec?.label ?? null) : false,
    });
    const title = `${n.type ?? ''}${n.credits.length ? `; ${n.credits.join(', ')}` : ''}`;
    return {
      verdict: v,
      title,
      // The page's ISBN not read from openBD with its credits yet: asked before judging by
      // Natively alone (はたらく魔王さま! 2: Natively credits the novelist alone; its ISBN is
      // 電撃コミックス).
      askIsbn:
        n.isbn13 && /^97[89]\d{10}$/.test(n.isbn13) && !openbdRead(this.db, n.isbn13)
          ? n.isbn13
          : null,
      why:
        v === 'wrong' && book.kind && kind
          ? `Natively: ${kindWhy(book.kind, { kind, label: rk ? (rec?.label ?? null) : n.type })}`
          : null,
    };
  }

  /** An Amazon id against the book (its title's label; its credits when the page is stored). */
  amazonKind(book: IdKindBook, asin: string): IdKind & { page: boolean } {
    const a = this.amazon(asin);
    if (!a) return { verdict: null, title: null, why: null, page: false };
    const kind = amazonKind(a.title);
    const v = kindVerdict(book, {
      source: 'amazon',
      kind,
      credits: a.credits,
      category: a.category,
      mixed: mixedLabel(tailLabel(a.title)),
    });
    return {
      verdict: v,
      title: a.title,
      why:
        v === 'wrong' && book.kind && kind
          ? `Amazon: ${kindWhy(book.kind, { kind, label: tailLabel(a.title) })}`
          : null,
      page: a.page,
    };
  }

  /** A store title (a search result's, a pick's) is the other kind than the book (its label). */
  titleRefused(book: IdKindBook, title: string): boolean {
    const v = kindVerdict(book, { source: 'amazon', kind: amazonKind(title), credits: null });
    return v === 'wrong' || v === 'unproven' || v === 'kept';
  }

  /**
   * A pass never adds an id whose record is the other kind by its label or type, whether its
   * credits prove it or not (taking one off needs the proof; adding one needs none of the doubt).
   */
  refuses(book: IdKindBook, key: string, value: string): boolean {
    if (!book.kind) return false;
    const v =
      key === 'natively'
        ? this.nativelyKind(book, value).verdict
        : key === 'amazon_jp'
          ? this.amazonKind(book, value).verdict
          : null;
    return v === 'wrong' || v === 'unproven' || v === 'kept';
  }
}
