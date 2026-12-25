/**
 * WP17: the TTS models offered for generated audiobooks (Settings > Audiobooks > "Models on
 * the PC"). Decided with the user (2026-11-12): the model is chosen per book; the list is
 * editable. A model is a Hugging Face repo (optionally `/subfolder` for one variant of a
 * repo), pinned to the revision (commit) recorded when it was added, so it can't change
 * under a book later. Removing a model hides it; the PC then deletes its files. Audiobooks
 * already made keep their record of the model and revision they were made with.
 *
 * Each model has the languages it reads and the program that runs it (migration 49): Irodori's, or
 * the one for other languages ('audiocpp'). Each language has its own default. A new model joins
 * the list only after the PC has read a sentence with it (model-adding.ts, tts_model_tests).
 *
 * Only `model.safetensors`, tokenizer files and .gguf files are ever downloaded by the PC (no code).
 */
import type Database from 'better-sqlite3';

export type VoiceEngine = 'irodori' | 'audiocpp';

/** How the PC's program for other languages runs a model it doesn't know itself. */
export interface ModelSpec {
  family: string;
  file: string;
  /** The model is told the language. */
  language: boolean;
}

export interface TtsModel {
  id: number;
  /** `owner/name` or `owner/name/subfolder`. */
  source: string;
  revision: string;
  label: string;
  note: string | null;
  /** A few words for its line in Settings. */
  summary: string | null;
  licence: string | null;
  size: number | null;
  spec: ModelSpec | null;
  /** The languages the PC has read with it; the others come from its makers' list. */
  tested: string[];
  /** null = not known yet (the PC reports it on first use). */
  supportsDescription: boolean | null;
  supportsClip: boolean | null;
  /** The program on the PC that runs it. */
  engine: VoiceEngine;
  /** The languages it reads, and those it is the default for. */
  languages: string[];
  defaultFor: string[];
  addedAt: number;
  removedAt: number | null;
}

interface ModelRow {
  id: number;
  source: string;
  revision: string;
  label: string;
  note: string | null;
  summary: string | null;
  licence: string | null;
  size: number | null;
  spec: string | null;
  tested: string;
  supports_description: number | null;
  supports_clip: number | null;
  engine: VoiceEngine;
  languages: string;
  default_for: string;
  added_at: number;
  removed_at: number | null;
}

const flag = (v: number | null) => (v === null ? null : v === 1);

function toModel(r: ModelRow): TtsModel {
  return {
    id: r.id,
    source: r.source,
    revision: r.revision,
    label: r.label,
    note: r.note,
    summary: r.summary,
    licence: r.licence,
    size: r.size,
    spec: r.spec ? (JSON.parse(r.spec) as ModelSpec) : null,
    tested: JSON.parse(r.tested) as string[],
    supportsDescription: flag(r.supports_description),
    supportsClip: flag(r.supports_clip),
    engine: r.engine,
    languages: JSON.parse(r.languages) as string[],
    defaultFor: JSON.parse(r.default_for) as string[],
    addedAt: r.added_at,
    removedAt: r.removed_at,
  };
}

/** `owner/name[/sub/folders]`: Hugging Face name characters only, no `..`. */
const SOURCE_PATTERN = /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*(\/[A-Za-z0-9][\w.-]*)*$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;

