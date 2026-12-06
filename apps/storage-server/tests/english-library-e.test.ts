/**
 * English books part E: stage 4's AI check for English books (stage4/en/ai-*.ts). Pure parts:
 * the prompt and its keys, the answer, the evidence, the decisions through part D's change guard,
 * the illustrators and the gate's scores.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, MODEL_TASKS } from '../src/cleanup/settings';
import { STAGE4_SPEC, STAGE4_PROMPT_VERSION } from '../src/cleanup/stage4/ai-prompt';
import {
  EN4_AI_STAGE,
  EN4_PAGES_CHARS,
  EN4_SPEC,
  en4Evidence,
  en4EvidenceText,
  en4UserText,
  parseEn4Answer,
} from '../src/cleanup/stage4/en/ai-prompt';
import {
  creditedIllustrators,
  decideEn4Ai,
  en4AiChanges,
  en4DecisionRows,
} from '../src/cleanup/stage4/en/ai-decide';
import { appliedAfterAi, scoreEn4Ai } from '../src/cleanup/stage4/en/ai-gate';
import {
  EN_STAGE4_RULES_VERSION,
  type EnDecisions,
  type EnHeard,
} from '../src/cleanup/stage4/en/rules';
import type { EnInputs } from '../src/cleanup/stage4/en/inputs';
import type { EnRecord } from '../src/cleanup/stage4/en/parse';
import type { EnLabel } from '../src/cleanup/en/stage2-gate';

const record = (over: Partial<EnRecord>): EnRecord => ({
  source: 'goodreads',
  title: 'The Way of Kings',
  authors: ['Brandon Sanderson'],
  publisher: 'Tor Books',
  isbns: [],
  series: 'The Stormlight Archive',
  number: '1',
  asin: '',
  goodreads: '',
  format: 'Kindle Edition',
  edition: true,
  ...over,
});

const inputs = (
  pages: string[] = ['THE WAY OF KINGS\nBrandon Sanderson\nIllustrations by Isaac Stewart'],
): EnInputs =>
  ({
    facts: {
      titles: ['The Way of Kings'],
      people: ['Brandon Sanderson'],
      printed: null,
      fileTitle: 'The Way of Kings',
      fileAuthors: ['Brandon Sanderson'],
      fileRoles: true,
      fileIsbns: [],
      fileAsin: null,
      fileSeries: null,
      filePublishers: ['Tor Books'],
      pages,
    },
  }) as unknown as EnInputs;

const d: EnDecisions = {
  title: { title: 'The Way of Kings', from: 'goodreads' },
  authors: { authors: ['Brandon Sanderson'], from: 'goodreads' },
  series: { name: 'The Stormlight Archive', number: 1, from: 'goodreads' },
  isbn: null,
  publisher: { publisher: 'Tor Books', from: 'goodreads' },
  asin: null,
  goodreads: null,
};

const calibre = {
  title: 'Way of Kings, The',
  authors: ['Brandon Sanderson'],
  series: null as string | null,
  seriesIndex: null as number | null,
  publisher: null as string | null,
  identifiers: {} as Record<string, string>,
  illustrators: [] as string[] | null,
};

const heard: EnHeard[] = [
  {
    record: record({
      credits: [
        { name: 'Brandon Sanderson', role: 'Author' },
        { name: 'Isaac Stewart', role: 'Illustrator' },
      ],
      categories: ['Fantasy', 'Epic Fantasy'],
    }),
    via: 'isbn',
  },
];

const evidenceOf = (pages?: string[]) =>
  en4Evidence({
    inputs: inputs(pages),
    heard,
    calibre,
    creators: [{ name: 'Brandon Sanderson', role: 'aut' }],
    text: { chars: 2_000_000, images: 40 },
  });

const answer = (over: Record<string, unknown> = {}) => ({
  title: 'The Way of Kings',
  authors: ['Brandon Sanderson'],
  illustrators: ['Isaac Stewart'],
  series: 'The Stormlight Archive',
  series_index: 1,
  format: 'novel',
  edition_kind: 'full',
  publisher: 'Tor Books',
  confidence: {},
  ...over,
});

describe('English books part E: its own stage, prompt and tasks', () => {
  it('asks under calibre4en with the stage4en.* tasks, nothing of the Japanese stage 4 changed', () => {
    expect(EN4_SPEC.stage).toBe(EN4_AI_STAGE);
    expect(EN4_AI_STAGE).toBe('calibre4en');
    expect(EN4_SPEC.stage).not.toBe(STAGE4_SPEC.stage);
    expect(EN4_SPEC.promptVersion).not.toBe(STAGE4_PROMPT_VERSION);
    expect(Object.values(EN4_SPEC.tasks)).toEqual([
      'stage4en.primary',
      'stage4en.secondary',
      'stage4en.upgradePrimary',
      'stage4en.upgradeSecondary',
    ]);
    for (const t of Object.values(EN4_SPEC.tasks)) expect(MODEL_TASKS).toContain(t);
    expect(STAGE4_SPEC.stage).toBe('calibre4');
    expect(Object.values(STAGE4_SPEC.tasks)).toEqual([
      'stage4.primary',
      'stage4.secondary',
      'stage4.upgradePrimary',
      'stage4.upgradeSecondary',
    ]);
    expect(DEFAULT_SETTINGS.models['stage4en.primary']).toBe('claude-haiku-5-5');
    expect(DEFAULT_SETTINGS.models['stage4en.secondary']).toBe('gpt-6-luna');
    expect(DEFAULT_SETTINGS.models['stage4en.upgradePrimary']).toBe('claude-sonnet-5-5');
    expect(DEFAULT_SETTINGS.models['stage4en.upgradeSecondary']).toBe('gpt-6.1-sol');
    expect(EN_STAGE4_RULES_VERSION).toBe(3);
  });
});

describe('English books part E: the evidence and the answer', () => {
  it('shows the records with each person’s role and the store’s categories', () => {
    const t = en4UserText(evidenceOf());
    expect(t).toContain('Isaac Stewart (Illustrator)');
    expect(t).toContain('categories: Fantasy > Epic Fantasy');
    expect(t).toContain("by the book's ISBN");
    expect(t).toContain('Brandon Sanderson (aut)');
    expect(t).toContain('text characters: 2000000, images: 40');
  });

  it('keeps the pages to their limit', () => {
    const long = 'x'.repeat(4000);
    const e = evidenceOf([long, long, long]);
    expect(e.pages.length).toBeLessThanOrEqual(EN4_PAGES_CHARS);
  });

  it('reads a valid answer and leaves out what the schema doesn’t allow', () => {
    const a = parseEn4Answer(answer({ format: 'poetry', series_index: '2.5' }));
    expect(a?.format).toBeNull();
    expect(a?.series_index).toBe(2.5);
    expect(parseEn4Answer({ authors: [] })).toBeNull();
    expect(parseEn4Answer(null)).toBeNull();
  });
});

describe('English books part E: the decisions', () => {
  const text = en4EvidenceText(evidenceOf());

  it('leaves part D’s changes as they are when both models agree', () => {
    const o = decideEn4Ai(d, heard, { primary: answer(), secondary: answer() }, text);
    const r = en4AiChanges(d, o, calibre, new Set(), inputs().facts);
    expect(r.disagree).toEqual({});
    const fields = r.changes.map((c) => c.field);
    expect(fields).toContain('series');
    expect(fields).not.toContain('publisher');
    // Illustrators: Calibre has none, both models agree and the record credits the art.
    const il = r.changes.find((c) => c.field === 'illustrators');
    expect(il).toMatchObject({ new: 'Isaac Stewart', review: false });
    expect(r.kept).toEqual({
      illustrators: ['Isaac Stewart'],
      format: 'novel',
      edition: 'full',
      publisher: 'Tor Books',
    });
  });

  it('sends part D’s change to review where both models read otherwise, never proposing theirs', () => {
    const other = answer({ title: 'Brandon Sanderson' });
    const now = { ...calibre, title: 'Way of Kings' };
    const o = decideEn4Ai(d, heard, { primary: other, secondary: other }, text);
    const r = en4AiChanges(d, o, now, new Set(), inputs().facts);
    expect(r.disagree.title).toMatch(/both models read another title/);
    const t = r.changes.find((c) => c.field === 'title');
    if (t) {
      expect(t.review).toBe(true);
      expect(t.new).toBe('The Way of Kings');
    }
    expect(r.decisions.title?.title).toBe('The Way of Kings');
  });

  it('fills a series part D left open only where both models agree, through the guard', () => {
    const open: EnDecisions = { ...d, series: null };
    const agree = decideEn4Ai(open, heard, { primary: answer(), secondary: answer() }, text);
    const r = en4AiChanges(open, agree, calibre, new Set(), inputs().facts);
    expect(r.decisions.series).toEqual({ name: 'The Stormlight Archive', number: 1, from: 'ai' });
    expect(r.changes.some((c) => c.field === 'series')).toBe(true);
    const split = decideEn4Ai(
      open,
      heard,
      { primary: answer(), secondary: answer({ series_index: 2 }) },
      text,
    );
    expect(
      en4AiChanges(open, split, calibre, new Set(), inputs().facts).decisions.series,
    ).toBeNull();
  });

  it('never takes a value that is not in the evidence', () => {
    const open: EnDecisions = { ...d, series: null };
    const made = answer({ series: 'Cosmere Chronicles' });
    const o = decideEn4Ai(open, heard, { primary: made, secondary: made }, text);
    expect(o.invented).toBe(2);
    expect(en4AiChanges(open, o, calibre, new Set(), inputs().facts).decisions.series).toBeNull();
  });

  it('proposes illustrators only where Calibre has none and they are not yours; review unless credited', () => {
    const noCredit: EnHeard[] = [{ record: record({}), via: 'isbn' }];
    expect(creditedIllustrators(noCredit)).toBeNull();
    expect(creditedIllustrators(heard)).toEqual(['Isaac Stewart']);
    const o = decideEn4Ai(d, noCredit, { primary: answer(), secondary: answer() }, text);
    const il = (now: typeof calibre, yours = new Set<string>()) =>
      en4AiChanges(d, o, now, yours, inputs().facts).changes.find(
        (c) => c.field === 'illustrators',
      );
    expect(il(calibre)).toMatchObject({ review: true });
    expect(il({ ...calibre, illustrators: ['Someone'] })).toBeUndefined();
    expect(il({ ...calibre, illustrators: null })).toBeUndefined();
    expect(il(calibre, new Set(['illustrators']))).toBeUndefined();
  });

  it('keeps one ai_values row per field', () => {
    const o = decideEn4Ai(d, heard, { primary: answer(), secondary: answer() }, text);
    expect(en4DecisionRows('lib:u', o, 'h').map((r) => r.field)).toEqual([
      'title',
      'authors',
      'illustrators',
      'series',
      'number',
      'format',
      'edition',
      'publisher',
    ]);
  });
});

describe('English books part E: the gate', () => {
  const text = en4EvidenceText(evidenceOf());
  const label = {
    id: 'B999',
    half: 'held',
    title: 'The Way of Kings',
    authors: ['Brandon Sanderson'],
    illustrators: ['Isaac Stewart'],
    series: 'The Stormlight Archive',
    number: 1,
    publisher: 'Tor Books',
    format: 'novel',
    edition: 'special',
    todo: [],
  } as unknown as EnLabel;

  it('scores the applied values, the models’ extra fields and what their disagreements caught', () => {
    const o = decideEn4Ai(d, heard, { primary: answer(), secondary: answer() }, text);
    const ai = { ...en4AiChanges(d, o, calibre, new Set(), inputs().facts), asked: true };
    const s = scoreEn4Ai([{ id: 'B999', set: 'held', label, rules: d, ai }]);
    expect(s.asked).toBe(1);
    expect(s.ai.labels?.title).toMatchObject({ applied: 1, right: 1 });
    expect(s.extra.illustrators).toMatchObject({ applied: 1, right: 1 });
    expect(s.extra.format).toMatchObject({ applied: 1, right: 1 });
    // Part B's "special" is the models' "special edition".
    expect(s.extra.edition).toMatchObject({ applied: 1, right: 0 });
    const wrong = answer({ series: null, series_index: null });
    const o2 = decideEn4Ai(d, heard, { primary: wrong, secondary: wrong }, text);
    const ai2 = { ...en4AiChanges(d, o2, calibre, new Set(), inputs().facts), asked: true };
    expect(appliedAfterAi(ai2).series).toBeNull();
    const s2 = scoreEn4Ai([{ id: 'B999', set: 'held', label, rules: d, ai: ai2 }]);
    expect(s2.caught.series).toEqual({ right: 1, wrong: 0 });
  });
});
