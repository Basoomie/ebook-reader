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
  import { runDid, runReport, runReportView, runWhy } from '$lib/cleanup/audio-ask-text';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { tookText } from '$lib/cleanup/run-steps';
  import { dayTime } from '$lib/cleanup/run-view';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPanel from './step/step-panel.svelte';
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
  <div class="rn-tw">
    <table class="rn-hist">
      <tr><th>Run</th><th>Started</th><th>Why it ran</th><th>What it did</th><th>Took</th><th /></tr
      >
      {#each runs as r (r.id)}
        <tr data-testid="audio-run">
          <td>{str(r.id)}</td>
          <td>{dayTime(num(r.started_at))}</td>
          <td>{runWhy(r.trigger)}</td>
          <td>{runDid(r)}</td>
          <td>{took(r)}</td>
          <td>
            {#if str(r.state) !== 'running'}
              <button class="c-btn c-btn-ghost c-btn-sm" on:click={() => (open = r)}
                >Report ›</button
              >
            {/if}
          </td>
        </tr>
      {/each}
    </table>
  </div>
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
        <p class="rn-big">{runDid(open)}</p>
        <StepHint>This run left no report.</StepHint>
      </StepBlock>
    {:else if !view.happened.length && !view.changed.length}
      <StepBlock title="New audiobooks">
        <p class="rn-big">None</p>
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
        <StepBlock title="AI cost of this run"><p class="rn-big">{view.aiCost}</p></StepBlock>
      {/if}
    {/if}
    {#if open.error}
      <StepBlock title="Why it stopped"><p>{str(open.error)}</p></StepBlock>
    {/if}
  </StepPanel>
{/if}

<style>
  .rn-tw {
    overflow-x: auto;
  }
  .rn-hist {
    border-collapse: collapse;
    width: 100%;
    font-size: 14px;
  }
  .rn-hist td,
  .rn-hist th {
    border-bottom: var(--c-border-width, 1px) solid var(--c-line);
    padding: 8px 6px;
    text-align: left;
    vertical-align: top;
  }
  .rn-hist th {
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 500;
  }
  .rn-hist :global(.c-btn) {
    white-space: nowrap;
  }
  .rn-big {
    font-size: 22px;
    font-weight: 700;
  }
</style>
