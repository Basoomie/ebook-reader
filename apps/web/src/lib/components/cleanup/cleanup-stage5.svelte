<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Genres and tags" on /cleanup (WP20f; the redesign of 2026-12-27), drawn as the prototype's
   * `stepPage`: where it stands while it works, the totals, its lists (each book's change by
   * state with where each tag came from, how often each term is used, the labeled books' check),
   * the check in one sentence, its switch, Run it again, the given-up AI questions and every
   * other number. What stops or holds the step is drawn by the page above this body.
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import type {
    CleanupApi,
    CleanupStage,
    Stage5Proposal,
    Stage5Status,
    StageMode
  } from '$lib/cleanup/cleanup-api';
  import { n, type ProgressBar } from '$lib/cleanup/cleanup-text';
  import {
    AGAIN_NEW_BOOKS,
    NEW_BOOKS_EITHER_WAY,
    STEP,
    STEP_AGAIN,
    STEP_SWITCH
  } from '$lib/cleanup/run-steps';
  import { writeBar, writtenLine } from '$lib/cleanup/stage4-text';
  import {
    formatCounts,
    removalCounts,
    sourceText,
    stage5Bar,
    stage5BarsOf,
    stage5CheckText,
    stage5CountsLine,
    stage5GateMore,
    stage5GateRows,
    stage5Line,
    stage5ListName,
    stage5ListedLabel,
    tagChangeText,
    termCounts,
    type Stage5Bars
  } from '$lib/cleanup/stage5-text';
  import { askTool } from '$lib/cleanup/step-ask';
  import GateTable from './cleanup-gate-table.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepChange from './step/step-change.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepEmpty from './step/step-empty.svelte';
  import StepFile from './step/step-file.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepMore from './step/step-more.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: Stage5Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;

  const dispatch = createEventDispatcher<{ changed: void }>();
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const STEP_NAME = STEP.s5.n;
  const WORDS = STEP_SWITCH.s5;
  const AGAIN = STEP_AGAIN.s5;

  $: p = status?.progress ?? null;
  $: done = p?.phase === 'done' && !p.error;
  $: working = stage.mode !== 'off' && !!p && p.phase !== 'done' && !p.error;
  $: bar = stage5Bar(p);
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: bars = [bar, writeProgress].filter((b): b is ProgressBar => b !== null);
  // Once nothing is being written: what was written, in one line.
  $: written = writtenLine(status?.write, stage.mode);
  $: labelOf = new Map((status?.terms ?? []).map((t) => [t.ja, t]));
  // What it is doing or waits for (a failed run says so in its own notice, not here too).
  $: standing =
    stage.mode === 'off'
      ? ''
      : [
          status?.waiting && !p?.error ? plain(status.waiting) : '',
          p && !done && !p.error ? stage5Line(p) : '',
          p?.wait ?? ''
        ]
          .filter(Boolean)
          .join(' ');

  /** What the step does that its switch does not say. */
  const FACTS = [
    'RanobeDB and the stores’ categories add their genres too. Each book gets its own.',
    'On also adds the book’s format to its tags, and takes off the Google Books categories and the old workflow tags.'
  ];

  const TOOL_AI = {
    title: 'Ask the given-up questions again',
    what: 'A question is given up after the model failed to answer several times. This asks those once more; answered questions are never asked or paid for again.'
  };
  let message = '';
  let actionError = '';
  let askingAgain = false;
  async function askAiAgain() {
    if (!(await askTool(TOOL_AI.title, 'Only the questions that were given up are sent again.')))
      return;
    askingAgain = true;
    actionError = '';
    try {
      const r = await api.askStage5AiAgain();
      message = `${n(r.questions)} given-up questions asked again; every book is then decided again.`;
      dispatch('changed');
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      askingAgain = false;
    }
  }

  // The four lists of changes: one book's change per row, by the state of the change.
  const STATES = ['applied', 'proposed', 'skipped', 'undone'];
  const CHIPS = [
    [
      { id: '', label: 'All' },
      { id: 'read', label: 'Read from the stores' },
      { id: 'outside', label: 'Never read from the stores (old tags only)' }
    ]
  ];
  interface ListState {
    /** null: not counted yet, or the count could not be had. */
    total: number | null;
    /** How many the chip pressed shows (null while its page loads). */
    shown: number | null;
    rows: Stage5Proposal[];
    offset: number;
    which: string;
    error: string;
  }
  const blank = (): ListState => ({
    total: null,
    shown: null,
    rows: [],
    offset: 0,
    which: '',
    error: ''
  });
  let lists: Record<string, ListState> = Object.fromEntries(STATES.map((s) => [s, blank()]));
  let asked: Record<string, number> = {};
  /** A new object each time: the app compiles `immutable`, so a changed field alone draws nothing. */
  function change(state: string, part: Partial<ListState>) {
    lists = { ...lists, [state]: { ...lists[state], ...part } };
  }

  async function load(state: string, offset = 0, which = lists[state].which, keep = false) {
    const mine = (asked[state] = (asked[state] ?? 0) + 1);
    // A search keeps its rows until the next ones are there.
    change(state, { offset, which, error: '', ...(keep ? {} : { shown: null }) });
    try {
      const r = await api.finding(finding).stage5Proposals({
        state,
        outside: which === '' ? undefined : which === 'outside',
        offset,
        limit: PAGE
      });
      if (mine !== asked[state]) return;
      change(state, {
        rows: r.rows,
        shown: r.total,
        total: which === '' && !finding ? r.total : lists[state].total
      });
    } catch (err) {
      if (mine === asked[state]) change(state, { rows: [], error: (err as Error).message });
    }
  }

  /** The bars of the check on the labeled books (the server's settings). */
  let gateBars: { text: Stage5Bars | null; manga: Stage5Bars | null } = { text: null, manga: null };
  onMount(() => {
    // A row says how many its list holds, so each list is asked for once the panel shows.
    for (const s of STATES) void load(s);
    void (async () => {
      try {
        const g: unknown = (await api.settings()).settings.gate;
        gateBars = { text: stage5BarsOf(g, 'stage5'), manga: stage5BarsOf(g, 'stage5Manga') };
      } catch {
        // The table then shows no bar.
      }
    })();
  });

  const from = (row: Stage5Proposal) => (label: string) => {
    const t = labelOf.get(label);
    const s = t ? row.sources[t.id] : undefined;
    return s ? sourceText(s) : 'its format, from the stores';
  };
  $: rowText = (row: Stage5Proposal) => tagChangeText(row.change, from(row));

  const asMode = (v: string) => v as StageMode;
  const KINDS = [
    ['genre', 'Genres'],
    ['subject', 'Nonfiction subjects'],
    ['tag', 'Tags'],
    ['adaptation', 'Adaptations']
  ];
  const join = (items: { label: string; n: number }[]) =>
    items.map((t) => `${t.label} ${n(t.n)}`).join(' · ') || 'none';

  $: gate = p?.gate ?? null;
  $: noLabels = !!gate && gate.books.genres === 0 && gate.books.tags === 0;
  $: below = gate ? [...gate.below, ...(gate.manga?.below ?? []).map((b) => `manga ${b}`)] : [];
  $: gateText = stage5CheckText(gate);
  // The list of what is listed and not written exists on Preview, and while On only as long
  // as it holds something (changes still being written, or held by the check).
  $: shownStates = STATES.filter(
    (s) => s !== 'proposed' || stage.mode !== 'on' || (lists.proposed.total ?? 0) > 0
  );
  $: w = status?.write ?? null;
  $: stats = [
    ...(w
      ? [
          {
            n: n(w.changes.done),
            label:
              w.changes.total > w.changes.done
                ? `of ${n(w.changes.total)} changes written`
                : 'changes written'
          },
          { n: n(w.books.done), label: 'books changed' }
        ]
      : []),
    ...(done && p?.counts
      ? [{ n: n(p.counts.books), label: stage5ListedLabel(stage.mode, below.length > 0) }]
      : [])
  ];
  $: gaveUp = p?.answers?.failed ?? 0;
  // Every figure that is not in a block above.
  $: tech = [
    ...FACTS,
    ...(p
      ? [
          done ? stage5Line(p) : '',
          written ?? '',
          p.counts && done ? stage5CountsLine(p.counts) : '',
          `${n(p.items)} books read by the models (${n(p.labeledItems)} in the labeled books’ series) · ${n(p.asked)} answered by both · ${n(p.oneModel)} terms only one model gave (left out) · ${n(p.droppedTerms)} answers not on the lists (dropped)${
            p.marks !== null ? ` · old workflow tags recorded for ${n(p.marks)} book tags` : ''
          }`
        ]
      : [])
  ].filter(Boolean);
</script>

<div data-testid="cleanup-stage-5">
  {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
  {#if p?.error && stage.mode !== 'off'}
    <p class="c-notice" role="alert">Genres and tags failed: {p.error}</p>
  {/if}

  <StepWork {bars} text={standing} testid="cleanup-stage-5-progress" />

  {#if stats.length}
    <StepBlock title="All your books so far">
      <StepStats items={stats} />
    </StepBlock>
  {/if}

  <StepBlock title="Its lists">
    {#each shownStates as s (s)}
      <StepList
        name={stage5ListName(s, stage.mode, below.length > 0)}
        count={lists[s].total}
        step={STEP_NAME}
        testid={s === 'proposed' ? 'cleanup-stage-5-list' : `cleanup-stage-5-list-${s}`}
        on:open={() => void load(s, 0, '')}
      >
        <StepListView
          chips={CHIPS}
          picked={[lists[s].which]}
          total={lists[s].error ? null : lists[s].shown}
          offset={lists[s].offset}
          pageSize={PAGE}
          error={lists[s].error}
          search={(q) => {
            finding = q;
            return load(s, 0, lists[s].which, true);
          }}
          on:pick={(e) => void load(s, 0, e.detail.id)}
          on:page={(e) => void load(s, e.detail)}
        >
          {#each lists[s].rows as row (row.id)}
            <StepChange
              book={{
                title: row.title || `Calibre book ${row.calibreId}`,
                lines: [row.series ?? ''],
                library: api.libraryId,
                calibreId: row.calibreId
              }}
              field="Tags"
              text={rowText(row)}
              source={row.reason ?? ''}
            />
          {/each}
        </StepListView>
      </StepList>
    {/each}
    <StepList
      name="How often each genre and tag is used"
      step={STEP_NAME}
      testid="cleanup-stage-5-terms"
    >
      {#if status && p?.counts}
        <StepHint>How many books carry each genre and tag the cleanup wrote.</StepHint>
        {#each KINDS as [kind, title] (kind)}
          <StepFile
            name={title}
            lines={[join(termCounts(status, p.counts, kind))]}
            testid="cleanup-stage-5-counts-{kind}"
          />
        {/each}
        <StepFile
          name="Format"
          lines={[join(formatCounts(status, p.counts))]}
          testid="cleanup-stage-5-counts-format"
        />
        <StepFile
          name="Tags taken off"
          lines={[
            removalCounts(p.counts)
              .map((t) => `${t.tag} ${n(t.n)}`)
              .join(' · ') || 'none'
          ]}
          testid="cleanup-stage-5-removals"
        />
      {:else}
        <StepEmpty title="Nothing yet" text="The step has not counted its genres and tags yet." />
      {/if}
    </StepList>
    <StepList
      name="Checked on the labeled books"
      step={STEP_NAME}
      testid="cleanup-stage-5-gate-list"
    >
      {#if gate && !noLabels}
        <GateTable rows={stage5GateRows(gate, gateBars)} testid="cleanup-stage-5-gate-details" />
        <StepMore label="Every number of this check" lines={stage5GateMore(gate)} />
      {:else}
        <StepEmpty
          title="Nothing yet"
          text={noLabels
            ? 'No labeled books to check against: nothing is written.'
            : 'The labeled books have not been checked yet.'}
        />
      {/if}
    </StepList>
  </StepBlock>

  {#if gateText}
    <StepBlock title="Can it be trusted?" testid="cleanup-stage-5-gate">
      <StepCheck ok={!noLabels && below.length === 0} text={gateText} />
    </StepBlock>
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label={STEP_NAME}
      value={stage.mode}
      testid="cleanup-stage-5"
      options={[
        { value: 'off', label: 'Off', what: WORDS[0] },
        { value: 'analyse', label: 'Preview', what: WORDS[1] ?? '' },
        {
          value: 'on',
          label: 'On',
          what: WORDS[2] ?? '',
          disabled: !done,
          why: 'Waits for the Preview to finish.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <StepHint>
      {NEW_BOOKS_EITHER_WAY}{gate?.pair
        ? ' One exception: what only the two stronger models gave a manga is added only while this is On.'
        : ''}
    </StepHint>
  </StepBlock>

  <StepBlock title="Run it again">
    <StepTool title={AGAIN[0]} what="{AGAIN[1]} {AGAIN_NEW_BOOKS}">
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="cleanup-analyse-again-5"
        disabled={working}
        on:click={() => analyseAgain(5)}>{working ? 'Working…' : AGAIN[0]}</button
      >
    </StepTool>
  </StepBlock>

  <StepBlock title="AI questions it gave up on">
    <StepTool title={TOOL_AI.title} what={TOOL_AI.what}>
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="cleanup-stage-5-ask-again"
        disabled={askingAgain || gaveUp === 0}
        on:click={askAiAgain}>Ask again</button
      >
    </StepTool>
    {#if message}<StepHint>{message}</StepHint>{/if}
  </StepBlock>

  <StepTech lines={tech} testid="cleanup-details-5" />
</div>
