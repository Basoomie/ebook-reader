/**
 * "Look for tags in my books" (docs/design/tag-list-all-libraries.md 3.1, drawing 4 of
 * 2026-12-29): the user's tags of "Tags you can pick", found for the books already in the
 * libraries as a new book gets them, and written.
 *
 *   choose   the books without the tag that the AI is asked about: those with the tag's word in
 *            the title or blurb, every book, or none
 *   sites    what the free sites state (RanobeDB from the stored evidence, site-tags/), every book
 *   ai       the pair of stronger models, both must give the tag (your-tags.ts), with the evidence
 *            a new book has; a book whose tags the sites already gave is not asked
 *   write    small batches of the user's kind (EDIT_STAGE), each with its own Undo in "Changes made"
 *
 * It only ever adds, and only these tags. Left alone: a book whose tags the user set by hand, a
 * tag the user took off a book after the cleanup gave it, a book whose name is too long for
 * Calibre to write. The book's tags don't become the user's (as with a rename).
 *
 * One look at a time; one started automatically (the setting `tagLooks`) waits its turn. It runs
 * on the server and goes on after a restart: every phase but the first starts from its rows.
 */
import fs from 'fs';
import type Database from 'better-sqlite3';
import Sqlite from 'better-sqlite3';
import type { AiRunner } from '../../ai/runner';
import { modeOf } from '../../ai/runner';
import { costOf, priceOf, runSpend } from '../../ai/spend';
import { waitText } from '../../ai/waits';
import type { BatchService } from '../batches';
import { calibreNameBytes, NAME_MAX_BYTES } from '../calibre-names';
import { EditError } from '../edits/fields';
import { EDIT_STAGE } from '../field-stages';
import { inManga, mangaBooks } from '../format-gate';
import { getSettings } from '../settings';
import { setTagLookProgress } from '../../progress/sources/tag-look';
import { plainText, type Stage5Item } from './evidence';
import { STAGE5_EN_EVIDENCE_VERSION, STAGE5_EN_SPEC, type Stage5EnEvidence } from './en/prompt';
import { STAGE5_EVIDENCE_VERSION, STAGE5_SPEC } from './prompt';
import type { LookedBook, SiteTags } from './site-tags';
import { addedName, addedId, tagsFor, userTags, type TagLang, type UserTag } from './tag-list';
import {
  YOUR_ROLES,
  YOUR_TAGS_EVIDENCE_VERSION,
  yourTagsFromRanobedb,
  yourTagsOf,
  yourTagsSpec,
  type YourTagsSpec,
} from './your-tags';

/** Books read at a time from a library's copy (the main thread is the server's). */
const SLICE = 200;
/**
 * Books a batch holds at most: a batch of the user's kind is written whole before an edit saved
 * meanwhile goes in (about a second a book), and each is one line of "Changes made".
 */
const BATCH = 100;
/** The price shown is the usual price of an answer and this much more (books differ). */
const PRICE_MARGIN = 1.25;
/** Before the first answers: an answer names a few tags, and the books whose questions are read. */
const ANSWER_TOKENS = 40;
const PRICE_SAMPLE = 40;
/** About how many tokens a text is: Latin letters some three to one, any other its own. */
const tokensOf = (s: string): number => {
  let latin = 0;
  for (const c of s) if (c <= '\u024f') latin++;
  return latin / 3 + ([...s].length - latin) * 1.1;
};
/** Below the user's own lookups and the daily run's. */
const FETCH_PRIORITY = -2;

export const LOOK_STOPPED = 'Stopped';

export type LookScope = 'word' | 'all' | 'free';
export type LookState =
  | 'queued'
  | 'choose'
  | 'sites'
  | 'ai'
  | 'write'
  | 'stopping'
  | 'stopped'
  | 'done';

interface Job {
  id: number;
  tags_json: string;
  libraries_json: string;
  scope: LookScope;
  started_by: 'hand' | 'auto';
  state: LookState;
  price: number | null;
  cost: number | null;
  part_done: number;
  part_total: number;
  part_at: number | null;
  asked_json: string | null;
  note: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface TagLookView {
  id: number;
  state: LookState;
  tags: string[];
  scope: LookScope;
  startedBy: 'hand' | 'auto';
  /** What the bar counts in this part, and since when. */
  done: number;
  total: number;
  partAt: number | null;
  /** Books that got a tag. */
  written: number;
  /** Books a tag was found for that Calibre did not take, and why. */
  skipped: number;
  reasons: string[];
  cost: number | null;
  /** What it waits for, or why it stopped by itself. */
  note: string | null;
  finishedAt: number | null;
}

export interface LookCount {
  books: number;
  price: number;
}
export interface TagLookEstimate {
  word: LookCount;
  all: LookCount;
}
/** A look's line in "Changes made". */
export interface TagLookBatch {
  tags: string[];
  /** What the whole look cost, and in how many batches it was written. */
  cost: number;
  batches: number;
}
export interface TagLookStatus {
  tags: { id: string; name: string }[];
  libraries: { id: string; name: string }[];
  job: TagLookView | null;
  /** Looks waiting after this one. */
  queued: number;
  /** Why the AI can't be asked now (null: it can). */
  ai: string | null;
  wait: string | null;
}

interface Copied {
  id: number;
  uuid: string;
  title: string;
  authors: string[];
  series: string | null;
  tags: string[];
  blurb: string;
}
interface Counted {
  cache: string;
  uuids: string[];
  /** Per tag: 1 = the book can get it, 2 = and uses its word. */
  flags: Map<string, Uint8Array>;
}

export interface TagLookDeps {
  cleanup: Database.Database;
  batches: BatchService;
  runner: AiRunner;
  sites: SiteTags;
  libraries(): { id: string; name: string; lang: TagLang }[];
  /** The server's own copy of a library's metadata.db (never the live one). */
  copyOf(libraryId: string): string;
  writer(): { ready: boolean; wait: string | null };
  log?: (m: string) => void;
  logError?: (m: string, err?: unknown) => void;
}

const lower = (s: string) => s.toLowerCase();
const flat = (s: string) => s.normalize('NFKC').toLowerCase();
/** A site's list that hasn't moved this long: the page says which one is waited for. */
const SILENT_MS = 30 * 60_000;
const SITE_NAMES = { kakuyomu: 'Kakuyomu', anilist: 'AniList' } as const;
const pause = () => new Promise<void>((r) => setImmediate(r));
const ACTIVE = `('choose', 'sites', 'ai', 'write', 'stopping')`;

/** The look a change belongs to, by its evidence (null: any other change). */
export function lookOf(evidenceJson: string): number | null {
  if (!evidenceJson.includes('"tagLook"')) return null;
  const id = (JSON.parse(evidenceJson) as { tagLook?: unknown }).tagLook;
  return typeof id === 'number' ? id : null;
}

/** Whether the user stopped the look (its books not begun yet are left as they are). */
export const lookStopping = (db: Database.Database, id: number): boolean =>
  db.prepare(`SELECT 1 FROM tag_looks WHERE id = ? AND state = 'stopping'`).get(id) !== undefined;

/** The word in a text: in Latin letters as a whole word, else anywhere. */
export function usesWord(text: string, name: string): boolean {
  const n = flat(name);
  if (!n) return false;
  const latin = [...n].every((c) => c <= '\u024f');
  for (let at = text.indexOf(n); at >= 0; at = text.indexOf(n, at + 1)) {
    if (!latin) return true;
    const edge = (c: string | undefined) => c === undefined || !/[\p{L}\p{N}]/u.test(c);
    if (edge(text[at - 1]) && edge(text[at + n.length])) return true;
  }
  return false;
}

export class TagLooks {
  private counted = new Map<string, Counted>();
  private counting: Promise<unknown> = Promise.resolve();
  private working: Promise<void> | null = null;

