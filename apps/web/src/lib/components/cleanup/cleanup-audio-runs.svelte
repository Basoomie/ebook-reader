<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Daily runs" of an audiobook library (the prototype's `SAFE.aruns`): every run, newest first,
   * as the same table the Books page draws, and one run's report in a panel of its own. A part of
   * the report is there only when the run has something to say in it.
   */
  import { plainWords } from '$lib/cleanup/audio-text';
  import { runDid, runReport, runReportView, runWhy } from '$lib/cleanup/audio-ask-text';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { tookText } from '$lib/cleanup/run-steps';
  import { dayTime } from '$lib/cleanup/run-view';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPanel from './step/step-panel.svelte';
  import StepRun from './step/step-run.svelte';
  import StepRuns from './step/step-runs.svelte';
  import StepStats from './step/step-stats.svelte';

  export let api: CleanupApi;
  /** The run and its phase: the table is read again when it changes. */
  export let run = '';

  const PAGE = 20;
  type Run = Record<string, unknown>;

  let total: number | null = null;
  let offset = 0;
  let runs: Run[] = [];
  let error = '';
  let open: Run | null = null;
  let loadedFor: string | null = null;

  $: if (run !== loadedFor) {
    loadedFor = run;
    void load(offset);
  }

  async function load(at = 0) {
    error = '';
    try {
      const r = await api.audioArrivals('runs', at, PAGE);
      runs = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const took = (r: Run) =>
    r.finished_at ? tookText(num(r.finished_at) - num(r.started_at)) || 'under a second' : '—';
  const viewOf = (r: Run | null) => {
    const report = r ? runReport(r) : null;
    return report ? runReportView(report) : null;
  };
  $: view = viewOf(open);
</script>

<StepListView
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyTitle="No run yet"
  emptyText="The first run is listed here once it has started."
  testid="audio-arrivals-items"
  on:page={(e) => void load(e.detail)}
>
  <StepRuns
    rows={runs.map((r) => ({
      id: str(r.id),
      started: dayTime(num(r.started_at)),
      why: runWhy(r.trigger),
      did: runDid(r),
      took: took(r),
      running: str(r.state) === 'running'
    }))}
    rowTestid="audio-run"
    on:report={(e) => (open = runs.find((r) => str(r.id) === e.detail) ?? null)}
  />
</StepListView>

{#if open}
  <StepPanel
    title="Run {str(open.id)}"
    subtitle="{dayTime(num(open.started_at))} · {runWhy(open.trigger)}{open.finished_at
      ? ` · took ${took(open)}`
      : ''}"
    testid="audio-run-report"
    on:close={() => (open = null)}
  >
    {#if !view}
      <StepBlock title="What it did">
        <StepRun line={runDid(open)} />
        <StepHint>This run left no report.</StepHint>
      </StepBlock>
    {:else if !view.happened.length && !view.changed.length}
      <StepBlock title="New audiobooks">
        <StepRun line="None" />
        <StepHint>The run found nothing new, so it added and changed nothing.</StepHint>
      </StepBlock>
    {:else}
      {#if view.happened.length}
        <StepBlock title="What happened to the new recordings">
          <StepStats items={view.happened} />
        </StepBlock>
      {/if}
      {#if view.changed.length}
        <StepBlock title="Books already in the library"
          ><StepStats items={view.changed} /></StepBlock
        >
      {/if}
      {#if view.aiCost}
        <StepBlock title="AI cost of this run"><StepRun line={view.aiCost} /></StepBlock>
      {/if}
    {/if}
    {#if open.error}
      <StepBlock title="Why it stopped"><p>{plainWords(str(open.error))}</p></StepBlock>
    {/if}
  </StepPanel>
{/if}