export class ModelRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function parseSource(raw: unknown): string {
  const source =
    typeof raw === 'string'
      ? raw
          .trim()
          .replace(/^https?:\/\/huggingface\.co\//i, '')
          .replace(/\/+$/, '')
      : '';
  if (!SOURCE_PATTERN.test(source) || source.split('/').some((p) => p === '..' || p === '.')) {
    throw new ModelRequestError(
      400,
      'invalid_model',
      'Enter a Hugging Face model name like Aratako/Irodori-TTS-v4.1-Small',
    );
  }
  return source;
}

/** The repo part of a source (`owner/name`). */
export const repoOf = (source: string) => source.split('/').slice(0, 2).join('/');

/** The folder the PC keeps a model in: `<owner>--<name>[--<sub>]/<revision>`. */
export function modelDirName(source: string, revision: string): string {
  return `${source.split('/').join('--')}/${revision}`;
}

/** Looks up a repo's current revision (commit) on Hugging Face. */
export type RevisionLookup = (repo: string) => Promise<string>;

export const huggingFaceRevision: RevisionLookup = async (repo) => {
  const res = await fetch(`https://huggingface.co/api/models/${repo}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404 || res.status === 401) {
    throw new ModelRequestError(404, 'model_not_found', `Hugging Face has no model ${repo}`);
  }
  if (!res.ok) {
    throw new ModelRequestError(502, 'lookup_failed', `Hugging Face answered ${res.status}`);
  }
  const body = (await res.json()) as { sha?: unknown; gated?: unknown };
  if (body.gated && body.gated !== false) {
    throw new ModelRequestError(
      409,
      'gated',
      `${repo} needs a Hugging Face account to download; it can't be added`,
    );
  }
  if (typeof body.sha !== 'string' || !REVISION_PATTERN.test(body.sha)) {
    throw new ModelRequestError(502, 'lookup_failed', 'Hugging Face gave no revision');
  }
  return body.sha;
};

/** A model being added: the PC reads a sentence with it first (tts_model_tests). */
export interface ModelTest {
  id: number;
  source: string;
  revision: string;
  label: string;
  engine: VoiceEngine;
  languages: string[];
  /** The language of the sentence read. */
  language: string;
  spec: ModelSpec | null;
  licence: string | null;
  size: number | null;
  jobId: number | null;
  state: 'testing' | 'failed' | 'done';
  error: string | null;
}

interface TestRow extends Omit<ModelTest, 'languages' | 'spec' | 'jobId'> {
  languages: string;
  spec: string | null;
  job_id: number | null;
}

const toTest = (r: TestRow): ModelTest => ({
  id: r.id,
  source: r.source,
  revision: r.revision,
  label: r.label,
  engine: r.engine,
  languages: JSON.parse(r.languages) as string[],
  language: r.language,
  spec: r.spec ? (JSON.parse(r.spec) as ModelSpec) : null,
  licence: r.licence,
  size: r.size,
  jobId: r.job_id,
  state: r.state,
  error: r.error,
});

