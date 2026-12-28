<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Daily runs" (the prototype's `SAFE.runs` and `runPanel`): every run of the library, newest
   * first, as a table, and one run's report in a panel of its own. A part of the report is there
   * only when the run has something to say in it.
   */
  import { onMount } from 'svelte';
  import {
    RUN_TRIGGERS,
    audienceView,
    readerBookHref,
    runDidText,
    runReportView,
    type ArrivalsReport
  } from '$lib/cleanup/arrivals-text';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { tookText } from '$lib/cleanup/run-steps';
  import { dayTime } from '$lib/cleanup/run-view';
  import StepBlock from './step/step-block.svelte';
  import StepBook from './step/step-book.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepPanel from './step/step-panel.svelte';
  import StepRun from './step/step-run.svelte';
  import StepRuns from './step/step-runs.svelte';
  import StepStats from './step/step-stats.svelte';

  export let api: CleanupApi;
  /** The library the page is of (its books’ covers are asked for there). */
  export let libraryId: string | null = api.libraryId;
  /** Minutes a file must be unchanged before it is taken (the server's setting); null: unknown. */
  export let settleMinutes: number | null = null;

  const PAGE = 20;
  type Run = Record<string, unknown>;

  let total: number | null = null;
  let offset = 0;
  let runs: Run[] = [];
  let error = '';
  let open: Run | null = null;

  async function load(at = 0) {
    error = '';
    try {
      const r = await api.arrivalsList('runs', at, PAGE);
      runs = r.items;
      total = r.total;
      offset = at;
    } catch (err) {
      error = (err as Error).message;
    }
  }
  onMount(() => void load());

  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const why = (r: Run) => RUN_TRIGGERS[str(r.trigger)] ?? str(r.trigger);
  const took = (r: Run) =>
    r.finished_at ? tookText(num(r.finished_at) - num(r.started_at)) || 'under a second' : '—';
  const reportOf = (r: Run) =>
    r.report && typeof r.report === 'object' ? (r.report as ArrivalsReport) : null;
  $: view = open && reportOf(open) ? runReportView(reportOf(open) as ArrivalsReport) : null;
  $: audience = open ? audienceView(reportOf(open)?.audience) : null;
  $: settled = runs.some((r) => str(r.trigger) === 'files settled');
</script>

<StepListView
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyTitle="No run yet"
  emptyText="The first run is listed here once it has started."
  testid="arrivals-runs"
  on:page={(e) => void load(e.detail)}
>
  <StepRuns
    rows={runs.map((r) => ({
      id: str(r.id),
      started: dayTime(num(r.started_at)),
      why: why(r),
      did: runDidText(r),
      took: took(r),
      running: str(r.state) === 'running'
    }))}
    rowTestid="arrivals-run"
    on:report={(e) => (open = runs.find((r) => str(r.id) === e.detail) ?? null)}
  />
</StepListView>
{#if settled}
  <StepHint>
    “After new files settled” is the second run of a day: the scheduled run finds new files but
    takes a file only once it has stopped changing for {settleMinutes
      ? `${n(settleMinutes)} minutes`
      : 'a while'}, so a follow-up run adds them.
  </StepHint>
{/if}

{#if open}
  <StepPanel
    title="Run {str(open.id)}"
    subtitle="{dayTime(num(open.started_at))} · {why(open)}{open.finished_at
      ? ` · took ${took(open)}`
      : ''}"
    testid="arrivals-report"
    on:close={() => (open = null)}
  >
    {#if !view}
      <StepBlock title="What it did">
        <StepRun line={runDidText(open)} />
        <StepHint>This run left no report.</StepHint>
      </StepBlock>
    {:else if view.quiet}
      <StepBlock title="New files">
        <StepRun line="None" />
        <StepHint
          >The run found no new file, so it added and wrote nothing.{view.passedOver
            ? ` ${n(view.passedOver)} ${view.passedOver === 1 ? 'file' : 'files'} in the download folder ${view.passedOver === 1 ? 'is not a book and was' : 'are not books and were'} passed over.`
            : ''}</StepHint
        >
      </StepBlock>
    {:else}
      {#if view.files.length}
        <StepBlock title="New files"><StepStats items={view.files} /></StepBlock>
      {/if}
      {#if view.happened.length}
        <StepBlock title="What happened to them"><StepStats items={view.happened} /></StepBlock>
      {/if}
      {#if view.estimate}
        <StepBlock title="If adding new books were On"><p>{view.estimate}</p></StepBlock>
      {/if}
      {#if view.written.length || view.check}
        <StepBlock title="Written to Calibre">
          {#if view.written.length}
            <div class="rn-tw">
              <table class="rn-hist">
                {#each view.written as w (w.step)}<tr><td>{w.step}</td><td>{w.count}</td></tr
                  >{/each}
              </table>
            </div>
          {/if}
          {#if view.check}<StepCheck ok={view.check.ok} text={view.check.text} />{/if}
        </StepBlock>
      {/if}
      {#if view.held.length}
        <StepBlock title="Held by a check">
          <div class="rn-tw">
            <table class="rn-hist">
              {#each view.held as w (w.step)}<tr><td>{w.step}</td><td>{w.count}</td></tr>{/each}
            </table>
          </div>
        </StepBlock>
      {/if}
      {#if view.listed.length}
        <StepBlock title="Listed, not written">
          <div class="rn-tw">
            <table class="rn-hist">
              {#each view.listed as w (w.step)}<tr><td>{w.step}</td><td>{w.count}</td></tr>{/each}
            </table>
          </div>
        </StepBlock>
      {/if}
      {#if view.kept}
        <StepBlock title="Kept, not removed ({n(view.kept.total)})">
          <StepHint>
            A copy that changed after the run looked at it is kept, so nothing you changed is lost.
          </StepHint>
          {#each view.kept.books as b (b.calibreId)}
            <StepBook
              card
              title={b.title}
              lines={[b.why]}
              library={libraryId}
              calibreId={b.calibreId}
              href={readerBookHref(b)}
            />
          {/each}
        </StepBlock>
      {/if}
      {#if view.guesses.length}
        <StepBlock title="Series numbers that are best guesses">
          {#each view.guesses as g (g)}<p>{g}</p>{/each}
        </StepBlock>
      {/if}
      {#if view.aiCost}
        <StepBlock title="AI cost of this run"><StepRun line={view.aiCost} /></StepBlock>
      {/if}
    {/if}
    {#if audience}
      <StepBlock title="Whom its new light novels are for">
        <StepStats items={audience.items} />
        {#each audience.books as b (b.id)}
          <StepBook
            card
            title={b.title}
            lines={[b.line]}
            library={b.library}
            calibreId={b.calibreId}
            href={readerBookHref({ reader_book_id: b.id })}
          />
        {/each}
        {#if audience.cost}<StepRun line="AI cost: {audience.cost}" />{/if}
      </StepBlock>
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
  .rn-hist td {
    border-bottom: var(--c-border-width, 1px) solid var(--c-line);
    padding: 8px 6px;
    text-align: left;
    vertical-align: top;
  }
</style>
