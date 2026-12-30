/**
 * English books part E: the AI check's gate on the labeled books (part B's 240 and the fresh
 * set, as part D's gate). Scored per field, right when applied:
 *   - `rules`: part D's decisions (as part D's gate scores them);
 *   - `ai`: the values after the AI check that would be applied (a field both models read
 *     otherwise goes to review: not applied), with the publisher the models agree on;
 *   - illustrators, format and edition kind on part B's labels (the fresh set has none).
 * And what the models' disagreements caught: of part D's values both models read otherwise, how
 * many the labels call wrong.
 *
 * The verdicts (on `ai`) pause a field below its bar like part D's gate; the publisher is always
 * paused (never proposed: the user, 2026-12-06), so are format and edition kind (decided and
 * kept, never proposed by stage 4).
 */
import path from 'node:path';
import type Database from 'better-sqlite3';
import { getSettings, stage4EnBar } from '../../settings';
import { listFieldPauses, pauseField, resumeField } from '../../stage2-gate';
import { loadEnLabels, type EnLabel } from '../../en/stage2-gate';
import { nameKeyEn } from '../../en/text';
import type { En4AiResult } from './ai-decide';
import {
  EN_FRESH_LABELS_FILENAME,
  EN_GOODREADS_WORKS_FILENAME,
  judgeField,
  loadGoodreadsWorks,
  scoreEn4,
  verdictsEn4,
  type En4FieldScore,
  type En4GateResult,
} from './gate';
import { EN_STAGE4_FIELDS, type EnDecisions, type EnStage4Field } from './rules';

export const EN4_AI_ONLY_FIELDS = ['illustrators', 'format', 'edition'] as const;

export interface En4AiGateResult {
  evaluatedAt: number;
  labeled: Record<string, number>;
  /** Labeled books the AI check decided (both models answered). */
  asked: number;
  rules: En4GateResult['sets'];
  ai: En4GateResult['sets'];
  /** Illustrators, format, edition kind and the models' publisher on part B's labels. */
  extra: Record<string, En4FieldScore>;
  /** Of part D's values both models read otherwise: how many the labels call right and wrong. */
  caught: Partial<Record<EnStage4Field, { right: number; wrong: number }>>;
  fields: En4GateResult['fields'] &
    Record<
      string,
      { ok: boolean; percent: number | null; bar: number; why: string | null; few?: boolean }
    >;
  misses: { id: string; set: string; field: string; got: unknown; want: unknown }[];
  error: string | null;
}

interface LabeledBook {
  id: string;
  set: string;
  label: EnLabel;
}

/** The labeled books in a library by Calibre uuid (part B's and the fresh set's). */
export function labeledEnBooks(
  db: Database.Database,
  libraryId: string,
  labelsFile: string | null,
): Map<string, LabeledBook> {
  const out = new Map<string, LabeledBook>();
  if (!labelsFile) return out;
  const find = db.prepare(
    `SELECT calibre_uuid FROM calibre_arrival_files INDEXED BY calibre_arrival_files_sha
     WHERE sha256 = ? AND calibre_uuid IS NOT NULL AND outcome IN ('added', 'better')`,
  );
  const inLib = db.prepare(
    `SELECT 1 FROM en4_books WHERE library_id = ? AND calibre_uuid = ? LIMIT 1`,
  );
  const root = path.dirname(path.dirname(labelsFile));
  const works = loadGoodreadsWorks(path.join(root, EN_GOODREADS_WORKS_FILENAME));
  for (const src of [
    { set: 'labels', file: labelsFile },
    { set: 'fresh', file: path.join(root, EN_FRESH_LABELS_FILENAME) },
  ]) {
    const { labels } = loadEnLabels(src.file);
    if (!labels) continue;
    for (const [sha, raw] of Object.entries(labels)) {
      const label =
        works[raw.id] && raw.goodreads_work === undefined
          ? { ...raw, goodreads_work: works[raw.id] }
          : raw;
      for (const r of find.all(sha) as { calibre_uuid: string }[]) {
        if (!inLib.get(libraryId, r.calibre_uuid)) continue;
        out.set(r.calibre_uuid, {
          id: label.id,
          set: src.set === 'fresh' ? 'fresh' : label.half,
          label,
        });
        break;
      }
    }
  }
  return out;
}

const keyOf = (l: readonly string[]) =>
  [...new Set(l.map((x) => nameKeyEn(x)).filter((x) => x))].sort().join('|');

/** Part B's edition words ("special") as the models answer them ("special edition"). */
const EDITION_OF: Record<string, string> = { special: 'special edition' };

/** The decisions applied after the AI check: part D's (version 2). */
export function appliedAfterAi(a: En4AiResult): EnDecisions {
  // Version 2: the AI check changes no decision (ai-decide.ts); the disagreements are scored as
  // "caught" only.
  return a.decisions;
}