  constructor(private readonly deps: TagLookDeps) {
    setTagLookProgress(() => {
      const j = this.active();
      return j
        ? { state: j.state, done: j.part_done, total: j.part_total, note: j.note, at: j.updated_at }
        : null;
    });
  }

  private get db() {
    return this.deps.cleanup;
  }
  private get list() {
    return getSettings(this.db).tagList;
  }
  private runId(j: Pick<Job, 'id'>) {
    return `tags-look:${j.id}`;
  }

  private active(): Job | undefined {
    return this.db.prepare(`SELECT * FROM tag_looks WHERE state IN ${ACTIVE} LIMIT 1`).get() as
      | Job
      | undefined;
  }
  private job(id: number): Job {
    return this.db.prepare('SELECT * FROM tag_looks WHERE id = ?').get(id) as Job;
  }
  private set(id: number, v: Partial<Job>): void {
    const keys = Object.keys(v) as (keyof Job)[];
    this.db
      .prepare(
        `UPDATE tag_looks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      )
      .run(...keys.map((k) => v[k]), Date.now(), id);
  }
  /** Into a state, unless the user stopped the look meanwhile. */
  private go(j: Job, state: LookState): void {
    this.db
      .prepare(
        `UPDATE tag_looks SET state = ?, part_done = 0, part_total = 0, part_at = ?, note = NULL, updated_at = ?
         WHERE id = ? AND state = ?`,
      )
      .run(state, Date.now(), Date.now(), j.id, j.state);
  }
  private stopped(j: Job): boolean {
    return this.job(j.id).state === 'stopping';
  }

  // ------------------------------------------------------------------------------- the books

  private async *books(libraryId: string): AsyncGenerator<Copied[]> {
    const file = this.deps.copyOf(libraryId);
    if (!fs.existsSync(file)) return;
    const copy = new Sqlite(file, { readonly: true, fileMustExist: true });
    try {
      const q = this.bookQuery(copy, 'b.id > ? ORDER BY b.id LIMIT ?');
      for (let at = -1; ; ) {
        const rows = q.all(at, SLICE) as Row[];
        if (!rows.length) return;
        at = rows[rows.length - 1].id;
        yield rows.map(copied);
        await pause();
      }
    } finally {
      copy.close();
    }
  }

  private bookQuery(copy: Database.Database, where: string) {
    return copy.prepare(
      `SELECT b.id, b.uuid, b.title,
              (SELECT json_group_array(name) FROM (SELECT a.name FROM books_authors_link l
                 JOIN authors a ON a.id = l.author WHERE l.book = b.id ORDER BY l.id)) AS authors,
              (SELECT s.name FROM books_series_link l JOIN series s ON s.id = l.series
                 WHERE l.book = b.id LIMIT 1) AS series,
              (SELECT json_group_array(t.name) FROM books_tags_link l JOIN tags t ON t.id = l.tag
                 WHERE l.book = b.id) AS tags,
              (SELECT text FROM comments WHERE book = b.id) AS blurb
       FROM books b WHERE ${where}`,
    );
  }

  /** What a look may not touch in a library: read once per pass over it. */
  private limits(libraryId: string) {
    const yours = new Set(
      (
        this.db
          // Set by hand in the app. A change made in Calibre itself (once 129 books in one moment)
          // is no reason to leave a book out: a look only adds.
          .prepare(
            `SELECT calibre_uuid FROM user_fields
             WHERE library_id = ? AND field = 'tags' AND source = 'edit'`,
          )
          .all(libraryId) as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid),
    );
    const given = new Map<string, string[]>();
    for (const r of this.db
      .prepare(
        `SELECT b.calibre_uuid, b.found_json FROM tag_look_books b
         JOIN proposed_changes p ON p.id = b.change_id
         WHERE b.library_id = ? AND b.state = 'written' AND p.state = 'applied'`,
      )
      .all(libraryId) as { calibre_uuid: string; found_json: string }[])
      given.set(r.calibre_uuid, [
        ...(given.get(r.calibre_uuid) ?? []),
        ...Object.keys(JSON.parse(r.found_json) as object),
      ]);
    const applied = this.db.prepare(
      `SELECT value_json FROM applied_values
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags'`,
    );
    return (b: Copied, tags: readonly UserTag[], names: Map<string, Set<string>>): UserTag[] => {
      if (yours.has(b.uuid) || !b.uuid) return [];
      const have = new Set(b.tags.map(lower));
      let left = tags.filter((t) => ![...names.get(t.id)!].some((n) => have.has(n)));
      if (!left.length) return [];
      if (calibreNameBytes(b.id, b.title, b.authors[0] ?? 'Unknown') > NAME_MAX_BYTES) return [];
      // The cleanup gave it before and the book has it no more: the user took it off.
      const a = applied.get(libraryId, b.uuid) as { value_json: string } | undefined;
      const added = new Set(
        a ? ((JSON.parse(a.value_json) as { added?: string[] }).added ?? []).map(lower) : [],
      );
      const looked = new Set(given.get(b.uuid) ?? []);
      left = left.filter(
        (t) => !looked.has(t.id) && ![...names.get(t.id)!].some((n) => added.has(n)),
      );
      return left;
    };
  }

