/**
 * English books part D: the English stage 4's gate on the labeled books (english/books.json,
 * part B's 240, keyed by the file's SHA-256; and the fresh blind set english/fresh.json when it
 * is there). Per field: how often the decided value is right where the pass gives one ("right
 * when applied"), against the field's bar (settings gate.stage4EnPercent, else the shared bar).
 * A field below its bar, or with too few labeled books, is paused alone (reason 'gate', shared by
 * the English libraries); the publisher is always paused (Q23: the printed imprint can't reach
 * its bar, so no publisher is proposed).
 *
 * A label's field is left out where the label says it is not settled (`todo` names it,
 * `isbn_unknown`).
 */
import path from 'node:path';
import type Database from 'better-sqlite3';
import { getSettings, stage4EnBar, type CleanupSettings } from '../../settings';
import { listFieldPauses, pauseField, resumeField } from '../../stage2-gate';
import { loadEnLabels, titleRightEn, type EnLabel } from '../../en/stage2-gate';
import { nameKeyEn, normEn } from '../../en/text';
import { to13 } from './parse';
import {
  cleanSeriesName,
  EN_STAGE4_FIELDS,
  sq,
  type EnDecisions,
  type EnStage4Field,
} from './rules';
import { readChecked } from '../../measuring';

export const EN_FRESH_LABELS_FILENAME = 'english/fresh.json';
/**
 * The Goodreads works of part B's labeled ids ({ label id: work id }), read from each label id's
 * page (part B's grwork.txt, and two pages read once by hand). Part B's labels hold one edition's
 * id; any edition of the same work counts (part B's decision), so the gate compares the works.
 */
export const EN_GOODREADS_WORKS_FILENAME = 'english/goodreads-works.json';

/** The works file (missing or unreadable: none). */
export function loadGoodreadsWorks(file: string): Record<string, string> {
  try {
    const raw = JSON.parse(readChecked(file)) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>))
      if (typeof v === 'string' || typeof v === 'number') out[k] = String(v);
    return out;
  } catch {
    return {};
  }
}

export interface En4FieldScore {
  /** Labeled books in the library with this field settled in the label. */
  n: number;
  /** Of those, where the pass gives a value. */
  applied: number;
  right: number;
  /** right / applied, in %, one decimal (null with nothing applied). */
  percent: number | null;
}

export interface En4Miss {
  id: string;
  half: string;
  field: EnStage4Field;
  got: unknown;
  want: unknown;
}

export interface En4GateResult {
  evaluatedAt: number;
  /** Labeled books found in the library, per set. */
  labeled: Record<string, number>;
  /** Scores per set ('build', 'held', 'fresh') and all part B's together ('labels'). */
  sets: Record<string, Partial<Record<EnStage4Field, En4FieldScore>>>;
  /** The verdict per field (on part B's labels and the fresh set together). */
  fields: Partial<
    Record<
      EnStage4Field,
      { ok: boolean; percent: number | null; bar: number; why: string | null; few?: boolean }
    >
  >;
  misses: En4Miss[];
  error: string | null;
}

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [];

/** Whether a label leaves a field open ("todo" names it). */
function open(l: EnLabel, keys: readonly string[]): boolean {
  const todo = asList(l.todo);
  return todo.some((t) => keys.some((k) => t === k || t.startsWith(`${k} `)));
}

const LABEL_KEYS: Record<EnStage4Field, string[]> = {
  title: ['title'],
  authors: ['authors'],
  series: ['series', 'number'],
  isbn: ['isbn_ebook', 'isbn_print', 'isbn'],
  publisher: ['publisher'],
  asin: ['kindle_asin'],
  goodreads: ['goodreads'],
};

const numText = (n: unknown): string | null => {
  if (n === null || n === undefined || n === '') return null;
  const x = Number(n);
  return Number.isFinite(x) ? String(x) : String(n);
};

/**
 * One field of one book: null when the label leaves it out; else whether the pass gave a value
 * and whether it is right. A label without a value (no series, no Kindle edition) makes any value
 * wrong, except where `idsLabeledOnly`: part B's labels name a Kindle ASIN or a Goodreads id only
 * where the file named one, so there an empty one leaves the field out (part B's own scoring:
 * "only books with a labeled id count", english-library-b-stop2.md 4.2).
 */
