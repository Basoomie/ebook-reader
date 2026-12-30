/**
 * Ids on several books: two editions of one work, decided on the list (the user, 2026-12-04:
 * editions that split a work differently, as 化物語 上/下 講談社BOX beside the 3-part digital
 * edition, may share a series number but never an id or a link; no rule can tell their owners
 * apart, so every id moves on the user's choice, with both books' lengths and the id's own page
 * beside it; approved with rules 1-2, "Yes, as recommended").
 *
 * A set is the books of one review group "Two editions of one work…" (the same holders). Each id
 * of the set is shown with its own page: the ids the books hold (`held`), the ids link discovery
 * found for more than one of them and gave to none (`found`, a clash), and ids pasted on the list
 * (`added`). For each the user picks the book(s) it is, or none (shared_ids_choices, cleanup.db
 * 66). "Write my choices" makes one stage-4 identifiers change per book (only the keys chosen:
 * an id chosen for other books comes off, an id chosen for this one goes on where the book holds
 * no other value of that key, or only one chosen away) and writes them through stage 4's field
 * batches (Undo per batch). No spot check: each value is the user's own choice.
 *
 * Never: a value another book outside the set holds, a book whose identifiers are yours, a book
 * the user undid a written choice of (until a choice of it changes), a value of the same key the
 * book holds and nobody chose away (listed). Afterwards no pass puts a chosen-away id back on the
 * book (Stage4Analysis.chosenAway: stage 4, link discovery, Bookmeter links, More Bookmeter
 * matches, Store links in a series, Ids of another volume).
 */
import type Database from 'better-sqlite3';
import type { Stage2Batches } from '../stage2-batches';
import type { Stage4Analysis } from '../stage4/analysis';
import { LINK_KEY, type LinkSite } from '../stage4/link-rules';
import { foundBooks } from '../list-search';

export const CHOICE_PREFIX = 'shared-ids-choice:';
export const choiceAnalysisId = (run: number): string => `${CHOICE_PREFIX}${run}`;
/** The review reason of the sets (rules.ts). */
export const EDITIONS_WHY = 'Two editions of one work%';

export type ChoiceOrigin = 'held' | 'found' | 'added';

export interface SidChoice {
  key: string;
  value: string;
  books: string[];
  owners: string[];
  origin: ChoiceOrigin;
  decidedAt: number;
}

