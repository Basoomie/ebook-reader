/**
 * Anki cards from a book, the measuring step: `cli cards test-run` (docs/design/anki-cards.md).
 * One setup on one book file, through the cards' own engine and the shared AI layer, on a test
 * copy's DB_DIR. It is the only thing that runs the cards' code: the server never does.
 *
 *   cli cards test-run <epub> --title <t> --author <a> --out <folder>
 *                      [--lang en] [--setup two|mixed|opus|best|ideas|mix] [--chapters 2,4] [--budget <usd>] [--look]
 *                      [--until facts|cards] [--passage <characters>]
 *                      [--batch <a,b,…> --full-after <minutes> --full-budget <dollars>]
 *   … --setup ideas --finish <run json>
 *   … --compare read|facts|check|write|rewrite --models <a,b,…> [--chapters 2,4] [--input <json>]
 *
 * --chapters makes cards from those chapters only (a sample of the measuring step).
 * --passage makes cards from one passage only, of at least that many characters, drawn from the
 * --chapters by the file's own hash (passage.ts): the smallest test of a new book.
 * --until stops after the checked facts, or after the written cards: a step tried alone.
 * --batch asks those models at half the price: in batches (an answer within a day), or OpenAI's
 * Flex where the model has it. A step that takes longer than --full-after minutes ends that: its
 * open batches are cancelled and the rest of the run is asked one call each at the full price,
 * up to --full-budget (the same total as --budget, in its place). What is stored
 * is not asked again, so the same run can go on in batches where a run with --until stopped.
 * --by-hand <folder> asks no model: each question becomes a file there and its answer is read from
 * a file (by-hand.ts). It needs no key and no --budget, and a DB_DIR of its own: its answers are
 * stored like a model's.
 * --finish takes the cards and facts of a run made before and does only the steps after the cards:
 * actions, terms, evidence. A change to those steps is tried without a new run. A run made with
 * --passage needs the same --chapters and --passage again: its facts are placed in the cut book.
 * --compare asks each model the same one job instead of a whole run (compare.ts); --input holds
 * its { facts, cards }.
 *
 * --look reads the book and prints its chapters and windows; it asks no model and needs no key.
 * Asking the models needs CARDS_TEST=1 and --budget: the most this copy may have spent in all
 * (every feature, every month). The copy's monthly limit is kept at what is left of it, so the
 * shared layer itself sends nothing past it; the run then stops and says so. Never run it on a
 * live DB_DIR: it changes that copy's monthly limit and the three models' modes.
 */
import { placePages, readPageMarks } from './printed-pages';
import { createHash } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { AiCore } from '../ai/core';
import { spentTotal } from '../ai/ledger';
import { offersFlex } from '../ai/prices';
import { providerOf } from '../ai/providers';
import { AiRunner } from '../ai/runner';
import { waitIsNote, waitText } from '../ai/waits';
import { readBookScript } from '../audio/book-script';
import { parseCountsConfig } from '../config';
import { countImportOptions } from '../counts/counter-bundle';
import { initDatabase } from '../db/database';
import { askedMetrics, Pump } from '../summaries/engine';
import { modelOfRole, type ModelRole } from '../summaries/specs';
import { byHand } from './by-hand';
import { healthEvidence } from './health-sources';
import { wiktionaryEntry } from './dictionary';
import { wikipediaLookup } from './wikipedia';
import { StepClock } from './step-clock';
import { CARD_SCRIPT_MAX_SENTENCE, CardBook, chapterWindows } from './book';
import { cardsDbPath, openCardsDb } from './cards-db';
import {
  COMPARE_JOBS,
  COMPARE_NEEDS,
  compareModels,
  type CompareInput,
  type CompareJob,
} from './compare';
import {
  CARD_SETUPS,
  finishRun,
  judgeWorth,
  runCards,
  runOnePass,
  type CardRun,
  type CardSetup,
} from './engine';
import { cutPassage } from './passage';
import { DEFAULT_CARD_OPTIONS, type CardOptions } from './pipeline';
import type { Remark, WorthCard, WorthVerdict } from './specs';
import { CARD_MODELS, cardModelForTask, CARD_SPECS } from './specs';

export const CARDS_FEATURE = 'cards';

export function option(rest: string[], name: string): string | null {
  const at = rest.indexOf(name);
  return at >= 0 && rest[at + 1] !== undefined ? rest[at + 1] : null;
}

