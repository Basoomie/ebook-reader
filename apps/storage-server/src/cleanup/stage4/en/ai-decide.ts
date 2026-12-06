/**
 * English books part E: the AI check's decisions for one English book (pure). Setup E per field
 * (ai-decide/combine.ts, the Japanese stage 4's rules), then the changes through part D's change
 * guard (analysis.ts changesOf), so no change is made automatic that part D's guard would not
 * make automatic (zero regressions).
 *
 * The rules' value of a field is part D's decision (automatic where part D has one).
 *
 * Measured at stop 1 (2026-12-06, the 240 + 120 labeled books, both pairs), the AI check changes
 * no proposal (version 2):
 *   - Part D's changes stay exactly as part D made them. Where both models read another value
 *     the reading is kept as a note (`disagree`), never a demotion: it moved 12 changes to review,
 *     every one right or unlabeled, and caught no wrong one.
 *   - A field part D left open is never filled from the models: their series fills were mostly
 *     imprint lines (Dover Books on Mathematics, Wiley Trading) or another series.
 *   - Part D's review items are never settled by the models agreeing: both pairs agreed with a
 *     wrong author list (H045).
 *   - Illustrators: decided and kept, never proposed (9 of 17 right: cover designers; one wrong
 *     list was backed by a record's credit).
 *   - Format and edition kind: decided and kept (ai_values), never proposed (part F reads them).
 *   - Publisher: decided and scored, never proposed (the user, 2026-12-06).
 */
import { answerOf, combineE, combineUpgrade, type UpgradeDesign } from '../../ai-decide/combine';
import type { FieldDecision, RulesValue } from '../../ai-decide/types';
import type { DecisionRow } from '../../ai-decide/values';
import { nameKeyEn } from '../../en/text';
import { EN4_AI_FIELDS, type EnNumberAi, type EnSeriesAi } from './ai-prompt';
import type { CalibreNow, En4Change, En4ChangeField } from './analysis';
import { changesOf } from './analysis';
import type { EnBookFacts, EnDecisions, EnHeard } from './rules';

/** Raised when these rules change (the books are decided again from their stored answers). */
export const EN4_AI_DECIDE_VERSION = 2;

/** Roles a record names for the art made for a book. */
const ART_ROLE = /illustrat|artist|cover|pictures|drawings|art\b/i;

/** The people the right records credit for the art (the rules' illustrators; never automatic alone). */
export function creditedIllustrators(heard: readonly EnHeard[]): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of heard)
    for (const c of h.record.credits ?? [])
      if (ART_ROLE.test(c.role) && !/author/i.test(c.role)) {
        const k = nameKeyEn(c.name);
        if (k && !seen.has(k)) {
          seen.add(k);
          out.push(c.name);
        }
      }
  return out.length ? out : null;
}

export interface En4Answers {
  primary: Record<string, unknown> | null;
  secondary: Record<string, unknown> | null;
}

/** The decision of every field (setup E, or an upgrade's) and the values the step keeps. */
export interface En4AiOutcome {
  t: FieldDecision<string>;
  au: FieldDecision<string[]>;
  il: FieldDecision<string[]>;
  se: FieldDecision<EnSeriesAi>;
  ix: FieldDecision<EnNumberAi>;
  fmt: FieldDecision<string>;
  ed: FieldDecision<string>;
  pub: FieldDecision<string>;
  rules: Record<string, RulesValue<unknown>>;
  primary: Record<string, unknown>;
  secondary: Record<string, unknown>;
  /** Model strings left out by the never-invent check. */
  invented: number;
}

type Key = keyof typeof EN4_AI_FIELDS;
const KEYS: Key[] = ['t', 'au', 'il', 'se', 'ix', 'fmt', 'ed', 'pub'];

/** The rules' values of the fields (part D's decisions; the records' art credits). */
export function en4RulesValues(
  d: EnDecisions,
  heard: readonly EnHeard[],
): Record<Key, RulesValue<unknown>> {
  const open = { value: null, auto: false, reason: null };
  const il = creditedIllustrators(heard);
  return {
    t: d.title ? { value: d.title.title, auto: true, reason: null } : open,
    au: d.authors ? { value: d.authors.authors, auto: true, reason: null } : open,
    il: il ? { value: il, auto: false, reason: null } : open,
    se: d.series ? { value: { name: d.series.name }, auto: true, reason: null } : open,
    ix: d.series ? { value: { n: d.series.number }, auto: true, reason: null } : open,
    fmt: open,
    ed: open,
    pub: d.publisher ? { value: d.publisher.publisher, auto: false, reason: null } : open,
  };
}

