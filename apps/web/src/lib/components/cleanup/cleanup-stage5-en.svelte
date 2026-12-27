<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * English books part F: an English library's "Genres and tags" on /cleanup (the redesign of
   * 2026-12-27), drawn as the prototype's `stepPage`: where it stands while it works, the
   * totals, its lists (each book's change, written or listed; the check on the held-out half of
   * the labeled books), the check in one sentence, its switch (On waits for the Preview to
   * finish), Run it again and every other number. What stops or holds the step is drawn by the
   * page above this body.
   */
  import { onMount } from 'svelte';
  import type {
    CleanupApi,
    CleanupStage,
    Stage5Proposal,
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
    en5Bar,
    en5CheckText,
    en5CountLines,
    en5GateTable,
    type En5Status
  } from '$lib/cleanup/stage5-en-text';
  import {
    stage5BarsOf,
    stage5ListName,
    stage5ListedLabel,
    tagChangeText,
    type Stage5Bars
  } from '$lib/cleanup/stage5-text';
  import GateTable from './cleanup-gate-table.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepChange from './step/step-change.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepEmpty from './step/step-empty.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  /** For the lists; a page that does not pass it shows them without their books. */
  export let api: CleanupApi | null = null;
  export let stage: CleanupStage;
  export let status: En5Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const STEP_NAME = STEP.s5.n;
  const WORDS = STEP_SWITCH.s5;
  const AGAIN = STEP_AGAIN.s5;

  $: p = status?.progress ?? null;
  $: done = p?.phase === 'done' && !p.error;
  $: working = stage.mode !== 'off' && !!p && p.phase !== 'done' && !p.error;
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: bars = [en5Bar(p), writeProgress].filter((b): b is ProgressBar => b !== null);
  $: written = writtenLine(status?.write, stage.mode);
  // What it waits for (a failed run says so in its own notice, not here too).
  $: standing =
    stage.mode === 'off'
      ? ''
      : [status?.waiting && !p?.error ? plain(status.waiting) : '', p?.wait ?? '']
          .filter(Boolean)
          .join(' ');

  /** What the step does that its switch does not say. */
  const FACTS = [
    'The models read each book’s store pages and its own subjects. What can be kept is a genre, a subject or a story tag, added to the book’s tags under its English name.'
  ];

  // The lists of changes: one book's change per row, written or listed.
  const STATES = ['applied', 'proposed'];
  interface ListState {
    /** null: not counted yet, or the count could not be had. */
    total: number | null;
    rows: Stage5Proposal[];
    offset: number;
    error: string;
  }
  let lists: Record<string, ListState> = Object.fromEntries(
    STATES.map((s) => [s, { total: null, rows: [], offset: 0, error: '' }])
  );
  let asked: Record<string, number> = {};
  /** A new object each time: the app compiles `immutable`, so a changed field alone draws nothing. */
  function change(state: string, part: Partial<ListState>) {
    lists = { ...lists, [state]: { ...lists[state], ...part } };
  }
  /** What each list holds in all (its row's number; a search's is the list's own). */
  let counts: Record<string, number> = {};

  async function load(state: string, offset = 0) {
    if (!api) return;
    const mine = (asked[state] = (asked[state] ?? 0) + 1);
    change(state, { offset, error: '' });
    try {
      const r = await api.finding(finding).stage5Proposals({ state, offset, limit: PAGE });
      if (mine !== asked[state]) return;
      change(state, { rows: r.rows, total: r.total });
      if (!finding) counts = { ...counts, [state]: r.total };
    } catch (err) {
      if (mine === asked[state])
        change(state, { rows: [], total: null, error: (err as Error).message });
    }
  }

  /** The bars of the check on the labeled books (the server's settings). */
  let gateBars: Stage5Bars | null = null;
  onMount(() => {
    // A row says how many its list holds, so each list is asked for once the panel shows.
    for (const s of STATES) void load(s);
    void (async () => {
      try {
        if (api) gateBars = stage5BarsOf((await api.settings()).settings.gate, 'stage5En');
      } catch {
        // The table then shows no bar.
      }
    })();
  });

  const asMode = (v: string) => v as StageMode;

  $: gate = p?.gate ?? null;
  $: below = gate?.below ?? [];
  $: held = below.length > 0 || (status?.fieldPauses ?? []).length > 0;
  $: shownStates = api
    ? STATES.filter(
        (s) => s !== 'proposed' || stage.mode !== 'on' || (lists.proposed.total ?? 0) > 0
      )
    : [];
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
      ? [{ n: n(p.counts.books), label: stage5ListedLabel(stage.mode, held) }]
      : [])
  ];
  // Every figure that is not in a block above.
  $: tech = [
    ...FACTS,
    ...(done ? en5CountLines(p?.counts ?? null) : []),
    typeof p?.costUsd === 'number' ? `AI cost: $${p.costUsd.toFixed(2)}` : '',
    written ?? ''
  ].filter(Boolean);
</script>

<div data-testid="cleanup-stage-5">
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
        name={stage5ListName(s, stage.mode, held)}
        count={counts[s] ?? null}
        step={STEP_NAME}
        testid="cleanup-stage-5-list-{s}"
        on:open={() => void load(s)}
      >
        <StepListView
          total={lists[s].error ? null : lists[s].total}
          offset={lists[s].offset}
          pageSize={PAGE}
          error={lists[s].error}
          search={(q) => {
            finding = q;
            return load(s);
          }}
          on:page={(e) => void load(s, e.detail)}
        >
          {#each lists[s].rows as row (row.id)}
            <StepChange
              book={{
                title: row.title || `Calibre book ${row.calibreId}`,
                lines: [row.series ?? ''],
                library: api?.libraryId ?? null,
                calibreId: row.calibreId
              }}
              field="Tags"
              text={tagChangeText(row.change)}
              source={row.reason ?? ''}
            />
          {/each}
        </StepListView>
      </StepList>
    {/each}
    <StepList
      name="Checked on the labeled books"
      step={STEP_NAME}
      testid="cleanup-stage-5-gate-list"
    >
      {#if gate}
        <GateTable
          rows={en5GateTable(gate, gateBars)}
          heads={['What is checked', 'Right', 'Needs at least', 'Books']}
          hint="Labeled books are books whose right answers were checked by hand. Before this step may write a field, it must get that field right on them at least as often as the bar says. The figures are of the half of the labeled books the rules were not made from."
        />
      {:else}
        <StepEmpty title="Nothing yet" text="The labeled books have not been checked yet." />
      {/if}
    </StepList>
  </StepBlock>

  {#if gate}
    <StepBlock title="Can it be trusted?">
      <StepCheck ok={below.length === 0} text={en5CheckText(gate)} />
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
    <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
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

  <StepTech lines={tech} testid="cleanup-details-5" />
</div>
