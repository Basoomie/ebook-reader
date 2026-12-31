/**
 * Stage 5 for the English library (WP22a, english-audiobooks.md rules T5-T9, N1-N4, S1-S4, D,
 * tags and genres): the rules, the question to the models (setup E, an English prompt on the
 * framework's shared blocks that fit), the fields as the framework compares them, and the
 * gate's comparisons. Pure. The decision itself is the Japanese library's `decideUnit` with this
 * file's rules (`EN_RULES`), so setup E, the never-invent check and the record step are shared.
 */
import { evidenceForm } from '../../../ai/evidence-check';
import type { AiStageSpec } from '../../../ai/types';
import { CONFIDENCE_RULE, NEVER_INVENT_RULE, systemPrompt } from '../../ai-decide/prompt-blocks';
import type { AiField, RulesValue } from '../../ai-decide/types';
import type { CandidateBrief, MetaEvidence, RecordBrief } from '../meta-evidence';
import type { MetaRules, SeriesEntry, StoreFields } from '../meta-rules';
import {
  authorOf,
  isPerson,
  namesFullCast,
  narratorOf,
  PRODUCERS,
  seriesNameEn,
  personKeyEn,
  restKeyEn,
  storeTitleFacts,
  withoutSeriesInFront,
  subtitleIsSeriesOrGenre,
} from './names';

/** Raised whenever the prompt, the evidence text or the schema changes. */
export const META_PROMPT_VERSION_EN = 'audio5en-v1';
/** Raised when a code change can change the decisions (decided again, nobody asked again). */
/**
 * 5 (WP22b stop 1): a record stage 4 did not confirm lends none of its fields
 * (`unconfirmedLendsNothing`).
 */
export const META_RULES_VERSION_EN = 6;

// ---------------------------------------------------------------------------------------------
// the question

const INTRO = `You fix metadata for an English audiobook library (Audible US and UK recordings,
and some full-cast dramatizations such as GraphicAudio and BBC Radio). You get evidence about ONE
recording: its file and folder names, the file's tags, its length, and the store record(s) an
earlier lookup found (Audible US or Audible UK). Decide what is true for THIS recording.`;

const RULES = [
  '- Names (authors, narrators): exactly as the store prints them ("J.K. Rowling", ' +
    '"Terry Pratchett"), never "Last, First".',
  '- record: when "Store records to choose from" are listed, the id of the one that is this ' +
    'recording (same work, same edition, same narrators: title, authors, narrators and length ' +
    'must fit), or null if none is. When only "Store record" is given, answer its id if it is ' +
    'this recording, else null. With no store record, null.',
  "- title: the book's title as the store prints it. Remove (Unabridged), (Abridged), " +
    '(Dramatized Adaptation), (Dramatised) and the markers of file names (bitrates, [V0], MP3, ' +
    'M4B, ReRip, Retail, years, part marks like "(1 of 2)" or "Part 2", series prefixes like ' +
    '"Mistborn 01 - "). Add the store\'s subtitle as "Title: Subtitle" only when it is a real ' +
    'subtitle, never when it names the series or its number ("Mistborn, Book 1", "A Discworld ' +
    'Novel", "Book 3") or is a genre line ("A Novel", "A Thriller", "A Memoir").',
  '- authors: every real author, in the order the store lists them. The original author of an ' +
    'adapted work counts (Brandon Sanderson for a GraphicAudio adaptation). Translators, ' +
    'editors, writers of a foreword or introduction, adapters, illustrators, narrators, ' +
    'publishers and producers (GraphicAudio, BBC) are NEVER authors. [] when no real author is ' +
    'credited.',
  '- narrators: the people who read or perform this recording, from the store record (the ' +
    'file tags are often wrong). "Full Cast", "GraphicAudio", "BBC Radio" and "Various" are ' +
    'not people: leave them out.',
  '- series: every series the recording belongs to, with its number as printed (decimals like ' +
    '3.5 kept; position null when the store gives no number). An abridged recording is in the ' +
    'series without "(abridged)". A dramatization (GraphicAudio, BBC Radio, a full-cast ' +
    'production) is in "<Series> (<Producer>)" with the adapted book\'s number AND in "<Series>" ' +
    'with position null. Publishers and imprints are never series. [] when the recording is in ' +
    'no series; null when it cannot be told.',
  '- dramatized: true for a full-cast dramatization (GraphicAudio, a BBC Radio drama, a ' +
    '"Dramatized Adaptation"), false for a reading by one or more narrators.',
];