/** Setup E (or an upgrade when `strong` is given) for one book. */
export function decideEn4Ai(
  d: EnDecisions,
  heard: readonly EnHeard[],
  cheap: En4Answers,
  evidence: string,
  strong?: { design: UpgradeDesign; answers: En4Answers },
): En4AiOutcome {
  const rules = en4RulesValues(d, heard);
  let invented = 0;
  const primary: Record<string, unknown> = {};
  const secondary: Record<string, unknown> = {};
  const out = { rules, primary, secondary } as unknown as En4AiOutcome;
  for (const k of KEYS) {
    const field = EN4_AI_FIELDS[k] as Parameters<typeof answerOf>[0];
    const a = answerOf(field, cheap.primary, evidence);
    const b = answerOf(field, cheap.secondary, evidence);
    invented += (a.invented ? 1 : 0) + (b.invented ? 1 : 0);
    primary[k] = a.value;
    secondary[k] = b.value;
    let dec: FieldDecision<unknown>;
    if (strong) {
      const sa = answerOf(field, strong.answers.primary, evidence);
      const sb = answerOf(field, strong.answers.secondary, evidence);
      invented += (sa.invented ? 1 : 0) + (sb.invented ? 1 : 0);
      dec = combineUpgrade(
        strong.design,
        field,
        rules[k],
        { primary: a.value, secondary: b.value },
        { primary: sa.value, secondary: sb.value },
      );
    } else dec = combineE(field, rules[k], a.value, b.value);
    (out as unknown as Record<string, unknown>)[k] = dec;
  }
  out.invented = invented;
  return out;
}

/** The rows ai_values keeps (ai-decide/values.ts). */
export function en4DecisionRows(
  itemKey: string,
  o: En4AiOutcome,
  evidenceHash: string | null,
): DecisionRow[] {
  return KEYS.map((k) => {
    const r = o.rules[k];
    return {
      itemKey,
      field: EN4_AI_FIELDS[k].name,
      decision: o[k] as FieldDecision,
      rules: r.value === null ? null : { value: r.value, auto: r.auto },
      primary: o.primary[k],
      secondary: o.secondary[k],
      evidenceHash,
    };
  });
}

const agreed = <V>(x: FieldDecision<V>) =>
  !x.flagged && (x.source === 'both_models' || x.source === 'upgrade_models');

/** What the models said of a field part D decided: 'agree' (or one can't tell), 'disagree'. */
export type En4Verdict = 'agree' | 'disagree' | 'open';

export interface En4AiResult {
  /** The decisions after the AI check: part D's, unchanged. */
  decisions: EnDecisions;
  /** Part D's fields both models read otherwise (a note; the changes are unchanged). */
  disagree: Partial<Record<En4ChangeField, string>>;
  /** The changes against Calibre: exactly part D's. */
  changes: En4Change[];
  /** The values kept for later parts and the scores (never proposed). */
  kept: {
    illustrators: string[] | null;
    format: string | null;
    edition: string | null;
    publisher: string | null;
  };
}

const listText = (l: readonly string[]) => l.join(' & ');

/** The decisions and changes of a book after the AI check. */
export function en4AiChanges(
  d: EnDecisions,
  o: En4AiOutcome,
  now: CalibreNow & { illustrators: string[] | null },
  yours: ReadonlySet<string>,
  book: Pick<EnBookFacts, 'people' | 'pages'> | null,
): En4AiResult {
  const disagree: Partial<Record<En4ChangeField, string>> = {};
  // A field part D decided is automatic for the rules: setup E flags it only where both models
  // read another value (an upgrade: where the stronger pair doesn't settle it either). Kept as a
  // note only.
  if (d.title && o.t.flagged)
    disagree.title = `both models read another title: ${String(o.t.value)}`;
  if (d.authors && o.au.flagged)
    disagree.authors = `both models read other authors: ${listText(o.au.value ?? [])}`;
  if (d.series && (o.se.flagged || o.ix.flagged)) {
    const name = (o.se.value as EnSeriesAi | null)?.name ?? null;
    const n = (o.ix.value as EnNumberAi | null)?.n ?? null;
    disagree.series = name
      ? `both models read another series: ${name}${n !== null ? ` [${n}]` : ''}`
      : 'both models read no series';
  }
  const out = d;
  const changes = changesOf(d, now, yours, book);
  return {
    decisions: out,
    disagree,
    changes,
    kept: {
      illustrators: agreed(o.il) ? (o.il.value ?? []) : null,
      format: agreed(o.fmt) ? o.fmt.value : null,
      edition: agreed(o.ed) ? o.ed.value : null,
      publisher: agreed(o.pub) ? o.pub.value : null,
    },
  };
}