export function scoreEn4Ai(
  books: readonly (LabeledBook & { rules: EnDecisions; ai: En4AiResult })[],
): Omit<En4AiGateResult, 'evaluatedAt' | 'fields' | 'error' | 'labeled'> {
  const rules = scoreEn4(books.map((b) => ({ ...b, decisions: b.rules }))).sets;
  const aiDec = books.map((b) => ({
    ...b,
    decisions: {
      ...appliedAfterAi(b.ai),
      publisher: b.ai.kept.publisher ? { publisher: b.ai.kept.publisher, from: 'ai' } : null,
    },
  }));
  const scored = scoreEn4(aiDec);
  const misses: En4AiGateResult['misses'] = scored.misses.map((m) => ({
    id: m.id,
    set: m.half,
    field: m.field,
    got: m.got,
    want: m.want,
  }));
  const extra: Record<string, En4FieldScore> = {};
  const add = (f: string, applied: boolean, right: boolean) => {
    const x = (extra[f] ??= { n: 0, applied: 0, right: 0, percent: null });
    x.n++;
    if (applied) x.applied++;
    if (applied && right) x.right++;
    x.percent = x.applied ? Math.round((1000 * x.right) / x.applied) / 10 : null;
  };
  const caught: En4AiGateResult['caught'] = {};
  let asked = 0;
  for (const b of books) {
    if ((b.ai as En4AiResult & { asked?: boolean }).asked) asked++;
    for (const f of Object.keys(b.ai.disagree) as EnStage4Field[]) {
      if (!(EN_STAGE4_FIELDS as readonly string[]).includes(f)) continue;
      const j = judgeField(f, b.rules, b.label, b.set !== 'fresh');
      if (!j || !j.applied) continue;
      const c = (caught[f] ??= { right: 0, wrong: 0 });
      if (j.right) c.right++;
      else c.wrong++;
    }
    if (b.set === 'fresh') continue;
    const l = b.label;
    const il = b.ai.kept.illustrators;
    if (
      !(Array.isArray(l.todo) && (l.todo as string[]).some((t) => t.startsWith('illustrators')))
    ) {
      const want = Array.isArray(l.illustrators) ? l.illustrators : [];
      // Applied: a non-empty list the models agree on (an empty one proposes nothing).
      if (il !== null && il.length) {
        const right = keyOf(il) === keyOf(want);
        add('illustrators', true, right);
        if (!right) misses.push({ id: b.id, set: b.set, field: 'illustrators', got: il, want });
      } else add('illustrators', false, false);
    }
    if (typeof l.format === 'string') {
      const got = b.ai.kept.format;
      const right = got === l.format;
      add('format', got !== null, right);
      if (got !== null && !right)
        misses.push({ id: b.id, set: b.set, field: 'format', got, want: l.format });
    }
    if (typeof l.edition === 'string') {
      const got = b.ai.kept.edition;
      const want = EDITION_OF[l.edition] ?? l.edition;
      const right = got === want;
      add('edition', got !== null, right);
      if (got !== null && !right)
        misses.push({ id: b.id, set: b.set, field: 'edition', got, want });
    }
  }
  return { asked, rules, ai: scored.sets, extra, caught, misses };
}

/** The AI check's gate of an English library: scores, verdicts and the field pauses. */
export function evaluateEn4AiGate(
  db: Database.Database,
  libraryId: string,
  labelsFile: string | null,
  now = Date.now(),
): En4AiGateResult {
  const settings = getSettings(db);
  const labeled = labeledEnBooks(db, libraryId, labelsFile);
  const get = db.prepare(
    `SELECT decision_json, ai_json FROM en4_books
     WHERE library_id = ? AND calibre_uuid = ? AND state = 'decided' AND ai_json IS NOT NULL`,
  );
  const books: (LabeledBook & { rules: EnDecisions; ai: En4AiResult })[] = [];
  const counts: Record<string, number> = {};
  for (const [uuid, b] of labeled) {
    const r = get.get(libraryId, uuid) as { decision_json: string; ai_json: string } | undefined;
    if (!r) continue;
    books.push({
      ...b,
      rules: JSON.parse(r.decision_json) as EnDecisions,
      ai: JSON.parse(r.ai_json) as En4AiResult,
    });
    counts[b.set] = (counts[b.set] ?? 0) + 1;
  }
  const s = scoreEn4Ai(books);
  const fields = verdictsEn4(s.ai['fresh+labels'] ?? {}, settings) as En4AiGateResult['fields'];
  // Never measured on enough books: held until they are, so not `few` (which makes no pause).
  const ilScore = s.extra.illustrators;
  const ilBar = stage4EnBar(settings, 'illustrators' as EnStage4Field);
  const ilOk =
    !!ilScore && ilScore.applied >= settings.gate.minBooks && (ilScore.percent ?? 0) >= ilBar;
  fields.illustrators = {
    ok: ilOk,
    percent: ilScore?.percent ?? null,
    bar: ilBar,
    why: ilOk
      ? null
      : !ilScore || ilScore.applied < settings.gate.minBooks
        ? `fewer than ${settings.gate.minBooks} labeled books have a value`
        : `${ilScore.percent} % right, below ${ilBar} %`,
  };
  const result: En4AiGateResult = {
    evaluatedAt: now,
    labeled: counts,
    ...s,
    misses: s.misses.slice(0, 300),
    fields,
    error: labelsFile ? null : 'No labeled-books file is set',
  };
  if (result.error) return result;
  const paused = new Map(listFieldPauses(db, libraryId, 4).map((p) => [p.field, p.reason]));
  for (const [f, v] of Object.entries(fields)) {
    if (!v || v.few) continue; // too few to judge: a pause it has stays, none is made
    if (!v.ok) pauseField(db, libraryId, 4, f, 'gate', v.why, now);
    else if (paused.get(f) === 'gate') resumeField(db, libraryId, 4, f);
  }
  return result;
}