export class TtsModelService {
  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
  ) {}

  /** The models offered (for one language, or all: Japanese's first), the defaults first. */
  list(language?: string): TtsModel[] {
    this.settleTests();
    const place = (m: TtsModel) =>
      (language || m.languages.includes('ja') ? 0 : 2) +
      ((language ? m.defaultFor.includes(language) : m.defaultFor.length > 0) ? 0 : 1);
    return (
      this.db
        .prepare('SELECT * FROM tts_models WHERE removed_at IS NULL ORDER BY added_at, id')
        .all() as ModelRow[]
    )
      .map(toModel)
      .filter((m) => !language || m.languages.includes(language))
      .sort((a, b) => place(a) - place(b));
  }

  /** Models removed from the list (the PC deletes their files). */
  removed(): Pick<TtsModel, 'source' | 'revision'>[] {
    this.settleTests();
    return this.db
      .prepare(
        `SELECT DISTINCT source, revision FROM (
           SELECT source, revision FROM tts_models WHERE removed_at IS NOT NULL
           UNION ALL SELECT source, revision FROM tts_model_tests WHERE state = 'failed') m
         WHERE NOT EXISTS (SELECT 1 FROM tts_models k WHERE k.removed_at IS NULL
             AND k.source = m.source AND k.revision = m.revision)
           AND NOT EXISTS (SELECT 1 FROM tts_model_tests t WHERE t.state = 'testing'
             AND t.source = m.source AND t.revision = m.revision)`,
      )
      .all() as Pick<TtsModel, 'source' | 'revision'>[];
  }

  get(id: number): TtsModel | null {
    const row = this.db.prepare('SELECT * FROM tts_models WHERE id = ?').get(id) as
      | ModelRow
      | undefined;
    return row ? toModel(row) : null;
  }

  /** The model to use for a language when none is chosen (one that copies a voice). */
  defaultModel(language: string): TtsModel | null {
    return this.list(language).find((m) => m.supportsClip !== false) ?? null;
  }

  /** The one in the list with this name, if any. */
  bySource(source: string): TtsModel | null {
    return this.list().find((m) => m.source === source) ?? null;
  }

  /** One that was in the list before and works: back as it was, without another test. */
  restore(source: string, language: string): TtsModel | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tts_models WHERE source = ? AND removed_at IS NOT NULL ORDER BY id DESC LIMIT 1`,
      )
      .get(source) as ModelRow | undefined;
    if (!row || !toModel(row).tested.includes(language)) return null;
    this.db.prepare('UPDATE tts_models SET removed_at = NULL WHERE id = ?').run(row.id);
    this.fillDefaults(row.id);
    return this.get(row.id);
  }

  /** Those taken off the list that work: they can be added again without another test. */
  formerly(): TtsModel[] {
    return (
      this.db
        .prepare('SELECT * FROM tts_models WHERE removed_at IS NOT NULL ORDER BY id DESC')
        .all() as ModelRow[]
    )
      .map(toModel)
      .filter((m) => m.tested.length > 0 && m.supportsClip !== false);
  }

  // ---------------------------------------------------------------- models being added

  startTest(t: Omit<ModelTest, 'id' | 'jobId' | 'state' | 'error'>): number {
    return Number(
      this.db
        .prepare(
          `INSERT INTO tts_model_tests (source, revision, label, engine, languages, language, spec,
             licence, size, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'testing', ?)`,
        )
        .run(
          t.source,
          t.revision,
          t.label,
          t.engine,
          JSON.stringify(t.languages),
          t.language,
          t.spec ? JSON.stringify(t.spec) : null,
          t.licence,
          t.size,
          this.now(),
        ).lastInsertRowid,
    );
  }

  setTestJob(id: number, jobId: number): void {
    this.db.prepare('UPDATE tts_model_tests SET job_id = ? WHERE id = ?').run(jobId, id);
  }

  dropTest(id: number): void {
    this.db.prepare('DELETE FROM tts_model_tests WHERE id = ?').run(id);
  }

  /** The user has seen a failed test, or stopped one: it is gone from Settings. */
  closeTest(id: number): void {
    this.db
      .prepare(
        `UPDATE tts_model_tests SET closed = 1, state = 'failed' WHERE id = ? AND state <> 'done'`,
      )
      .run(id);
  }

  /** The models being tested, and the failed ones the user hasn't seen off. */
  tests(): ModelTest[] {
    this.settleTests();
    return (
      this.db
        .prepare(`SELECT * FROM tts_model_tests WHERE closed = 0 AND state <> 'done' ORDER BY id`)
        .all() as TestRow[]
    ).map(toTest);
  }

  /** Tests whose job has ended: the model joins the list, or the reason is kept. */
  private settleTests(): void {
    const ended = this.db
      .prepare(
        `SELECT t.*, j.state AS job_state, j.error AS job_error FROM tts_model_tests t
         LEFT JOIN worker_jobs j ON j.id = t.job_id
         WHERE t.state = 'testing' AND t.job_id IS NOT NULL
           AND (j.id IS NULL OR j.state NOT IN ('queued', 'running'))`,
      )
      .all() as (TestRow & { job_state: string | null; job_error: string | null })[];
    for (const row of ended) {
      this.db.transaction(() => {
        if (row.job_state === 'done') this.join(toTest(row));
        this.db
          .prepare('UPDATE tts_model_tests SET state = ?, error = ?, closed = ? WHERE id = ?')
          .run(
            row.job_state === 'done' ? 'done' : 'failed',
            row.job_state === 'done' ? null : (row.job_error ?? 'The test was stopped'),
            row.job_state === 'cancelled' ? 1 : 0,
            row.id,
          );
      })();
    }
  }

  /** A tested model joins the list, or the one there gains the language. */
  private join(t: ModelTest): void {
    const union = (a: string[], b: string[]) => JSON.stringify([...new Set([...a, ...b])]);
    const row = this.db
      .prepare(
        'SELECT * FROM tts_models WHERE source = ? ORDER BY removed_at IS NULL DESC, id DESC',
      )
      .get(t.source) as ModelRow | undefined;
    const same = row && (row.removed_at === null || row.revision === t.revision) ? row : null;
    let id: number;
    if (same) {
      id = same.id;
      const had = toModel(same);
      this.db
        .prepare('UPDATE tts_models SET removed_at = NULL, languages = ?, tested = ? WHERE id = ?')
        .run(union(had.languages, t.languages), union(had.tested, [t.language]), id);
    } else {
      id = Number(
        this.db
          .prepare(
            `INSERT INTO tts_models (source, revision, label, added_at, engine, languages, tested,
               spec, licence, size, supports_clip, supports_description)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            t.source,
            t.revision,
            t.label,
            this.now(),
            t.engine,
            JSON.stringify(t.languages),
            JSON.stringify([t.language]),
            t.spec ? JSON.stringify(t.spec) : null,
            t.licence,
            t.size,
            t.engine === 'audiocpp' ? 1 : null,
            t.engine === 'audiocpp' ? 0 : null,
          ).lastInsertRowid,
      );
    }
    this.fillDefaults(id);
  }

  /** Makes a model the default of its languages that have none. */
  private fillDefaults(id: number): void {
    const model = this.get(id)!;
    if (model.supportsClip === false) return;
    const taken = new Set(
      (
        this.db.prepare('SELECT * FROM tts_models WHERE removed_at IS NULL').all() as ModelRow[]
      ).flatMap((m) => toModel(m).defaultFor),
    );
    for (const l of model.languages) if (!taken.has(l)) this.setDefault(id, l);
  }

  remove(id: number): boolean {
    const model = this.get(id);
    if (!model || model.removedAt !== null) return false;
    this.db.transaction(() => {
      this.db
        .prepare(`UPDATE tts_models SET removed_at = ?, default_for = '[]' WHERE id = ?`)
        .run(this.now(), id);
      for (const l of model.defaultFor) {
        const next = this.defaultModel(l);
        if (next) this.setDefault(next.id, l);
      }
    })();
    return true;
  }

  /** Makes it the default of a language it reads (none named: of every one). */
  setDefault(id: number, language?: string): boolean {
    const model = this.get(id);
    if (!model || model.removedAt !== null || model.supportsClip === false) return false;
    const taken = language ? [language] : model.languages;
    if (!taken.every((l) => model.languages.includes(l))) return false;
    const save = this.db.prepare('UPDATE tts_models SET default_for = ? WHERE id = ?');
    this.db.transaction(() => {
      const present = this.db.prepare('SELECT * FROM tts_models WHERE removed_at IS NULL');
      for (const m of (present.all() as ModelRow[]).map(toModel)) {
        const others = m.defaultFor.filter((l) => !taken.includes(l));
        save.run(JSON.stringify(m.id === id ? [...others, ...taken] : others), m.id);
      }
    })();
    return true;
  }

  /** What the PC found out on first use (whether the model takes descriptions / clips). */
  recordCapabilities(
    source: string,
    revision: string,
    caps: { description: boolean; clip: boolean },
  ) {
    this.db
      .prepare(
        `UPDATE tts_models SET supports_description = ?, supports_clip = ?
         WHERE source = ? AND revision = ?`,
      )
      .run(caps.description ? 1 : 0, caps.clip ? 1 : 0, source, revision);
  }
}