  /** Every name a tag has or had: a book with any of them has the tag. */
  private namesOf(tags: readonly UserTag[]): Map<string, Set<string>> {
    const former = this.list.former ?? {};
    return new Map(
      tags.map((t) => [
        t.id,
        new Set(
          [t.ja, t.en, t.id, ...(former[t.id]?.ja ?? []), ...(former[t.id]?.en ?? [])]
            .filter((n): n is string => !!n)
            .map(lower),
        ),
      ]),
    );
  }

  /** Which books of a library can get which of the user's tags, and use its word. */
  private async count(lib: { id: string; lang: TagLang }): Promise<Counted> {
    const tags = tagsFor(this.list, lib.lang);
    const file = this.deps.copyOf(lib.id);
    const st = fs.existsSync(file) ? fs.statSync(file) : null;
    const marks = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM tag_look_books WHERE state = 'written') AS n,
                (SELECT COUNT(*) FROM user_fields WHERE library_id = ? AND field = 'tags') AS yours`,
      )
      .get(lib.id);
    const cache = JSON.stringify([
      st ? [st.mtimeMs, st.size] : null,
      tags.map((t) => [t.id, t.name, [...this.namesOf([t]).get(t.id)!]]),
      marks,
    ]);
    const had = this.counted.get(lib.id);
    if (had?.cache === cache) return had;
    const names = this.namesOf(tags);
    const may = this.limits(lib.id);
    const uuids: string[] = [];
    const flags = new Map(tags.map((t) => [t.id, [] as number[]]));
    if (tags.length)
      // One read of cleanup.db per slice: a read of its own per book took 28 s of the big
      // library's 29 (2026-12-29).
      for await (const slice of this.books(lib.id))
        this.db.transaction(() => {
          for (const b of slice) {
            const left = new Set(may(b, tags, names).map((t) => t.id));
            const text = left.size ? flat(`${b.title}\n${plainText(b.blurb)}`) : '';
            uuids.push(b.uuid);
            for (const t of tags)
              flags.get(t.id)!.push(left.has(t.id) ? (usesWord(text, t.name) ? 2 : 1) : 0);
          }
        })();
    const out = {
      cache,
      uuids,
      flags: new Map([...flags].map(([id, l]) => [id, Uint8Array.from(l)])),
    };
    this.counted.set(lib.id, out);
    return out;
  }

  // -------------------------------------------------------------------------------- the price

  /** What asking the pair about one book costs, by the answers to this question so far. */
  private pricePerBook(
    spec: YourTagsSpec,
    libraryId: string,
    /** Some of the books: their questions, while the models have not answered this one yet. */
    some: readonly string[],
  ): number {
    const s = this.deps.runner.settings();
    let asked = 0;
    const own = spec.lang === 'ja' ? STAGE5_SPEC : STAGE5_EN_SPEC;
    const input = () => {
      if (asked) return asked;
      const texts = some.flatMap((uuid) => {
        const ev = this.deps.runner.evidenceOf<Stage5Item | Stage5EnEvidence>(
          own as never,
          `${libraryId}:${uuid}`,
        )?.evidence;
        return ev ? [tokensOf(spec.userText(ev))] : [];
      });
      const mean = texts.length ? texts.reduce((a, b) => a + b, 0) / texts.length : 1000;
      return (asked = tokensOf(spec.system) + mean);
    };
    let sum = 0;
    for (const role of YOUR_ROLES) {
      const model = this.deps.runner.modelOf(spec, role);
      const price = model ? priceOf(s, model) : null;
      if (!price) continue;
      const half = modeOf(s, model) !== 'direct';
      const rows = this.db
        .prepare(
          `SELECT AVG(input_tokens) AS i, AVG(output_tokens) AS o, AVG(COALESCE(cache_read_tokens, 0)) AS c,
                  COUNT(*) AS n
           FROM (SELECT input_tokens, output_tokens, cache_read_tokens FROM ai_requests
                 WHERE model = ? AND stage IN ('calibre5tags', 'calibre5entags', 'calibre5look', 'calibre5enlook')
                   AND input_tokens IS NOT NULL ORDER BY id DESC LIMIT 200)`,
        )
        .get(model) as { i: number; o: number; c: number; n: number };
      const usage =
        rows.n >= 5
          ? { input: rows.i, output: rows.o, cacheRead: rows.c, cacheWrite: 0 }
          : { input: input(), output: ANSWER_TOKENS, cacheRead: 0, cacheWrite: 0 };
      sum += PRICE_MARGIN * costOf(price, usage, half, s.batchPriceFactor);
    }
    return sum;
  }

  /** The books and the price of each choice, now. A book asked this question before is not in it. */
  async estimate(
    tagIds: readonly string[],
    libraryIds: readonly string[],
  ): Promise<TagLookEstimate> {
    const run = this.counting.then(() => this.readEstimate(tagIds, libraryIds));
    this.counting = run.catch(() => {});
    return run;
  }

  private async readEstimate(tagIds: readonly string[], libraryIds: readonly string[]) {
    const out: TagLookEstimate = { word: { books: 0, price: 0 }, all: { books: 0, price: 0 } };
    const only = new Set(tagIds);
    for (const lib of this.deps.libraries()) {
      if (!libraryIds.includes(lib.id)) continue;
      const spec = yourTagsSpec(this.list, lib.lang, only);
      if (!spec) continue;
      const c = await this.count(lib);
      const asked = this.askedBefore(spec, lib.id);
      const before = this.askedOf(lib);
      const flags = [...only].flatMap((id) => {
        const f = c.flags.get(id);
        return f ? [{ id, f }] : [];
      });
      const every = Math.max(1, Math.floor(c.uuids.length / PRICE_SAMPLE));
      const each = this.pricePerBook(
        spec,
        lib.id,
        c.uuids.filter((_, i) => i % every === 0),
      );
      for (let i = 0; i < c.uuids.length; i++) {
        let f = 0;
        for (const x of flags) if (x.f[i] > f && !before.get(c.uuids[i])?.has(x.id)) f = x.f[i];
        if (!f || asked.has(c.uuids[i])) continue;
        out.all.books++;
        out.all.price += each;
        if (f === 2) {
          out.word.books++;
          out.word.price += each;
        }
      }
    }
    return out;
  }

  private askedBefore(spec: YourTagsSpec, libraryId: string): Set<string> {
    return this.answered(spec, spec.promptVersion, libraryId);
  }

  /**
   * The tags each book was asked about in finished looks, whichever tags were asked together: a
   * new tag beside them is no reason to pay for them again. A tag a look found that the book does
   * not have (it could not be written) is not among them.
   */
  private askedOf(lib: { id: string; lang: TagLang }): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const now = new Map(
      (
        yourTagsSpec(this.list, lib.lang, new Set(userTags(this.list).map((t) => t.id)))?.asked ??
        []
      ).map((t) => [t.id, tagMeaning(t)]),
    );
    const spec = yourTagsSpec(this.list, lib.lang, new Set(now.keys()));
    if (!spec) return out;
    const found = this.db.prepare(
      'SELECT calibre_uuid, found_json FROM tag_look_books WHERE look_id = ? AND library_id = ? AND found_json IS NOT NULL',
    );
    for (const j of this.db
      .prepare(
        `SELECT id, asked_json FROM tag_looks WHERE state = 'done' AND asked_json IS NOT NULL`,
      )
      .all() as { id: number; asked_json: string }[]) {
      const q = (JSON.parse(j.asked_json) as Partial<Record<TagLang, AskedThen>>)[lib.lang];
      const same = Object.entries(q?.tags ?? {}).flatMap(([id, m]) =>
        now.get(id) === m ? [id] : [],
      );
      if (!q || !same.length) continue;
      const got = new Map(
        (found.all(j.id, lib.id) as { calibre_uuid: string; found_json: string }[]).map((r) => [
          r.calibre_uuid,
          Object.keys(JSON.parse(r.found_json) as object),
        ]),
      );
      for (const uuid of this.answered(spec, q.version, lib.id)) {
        const had = out.get(uuid) ?? new Set<string>();
        for (const id of same) if (!got.get(uuid)?.includes(id)) had.add(id);
        out.set(uuid, had);
      }
    }
    return out;
  }

  /** The books both of today's models answered a question for. */
  private answered(spec: YourTagsSpec, version: string, libraryId: string): Set<string> {
    const models = YOUR_ROLES.map((r) => this.deps.runner.modelOf(spec, r));
    const rows = this.db
      .prepare(
        `SELECT item_key FROM ai_requests WHERE stage = ? AND prompt_version = ? AND state = 'answered'
           AND model IN (?, ?) GROUP BY item_key HAVING COUNT(DISTINCT model) = ?`,
      )
      .all(spec.stage, version, ...models, new Set(models).size) as {
      item_key: string;
    }[];
    const pre = `${libraryId}:`;
    return new Set(
      rows.filter((r) => r.item_key.startsWith(pre)).map((r) => r.item_key.slice(pre.length)),
    );
  }

  // -------------------------------------------------------------------------------- the page

  private view(j: Job): TagLookView {
    const n = new Map(
      (
        this.db
          .prepare(
            'SELECT state, COUNT(*) AS n FROM tag_look_books WHERE look_id = ? GROUP BY state',
          )
          .all(j.id) as { state: string; n: number }[]
      ).map((r) => [r.state, r.n]),
    );
    const names = this.names();
    return {
      id: j.id,
      state: j.state,
      tags: (JSON.parse(j.tags_json) as string[]).map((id) => names.get(id) ?? id),
      scope: j.scope,
      startedBy: j.started_by,
      done: j.part_done,
      total: j.part_total,
      partAt: j.part_at,
      written: n.get('written') ?? 0,
      skipped: n.get('skipped') ?? 0,
      reasons: (
        this.db
          .prepare(
            `SELECT DISTINCT reason FROM tag_look_books
             WHERE look_id = ? AND state = 'skipped' AND reason IS NOT NULL LIMIT 3`,
          )
          .all(j.id) as { reason: string }[]
      ).map((r) => r.reason),
      cost: j.cost,
      note: j.note,
      finishedAt: j.finished_at,
    };
  }

  async status(): Promise<TagLookStatus> {
    const j =
      this.active() ??
      (this.db
        .prepare(`SELECT * FROM tag_looks ORDER BY state = 'queued' DESC, id DESC LIMIT 1`)
        .get() as Job | undefined);
    const w = this.deps.writer();
    return {
      tags: userTags(this.list).map((t) => ({ id: t.id, name: t.ja ?? t.en ?? t.id })),
      libraries: this.deps.libraries().map(({ id, name }) => ({ id, name })),
      job: j ? this.view(j) : null,
      queued: (
        this.db.prepare(`SELECT COUNT(*) AS n FROM tag_looks WHERE state = 'queued'`).get() as {
          n: number;
        }
      ).n,
      ai: await this.aiMissing(),
      wait: w.ready ? null : w.wait,
    };
  }

  /** What stands in the way of asking the AI (its key, its model, the spending limit). */
  private async aiMissing(): Promise<string | null> {
    const { runner } = this.deps;
    if (runner.settings().spendLimitUsd === null) return waitText({ kind: 'no_limit' });
    for (const role of YOUR_ROLES) {
      const model = runner.modelOf(STAGE5_SPEC, role);
      if (!model) return 'No AI model is chosen for the tags of new books.';
      const w = await runner.core.usable(model);
      if (w && w.kind !== 'provider_busy') return waitText(w);
    }
    return null;
  }

  /** What "Changes made" says of a batch of a look, or of the Undo of one. */
  ofBatch(batch: { id: string; undoOf: string | null }): TagLookBatch | undefined {
    const j = this.db
      .prepare(
        `SELECT l.*, (SELECT COUNT(*) FROM tag_look_batches WHERE look_id = l.id) AS batches
         FROM tag_look_batches b JOIN tag_looks l ON l.id = b.look_id WHERE b.batch_id = ?`,
      )
      .get(batch.undoOf ?? batch.id) as (Job & { batches: number }) | undefined;
    if (!j) return undefined;
    const names = this.names();
    return {
      tags: (JSON.parse(j.tags_json) as string[]).map((id) => names.get(id) ?? id),
      cost: j.cost ?? 0,
      batches: j.batches,
    };
  }

  private names(): Map<string, string> {
    return new Map(this.list.added.map((a) => [addedId(a), addedName(a)]));
  }

  // ----------------------------------------------------------------------------- the user's acts

  /** "Find and write the tags": the price is the one shown; a higher one is shown again first. */
  async start(o: {
    tags: readonly string[];
    libraries: readonly string[];
    scope: LookScope;
    price: number;
  }): Promise<void> {
    const known = new Set(userTags(this.list).map((t) => t.id));
    const libs = new Set(this.deps.libraries().map((l) => l.id));
    const tags = [...new Set(o.tags)].filter((t) => known.has(t));
    const libraries = [...new Set(o.libraries)].filter((l) => libs.has(l));
    if (!tags.length) throw new EditError(400, 'no_tags', 'Choose at least one tag');
    if (!libraries.length) throw new EditError(400, 'no_libraries', 'Choose at least one library');
    if (!['word', 'all', 'free'].includes(o.scope))
      throw new EditError(400, 'no_scope', 'Choose what to ask the AI about');
    let price = 0;
    if (o.scope !== 'free') {
      const missing = await this.aiMissing();
      if (missing) throw new EditError(409, 'ai_missing', missing);
      price = (await this.estimate(tags, libraries))[o.scope].price;
      if (Math.round(price * 100) > Math.round(o.price * 100))
        throw new EditError(409, 'price', 'The price changed since you opened this. Look again.');
    }
    if (this.active() || this.queuedJob())
      throw new EditError(
        409,
        'busy',
        'Your books are being looked at already. Try again after it.',
      );
    this.insert(tags, libraries, o.scope, 'hand', price);
    this.kick();
  }

  /** A tag was added (or got a name in another language) while the setting is Automatically. */
  auto(tagIds: readonly string[]): void {
    if (!tagIds.length || getSettings(this.db).tagLooks !== 'auto') return;
    this.insert(
      [...tagIds],
      this.deps.libraries().map((l) => l.id),
      'word',
      'auto',
      null,
    );
    this.kick();
  }

  private queuedJob(): Job | undefined {
    return this.db
      .prepare(`SELECT * FROM tag_looks WHERE state = 'queued' ORDER BY id LIMIT 1`)
      .get() as Job | undefined;
  }

  private insert(
    tags: string[],
    libraries: string[],
    scope: LookScope,
    by: 'hand' | 'auto',
    price: number | null,
  ): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO tag_looks (tags_json, libraries_json, scope, started_by, state, price, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`,
      )
      .run(JSON.stringify(tags), JSON.stringify(libraries), scope, by, price, now, now);
  }

  /** Stop: the looks waiting are given up too; what is written stays (Undo is per batch). */
  stop(): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE tag_looks SET state = 'stopped', finished_at = ?, updated_at = ? WHERE state = 'queued'`,
      )
      .run(now, now);
    this.db
      .prepare(
        `UPDATE tag_looks SET state = 'stopping', note = NULL, updated_at = ?
         WHERE state IN ('choose', 'sites', 'ai', 'write')`,
      )
      .run(now);
    this.kick();
  }

  // --------------------------------------------------------------------------------- the work

  /** Goes on with the look under way (each round, and after a batch); never two at once. */
  kick(): Promise<void> {
    this.working ??= this.work()
      .catch((err) => {
        this.deps.logError?.('Cleanup: looking for tags failed:', err);
        const j = this.active();
        if (j)
          this.set(j.id, {
            note: `It stopped at an error and is tried again: ${(err as Error).message.slice(0, 200)}`,
          });
      })
      .finally(() => {
        this.working = null;
      });
    return this.working;
  }

  private async work(): Promise<void> {
    for (;;) {
      let j = this.active();
      if (!j) {
        const next = this.queuedJob();
        if (!next) return;
        this.go(next, 'choose');
        j = this.job(next.id);
      }
      if (j.state === 'stopping') {
        this.deps.runner.withdraw(this.runId(j));
        if (!this.settleLast(j)) return;
        this.end(j, 'stopped', null);
        continue;
      }
      const more =
        j.state === 'choose'
          ? await this.choose(j)
          : j.state === 'sites'
            ? await this.readSites(j)
            : j.state === 'ai'
              ? await this.ask(j)
              : this.write(j);
      if (!more) return;
      await pause();
    }
  }

  private end(j: Job, state: 'done' | 'stopped', note: string | null): void {
    this.set(j.id, { state, note, cost: this.cost(j), finished_at: Date.now() });
  }

  private cost(j: Job): number {
    return ['calibre5look', 'calibre5enlook'].reduce(
      (n, stage) => n + runSpend(this.db, stage, this.runId(j)).costUsd,
      0,
    );
  }

  /** The look's libraries with the tags that have a name in their language. */
  private parts(j: Job) {
    const tags = new Set(JSON.parse(j.tags_json) as string[]);
    const libs = new Set(JSON.parse(j.libraries_json) as string[]);
    return this.deps
      .libraries()
      .filter((l) => libs.has(l.id))
      .map((l) => ({ ...l, tags: tagsFor(this.list, l.lang).filter((t) => tags.has(t.id)) }))
      .filter((l) => l.tags.length);
  }

  private async choose(j: Job): Promise<boolean> {
    this.db.prepare('DELETE FROM tag_look_books WHERE look_id = ?').run(j.id);
    if (j.scope !== 'free') {
      const add = this.db.prepare(
        `INSERT INTO tag_look_books (look_id, library_id, calibre_uuid, calibre_id, title, asked, state)
         VALUES (?, ?, ?, ?, ?, 1, 'open')`,
      );
      for (const lib of this.parts(j)) {
        const names = this.namesOf(lib.tags);
        const may = this.limits(lib.id);
        const before = this.askedOf(lib);
        for await (const slice of this.books(lib.id)) {
          if (this.stopped(j)) return true;
          this.db.transaction(() => {
            for (const b of slice) {
              const left = may(b, lib.tags, names).filter((t) => !before.get(b.uuid)?.has(t.id));
              if (!left.length) continue;
              if (j.scope === 'word') {
                const text = flat(`${b.title}\n${plainText(b.blurb)}`);
                if (!lib.tags.some((t) => left.includes(t) && usesWord(text, t.name))) continue;
              }
              add.run(j.id, lib.id, b.uuid, b.id, b.title);
            }
          })();
        }
      }
    }
    this.go(j, 'sites');
    return true;
  }

  // ---- the free sites

  /** Books of the Japanese libraries with a work whose own page is asked for (in memory). */
  private waiting: {
    look: number;
    books: Map<string, LookedBook & { uuid: string; id: number; lib: string; may: Set<string> }>;
    /** The works asked about so far, and those still open with how far each is. */
    works: Set<string>;
    open: Map<string, number>;
  } | null = null;

  private async readSites(j: Job): Promise<boolean> {
    const parts = this.parts(j).filter((p) => p.lang === 'ja');
    const tags = [...new Map(parts.flatMap((p) => p.tags).map((t) => [t.id, t])).values()];
    if (!tags.length) {
      this.go(j, 'ai');
      return true;
    }
    const lists = this.deps.sites.step(this.list, tags, FETCH_PRIORITY);
    if (!lists.ready) {
      if (lists.done !== j.part_done || lists.total !== j.part_total)
        this.set(j.id, { part_done: lists.done, part_total: lists.total, note: null });
      else if (!j.note && Date.now() - j.updated_at > SILENT_MS)
        this.set(j.id, {
          note: `${lists.sites.map((s) => SITE_NAMES[s]).join(' and ')} is not answering. It is asked again.`,
        });
      return false;
    }
    if (this.waiting?.look !== j.id) {
      this.waiting = { look: j.id, books: new Map(), works: new Set(), open: new Map() };
      // The works' own pages are a part of their own: its bar and time start here.
      this.set(j.id, { part_done: 0, part_total: 0, part_at: Date.now(), note: null });
      for (const lib of parts) {
        const manga = mangaBooks(this.db, lib.id);
        const names = this.namesOf(lib.tags);
        const may = this.limits(lib.id);
        for await (const slice of this.books(lib.id)) {
          if (this.stopped(j)) {
            this.waiting = null;
            return true;
          }
          const books: LookedBook[] = [];
          const allowed = this.db.transaction(() =>
            slice.map((b) => {
              const left = may(b, lib.tags, names);
              // RanobeDB's tags lie in the book's stored evidence; it lists novels only.
              const ev =
                left.length && !inManga(manga, b.uuid)
                  ? this.deps.runner.evidenceOf<Stage5Item>(STAGE5_SPEC, `${lib.id}:${b.uuid}`)
                  : null;
              return { left, ranobedb: ev?.evidence.ranobedb_tags ?? null };
            }),
          )();
          for (const [i, b] of slice.entries()) {
            const { left, ranobedb } = allowed[i];
            if (!left.length) continue;
            const key = `${lib.id}:${b.uuid}`;
            const kind = inManga(manga, b.uuid) ? ('manga' as const) : ('novel' as const);
            const x = { key, kind, title: b.title, series: b.series, authors: b.authors };
            books.push(x);
            this.waiting.books.set(key, {
              ...x,
              uuid: b.uuid,
              id: b.id,
              lib: lib.id,
              may: new Set(left.map((t) => t.id)),
            });
            if (ranobedb)
              for (const id of yourTagsFromRanobedb(this.list, 'ja', ranobedb))
                if (left.some((t) => t.id === id)) this.found(j, key, id, ['ranobedb']);
          }
          await this.find(j, tags, books);
        }
      }
    } else {
      this.waiting.open.clear();
      await this.find(j, tags, [...this.waiting.books.values()]);
    }
    if (this.waiting.books.size) {
      const { works, open } = this.waiting;
      const far = [...open.values()].reduce((a, b) => a + b, 0);
      const done = Math.floor((works.size - open.size + far) * 100);
      if (done !== this.job(j.id).part_done || !j.part_total)
        this.set(j.id, { part_done: done, part_total: works.size * 100 });
      return false;
    }
    this.waiting = null;
    this.go(j, 'ai');
    return true;
  }

  private async find(j: Job, tags: readonly UserTag[], books: LookedBook[]): Promise<void> {
    if (!books.length) return;
    const r = await this.deps.sites.find(this.list, tags, books, FETCH_PRIORITY);
    this.db.transaction(() => {
      for (const [key, got] of r.found)
        for (const [id, by] of got)
          if (this.waiting!.books.get(key)?.may.has(id)) this.found(j, key, id, by);
    })();
    for (const [w, far] of r.open) {
      this.waiting!.works.add(w);
      this.waiting!.open.set(w, far);
    }
    for (const b of books) if (!r.again.has(b.key)) this.waiting!.books.delete(b.key);
  }

  /** A tag found for a book: kept with who says so. */
  private found(j: Job, key: string, id: string, by: readonly string[]): void {
    const b = this.waiting?.books.get(key);
    const at = key.indexOf(':');
    const [lib, uuid] = [key.slice(0, at), key.slice(at + 1)];
    const row = this.db
      .prepare(
        'SELECT found_json FROM tag_look_books WHERE look_id = ? AND library_id = ? AND calibre_uuid = ?',
      )
      .get(j.id, lib, uuid) as { found_json: string | null } | undefined;
    const now = row?.found_json ? (JSON.parse(row.found_json) as Record<string, string[]>) : {};
    now[id] = [...new Set([...(now[id] ?? []), ...by])].sort();
    if (row)
      this.db
        .prepare(
          `UPDATE tag_look_books SET found_json = ? WHERE look_id = ? AND library_id = ? AND calibre_uuid = ?`,
        )
        .run(JSON.stringify(now), j.id, lib, uuid);
    else if (b)
      this.db
        .prepare(
          `INSERT INTO tag_look_books (look_id, library_id, calibre_uuid, calibre_id, title, asked, found_json, state)
           VALUES (?, ?, ?, ?, ?, 0, ?, 'found')`,
        )
        .run(j.id, lib, uuid, b.id, b.title, JSON.stringify(now));
  }

  // ---- the AI

  private async ask(j: Job): Promise<boolean> {
    const parts = this.parts(j);
    const runId = this.runId(j);
    const { runner } = this.deps;
    let pending = 0;
    let moved = 0;
    let note: string | null = null;
    const questions: Partial<Record<TagLang, AskedThen>> = {};
    const count = (state: string) =>
      (
        this.db
          .prepare('SELECT COUNT(*) AS n FROM tag_look_books WHERE look_id = ? AND state = ?')
          .get(j.id, state) as { n: number }
      ).n;
    for (const lang of ['ja', 'en'] as const) {
      const libs = parts.filter((p) => p.lang === lang);
      const spec = libs.length
        ? yourTagsSpec(this.list, lang, new Set(libs.flatMap((l) => l.tags.map((t) => t.id))))
        : null;
      if (!spec) continue;
      const was = this.versions.get(`${j.id}:${lang}`);
      for (const lib of libs) {
        // Asked again where the tags' names or meanings changed while the models were asked.
        if (was !== undefined && was !== spec.promptVersion)
          this.db
            .prepare(
              `UPDATE tag_look_books SET state = 'open' WHERE look_id = ? AND library_id = ? AND state = 'asked'`,
            )
            .run(j.id, lib.id);
        while (await this.putChunk(j, spec, lib)) {
          if (this.stopped(j)) return true;
          await pause();
        }
      }
      this.versions.set(`${j.id}:${lang}`, spec.promptVersion);
      questions[lang] = {
        version: spec.promptVersion,
        tags: Object.fromEntries(spec.asked.map((t) => [t.id, tagMeaning(t)])),
      };
      const r = await runner.step(spec, runId, () => this.stopped(j));
      pending += r.pending;
      moved += r.sent + r.answered;
      if (r.wait) note ??= waitText(r.wait);
    }
    if (this.stopped(j)) return true;
    const books = count('asked');
    const total = Math.max(this.job(j.id).part_total, books);
    this.set(j.id, {
      part_total: total,
      part_done: Math.max(0, total - Math.ceil(pending / YOUR_ROLES.length)),
      cost: this.cost(j),
      note,
    });
    if (pending > 0) return moved > 0;
    await this.decide(j, parts);
    this.set(j.id, { asked_json: JSON.stringify(questions) });
    this.versions.clear();
    this.go(j, 'write');
    return true;
  }

  private versions = new Map<string, string>();

  /** The next books given to the models, with the evidence a new book has. */
  private async putChunk(
    j: Job,
    spec: YourTagsSpec,
    lib: { id: string; lang: TagLang; tags: UserTag[] },
  ): Promise<boolean> {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, calibre_id, found_json FROM tag_look_books
         WHERE look_id = ? AND library_id = ? AND state = 'open' LIMIT ?`,
      )
      .all(j.id, lib.id, SLICE) as {
      calibre_uuid: string;
      calibre_id: number;
      found_json: string | null;
    }[];
    if (!rows.length) return false;
    const own = lib.lang === 'ja' ? STAGE5_SPEC : STAGE5_EN_SPEC;
    const { runner } = this.deps;
    const file = this.deps.copyOf(lib.id);
    if (!fs.existsSync(file)) throw new Error('The library’s copy is not there yet');
    const copy = new Sqlite(file, { readonly: true, fileMustExist: true });
    const items: { key: string; evidence: Stage5Item | Stage5EnEvidence; labeled: boolean }[] = [];
    const state: [string, string][] = [];
    try {
      const one = this.bookQuery(copy, 'b.id = ?');
      for (const r of rows) {
        const key = `${lib.id}:${r.calibre_uuid}`;
        const got = r.found_json ? Object.keys(JSON.parse(r.found_json) as object) : [];
        // Every tag it can still get is stated by a site: nothing to pay for.
        if (lib.tags.every((t) => got.includes(t.id))) {
          state.push(['found', r.calibre_uuid]);
          continue;
        }
        const ev = runner.evidenceOf<Stage5Item | Stage5EnEvidence>(own as never, key)?.evidence;
        const row = ev ? null : (one.get(r.calibre_id) as Row | undefined);
        if (!ev && !row) {
          state.push([got.length ? 'found' : 'none', r.calibre_uuid]);
          continue;
        }
        items.push({ key, evidence: ev ?? plainEvidence(copied(row!), lib.lang), labeled: false });
        state.push(['asked', r.calibre_uuid]);
      }
    } finally {
      copy.close();
    }
    runner.putItems(spec, items as never, YOUR_TAGS_EVIDENCE_VERSION);
    for (const role of YOUR_ROLES)
      runner.enqueue(
        spec,
        role,
        items.map((i) => i.key),
        this.runId(j),
      );
    const set = this.db.prepare(
      `UPDATE tag_look_books SET state = ? WHERE look_id = ? AND library_id = ? AND calibre_uuid = ?`,
    );
    this.db.transaction(() => {
      for (const [s, uuid] of state) set.run(s, j.id, lib.id, uuid);
    })();
    return true;
  }

  /** The answers: a tag both models gave is found; a book without one is done. */
  private async decide(j: Job, parts: ReturnType<TagLooks['parts']>): Promise<void> {
    for (const lib of parts) {
      const only = new Set(
        parts.filter((p) => p.lang === lib.lang).flatMap((p) => p.tags.map((t) => t.id)),
      );
      const spec = yourTagsSpec(this.list, lib.lang, only);
      const next = this.db.prepare(
        `SELECT calibre_uuid, found_json FROM tag_look_books
         WHERE look_id = ? AND library_id = ? AND state = 'asked' LIMIT ?`,
      );
      const set = this.db.prepare(
        `UPDATE tag_look_books SET state = ?, found_json = ? WHERE look_id = ? AND library_id = ? AND calibre_uuid = ?`,
      );
      for (;;) {
        const rows = next.all(j.id, lib.id, SLICE) as {
          calibre_uuid: string;
          found_json: string | null;
        }[];
        if (!rows.length) break;
        this.db.transaction(() => {
          for (const r of rows) {
            const key = `${lib.id}:${r.calibre_uuid}`;
            const got = r.found_json ? (JSON.parse(r.found_json) as Record<string, string[]>) : {};
            for (const id of yourTagsOf(this.deps.runner, spec, YOUR_ROLES, key))
              got[id] = [...new Set([...(got[id] ?? []), 'ai'])].sort();
            const some = Object.keys(got).length > 0;
            set.run(
              some ? 'found' : 'none',
              some ? JSON.stringify(got) : null,
              j.id,
              lib.id,
              r.calibre_uuid,
            );
          }
        })();
        await pause();
      }
    }
  }

  // ---- the write

  /** The last batch's books recorded; false while it is still being written. */
  private settleLast(j: Job): boolean {
    const last = this.db
      .prepare(
        'SELECT batch_id, settled FROM tag_look_batches WHERE look_id = ? ORDER BY rowid DESC LIMIT 1',
      )
      .get(j.id) as { batch_id: string; settled: number } | undefined;
    if (!last || last.settled) return true;
    const b = this.deps.batches.get(last.batch_id);
    if (b && (b.state === 'planned' || b.state === 'claimed')) return false;
    const error = b ? b.error : 'its batch is gone';
    this.db.transaction(() => {
      const set = this.db.prepare(
        'UPDATE tag_look_books SET state = ?, reason = ? WHERE change_id = ? AND look_id = ?',
      );
      for (const r of this.db
        .prepare('SELECT change_id, state, detail FROM batch_items WHERE batch_id = ?')
        .all(last.batch_id) as { change_id: number; state: string; detail: string | null }[])
        set.run(
          r.state === 'written' ? 'written' : 'skipped',
          r.state === 'written' ? null : r.detail,
          r.change_id,
          j.id,
        );
      this.db
        .prepare('UPDATE tag_look_batches SET settled = 1 WHERE batch_id = ?')
        .run(last.batch_id);
    })();
    if (error) this.end(j, 'stopped', error);
    return true;
  }

  private write(j: Job): boolean {
    if (!this.settleLast(j)) {
      this.countWritten(j);
      return false;
    }
    if (this.job(j.id).state === 'stopped') return true;
    if (!this.queueNext(j)) this.end(j, 'done', null);
    this.countWritten(j);
    return this.job(j.id).state === 'done';
  }

  private countWritten(j: Job): void {
    const n = this.db
      .prepare(
        `SELECT SUM(state IN ('written', 'skipped')) AS done, SUM(state IN ('found', 'queued', 'written', 'skipped')) AS total
         FROM tag_look_books WHERE look_id = ?`,
      )
      .get(j.id) as { done: number | null; total: number | null };
    const now = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM tag_look_batches t JOIN batch_items i ON i.batch_id = t.batch_id
         WHERE t.look_id = ? AND t.settled = 0 AND i.state IN ('written', 'skipped')`,
      )
      .get(j.id) as { n: number };
    const done = (n.done ?? 0) + now.n;
    if (done !== this.job(j.id).part_done || (n.total ?? 0) !== this.job(j.id).part_total)
      this.set(j.id, { part_done: done, part_total: n.total ?? 0 });
  }

  /** The tags some books have now, by uuid: what "Changes made" shows them going from. */
  private tagsOf(libraryId: string, ids: number[]): Map<string, string[]> {
    const file = this.deps.copyOf(libraryId);
    if (!fs.existsSync(file)) return new Map();
    const copy = new Sqlite(file, { readonly: true, fileMustExist: true });
    try {
      const q = this.bookQuery(copy, `b.id IN (${ids.map(() => '?').join(', ')})`);
      return new Map((q.all(...ids) as Row[]).map((r) => [r.uuid ?? '', copied(r).tags]));
    } finally {
      copy.close();
    }
  }

  private queueNext(j: Job): boolean {
    const size = Math.min(BATCH, Math.max(1, getSettings(this.db).pacing.batchSize));
    const rows = this.db
      .prepare(
        `SELECT library_id, calibre_id, calibre_uuid, title, found_json FROM tag_look_books
         WHERE look_id = ? AND state = 'found' ORDER BY library_id, calibre_id LIMIT ?`,
      )
      .all(j.id, size) as {
      library_id: string;
      calibre_id: number;
      calibre_uuid: string;
      title: string;
      found_json: string;
    }[];
    if (!rows.length) return false;
    const lib = rows[0].library_id;
    // Under the names the tags have now; one taken off the list meanwhile is not written.
    const names = new Map(
      this.parts(j)
        .find((p) => p.id === lib)
        ?.tags.map((t) => [t.id, t.name]) ?? [],
    );
    const had = this.tagsOf(
      lib,
      rows.map((r) => r.calibre_id),
    );
    const now = Date.now();
    this.db.transaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
           new_json, source, evidence_json, class, review_reason, state, decided_by, decided_at,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, 'tags', ?, ?, 'user', ?, 'auto', NULL, 'proposed', 'user', ?, ?, ?)`,
      );
      const mark = this.db.prepare(
        `UPDATE tag_look_books SET state = ?, reason = ?, change_id = ?
         WHERE look_id = ? AND library_id = ? AND calibre_uuid = ?`,
      );
      const ids: number[] = [];
      for (const b of rows) {
        if (b.library_id !== lib) continue;
        const found = JSON.parse(b.found_json) as Record<string, string[]>;
        const add = Object.keys(found).flatMap((id) => names.get(id) ?? []);
        if (!add.length) {
          mark.run('none', null, null, j.id, lib, b.calibre_uuid);
          continue;
        }
        const id = Number(
          insert.run(
            EDIT_STAGE,
            lib,
            b.calibre_id,
            b.calibre_uuid,
            JSON.stringify(had.get(b.calibre_uuid) ?? []),
            JSON.stringify({ add: add.sort(), remove: [] }),
            JSON.stringify({ title: b.title, edit: 'look', tagLook: j.id, sources: found }),
            now,
            now,
            now,
          ).lastInsertRowid,
        );
        mark.run('queued', null, id, j.id, lib, b.calibre_uuid);
        ids.push(id);
      }
      if (!ids.length) return;
      const batch = this.deps.batches.createBatch(EDIT_STAGE, lib, 'apply', null, ids, now).id;
      this.db
        .prepare('INSERT INTO tag_look_batches (batch_id, look_id, settled) VALUES (?, ?, 0)')
        .run(batch, j.id);
    })();
    return true;
  }
}