export const usd = (n: number) => `$${n.toFixed(2)}`;
export const clock = () => new Date().toLocaleTimeString('en-GB');

/** The cards as a page to read and check: by chapter, then what was left out and why. */
export function cardsListing(
  title: string,
  setup: string,
  run: CardRun,
  costs: ReturnType<typeof askedMetrics> | null,
): string {
  const lines: string[] = [`# ${title}: cards (${setup})`, ''];
  const r = run.report;
  lines.push(
    `${r.kept} cards kept, ${r.leftOut} facts and cards left out. ${r.chapters} chapters, ${r.characters} characters, ${r.windows} reading requests per reader.`,
  );
  for (const [role, x] of Object.entries(r.read))
    lines.push(
      `- ${role} (${x.model}): ${x.extracted} facts given, ${x.quoteNotFound} without a quote from the book, ${x.facts} kept (${x.secondLook} from the second look); nothing worth remembering in chapters [${x.nothing.join(', ')}], not content [${x.notContent.join(', ')}]${x.missedChapters.length ? `; chapters asked again alone [${x.missedChapters.join(', ')}]${x.windowsUnusable ? ` (${x.windowsUnusable} reading requests gave no usable answer)` : ''}` : ''}`,
    );
  lines.push(
    `- cross-check: ${r.cross.confirmed} found by both (${r.cross.confirmedFirst} kept in the first reader's wording, ${r.cross.confirmedSecond} in the second's, ${r.cross.confirmedOut} left out), ${r.cross.checked} by one (${r.cross.supported} supported, ${r.cross.partly} partly, ${r.cross.notSupported} not, ${r.cross.noVerdict} no verdict)`,
    `- refused facts worded again: ${r.reworded.refused} facts, ${r.reworded.statements} new statements checked, ${r.reworded.supported} supported (${r.reworded.saved} facts saved): ${r.cross.facts} facts for the writer`,
    `- second check: ${r.standing.checked} facts checked against their chapter, ${r.standing.off} found off, ${r.standing.statements} new statements, ${r.standing.kept} kept (${r.standing.saved} facts saved); ${r.standing.unnamed} facts where the chapter's clause names nobody and more than one fits`,
    `- cover check: ${r.cover.facts} facts looked at, ${r.cover.missing} with something no card asks, ${r.cover.cards} cards added`,
    `- worth check: ${r.worth.judged} cards read alone (mended ones again), ${r.worth.removed} left out (${r.worth.repeats} repeats, ${r.worth.noVerdict} without a verdict), ${r.worth.cleared} contexts beside the point taken off; ${r.worth.faulted} cards with a fault that can be mended, ${r.worth.mended} mended`,
    `- added after the ideas: ${r.more.open} central facts without a card gave ${r.more.points} cards; ${r.more.questions} questions the cards raise, ${r.more.unanswered.length} not asked by a card, gave ${r.more.answers} cards; ${r.more.kept} of the new cards kept`,
    `- actions: ${r.actions.given} given, ${r.actions.inBook} with their numbers and names in the book, ${r.actions.kept} passed the check`,
    `- facts found for those questions in the whole book: ${r.apply.given} given, ${r.apply.quoted} with a quote from the book, ${r.apply.kept} kept by both checks`,
    `- terms: ${r.terms.listed} listed, ${r.terms.explained} explained, ${r.terms.cards} cards of their own (${r.terms.taught} already asked by a card, ${r.terms.same} the same article as another term); without a meaning: ${r.terms.missing.join(', ') || 'none'}; not explained because most readers know them (of 100): ${r.terms.common.join(', ') || 'none'}`,
    `- evidence from outside the book: ${r.evidence.topics} topics looked up, ${r.evidence.sourced} with guidance or a review; ${r.evidence.given} lines given, ${r.evidence.quoted} with a sentence of their source, ${r.evidence.right} passed the check; ${r.evidence.cards} cards have one`,
    `- refused cards written again: ${r.rewritten.refused} cards, ${r.rewritten.cards} new ones checked, ${r.rewritten.kept} kept (${r.rewritten.saved} cards saved)`,
    `- written in ${r.written.requests} requests (${r.written.unusable} unusable, asked again in halves): ${r.written.cards} cards (${r.written.noCard} facts made no card, ${r.written.unusedFacts} facts not used), ${r.written.passedCode} passed the code checks (${r.written.examplesCleared} kept without an example line that wasn't the book's own words)`,
    `- checked: ${r.checked.answered} answered from the book alone, ${r.checked.judged} judged, ${r.checked.rechecked} judged again against their chapter (${r.checked.recheckedKept} kept), ${r.checked.extrasCleared} kept without their extra lines`,
    `- quotes: ${r.quotesShown} of ${r.kept} kept cards carry the passage the check found their answer in`,
  );
  if (r.notes?.length) {
    lines.push('', "## What the reader's notes asked for", '');
    for (const n of r.notes)
      lines.push(
        `- ${n.done ? 'DONE' : 'NOT DONE'} [${n.kind}${n.term ? `: ${n.term}` : ''}] ${n.front}${n.what ? `: ${n.what}` : ''}${n.why ? ` (${n.why})` : ''}`,
      );
    lines.push('');
  }
  if (costs) {
    lines.push(
      `- cost ${usd(costs.costUsd)} in ${costs.requests} requests (${costs.inputTokens} tokens in, ${costs.outputTokens} out), ${Math.round(costs.busySeconds)} s at the models`,
    );
    for (const [stage, s] of Object.entries(costs.byStage))
      lines.push(`  - ${stage}: ${usd(s.costUsd)}, ${s.requests} requests`);
  }
  let chapter = -1;
  const cards = [...run.cards].sort((a, b) => a.chapter - b.chapter || a.position - b.position);
  cards.forEach((c, i) => {
    if (c.chapter !== chapter) {
      chapter = c.chapter;
      lines.push('', `## ${c.chapter}: ${c.chapterTitle}`);
    }
    lines.push(
      '',
      `### ${i + 1}. [${c.kind}, importance ${c.importance}${c.topic ? `, ${c.topic}` : ''}] ${c.id}`,
      `**Q:** ${c.front.replace(/\n/g, '  \n')}`,
      '',
      `**A:** ${c.back}`,
    );
    if (c.explanation) lines.push('', `Explanation: ${c.explanation}`);
    if (c.example)
      lines.push('', `Example: ${c.example}${c.examplePage ? ` (p. ${c.examplePage})` : ''}`);
    if (c.context) lines.push('', `Context: ${c.context}`);
    if (c.action) lines.push('', `Action: ${c.action}`);
    if (c.caution) lines.push('', `Caution: ${c.caution}`);
    for (const s of c.suggestions ?? [])
      lines.push(
        '',
        `Suggestion (not on the card until the reader takes it; ${s.field}${s.replaces ? ', in place of the present line' : ''}): ${s.text}`,
      );
    for (const x of c.evidence ?? [])
      lines.push(
        '',
        `Evidence (not from the book; ${x.stance}): ${x.text} [${x.source}, ${x.kind}${x.year ? `, ${x.year}` : ''}: ${x.sourceTitle}, ${x.url}; "${x.quote}"]`,
      );
    if (c.terms) lines.push('', `Terms: ${c.terms}`);
    if (c.references) lines.push('', `References: ${c.references.replace(/\n/g, ' / ')}`);
    if (c.reverse) lines.push('', `Also asked in reverse, answer: ${c.reverse}`);
    // No link = the book's own words (the user, 2026-12-25): only an outside source is named.
    if (c.outside?.url)
      lines.push('', `Its answer comes from: ${c.outside.source} ${c.outside.url}`);
    lines.push(
      '',
      `> ${c.quote.replace(/\s+/g, ' ')}${c.page ? ` (p. ${c.page})` : ''}`,
      '',
      `(pos ${c.position}; cites ${c.cites.join(', ')})`,
    );
  });
  lines.push('', '## Left out', '');
  for (const l of run.leftOut)
    lines.push(
      `- [${l.step}] ${l.why}${l.chapter !== undefined ? ` (ch ${l.chapter})` : ''}: ${l.text.replace(/\n/g, ' / ')}${l.back ? ` → ${l.back.replace(/\s+/g, ' ')}` : ''}`,
    );
  return lines.join('\n') + '\n';
}