/** The keys a pasted link or id may give, and how each is read. */
const LINK_FORMS: { key: string; re: RegExp; norm?: (m: RegExpMatchArray) => string }[] = [
  { key: 'bookmeter', re: /bookmeter\.com\/books\/(\d{1,10})(?:[/?#]|$)/ },
  {
    key: 'amazon_jp',
    re: /amazon\.co\.jp\/(?:[^\s?#]*\/)?(?:dp|gp\/product|ASIN)\/([A-Z0-9]{10})(?:[/?#]|$)/i,
    norm: (m) => m[1].toUpperCase(),
  },
  {
    key: 'bookwalker',
    re: /bookwalker\.jp\/de([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i,
    norm: (m) => m[1].toLowerCase(),
  },
  { key: 'ranobedb', re: /ranobedb\.org\/book\/(\d{1,10})(?:[/?#]|$)/ },
  {
    key: 'natively',
    re: /learnnatively\.com\/book\/([0-9a-f]{10})(?:[/?#]|$)/i,
    norm: (m) => m[1].toLowerCase(),
  },
];

/**
 * A store page's link (or a bare ISBN-13) as an identifier, or null. Only the stores whose pages
 * name one edition (読書メーター, Amazon, BOOK☆WALKER, RanobeDB, Natively) and ISBNs.
 */
export function idFromLink(text: string): { key: string; value: string } | null {
  const t = text.trim();
  for (const f of LINK_FORMS) {
    const m = t.match(f.re);
    if (m) return { key: f.key, value: f.norm ? f.norm(m) : m[1] };
  }
  const digits = t.replace(/[-\s]/g, '');
  if (/^97[89]\d{10}$/.test(digits) && isbn13Ok(digits)) return { key: 'isbn', value: digits };
  return null;
}

function isbn13Ok(d: string): boolean {
  let s = 0;
  for (let i = 0; i < 12; i++) s += Number(d[i]) * (i % 2 ? 3 : 1);
  return (10 - (s % 10)) % 10 === Number(d[12]);
}

/**
 * One book's identifiers once its choices are applied: an id chosen for other books comes off
 * while the book holds it; an id chosen for this book goes on when the book holds no value of
 * that key (or one that comes off now); another value of that key stays and the add is listed.
 */
export function choiceChange(
  current: Record<string, string>,
  uuid: string,
  choices: Pick<SidChoice, 'key' | 'value' | 'books' | 'owners'>[],
): {
  ids: Record<string, string>;
  removed: Record<string, string>;
  added: Record<string, string>;
  conflicts: { key: string; value: string; holds: string }[];
} {
  const ids: Record<string, string> = { ...current };
  const removed: Record<string, string> = {};
  const added: Record<string, string> = {};
  const conflicts: { key: string; value: string; holds: string }[] = [];
  const mine = choices.filter((c) => c.books.includes(uuid));
  for (const c of mine)
    if (!c.owners.includes(uuid) && ids[c.key] === c.value) {
      delete ids[c.key];
      removed[c.key] = c.value;
    }
  for (const c of mine) {
    if (!c.owners.includes(uuid) || ids[c.key] === c.value) continue;
    if (ids[c.key] !== undefined || added[c.key] !== undefined) {
      conflicts.push({ key: c.key, value: c.value, holds: added[c.key] ?? ids[c.key] });
      continue;
    }
    ids[c.key] = c.value;
    added[c.key] = c.value;
  }
  // A value taken off and put back in the same change (two choices of one key) is no change.
  for (const k of Object.keys(added))
    if (removed[k] === added[k]) {
      delete removed[k];
      delete added[k];
    }
  return { ids, removed, added, conflicts };
}

export interface ChoiceProgress {
  run: number;
  phase: 'idle' | 'propose' | 'write' | 'done';
  startedAt: number | null;
  finishedAt: number | null;
  books: Record<'proposed' | 'held' | 'yours' | 'undone' | 'nothing' | 'gone', number>;
  conflicts: { uuid: string; key: string; value: string; holds: string }[];
  batches: string[];
  waiting: string | null;
}

export function emptyChoiceProgress(run = 0): ChoiceProgress {
  return {
    run,
    phase: 'idle',
    startedAt: null,
    finishedAt: null,
    books: { proposed: 0, held: 0, yours: 0, undone: 0, nothing: 0, gone: 0 },
    conflicts: [],
    batches: [],
    waiting: null,
  };
}

export interface ChoiceDeps {
  db: Database.Database;
  main: Database.Database | null;
  analysis: Stage4Analysis;
  batches: Stage2Batches;
  libraryId: string;
  writeWait: (libraryId: string) => string | null;
  log?: (m: string) => void;
}

/** One id of a set as the page shows it. */
export interface ChoiceIdView {
  key: string;
  value: string;
  origin: ChoiceOrigin;
  /** The set's books holding it now. */
  holders: string[];
  /** Its own record's titles (the review group's lookup, or the store title link discovery read). */
  record: string[] | null;
  /** The books chosen (null: not decided). */
  owners: string[] | null;
  /** 'as-chosen' (Calibre holds it as chosen), 'to-write', or the open proposal's state. */
  status: string | null;
}

export interface ChoiceSetView {
  books: {
    uuid: string;
    calibreId: number | null;
    title: string | null;
    series: string | null;
    number: number | null;
    chars: number | null;
  }[];
  ids: ChoiceIdView[];
}

const setKey = (books: string[]): string => [...books].sort().join(',');

export class SidChoices {
  private readonly db: Database.Database;
  private readonly lib: string;

  constructor(private readonly deps: ChoiceDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
  }

  // ------------------------------------------------------------ state

  progress(): ChoiceProgress {
    this.db
      .prepare(`INSERT OR IGNORE INTO shared_ids_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.lib);
    const r = this.db
      .prepare('SELECT choice_json FROM shared_ids_state WHERE library_id = ?')
      .get(this.lib) as { choice_json: string };
    const p = JSON.parse(r.choice_json) as Partial<ChoiceProgress>;
    return p.phase ? { ...emptyChoiceProgress(), ...p } : emptyChoiceProgress();
  }

  private save(p: ChoiceProgress): void {
    this.db
      .prepare('UPDATE shared_ids_state SET choice_json = ?, updated_at = ? WHERE library_id = ?')
      .run(JSON.stringify(p), Date.now(), this.lib);
  }

  /** The choices made, and the sets on the list (the card's counts). */
  count(): { chosen: number; sets: number } {
    const chosen = (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM shared_ids_choices WHERE library_id = ?')
        .get(this.lib) as { n: number }
    ).n;
    return { chosen, sets: this.setList().length };
  }

  all(): SidChoice[] {
    return (
      this.db
        .prepare(
          `SELECT key, value, books_json, owners_json, origin, decided_at FROM shared_ids_choices
           WHERE library_id = ? ORDER BY key, value`,
        )
        .all(this.lib) as {
        key: string;
        value: string;
        books_json: string;
        owners_json: string;
        origin: ChoiceOrigin;
        decided_at: number;
      }[]
    ).map((r) => ({
      key: r.key,
      value: r.value,
      books: JSON.parse(r.books_json) as string[],
      owners: JSON.parse(r.owners_json) as string[],
      origin: r.origin,
      decidedAt: r.decided_at,
    }));
  }

  // ------------------------------------------------------------ the sets

  /** The review groups of two editions by their books, and the sets choices were made in. */
  private setList(): { books: string[]; held: Map<string, string[] | null> }[] {
    const sets = new Map<string, { books: string[]; held: Map<string, string[] | null> }>();
    const get = (books: string[]) => {
      const k = setKey(books);
      if (!sets.has(k)) sets.set(k, { books: [...books].sort(), held: new Map() });
      return sets.get(k)!;
    };
    for (const g of this.db
      .prepare(
        `SELECT key, value, holders_json, record_json FROM shared_ids_groups
         WHERE library_id = ? AND outcome = 'review' AND why LIKE ? ORDER BY key, value`,
      )
      .all(this.lib, EDITIONS_WHY) as {
      key: string;
      value: string;
      holders_json: string;
      record_json: string | null;
    }[])
      get(JSON.parse(g.holders_json) as string[]).held.set(
        `${g.key}\n${g.value}`,
        g.record_json ? (JSON.parse(g.record_json) as string[]) : null,
      );
    for (const c of this.all()) get(c.books);
    return [...sets.values()].sort((a, b) => a.books[0].localeCompare(b.books[0]));
  }

  /** The ids link discovery found for two books or more of the set and gave to none. */
  private found(books: string[]): Map<string, { title: string; claimants: string[] }> {
    const out = new Map<string, { title: string; claimants: string[] }>();
    const claim = this.db.prepare(
      `SELECT calibre_uuid FROM link_discovery_picks WHERE library_id = ? AND site = ? AND store_id = ?`,
    );
    for (const u of books)
      for (const p of this.db
        .prepare(
          `SELECT site, store_id, store_title FROM link_discovery_picks
           WHERE library_id = ? AND calibre_uuid = ? AND state = 'clash'`,
        )
        .all(this.lib, u) as { site: LinkSite; store_id: string; store_title: string }[]) {
        const key = `${LINK_KEY[p.site]}\n${p.store_id}`;
        if (out.has(key)) continue;
        const claimants = (
          claim.all(this.lib, p.site, p.store_id) as { calibre_uuid: string }[]
        ).map((r) => r.calibre_uuid);
        if (claimants.length >= 2 && claimants.every((c) => books.includes(c)))
          out.set(key, { title: p.store_title, claimants });
      }
    return out;
  }

  private chars(uuid: string): number | null {
    if (!this.deps.main) return null;
    const r = this.deps.main
      .prepare(
        `SELECT b.char_count AS c FROM book_sources bs JOIN books b ON b.id = bs.book_id
         WHERE bs.calibre_uuid = ? AND bs.library_id = ? LIMIT 1`,
      )
      .get(uuid, this.lib) as { c: number | null } | undefined;
    return r?.c ?? null;
  }

  /** The open proposal of a choice write for this book, else null. */
  private openState(uuid: string): string | null {
    const r = this.db
      .prepare(
        `SELECT state FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND analysis_id LIKE ?
           AND state IN ('proposed', 'queued') ORDER BY id DESC LIMIT 1`,
      )
      .get(this.lib, uuid, `${CHOICE_PREFIX}%`) as { state: string } | undefined;
    return r?.state ?? null;
  }

  /** The library's copy read in slices, before sets() answers from it (2026-12-29). */
  ready(): Promise<void> {
    return this.deps.analysis.snapshotReady(this.lib);
  }

  /** The sets a page at a time, each with its books and every id to decide. */
  sets(offset: number, limit: number): { total: number; items: ChoiceSetView[] } {
    const a = this.deps.analysis;
    a.loadSnapshot(this.lib);
    const wanted = foundBooks(this.db);
    const list = this.setList().filter((s) => !wanted || s.books.some((u) => wanted.has(u)));
    const choices = new Map(this.all().map((c) => [`${c.key}\n${c.value}`, c]));
    const items = list.slice(offset, offset + limit).map((s): ChoiceSetView => {
      const snap = new Map(s.books.map((u) => [u, a.snapshotBook(this.lib, u)]));
      const rows = new Map<string, { origin: ChoiceOrigin; record: string[] | null }>();
      for (const [k, record] of s.held) rows.set(k, { origin: 'held', record });
      for (const [k, f] of this.found(s.books))
        if (!rows.has(k)) rows.set(k, { origin: 'found', record: [f.title] });
      for (const c of choices.values())
        if (setKey(c.books) === setKey(s.books) && !rows.has(`${c.key}\n${c.value}`))
          rows.set(`${c.key}\n${c.value}`, { origin: c.origin, record: null });
      const ids = [...rows.entries()]
        .map(([k, r]): ChoiceIdView => {
          const [key, value] = k.split('\n');
          const holders = s.books.filter((u) => snap.get(u)?.identifiers[key] === value);
          const c = choices.get(k);
          const chosen = c && setKey(c.books) === setKey(s.books) ? c : null;
          let status: string | null = null;
          if (chosen) {
            const asChosen =
              setKey(holders) === setKey(chosen.owners.filter((u) => s.books.includes(u)));
            const open = chosen.books.map((u) => this.openState(u)).find((x) => x) ?? null;
            status = asChosen ? 'as-chosen' : (open ?? 'to-write');
          }
          return {
            key,
            value,
            origin: chosen?.origin ?? r.origin,
            holders,
            record: r.record,
            owners: chosen ? chosen.owners : null,
            status,
          };
        })
        .sort((x, y) => x.key.localeCompare(y.key) || x.value.localeCompare(y.value));
      return {
        books: s.books.map((u) => {
          const b = snap.get(u) ?? null;
          const ex = b ? a.calibreExtras(this.lib, b.calibreId) : null;
          return {
            uuid: u,
            calibreId: b?.calibreId ?? null,
            title: b?.title ?? null,
            series: ex?.series ?? null,
            number: ex?.series ? (ex.seriesIndex ?? null) : null,
            chars: this.chars(u),
          };
        }),
        ids,
      };
    });
    return { total: list.length, items };
  }

  // ------------------------------------------------------------ choosing

  /**
   * The user's choice for one id of a set: the book(s) it is ([] = none of them), or null to
   * forget the choice. Refused when the books are not a set on the list, a chosen book is not
   * one of them, or a book outside them holds the value.
   */
  choose(
    input: { key: string; value: string; books: string[]; owners: string[] | null },
    now = Date.now(),
  ): SidChoice | null {
    const { key, value } = input;
    const books = [...new Set(input.books)].sort();
    if (input.owners === null) {
      this.db
        .prepare('DELETE FROM shared_ids_choices WHERE library_id = ? AND key = ? AND value = ?')
        .run(this.lib, key, value);
      return null;
    }
    const owners = [...new Set(input.owners)].sort();
    const set = this.setList().find((s) => setKey(s.books) === setKey(books));
    if (!set) throw new Error('These books are not a set on the list of two editions');
    if (owners.some((u) => !books.includes(u)))
      throw new Error('A chosen book is not one of the set');
    if (!/^[\w-]{1,30}$/.test(key) || !value || value.length > 200) throw new Error('Not an id');
    const outside = this.deps.analysis
      .holdersOf(this.lib, key, value)
      .filter((u) => !books.includes(u));
    if (outside.length)
      throw new Error('A book outside this set holds this id: it is decided by the pass, not here');
    let origin: ChoiceOrigin;
    if (set.held.has(`${key}\n${value}`)) origin = 'held';
    else if (this.found(books).has(`${key}\n${value}`)) origin = 'found';
    else {
      // A pasted id (its own choice row): only its owners change.
      const was = this.all().find((c) => c.key === key && c.value === value);
      if (was && was.origin === 'added' && setKey(was.books) === setKey(books)) origin = 'added';
      else throw new Error('Not an id of these books: paste it with "Add an id"');
    }
    this.db
      .prepare(
        `INSERT INTO shared_ids_choices (library_id, key, value, books_json, owners_json, origin, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (library_id, key, value) DO UPDATE SET books_json = excluded.books_json,
           owners_json = excluded.owners_json, origin = excluded.origin, decided_at = excluded.decided_at`,
      )
      .run(this.lib, key, value, JSON.stringify(books), JSON.stringify(owners), origin, now);
    return { key, value, books, owners, origin, decidedAt: now };
  }

  /** A pasted link (or ISBN) added to a set for the user to give to one of its books. */
  add(input: { link: string; books: string[]; owners: string[] }, now = Date.now()): SidChoice {
    const id = idFromLink(input.link);
    if (!id)
      throw new Error(
        'Paste a link to the book on 読書メーター, Amazon, BOOK☆WALKER, RanobeDB or Natively, or an ISBN',
      );
    const books = [...new Set(input.books)].sort();
    const set = this.setList().find((s) => setKey(s.books) === setKey(books));
    if (!set) throw new Error('These books are not a set on the list of two editions');
    const owners = [...new Set(input.owners)].sort();
    if (!owners.length || owners.some((u) => !books.includes(u)))
      throw new Error('Choose the book of the set this id is');
    const outside = this.deps.analysis
      .holdersOf(this.lib, id.key, id.value)
      .filter((u) => !books.includes(u));
    if (outside.length) throw new Error('A book outside this set holds this id');
    this.db
      .prepare(
        `INSERT INTO shared_ids_choices (library_id, key, value, books_json, owners_json, origin, decided_at)
         VALUES (?, ?, ?, ?, ?, 'added', ?)
         ON CONFLICT (library_id, key, value) DO UPDATE SET books_json = excluded.books_json,
           owners_json = excluded.owners_json, decided_at = excluded.decided_at`,
      )
      .run(this.lib, id.key, id.value, JSON.stringify(books), JSON.stringify(owners), now);
    return { ...id, books, owners, origin: 'added', decidedAt: now };
  }

  // ------------------------------------------------------------ writing

  /** "Write my choices": a new write of every choice not yet as chosen in Calibre. */
  startWrite(): ChoiceProgress {
    const p = this.progress();
    if (p.phase === 'propose' || p.phase === 'write')
      throw new Error('Your choices are being written: wait for that to end');
    if (!this.all().length) throw new Error('Nothing chosen yet');
    const next = { ...emptyChoiceProgress(p.run + 1), phase: 'propose' as const };
    next.startedAt = Date.now();
    this.save(next);
    this.deps.log?.(`Ids on several books: writing your choices (write ${next.run})`);
    return next;
  }

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(this.lib, uuid);
  }

  /** One book's change under write `run`. */
  proposeBook(
    run: number,
    uuid: string,
    choices: SidChoice[],
  ): {
    out: 'proposed' | 'held' | 'yours' | 'undone' | 'nothing' | 'gone';
    conflicts: { key: string; value: string; holds: string }[];
  } {
    const db = this.db;
    const book = this.deps.analysis.snapshotBook(this.lib, uuid);
    if (!book) return { out: 'gone', conflicts: [] };
    const aid = choiceAnalysisId(run);
    const rows = db
      .prepare(
        `SELECT id, state, analysis_id, updated_at FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .all(this.lib, uuid) as {
      id: number;
      state: string;
      analysis_id: string | null;
      updated_at: number;
    }[];
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(CHOICE_PREFIX);
    const mine = choices.filter((c) => c.books.includes(uuid));
    const lastChoice = Math.max(0, ...mine.map((c) => c.decidedAt));
    const change = choiceChange(book.identifiers, uuid, mine);
    // Values another book outside the set holds now never go on (it took one since the choice).
    for (const [k, v] of Object.entries(change.added)) {
      const c = mine.find((x) => x.key === k && x.value === v);
      const outside = this.deps.analysis
        .holdersOf(this.lib, k, v)
        .filter((u) => !c?.books.includes(u));
      if (!outside.length) continue;
      // The add goes (the book held no value of the key, or one that comes off anyway).
      delete change.added[k];
      delete change.ids[k];
      change.conflicts.push({ key: k, value: v, holds: 'a book outside the set holds it' });
    }
    let out: 'proposed' | 'held' | 'yours' | 'undone' | 'nothing' = 'proposed';
    const now = Date.now();
    db.transaction(() => {
      // Earlier writes' open rows of this book go: this write makes it again.
      for (const r of rows)
        if (ours(r) && r.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(r.id, 'proposed');
      if (rows.some((r) => ours(r) && r.state === 'undone' && r.updated_at >= lastChoice))
        out = 'undone';
      else if (this.isYours(uuid)) out = 'yours';
      else if (!Object.keys(change.removed).length && !Object.keys(change.added).length)
        out = 'nothing';
      else if (rows.some((r) => !ours(r) && (r.state === 'proposed' || r.state === 'queued')))
        out = 'held';
      if (out !== 'proposed') return;
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'shared-ids-choice', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        this.lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(change.ids),
        JSON.stringify({ removed: change.removed, added: change.added, chosen: true }),
        aid,
        now,
        now,
      );
    })();
    return { out, conflicts: change.conflicts };
  }

  /** One step of a write: 'idle' when none runs. */
  async step(): Promise<'more' | 'wait' | 'idle'> {
    const p = this.progress();
    if (p.phase === 'propose') {
      this.deps.analysis.loadSnapshot(this.lib);
      const choices = this.all();
      const books = [...new Set(choices.flatMap((c) => c.books))].sort();
      for (const u of books) {
        const r = this.proposeBook(p.run, u, choices);
        p.books[r.out]++;
        for (const c of r.conflicts) p.conflicts.push({ uuid: u, ...c });
      }
      p.phase = p.books.proposed ? 'write' : 'done';
      if (p.phase === 'done') p.finishedAt = Date.now();
      this.save(p);
      return 'more';
    }
    if (p.phase !== 'write') return 'idle';
    const wait = this.deps.writeWait(this.lib);
    if (wait) {
      p.waiting = wait;
      this.save(p);
      return 'wait';
    }
    const r = await this.deps.batches.plan(this.lib, { analysisId: choiceAnalysisId(p.run) });
    if (r.batch) {
      p.batches.push(r.batch.id);
      p.waiting = 'A batch is being applied';
      this.deps.log?.(`Ids on several books: your choices, batch ${r.batch.id} planned`);
      this.save(p);
      return 'wait';
    }
    if (r.reason && !/nothing/i.test(r.reason)) {
      p.waiting = r.reason;
      this.save(p);
      return 'wait';
    }
    p.waiting = null;
    p.phase = 'done';
    p.finishedAt = Date.now();
    this.save(p);
    this.deps.log?.(`Ids on several books: your choices written (write ${p.run})`);
    return 'more';
  }
}