/** A question asked before, with what each of its tags meant then. */
interface AskedThen {
  version: string;
  tags: Record<string, string>;
}
const tagMeaning = (t: YourTagsSpec['asked'][number]) =>
  JSON.stringify([t.group, t.name, t.hint ?? '']);

interface Row {
  id: number;
  uuid: string | null;
  title: string;
  authors: string;
  series: string | null;
  tags: string;
  blurb: string | null;
}
const copied = (r: Row): Copied => ({
  id: r.id,
  uuid: r.uuid ?? '',
  title: r.title,
  // Calibre keeps a comma in a name as "|".
  authors: (JSON.parse(r.authors) as string[]).map((a) => a.replace(/\|/g, ',')),
  series: r.series,
  tags: JSON.parse(r.tags) as string[],
  blurb: r.blurb ?? '',
});

/** A book stage 5 has no stored evidence of: what Calibre itself says of it. */
function plainEvidence(b: Copied, lang: TagLang): Stage5Item | Stage5EnEvidence {
  const description = plainText(b.blurb) || null;
  const own = { title: b.title, authors: b.authors, format: null, description };
  return lang === 'en'
    ? { v: STAGE5_EN_EVIDENCE_VERSION, ...own, categories: [], pages: null }
    : {
        v: STAGE5_EVIDENCE_VERSION,
        ...own,
        store_categories: [],
        opening_text: null,
        store_notes: [],
        ranobedb_tags: null,
        amazon_categories: [],
      };
}