/** Who checks what the compared models give, in the jobs that go round with the check. */
const CHECKED_BY: Partial<Record<CompareJob, string[]>> = {
  reword: [CARD_SETUPS.best.factChecker!],
  rewrite: [CARD_SETUPS.best.checker],
  cover: [CARD_SETUPS.best.writer],
  terms: [CARD_SETUPS.ideas.terms!.checker],
  actions: [CARD_SETUPS.ideas.checker],
};

/** Every role a setup gives a job to. */
function setupRoles(conf: object): ModelRole[] {
  return Object.entries(conf).flatMap(([k, v]): ModelRole[] =>
    k === 'label' || v == null || typeof v === 'boolean' || typeof v === 'number'
      ? []
      : typeof v === 'string'
        ? [v as ModelRole]
        : Array.isArray(v)
          ? (v as ModelRole[])
          : setupRoles(v as object),
  );
}

export async function cardsTestRunCommand(rest: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const file = rest[0] && !rest[0].startsWith('--') ? path.resolve(rest[0]) : null;
  const title = option(rest, '--title');
  const author = option(rest, '--author');
  const out = option(rest, '--out');
  const lang = option(rest, '--lang') ?? 'en';
  const setup = (option(rest, '--setup') ?? 'two') as CardSetup;
  const look = rest.includes('--look');
  const job = option(rest, '--compare') as CompareJob | null;
  const compared = (option(rest, '--models') ?? '').split(',').filter(Boolean);
  if (!file || !title || !author) {
    console.error('Needs a book file, --title and --author.');
    return 1;
  }
  if (!CARD_SETUPS[setup]) {
    console.error(`No setup "${setup}": ${Object.keys(CARD_SETUPS).join(', ')}.`);
    return 1;
  }
  if (job && (!COMPARE_JOBS.includes(job) || !compared.length)) {
    console.error(`--compare needs a job (${COMPARE_JOBS.join(', ')}) and --models <a,b,…>.`);
    return 1;
  }
  const until = (option(rest, '--until') ?? null) as CardOptions['until'];
  if (until && !['facts', 'cards'].includes(until)) {
    console.error('--until takes facts or cards.');
    return 1;
  }
  const batched = (option(rest, '--batch') ?? '').split(',').filter(Boolean).map(modelOfRole);
  const fullAfter = Number(option(rest, '--full-after'));
  const fullBudget = Number(option(rest, '--full-budget'));
  if (batched.length && !(fullAfter > 0 && fullBudget > 0)) {
    console.error('--batch needs --full-after <minutes> and --full-budget <dollars>.');
    return 1;
  }
  const inputFile = option(rest, '--input');
  const input: CompareInput = {
    ...(inputFile ? (JSON.parse(readFileSync(inputFile, 'utf8')) as CompareInput) : {}),
    chapters: (option(rest, '--chapters') ?? '').split(',').filter(Boolean).map(Number),
  };
  const needed = job ? input[COMPARE_NEEDS[job]] : null;
  if (job && !(Array.isArray(needed) ? needed.length : needed && Object.keys(needed).length)) {
    console.error('--compare read needs --chapters; the other jobs need --input <json>.');
    return 1;
  }
  // --again-chars 0: the second look at the whole chapter at once, as before (stored answers).
  const againChars = option(rest, '--again-chars');
  // --remarks <json>: what the reader said about earlier cards ([{front, back, kept, remark}]).
  const remarksFile = option(rest, '--remarks');
  const o: CardOptions = {
    ...DEFAULT_CARD_OPTIONS,
    ...(againChars === null ? {} : { readAgainChars: Number(againChars) }),
    ...(remarksFile ? { remarks: JSON.parse(readFileSync(remarksFile, 'utf8')) as Remark[] } : {}),
  };
  // --worth <json>: only the worth check, on cards given ({groups: [{name, cards, remarks}]}).
  const worthFile = option(rest, '--worth');
  // --finish <json>: only the steps after the cards, on a finished run's cards.
  const finishFile = option(rest, '--finish');
  const warnings: string[] = [];
  let script = await readBookScript(file, {
    importOptions: countImportOptions(parseCountsConfig(env, warnings)),
    maxSentence: CARD_SCRIPT_MAX_SENTENCE,
    timeoutMs: 300_000,
  });
  // The file's own page numbers, placed in the whole book before any passage is cut from it.
  const printedPages = placePages(new CardBook(script, lang), await readPageMarks(file));
  console.log(
    printedPages.length
      ? `Page numbers: the file's own (${printedPages.length} page marks placed).`
      : 'Page numbers: counted (the file carries no page marks).',
  );
  const passage = option(rest, '--passage');
  // The passage a run was cut to, kept with its result: its facts are placed in the cut book.
  const drawn =
    passage === null
      ? null
      : { chapters: [...(input.chapters ?? [])], characters: Number(passage) };
  if (finishFile) {
    const was = (JSON.parse(readFileSync(finishFile, 'utf8')) as { passage?: typeof drawn })
      .passage;
    if (was && JSON.stringify(was) !== JSON.stringify(drawn)) {
      console.error(
        `This run was made on a drawn passage: give --chapters ${was.chapters.join(',')} --passage ${was.characters} again, so its facts are found in the same text.`,
      );
      return 1;
    }
  }
  if (passage !== null) {
    if (!(Number(passage) > 0) || !input.chapters?.length || job === 'read' || worthFile) {
      console.error('--passage needs a number of characters and --chapters to draw from.');
      return 1;
    }
    const draw = createHash('sha256').update(readFileSync(file)).digest('hex').slice(8, 16);
    const cut = cutPassage(script, input.chapters, parseInt(draw, 16), Number(passage));
    script = cut.script;
    input.chapters = [cut.index];
    console.log(
      `Passage drawn by ${draw}: ${cut.paragraphs} paragraphs, ${cut.characters} characters of chapter ${cut.from}, "${cut.title}" (chapter ${cut.index} of this run).`,
    );
  }
  const book = new CardBook(script, lang);
  const windows = chapterWindows(book, o.windowChars);
  console.log(
    `${title} (${author}): ${book.chapters.length} chapters, ${book.characters} characters, ${windows.length} reading requests per reader (at most ${o.windowChars} characters each).`,
  );
  if (look) {
    for (const c of book.chapters)
      console.log(`  ${c.index}: ${c.title} (${c.text.length} characters)`);
    windows.forEach((w, i) => console.log(`  request ${i + 1}: chapters ${w.join(', ')}`));
    return 0;
  }

  // From here on the models are asked.
  const budget = Number(option(rest, '--budget') ?? (rest.includes('--by-hand') ? 1000 : NaN));
  if (env.CARDS_TEST !== '1') {
    console.error(
      'Not started: this asks the models. It runs only on a test copy, with CARDS_TEST=1.',
    );
    return 1;
  }
  if (!out) {
    console.error('Not started: --out <folder> says where the cards are written.');
    return 1;
  }
  const handFolder = option(rest, '--by-hand');
  if (!handFolder && (!Number.isFinite(budget) || budget <= 0)) {
    console.error('Not started: --budget <usd> is the most this test copy may have spent in all.');
    return 1;
  }
  const dbDir = path.resolve(env.DB_DIR ?? '/db');
  const state = initDatabase(dbDir, path.resolve(env.DATA_DIR ?? '/data'));
  if (!state.ok) {
    console.error(`Database unavailable: ${state.error}`);
    return 1;
  }
  const cdb = openCardsDb(cardsDbPath(dbDir));
  try {
    const core = new AiCore({
      db: state.db,
      dbDir,
      ...(handFolder
        ? {
            keys: { read: () => 'by hand' },
            // Every model a setup names can be stood in for (a setup may name one outside the role list).
            providers: byHand(path.resolve(handFolder), [
              ...new Set([...CARD_MODELS, ...setupRoles(CARD_SETUPS[setup]).map(modelOfRole)]),
            ]),
          }
        : {}),
    });
    const conf = CARD_SETUPS[setup];
    const models = (
      job
        ? [...compared, ...(CHECKED_BY[job] ?? [])]
        : [
            ...new Set([
              ...conf.read,
              ...(conf.factChecker ? [conf.factChecker] : []),
              ...(conf.standing ? [conf.standing] : []),
              ...(conf.cover ? [conf.cover] : []),
              ...(conf.worth ? [conf.worth] : []),
              ...(conf.apply ? [conf.apply] : []),
              ...(conf.search ? [conf.search] : []),
              ...(conf.terms ? [conf.terms.definer, conf.terms.checker] : []),
              ...(conf.evidence ? [conf.evidence.writer, conf.evidence.checker] : []),
              conf.writer,
              conf.checker,
              ...(conf.pairer ? [conf.pairer] : []),
            ]),
          ]
    ).map((r) => modelOfRole(r));
    const what = job
      ? `compare-${job}`
      : worthFile
        ? `${setup}-worth`
        : finishFile
          ? `${setup}-finish`
          : setup;
    const missing = [...new Set(models.map((m) => providerOf(m)))].filter((p) => !core.key(p));
    if (missing.length) {
      console.error(
        `Not started: no API key for ${missing.join(' and ')} in this copy (${dbDir}). Save it in the copy's Settings › AI.`,
      );
      return 1;
    }
    core.registerFeature(CARDS_FEATURE, 'Anki cards (the measuring step)');
    core.registerModelUse((m) =>
      CARD_MODELS.includes(m) || models.includes(m) ? ['Anki cards (the measuring step)'] : [],
    );
    // The budget is a total, not a monthly limit: the copy's monthly limit is what is left of it.
    let most = budget;
    const keepCap = (): number => {
      const total = spentTotal(state.db).usd;
      const thisMonth = core.room().spentUsd;
      const cap = Math.max(0, Math.round((most - (total - thisMonth)) * 10000) / 10000);
      if (core.settings().spendLimitUsd !== cap) core.updateSettings({ spendLimitUsd: cap });
      return total;
    };
    const before = keepCap();
    const ask = (half: string[], batchStallMinutes: number) =>
      core.updateSettings({
        batchStallMinutes,
        modes: {
          ...core.settings().modes,
          ...Object.fromEntries(
            models.map((m) => [m, !half.includes(m) ? 'direct' : offersFlex(m) ? 'flex' : 'batch']),
          ),
        },
      });
    ask(batched, batched.length ? fullAfter : core.settings().batchStallMinutes);
    if (before >= budget) {
      console.error(`Not started: this copy has spent ${usd(before)} of its ${usd(budget)}.`);
      return 1;
    }
    const runner = new AiRunner({
      db: cdb,
      core,
      source: CARDS_FEATURE,
      featureOf: () => CARDS_FEATURE,
      modelFor: cardModelForTask,
      log: (m) => console.log(`[${clock()}] ${m}`),
    });
    const key = `${path.basename(file)}@${createHash('sha1').update(readFileSync(file)).digest('hex').slice(0, 12)}`;
    const runId = `${key}|${what}`;
    const pump = new Pump(runner, runId, CARD_SPECS);
    cdb
      .prepare(
        `INSERT INTO test_runs (id, book_key, title, setup, state, started_at) VALUES (?, ?, ?, ?, 'running', ?)
         ON CONFLICT (id) DO UPDATE SET state = 'running', error = NULL, started_at = excluded.started_at, ended_at = NULL`,
      )
      .run(runId, key, title, what, Date.now());
    const end = (s: 'done' | 'stopped' | 'failed', error: string | null, json: string | null) =>
      cdb
        .prepare(
          'UPDATE test_runs SET state = ?, error = ?, result_json = COALESCE(?, result_json), ended_at = ? WHERE id = ?',
        )
        .run(s, error, json, Date.now(), runId);
    console.log(
      `[${clock()}] ${job ? `Comparing ${job}: ${models.join(', ')}` : conf.label}. Spent so far ${usd(before)} of ${usd(budget)}. Stored answers are reused: nothing is asked twice.`,
    );
    pump.start();
    // A wait the run can't get past by itself (the cap, a key, a model) stops it with the reason.
    let stopped: string | null = null;
    const clock30 = new StepClock(fullAfter * 60_000);
    let half = batched.length > 0;
    const watch = setInterval(() => {
      if (half && clock30.late()) {
        half = false;
        most = fullBudget;
        // One minute: the shared layer cancels the batches still open and asks their questions
        // one call each.
        ask([], 1);
        console.log(
          `[${clock()}] This step has taken ${fullAfter} minutes: the rest is asked at the full price, up to ${usd(most)}.`,
        );
      }
      keepCap();
      const w = pump.lastWait;
      if (!w || waitIsNote(w) || w.kind === 'provider_busy') return;
      stopped = waitText(w);
      pump.stop();
    }, 3000);
    const deps = { runner, pump, runId };
    const theBook = { key, title, author, lang, script, printedPages };
    const progress = (step: string, done: number, total: number) => {
      clock30.at(step);
      console.log(
        `[${clock()}] ${step}: ${done} of ${total} · spent ${usd(spentTotal(state.db).usd)} of ${usd(most)}`,
      );
    };
    const base = path.join(out, `${path.basename(file).replace(/\.[^.]+$/, '')}-${what}`);
    mkdirSync(out, { recursive: true });
    try {
      if (worthFile) {
        if (!conf.worth) throw new Error(`the setup "${setup}" has no worth check`);
        const groups = (
          JSON.parse(readFileSync(worthFile, 'utf8')) as {
            groups: { name: string; cards: WorthCard[]; remarks: Remark[] }[];
          }
        ).groups;
        const refusals: { stage: string; model: string }[] = [];
        const verdicts: WorthVerdict[] = [];
        for (const g of groups) {
          const got = await judgeWorth(
            deps,
            theBook,
            g.cards,
            conf.worth,
            `worth-test|${g.name}`,
            { ...o, remarks: g.remarks },
            refusals,
            progress,
          );
          verdicts.push(...got.values());
        }
        const text = JSON.stringify({ title, setup, verdicts, refusals }, null, 1);
        writeFileSync(path.join(out, 'worth.json'), text);
        end('done', null, text);
        console.log(
          `[${clock()}] Done: ${verdicts.length} cards judged. The copy has spent ${usd(spentTotal(state.db).usd)} of ${usd(budget)}.\n${path.join(out, 'worth.json')}`,
        );
        return 0;
      }
      if (job) {
        const results = (
          await compareModels(
            deps,
            theBook,
            job,
            compared.map((r) => modelOfRole(r)),
            input,
            o,
            progress,
            job === 'terms'
              ? {
                  ...wikipediaLookup(lang, path.join(out, 'articles.json')),
                  entry: wiktionaryEntry(lang, path.join(out, 'dictionary.json')),
                }
              : null,
          )
        ).map(({ asked, ...r }) => ({ ...r, costs: askedMetrics(cdb, asked) }));
        const text = JSON.stringify({ title, job, options: o, input, results }, null, 1);
        writeFileSync(`${base}.json`, text);
        end('done', null, text);
        for (const r of results)
          console.log(
            `[${clock()}] ${r.model}: ${r.error ?? 'done'}, $${r.costs.costUsd.toFixed(4)}, ${r.costs.requests} requests, ${Math.round(r.costs.busySeconds)} s`,
          );
        console.log(
          `[${clock()}] Done: the copy has spent ${usd(spentTotal(state.db).usd)} of ${usd(budget)}.\n${base}.json`,
        );
        return 0;
      }
      const lookup = conf.terms
        ? {
            ...wikipediaLookup(lang, path.join(out, 'articles.json')),
            entry: wiktionaryEntry(lang, path.join(out, 'dictionary.json')),
          }
        : null;
      const evidence = conf.evidence ? healthEvidence(path.join(out, 'evidence.json')) : null;
      const run = finishFile
        ? await finishRun(
            deps,
            theBook,
            conf,
            setup,
            (JSON.parse(readFileSync(finishFile, 'utf8')) as { run: Omit<CardRun, 'asked'> }).run,
            o,
            progress,
            lookup,
            evidence,
          )
        : await (conf.onePass ? runOnePass : runCards)(
            deps,
            theBook,
            conf,
            setup,
            { ...o, until, onlyChapters: input.chapters?.length ? input.chapters : null },
            progress,
            lookup,
            evidence,
          );
      const costs = askedMetrics(cdb, run.asked);
      const json = JSON.stringify(
        {
          title,
          author,
          setup,
          ...(drawn ? { passage: drawn } : {}),
          run: { ...run, asked: undefined },
          costs,
        },
        null,
        1,
      );
      writeFileSync(`${base}.json`, json);
      writeFileSync(`${base}.md`, cardsListing(title, setup, run, costs));
      end('done', null, json);
      console.log(
        `[${clock()}] Done: ${run.report.kept} cards kept, ${run.report.leftOut} left out. This run's questions cost ${usd(costs.costUsd)} (stored answers included); the copy has spent ${usd(spentTotal(state.db).usd)} of ${usd(budget)}.\n${base}.md`,
      );
      return 0;
    } catch (err) {
      const spent = usd(spentTotal(state.db).usd);
      if (stopped) {
        end('stopped', stopped, null);
        console.error(
          `[${clock()}] Stopped: ${stopped} The copy has spent ${spent} of ${usd(budget)}. Every answer so far is stored; the same command goes on from here.`,
        );
        return 2;
      }
      end('failed', (err as Error).message, null);
      console.error(`[${clock()}] Failed: ${(err as Error).message}. The copy has spent ${spent}.`);
      if (process.env.CARDS_TRACE) console.error((err as Error).stack);
      return 1;
    } finally {
      clearInterval(watch);
      pump.stop();
    }
  } finally {
    cdb.close();
    state.db.close();
  }
}