export function judgeField(
  field: EnStage4Field,
  d: EnDecisions,
  l: EnLabel,
  idsLabeledOnly = false,
): { applied: boolean; right: boolean; got: unknown; want: unknown } | null {
  if (open(l, LABEL_KEYS[field])) return null;
  if (idsLabeledOnly && field === 'asin' && !l.kindle_asin && !asList(l.kindle_asin_alt).length)
    return null;
  if (idsLabeledOnly && field === 'goodreads' && !l.goodreads && !asList(l.goodreads_alt).length)
    return null;
  switch (field) {
    case 'title': {
      const got = d.title?.title ?? null;
      return { applied: got !== null, right: titleRightEn(got, l), got, want: l.title };
    }
    case 'authors': {
      const got = d.authors?.authors ?? null;
      const key = (xs: readonly string[]) =>
        [...new Set(xs.map((x) => nameKeyEn(x)))].sort().join('|');
      const wants = [l.authors, asList(l.authors_alt)].filter((x) => x.length > 0);
      return {
        applied: got !== null,
        right: !!got && wants.some((w) => key(w) === key(got)),
        got,
        want: l.authors,
      };
    }
    case 'series': {
      const name = typeof l.series === 'string' && l.series !== '' ? l.series : null;
      const names = [name, ...asList(l.series_alt)].filter((x): x is string => !!x);
      const nums = [numText(l.number), ...asList(l.number_alt).map(numText)];
      const got = d.series;
      if (!got) return { applied: false, right: false, got: null, want: name };
      const right =
        names.length > 0 &&
        names.some((n) => sq(cleanSeriesName(n)) === sq(cleanSeriesName(got.name))) &&
        nums.includes(got.number === null ? null : String(got.number));
      return {
        applied: true,
        right,
        got: `${got.name} [${got.number ?? ''}]`,
        want: name ? `${name} [${l.number ?? ''}]` : null,
      };
    }
    case 'isbn': {
      if (l.isbn_unknown) return null;
      const want = [...asList(l.isbn_ebook), ...asList(l.isbn_print)].map((x) => to13(x));
      const got = d.isbn?.isbn ?? null;
      return { applied: got !== null, right: !!got && want.includes(to13(got)), got, want };
    }
    case 'publisher': {
      const want = [l.publisher, ...asList(l.publisher_alt)].filter(
        (x): x is string => typeof x === 'string' && x !== '',
      );
      const got = d.publisher?.publisher ?? null;
      return {
        applied: got !== null,
        right: !!got && want.some((w) => normEn(w) === normEn(got)),
        got,
        want: l.publisher ?? null,
      };
    }
    case 'asin': {
      // kindle_asin_alt: another listing of the same Kindle edition (Amazon lists some twice).
      const want = typeof l.kindle_asin === 'string' ? l.kindle_asin : null;
      const wants = [want, ...asList(l.kindle_asin_alt)].filter((x): x is string => !!x);
      const got = d.asin?.asin ?? null;
      return { applied: got !== null, right: !!got && wants.includes(got), got, want };
    }
    case 'goodreads': {
      // Any edition of the same work counts (part B's decision): goodreads_alt lists the work's
      // other edition pages; goodreads_work is the work itself (read from the label's page).
      const want = l.goodreads === null || l.goodreads === undefined ? null : String(l.goodreads);
      const lead = (s: string) => (/^\d+/.exec(s) ?? [s])[0];
      const wants = [...(want === null ? [] : [want]), ...asList(l.goodreads_alt)].map(lead);
      const got = d.goodreads?.id ?? null;
      const work =
        l.goodreads_work === null || l.goodreads_work === undefined
          ? null
          : String(l.goodreads_work);
      return {
        applied: got !== null,
        right:
          !!got && (wants.includes(lead(got)) || (work !== null && d.goodreads?.work === work)),
        got,
        want,
      };
    }
  }
}

/** The scores of labeled books' decisions, per set. */
export function scoreEn4(
  books: readonly { id: string; set: string; label: EnLabel; decisions: EnDecisions }[],
): { sets: En4GateResult['sets']; misses: En4Miss[] } {
  const sets: En4GateResult['sets'] = {};
  const misses: En4Miss[] = [];
  const add = (set: string, f: EnStage4Field, applied: boolean, right: boolean) => {
    const s = (sets[set] ??= {});
    const x = (s[f] ??= { n: 0, applied: 0, right: 0, percent: null });
    x.n += 1;
    if (applied) x.applied += 1;
    if (applied && right) x.right += 1;
    x.percent = x.applied > 0 ? Math.round((1000 * x.right) / x.applied) / 10 : null;
  };
  for (const b of books) {
    for (const f of EN_STAGE4_FIELDS) {
      const j = judgeField(f, b.decisions, b.label, b.set !== 'fresh');
      if (!j) continue;
      const into = [b.set, ...(b.set === 'fresh' ? [] : ['labels']), 'fresh+labels'];
      for (const set of into) add(set, f, j.applied, j.right);
      if (j.applied && !j.right)
        misses.push({ id: b.id, half: b.set, field: f, got: j.got, want: j.want });
    }
  }
  return { sets, misses };
}