const ANSWER = `Answer with ONLY this JSON object, no prose:
{"record": str|null, "title": str|null, "authors": [str]|null, "narrators": [str]|null,
 "series": [{"name": str, "position": number|null, "label": str|null}]|null, "dramatized": bool|null,
 "confidence": {"record": "high|low", "title": "high|low", "authors": "high|low",
                "narrators": "high|low", "series": "high|low", "dramatized": "high|low"}}`;

export const META_SYSTEM_EN = systemPrompt({
  intro: INTRO,
  rules: RULES,
  answerFormat: ANSWER,
  // The Japanese name-form and volume-marker blocks don't apply to English names.
  shared: [NEVER_INVENT_RULE, CONFIDENCE_RULE],
});

const nullable = (t: object) => ({ anyOf: [t, { type: 'null' }] });
const CONF = { type: 'string', enum: ['high', 'low'] };
export const META_SCHEMA_EN = {
  type: 'object',
  additionalProperties: false,
  required: ['record', 'title', 'authors', 'narrators', 'series', 'dramatized', 'confidence'],
  properties: {
    record: nullable({ type: 'string' }),
    title: nullable({ type: 'string' }),
    authors: nullable({ type: 'array', items: { type: 'string' } }),
    narrators: nullable({ type: 'array', items: { type: 'string' } }),
    series: nullable({
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'position', 'label'],
        properties: {
          name: { type: 'string' },
          position: nullable({ type: 'number' }),
          label: nullable({ type: 'string' }),
        },
      },
    }),
    dramatized: nullable({ type: 'boolean' }),
    confidence: {
      type: 'object',
      additionalProperties: false,
      required: ['record', 'title', 'authors', 'narrators', 'series', 'dramatized'],
      properties: {
        record: CONF,
        title: CONF,
        authors: CONF,
        narrators: CONF,
        series: CONF,
        dramatized: CONF,
      },
    },
  },
};

const DESC_CHARS = 1500;

function recordLines(r: RecordBrief, withDescription: boolean): string[] {
  const lines = [
    `id: ${r.id}`,
    `title: ${r.title}`,
    `subtitle: ${r.subtitle ?? '(none)'}`,
    `authors as listed: ${r.authors.length ? r.authors.join(' / ') : '(none)'}`,
    `narrators: ${r.narrators.length ? r.narrators.join(' / ') : '(none)'}`,
    `length: ${r.minutes ?? '?'} min`,
    `publisher: ${r.publisher ?? '?'}`,
    `release date: ${r.releaseDate ?? '?'}`,
  ];
  if (r.format) lines.push(`format: ${r.format}`);
  if (r.categories.length) lines.push(`categories: ${r.categories.join(' | ')}`);
  lines.push(
    `series: ${
      r.series.length
        ? r.series.map((s) => `${s.name} (number "${s.sequence ?? '-'}")`).join('; ')
        : '(none)'
    }`,
  );
  if (r.fromSearchPage) lines.push('(only the search result line was read)');
  if (withDescription && r.description)
    lines.push(`description: ${r.description.replace(/\s+/g, ' ').slice(0, DESC_CHARS)}`);
  return lines;
}

function candidateLines(c: CandidateBrief): string[] {
  return [
    ...recordLines(c.record, true),
    `lookup checks: ${c.verdict === 'pass' ? 'all passed' : c.verdict.replace(/^fail:/, 'failed: ')}`,
    ...(c.sampleScore !== null ? [`sample audio score: ${c.sampleScore.toFixed(2)}`] : []),
  ];
}

