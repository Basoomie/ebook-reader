/**
 * English books part A (english-library-plan.md 1.1, point 3): a rule set per language, the
 * AudioLibrary pattern of WP22a. A Calibre library's rule set follows the language the reader
 * records for it (ttsu.db libraries.language, read each time; never stored in the cleanup).
 *
 * `ja` is today's code: it only names what already exists (the same modules, keys, prompts and
 * versions, imported, never copied), so nothing about the Japanese libraries changes. `en` is
 * empty until parts C-F fill it. A library whose language has no rule set, or an empty one, gets
 * only what needs no language: stage 1 (identical files, proven by hash) and the safety checks
 * (the user's answer Q2 (a), 2026-12-03).
 */
import { GOLD_FILENAME } from '../stage2-gate';
import { STAGE3_RULES_VERSION } from '../stage3';
import { STAGE4_RULES_VERSION } from '../stage4/stage4-rules';
import { STAGE4_SPEC } from '../stage4/ai-prompt';
import { STAGE5_RULES_VERSION } from '../stage5/decide';
import { STAGE5_SPEC, STAGE5_PROMPT_VERSION } from '../stage5/prompt';
import { STAGE4_PROMPT_VERSION } from '../stage4/ai-prompt';
import { GENRE_LABELS_FILENAME } from '../stage5/step';
import { MANGA_LABELS_FILENAME } from '../format-gate';
import { CALIBRE_FETCH_SITES, ENGLISH_BOOK_FETCH_SITES } from '../settings';
import { JAPANESE_SCOPE } from './scope';

/** The stages that need a language's rules (stage 1 and the safety checks never do). */
export const LANGUAGE_STAGES = [2, 3, 4, 5] as const;

export interface LangRules {
  /** The language subtag this rule set is for. */
  code: string;
  /** The stages with rules (of LANGUAGE_STAGES); stage 1 runs in every library. */
  stages: readonly number[];
  /**
   * The one-time passes, Calibre's trash card and the new arrivals. Each was built on the
   * Japanese stages' results; a language without them gets none (Q2 (a)).
   */
  passes: boolean;
  arrivals: boolean;
  /** The gate and pause group ('' = Japanese, as before part A). */
  pauseScope: string;
  /** What the stages use, by name (null where the language has nothing yet). */
  ai: { stage4: string; stage5: string; prompt4: string; prompt5: string } | null;
  versions: { stage3: number; stage4: number; stage5: number } | null;
  labels: { books: string; manga: string; genres: string } | null;
  fetchSites: readonly string[];
  /**
   * English books part D: which stage 4 runs. 'ja' the Japanese analysis (stage4/analysis.ts),
   * 'en' the English lookups (stage4/en/analysis.ts), null none.
   */
  stage4: 'ja' | 'en' | null;
  /** Stages that run as Preview only under this rule set (On refused). */
  previewOnly: readonly number[];
  /** The stages the new arrivals run (a stage left out is passed by an arrivals run). */
  arrivalStages: readonly number[];
}

/** Japanese: today's code, keys, prompts and versions. */
export const JA_RULES: LangRules = {
  code: 'ja',
  stages: LANGUAGE_STAGES,
  passes: true,
  arrivals: true,
  pauseScope: JAPANESE_SCOPE,
  ai: {
    stage4: STAGE4_SPEC.stage,
    stage5: STAGE5_SPEC.stage,
    prompt4: STAGE4_PROMPT_VERSION,
    prompt5: STAGE5_PROMPT_VERSION,
  },
  versions: {
    stage3: STAGE3_RULES_VERSION,
    stage4: STAGE4_RULES_VERSION,
    stage5: STAGE5_RULES_VERSION,
  },
  labels: { books: GOLD_FILENAME, manga: MANGA_LABELS_FILENAME, genres: GENRE_LABELS_FILENAME },
  fetchSites: CALIBRE_FETCH_SITES,
  stage4: 'ja',
  previewOnly: [],
  arrivalStages: LANGUAGE_STAGES,
};

/**
 * English: stages 2 and 3 and the import (part C; the rules are in src/cleanup/en/, switched in
 * by stage2-lang.ts and stage3-lang.ts). Stages 4 and 5 and the passes come with parts D-F (their
 * keys will be their own: calibre4en, calibre5en, …).
 */