/** The verdicts per field from the scores of every labeled book (part B's and the fresh set). */
export function verdictsEn4(
  all: Partial<Record<EnStage4Field, En4FieldScore>>,
  settings: CleanupSettings,
): En4GateResult['fields'] {
  const out: En4GateResult['fields'] = {};
  for (const f of EN_STAGE4_FIELDS) {
    const s = all[f];
    const bar = stage4EnBar(settings, f);
    if (f === 'publisher') {
      out[f] = {
        ok: false,
        percent: s?.percent ?? null,
        bar,
        why: 'the printed imprint can not reach its bar: no publisher is proposed',
      };
      continue;
    }
    if (!s || s.applied < settings.gate.minBooks) {
      out[f] = {
        ok: false,
        percent: s?.percent ?? null,
        bar,
        why: `fewer than ${settings.gate.minBooks} labeled books have a value`,
        few: true,
      };
      continue;
    }
    const ok = s.percent !== null && s.percent >= bar;
    out[f] = {
      ok,
      percent: s.percent,
      bar,
      why: ok ? null : `${s.percent} % right, below ${bar} %`,
    };
  }
  return out;
}

/**
 * The gate of an English library's stage 4: scores, verdicts, and the field pauses (a field below
 * its bar paused; a field this gate paused that now passes resumed; any other pause left alone).
 */
export function evaluateEn4Gate(
  db: Database.Database,
  libraryId: string,
  labelsFile: string | null,
  now = Date.now(),
): En4GateResult {
  const settings = getSettings(db);
  const result: En4GateResult = {
    evaluatedAt: now,
    labeled: {},
    sets: {},
    fields: {},
    misses: [],
    error: null,
  };
  const sources: { set: 'labels' | 'fresh'; file: string }[] = !labelsFile
    ? []
    : [
        { set: 'labels', file: labelsFile },
        {
          set: 'fresh',
          file: path.join(path.dirname(path.dirname(labelsFile)), EN_FRESH_LABELS_FILENAME),
        },
      ];
  const find = db.prepare(
    `SELECT calibre_uuid FROM calibre_arrival_files INDEXED BY calibre_arrival_files_sha
     WHERE sha256 = ? AND calibre_uuid IS NOT NULL AND outcome IN ('added', 'better')`,
  );
  const decided = db.prepare(
    `SELECT decision_json FROM en4_books WHERE library_id = ? AND calibre_uuid = ? AND state = 'decided'`,
  );
  const books: { id: string; set: string; label: EnLabel; decisions: EnDecisions }[] = [];
  const works = labelsFile
    ? loadGoodreadsWorks(
        path.join(path.dirname(path.dirname(labelsFile)), EN_GOODREADS_WORKS_FILENAME),
      )
    : {};
  for (const src of sources) {
    const { labels, error, missing } = loadEnLabels(src.file);
    if (!labels) {
      if (src.set === 'labels' && !missing) result.error = error;
      continue;
    }
    for (const [sha, raw] of Object.entries(labels)) {
      const label =
        works[raw.id] && raw.goodreads_work === undefined
          ? { ...raw, goodreads_work: works[raw.id] }
          : raw;
      for (const r of find.all(sha) as { calibre_uuid: string }[]) {
        const d = decided.get(libraryId, r.calibre_uuid) as { decision_json: string } | undefined;
        if (!d) continue;
        const set = src.set === 'fresh' ? 'fresh' : label.half;
        books.push({
          id: label.id,
          set,
          label,
          decisions: JSON.parse(d.decision_json) as EnDecisions,
        });
        result.labeled[set] = (result.labeled[set] ?? 0) + 1;
        break;
      }
    }
  }
  const { sets, misses } = scoreEn4(books);
  result.sets = sets;
  result.misses = misses.slice(0, 300);
  result.fields = verdictsEn4(sets['fresh+labels'] ?? {}, settings);
  if (result.error) return result;
  const paused = new Map(listFieldPauses(db, libraryId, 4).map((p) => [p.field, p.reason]));
  for (const f of EN_STAGE4_FIELDS) {
    const v = result.fields[f];
    // Too few to judge says nothing about the field: a pause it has stays, none is made.
    if (!v || v.few) continue;
    if (!v.ok) pauseField(db, libraryId, 4, f, 'gate', v.why, now);
    else if (paused.get(f) === 'gate') resumeField(db, libraryId, 4, f);
  }
  return result;
}