export function metaUserTextEn(ev: MetaEvidence): string {
  const lines: string[] = ['## The recording'];
  lines.push(`name: ${ev.name}`);
  lines.push(`paths: ${ev.paths.join(' | ')}`);
  if (ev.otherTitles.length) lines.push(`other names: ${ev.otherTitles.join(' | ')}`);
  lines.push(`length: ${ev.minutes ?? '?'} min in ${ev.files} file(s); copies of it: ${ev.copies}`);
  const nf = ev.en?.names;
  if (nf) {
    const said: string[] = [];
    if (nf.series) said.push(`series ${nf.series.name ?? '?'} #${nf.series.number}`);
    if (nf.years.length) said.push(`year ${nf.years.join(', ')}`);
    if (nf.abridged) said.push('abridged');
    if (nf.dramatized) said.push(`dramatized${nf.producer ? ` (${nf.producer})` : ''}`);
    if (nf.narrator) said.push(`narrator ${nf.narrator}`);
    if (said.length) lines.push(`the names say: ${said.join('; ')}`);
  }
  if (ev.tags)
    lines.push(
      'file tags: ' +
        Object.entries(ev.tags)
          .map(([k, v]) => `${k}=${v.replace(/\s+/g, ' ').slice(0, 300)}`)
          .join('; '),
    );
  else lines.push('file tags: (none)');
  if (ev.record && ev.stage4.class === 'auto') {
    lines.push('', '## Store record (found by the lookup; all its checks passed)');
    lines.push(...recordLines(ev.record, true));
  } else if (ev.candidates.length) {
    lines.push(
      '',
      `## Store records to choose from (the lookup was unsure: ${ev.stage4.reason ?? 'review'})`,
    );
    for (const c of ev.candidates) lines.push('', ...candidateLines(c));
  } else {
    lines.push('', '## Store record', '(none found)');
  }
  return lines.join('\n');
}