export const EN_RULES: LangRules = {
  code: 'en',
  // Part F: stage 5 (genres and tags, stage5/en/), after stage 4's AI check.
  stages: [2, 3, 4, 5],
  passes: false,
  arrivals: true,
  pauseScope: 'lang:en',
  ai: null,
  versions: null,
  labels: null,
  fetchSites: [...ENGLISH_BOOK_FETCH_SITES, 'ranobedb'],
  // Part D: stage 4's lookups and rules; part E: its AI check, and On after its spot check
  // (cleanup-service.ts setMode, stage4/en/write.ts).
  stage4: 'en',
  previewOnly: [],
  // Part I: the new arrivals run every stage for their own books, stages 4 and 5 through the
  // English stages (arrivals/run.ts enStage4Step, enAiStep, enStage5Step).
  arrivalStages: [2, 3, 4, 5],
};

/** A library without a language, or in a language without a rule set: stage 1 only. */
export const NO_RULES: LangRules = {
  code: '',
  stages: [],
  passes: false,
  arrivals: false,
  pauseScope: JAPANESE_SCOPE,
  ai: null,
  versions: null,
  labels: null,
  fetchSites: [],
  stage4: null,
  previewOnly: [],
  arrivalStages: [],
};

export const RULE_SETS: readonly LangRules[] = [JA_RULES, EN_RULES];

/** The language subtag of a tag as the reader stores it ('ja', 'en-GB' → 'en'); null for none. */
export function languageCode(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const code = tag.trim().toLowerCase().split(/[-_]/)[0];
  return code || null;
}

/** The rule set of a language tag (NO_RULES when there is none). */
export function rulesForLanguage(tag: string | null | undefined): LangRules {
  const code = languageCode(tag);
  return RULE_SETS.find((r) => r.code === code) ?? NO_RULES;
}

/** Whether a stage runs under a rule set (stage 1 always). */
export function hasStage(rules: LangRules, stage: number): boolean {
  return stage === 1 || rules.stages.includes(stage);
}

/** Whether the new arrivals run a stage under a rule set (stage 1 always). */
export function hasArrivalStage(rules: LangRules, stage: number): boolean {
  return stage === 1 || rules.arrivalStages.includes(stage);
}

/**
 * The words for a stage (or a pass) that a library's language has no rules for. `stages` are the
 * stages its rule set does have (none: the words of part A, unchanged).
 */
export function noRulesMessage(
  language: string | null,
  what = 'This stage',
  stages: readonly number[] = [],
): string {
  const name = language ? languageName(language) : null;
  const runs = stages.length
    ? `only stages ${[1, ...stages].join(', ').replace(/, (\d+)$/, ' and $1')} and the safety checks run in this library`
    : 'only stage 1 (identical files) and the safety checks run in this library';
  return name
    ? `${what} has no rules for ${name} books yet: ${runs}`
    : `${what} needs the library's language (set it in the reader): ${runs}`;
}

const listed = (ns: readonly number[]) => ns.join(', ').replace(/, (\d+)$/, ' and $1');

/**
 * English books part C: the note under a library whose rule set has some stages but not all
 * (English: stages 2 and 3 and the import; stages 4 and 5 and the passes come later). null for
 * a full rule set.
 */
export function partialRulesNote(language: string | null, rules: LangRules): string | null {
  const missing = [2, 3, 4, 5].filter((s) => !rules.stages.includes(s));
  if (missing.length === 0 || rules.stages.length === 0) return null;
  const name = language ? languageName(language) : 'these';
  const preview = rules.previewOnly.length
    ? ` (stage${rules.previewOnly.length > 1 ? 's' : ''} ${listed(rules.previewOnly)} as Preview only)`
    : '';
  const runs = `stages ${listed([1, ...rules.stages])}${preview}${rules.arrivals ? ', new arrivals' : ''} and the safety checks`;
  return `The cleanup has no rules for stage${missing.length > 1 ? 's' : ''} ${listed(missing)} of ${name} books yet: only ${runs} run in this library`;
}

function languageName(tag: string): string {
  const code = languageCode(tag);
  try {
    const n = new Intl.DisplayNames(['en'], { type: 'language' }).of(code ?? tag);
    if (n && n !== code) return n;
  } catch {
    // An unusual tag: shown as it is.
  }
  return tag;
}