export function metaEvidenceTextEn(ev: MetaEvidence): string {
  return evidenceForm(metaUserTextEn(ev));
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strList = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.map(str).filter((x): x is string => x !== null) : null;

export function parseMetaAnswerEn(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  const series = Array.isArray(a.series)
    ? (a.series as unknown[])
        .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
        .map((s) => ({
          name: str(s.name) ?? '',
          position:
            typeof s.position === 'number' && Number.isFinite(s.position)
              ? s.position
              : typeof s.position === 'string' && Number.isFinite(Number(s.position))
                ? Number(s.position)
                : null,
          label: str(s.label),
        }))
        .filter((s) => s.name)
    : a.series === null
      ? null
      : undefined;
  if (series === undefined && 'series' in a) return null;
  return {
    record: str(a.record),
    title: str(a.title),
    authors: a.authors === null ? null : strList(a.authors),
    narrators: a.narrators === null ? null : strList(a.narrators),
    series: series ?? null,
    // Read by the shared decision as "drama" (the English library's "dramatized").
    drama: typeof a.dramatized === 'boolean' ? a.dramatized : null,
    confidence: a.confidence && typeof a.confidence === 'object' ? a.confidence : {},
  };
}

// ---------------------------------------------------------------------------------------------
// fields

export function titleKeyEn(t: string): string {
  return restKeyEn(t.replace(/^\s*(?:the|a|an)\s+/i, ''));
}

const nameSet = (l: string[]) => [...new Set(l.map(personKeyEn))].sort().join('|');

export function sameNamesEn(a: string[], b: string[]): boolean {
  return nameSet(a) === nameSet(b);
}

export function seriesKeyEn(l: SeriesEntry[]): string {
  return [...new Set(l.map((s) => `${restKeyEn(s.name)}#${s.position ?? '-'}`))].sort().join('|');
}

const tidy = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

export const META_FIELDS_EN: {
  record: AiField<string>;
  title: AiField<string>;
  authors: AiField<string[]>;
  narrators: AiField<string[]>;
  series: AiField<SeriesEntry[]>;
  drama: AiField<boolean>;
} = {
  record: {
    name: 'record',
    fromAnswer: (a) => str(a.record) ?? undefined,
    same: (x, y) => x === y,
    strings: (v) => [v],
  },
  title: {
    name: 'title',
    fromAnswer: (a) => {
      const t = str(a.title);
      return t ? tidy(t) : undefined;
    },
    same: (x, y) => titleKeyEn(x) === titleKeyEn(y),
    strings: (v) => [v],
  },
  authors: {
    name: 'authors',
    fromAnswer: (a) =>
      Array.isArray(a.authors) ? (a.authors as string[]).map((x) => tidy(x)) : undefined,
    same: sameNamesEn,
    strings: (v) => v,
  },
  narrators: {
    name: 'narrators',
    fromAnswer: (a) =>
      Array.isArray(a.narrators) && (a.narrators as string[]).length
        ? (a.narrators as string[]).map((x) => tidy(x))
        : undefined,
    same: sameNamesEn,
    strings: (v) => v,
  },
  series: {
    name: 'series',
    fromAnswer: (a) =>
      Array.isArray(a.series)
        ? (a.series as SeriesEntry[]).map((s) => ({ ...s, name: tidy(s.name) }))
        : undefined,
    same: (x, y) => seriesKeyEn(x) === seriesKeyEn(y),
    // The producer's suffix the rules add is not in the evidence.
    strings: (v) =>
      v.map((s) => s.name.replace(/\s*\((?:GraphicAudio|BBC Radio|Dramatized)\)\s*$/i, '')),
  },
  drama: {
    name: 'drama',
    fromAnswer: (a) => (typeof a.drama === 'boolean' ? a.drama : undefined),
    same: (x, y) => x === y,
  },
};

export const META_SPEC_EN: AiStageSpec<MetaEvidence> = {
  stage: 'audio5en',
  promptVersion: META_PROMPT_VERSION_EN,
  tasks: {
    primary: 'audio5en.primary',
    secondary: 'audio5en.secondary',
    upgradePrimary: 'audio5en.upgradePrimary',
    upgradeSecondary: 'audio5en.upgradeSecondary',
  },
  system: META_SYSTEM_EN,
  userText: metaUserTextEn,
  schema: META_SCHEMA_EN,
  schemaName: 'english_audiobook_metadata',
  parseAnswer: parseMetaAnswerEn,
  evidenceText: metaEvidenceTextEn,
};

// ---------------------------------------------------------------------------------------------
// the rules

const DRAMA_STORE = /\b(?:dramati[sz](?:ed|ation)|full[-\s]*cast|radio\s*drama)\b/i;
const GRAPHICAUDIO = /\bgraphic\s*audio\b/i;
const IMPRINT_SERIES =
  /^(?:penguin|vintage|oxford world'?s|everyman'?s|modern library|audible|bbc)\b.*\b(?:classics?|library|originals?|collection)\b/i;

/** S4: a publisher or imprint name is never a series. */
export function isImprintSeriesEn(name: string, publisher: string | null = null): boolean {
  const n = restKeyEn(name);
  if (!n) return true;
  if (publisher && n === restKeyEn(publisher)) return true;
  return IMPRINT_SERIES.test(name.trim());
}

/** N2/N3 for a model's answer: a company, store or producer is never a person. */
export function isNotPersonEn(listed: string, publisher: string | null): boolean {
  if (!isPerson(listed)) return true;
  return !!publisher && restKeyEn(listed) === restKeyEn(publisher);
}

/** The producer of a dramatization: from the names, else the record. */
/**
 * D from the book's own folder and its artist tags too (stop 1: an artist tag "GraphicAudio"
 * or "Terry Pratchett - BBC Radio", "[Graphic Audio]" on the book's folder):
 * the producer they name, or null. Only GraphicAudio and BBC Radio count here.
 */
function producerFromPlaces(ev: MetaEvidence): string | null {
  // The book's own folder and file only: a parent that collects other books ("BRANDON
  // SANDERSON MISTBORN GRAPHIC AUDIO/The Lost Metal…", a plain reading) says nothing.
  const own = ev.paths.map((p) => p.split('/').slice(-2).join('/'));
  const places = [...own, ev.tags?.artist ?? '', ev.tags?.album_artist ?? ''].join('\n');
  for (const [re, name] of PRODUCERS) if (re.test(places)) return name;
  return null;
}

function producerOf(ev: MetaEvidence, record: RecordBrief | null): string {
  if (ev.en?.names.producer) return ev.en.names.producer;
  const placed = producerFromPlaces(ev);
  if (placed) return placed;
  if (record && GRAPHICAUDIO.test(`${record.publisher ?? ''} ${record.title}`))
    return 'GraphicAudio';
  if (record && /\bbbc\b/i.test(record.publisher ?? '') && DRAMA_STORE.test(record.title))
    return 'BBC Radio';
  return 'Dramatized';
}

/** Rule D: true when the names, the store title, GraphicAudio or a full cast say so. */
function dramatizedRule(ev: MetaEvidence, record: RecordBrief | null): RulesValue<boolean> {
  const names = ev.en?.names.dramatized === true || producerFromPlaces(ev) !== null;
  const store =
    !!record &&
    (DRAMA_STORE.test(record.title) ||
      DRAMA_STORE.test(record.subtitle ?? '') ||
      GRAPHICAUDIO.test(record.publisher ?? '') ||
      namesFullCast(record.narrators));
  if (names || store) return { value: true, auto: true, final: true };
  // BBC sells plain readings too; many voices without a marker: the models decide.
  if (record && (/\bbbc\b/i.test(record.publisher ?? '') || record.narrators.length >= 4))
    return {
      value: false,
      auto: false,
      reason: 'BBC or several voices without a dramatization mark',
    };
  return { value: false, auto: true };
}

/**
 * WP22b rule 4 (approved 2026-11-30): a store subtitle that sells the book ("An epic thriller
 * from the No. 1 bestseller", "… from one of fantasy's best loved authors") is not a subtitle.
 */
export function isSalesLine(subtitle: string): boolean {
  const t = subtitle.normalize('NFKC');
  return (
    /\bno\.?\s*1\s+(?:best[\s-]?sell\w*|bestselling)/i.test(t) ||
    /\bfrom (?:the|one of)\b.*\b(?:best[\s-]?sell\w*|best[\s-]?loved)\b/i.test(t) ||
    /\b(?:international|sunday times|new york times|global|million[\s-]copy)\s+best[\s-]?sell/i.test(
      t,
    )
  );
}

/**
 * WP22b rule 2: a record stage 4 rejected because its length is another recording's tells
 * nothing about this one's people (Hogfather's Tony Robinson abridged edition against Nigel
 * Planer's reading).
 */
function otherRecording(ev: MetaEvidence, record: RecordBrief | null, confirmed: boolean): boolean {
  return (
    !confirmed &&
    !!record &&
    record.id === ev.record?.id &&
    ev.stage4.class === 'review' &&
    /\bruntime\b|\blength\b/i.test(ev.stage4.reason ?? '')
  );
}

/** Rules S1-S3 on a record's series. */
function recordSeries(record: RecordBrief, dramatized: boolean, producer: string): SeriesEntry[] {
  const out: SeriesEntry[] = [];
  for (const s of record.series) {
    const name = tidy(
      seriesNameEn(s.name).replace(
        /\s*\((?:dramati[sz]ed(?: adaptation)?|dramatisation|dramatization)\)\s*$/i,
        '',
      ),
    );
    if (!name || isImprintSeriesEn(name, record.publisher)) continue;
    const m = /^\s*(\d+(?:\.\d+)?)\s*$/.exec((s.sequence ?? '').normalize('NFKC'));
    const position = m ? Number(m[1]) : null;
    if (dramatized) {
      if (!out.some((x) => x.name === `${name} (${producer})`))
        out.push({ name: `${name} (${producer})`, position, label: s.sequence?.trim() || null });
      if (!out.some((x) => x.name === name)) out.push({ name, position: null, label: null });
    } else if (!out.some((x) => x.name === name)) {
      out.push({ name, position, label: s.sequence?.trim() || null });
    }
  }
  return out;
}

/**
 * The series another edition's record lends (the user, stop 1). A reading takes every series
 * as S1 does; a dramatization takes S3's form from the main series only: "<main> (<producer>)"
 * with the main series' number, and the main series without one.
 */
function lentSeries(lender: RecordBrief, dramatized: boolean, producer: string): SeriesEntry[] {
  const all = recordSeries(lender, false, producer);
  if (!dramatized) return all;
  // The umbrella series: the highest number ("The Mistborn Saga" 6 over "Wax and Wayne" 3,
  // "Discworld" 8 over "Discworld: Ankh-Morpork City Watch" 1); on a tie the one whose name
  // starts another's, else the first.
  const numbered = all.filter((x) => x.position !== null);
  const top = Math.max(...numbered.map((x) => x.position as number));
  const highest = numbered.filter((x) => x.position === top);
  const main =
    highest.find((x) => numbered.some((y) => y !== x && y.name.startsWith(`${x.name}:`))) ??
    highest[0] ??
    null;
  if (!main) return [];
  return [
    { name: `${main.name} (${producer})`, position: main.position, label: main.label },
    { name: main.name, position: null, label: null },
  ];
}

/** The book's title from its record (T5, T6). Open when a subtitle was added. */
function recordTitle(record: RecordBrief): { title: string; added: boolean } {
  const t = withoutSeriesInFront(storeTitleFacts(record.title).title, record.series);
  const sub = record.subtitle ? storeTitleFacts(record.subtitle).title : '';
  const seriesNames = record.series.map((s) => s.name);
  if (sub && !subtitleIsSeriesOrGenre(sub, seriesNames) && !isSalesLine(sub))
    return { title: `${t}: ${sub}`, added: true };
  return { title: t, added: false };
}

export function metaRulesEn(
  ev: MetaEvidence,
  record: RecordBrief | null,
  confirmed: boolean,
): MetaRules {
  const drama = dramatizedRule(ev, record);
  const recordRule: RulesValue<string> | null =
    ev.kind === 'record' && ev.record
      ? {
          value: ev.record.id,
          auto: ev.stage4.class === 'auto',
          reason: ev.stage4.class === 'auto' ? null : `Stage 4: ${ev.stage4.reason ?? 'review'}`,
        }
      : null;
  if (!record) {
    const why = 'No store record: from the names and tags';
    const ns = ev.en?.names.series;
    const fromNames: SeriesEntry[] | null =
      ns && ns.name ? [{ name: ns.name, position: Number(ns.number), label: ns.number }] : null;
    // The user (stop 1): another edition's record lends its series (stage 4's `pickLender`).
    const lent = ev.lender
      ? lentSeries(ev.lender, drama.value === true, producerOf(ev, null))
      : null;
    return {
      record: recordRule,
      title: { value: ev.title || null, auto: false, reason: why },
      authors: {
        value: ev.nameAuthors.length ? ev.nameAuthors : null,
        auto: false,
        reason: why,
      },
      narrators: {
        value: ev.tagNarrators.length ? ev.tagNarrators : null,
        auto: false,
        reason: why,
      },
      series:
        lent && lent.length
          ? { value: lent, auto: true, final: true }
          : { value: fromNames, auto: false, reason: why },
      drama,
    };
  }
  const why = confirmed ? null : 'From a store record that is not confirmed';
  const t = recordTitle(record);
  // Rule 2: another recording's record (rejected for its length): the names and tags decide.
  const other = otherRecording(ev, record, confirmed);
  const otherWhy = 'The store record is another recording (its length differs)';
  const authors = other
    ? ev.nameAuthors
    : record.authors.map(authorOf).filter((x): x is string => !!x);
  const narrators = other
    ? ev.tagNarrators
    : record.narrators.map(narratorOf).filter((x): x is string => !!x);
  const dramatized = drama.value === true;
  const series = recordSeries(record, dramatized, producerOf(ev, record));
  return {
    record: recordRule,
    title: {
      value: t.title,
      auto: confirmed && !t.added,
      reason: t.added ? 'The store subtitle looks like a real subtitle' : why,
    },
    authors: {
      value: authors.length ? authors : null,
      auto: confirmed && authors.length > 0,
      reason: other ? otherWhy : authors.length ? why : 'The store lists no author',
    },
    narrators: {
      value: narrators.length ? narrators : null,
      auto: confirmed && narrators.length > 0,
      reason: other ? otherWhy : narrators.length ? why : 'The store lists no narrator by name',
    },
    // Audible's own series data stands (S1); a dramatization's producer series is the rules'.
    // An unconfirmed record (review) gives way to a lender's series (`pickLender`'s guards).
    series: confirmed
      ? { value: series, auto: true, final: !dramatized }
      : ev.lender
        ? {
            value: lentSeries(ev.lender, dramatized, producerOf(ev, null)),
            auto: true,
            final: true,
          }
        : { value: series, auto: false, reason: why },
    drama,
  };
}

/** Publisher, year, language, store id, description, cover (S-other fields). */
export function storeFieldsEn(record: RecordBrief | null): StoreFields {
  if (!record)
    return {
      publisher: null,
      year: null,
      language: null,
      storeId: null,
      description: null,
      cover: null,
    };
  const y = record.releaseDate ? /(\d{4})/.exec(record.releaseDate) : null;
  const lang = (record.language ?? '').toLowerCase();
  return {
    publisher: record.publisher ? tidy(record.publisher) : null,
    year: y ? Number(y[1]) : null,
    language: !lang || lang === 'english' || lang === 'en' ? 'en' : record.language,
    storeId: record.id,
    description: record.description || null,
    cover: record.cover,
  };
}

/** Genres: the first and the last name of each category path, in path order, no repeats. */
export function genresOf(categories: string[]): string[] {
  const out: string[] = [];
  for (const path of categories) {
    const parts = path
      .split('>')
      .map((x) => x.trim())
      .filter(Boolean);
    if (!parts.length) continue;
    for (const g of parts.length > 1 ? [parts[0], parts[parts.length - 1]] : [parts[0]])
      if (!out.includes(g)) out.push(g);
  }
  return out;
}

/**
 * Abridged: the record's format, the store title's mark, or the names. WP22b rule 1: a record
 * that is not confirmed lends no flag (the names alone decide).
 */
export function abridgedOf(
  ev: MetaEvidence,
  record: RecordBrief | null,
  confirmed = true,
): boolean {
  if (!confirmed) return ev.en?.names.abridged === true;
  if (record?.format) return record.format.toLowerCase() === 'abridged';
  if (record && storeTitleFacts(record.title).abridged) return true;
  return ev.en?.names.abridged === true;
}

/**
 * "Multiple narrators": two or more named narrators, or a full-cast record. WP22b rule 3: a
 * dramatization has a cast.
 */
export function multiNarratorsEn(
  narrators: string[] | null,
  record: RecordBrief | null,
  min: number,
  drama: boolean | null = null,
): boolean | null {
  if (drama === true) return true;
  if (record && namesFullCast(record.narrators)) return true;
  return narrators ? narrators.length >= min : null;
}

// ---------------------------------------------------------------------------------------------
// the gate

export interface EnglishLabel {
  title?: string | null;
  authors?: string[] | null;
  narrators?: string[] | null;
  series?: [string, string | null, string | null][] | null;
  drama?: boolean | null;
  multi_narr?: boolean | null;
}

export function labelAgreesEn(
  field: 'title' | 'authors' | 'narrators' | 'series' | 'drama' | 'multi_narr',
  label: EnglishLabel,
  value: unknown,
): boolean | undefined {
  switch (field) {
    case 'title':
      if (!label.title) return undefined;
      return typeof value === 'string' && titleKeyEn(value) === titleKeyEn(label.title);
    case 'authors':
      if (!Array.isArray(label.authors)) return undefined;
      return Array.isArray(value) && sameNamesEn(value as string[], label.authors);
    case 'narrators':
      if (!Array.isArray(label.narrators)) return undefined;
      return Array.isArray(value) && sameNamesEn(value as string[], label.narrators);
    case 'series': {
      if (!Array.isArray(label.series)) return undefined;
      if (!Array.isArray(value)) return false;
      const want: SeriesEntry[] = label.series.map(([name, pos, lab]) => ({
        name,
        position: pos === null || pos === undefined || pos === '' ? null : Number(pos),
        label: lab,
      }));
      return seriesKeyEn(value as SeriesEntry[]) === seriesKeyEn(want);
    }
    case 'drama':
      if (typeof label.drama !== 'boolean') return undefined;
      return value === label.drama;
    case 'multi_narr':
      if (typeof label.multi_narr !== 'boolean') return undefined;
      return value === label.multi_narr;
  }
}
