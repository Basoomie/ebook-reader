<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The daily run's own pieces on /cleanup (WP20g; the redesign of 2026-12-27), drawn as the
   * prototype's `stepPage` and `SAFE.runswitch`:
   * - `step`: the blocks of one of the run's own steps (scan, archives, convert, compare, add):
   *   "All your books so far" where there are totals, "Waiting on you", "Its lists" (each row
   *   with its count, opening the list's panel), "Downloads" and "Every number of this step";
   * - `only={['switch']}`: the daily run's switch, Off / Preview / On (each asks first);
   * - neither: everything at once, for a place that has no page of its own.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    ARRIVALS_MODE_LABELS,
    RUN_ONLY_STEPS,
    RUN_SWITCH_WHAT,
    arrivalsReportLines,
    arrivalsSummary,
    pictureStats,
    stepLists,
    stepTechLines,
    type ArrivalsMode,
    type ArrivalsStatus,
    type StepListDef
  } from '$lib/cleanup/arrivals-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { pagePath } from '$lib/data/env';
  import Question from './cleanup-arrivals-question.svelte';
  import Rows, { plainLine } from './cleanup-arrivals-rows.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** The library the page is of (its books’ covers are asked for there). */
  export let libraryId: string | null = api.libraryId;
  /** One of the run's own steps: its blocks. */
  export let step: string | null = null;
  /** 'switch': the daily run's switch alone. */
  export let only: string[] | null = null;
  /** Minutes a file must be unchanged before it is taken (the server's setting), for a list's name. */
  export let settleMinutes: number | null = null;

  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();

  let status: ArrivalsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let lists: Record<
    string,
    {
      total: number;
      items: Record<string, unknown>[];
      offset: number;
      all?: number;
      error?: string;
    }
  > = {};
  /** Lists of files, not of books: their box searches by file name. */
  const FILE_LISTS = ['not_imported', 'waiting', 'archives'];

  $: whole = !step && !only;
  $: pictures = status?.pairs.some((p) => p.convert) ?? false;
  $: shape = { pictures, settleMinutes };
  $: steps = step ? [step] : whole ? RUN_ONLY_STEPS : [];
  $: defs = steps.flatMap((id) =>
    stepLists(id, shape).map((l): StepListDef & { step: string } => ({ ...l, step: id }))
  );
  $: stats = step === 'convert' && status ? pictureStats(status.pairs) : [];
  $: tech = step && status ? stepTechLines(step, status) : [];
  $: showQuestion = step === 'compare' || whole;
  $: reportLines = whole ? arrivalsReportLines(status).map(plainLine) : [];

  // A row says how many its list holds, so each list is asked for once the step is shown.
  const asked = new Set<string>();
  $: if (status)
    for (const l of defs)
      if (!asked.has(l.id)) {
        asked.add(l.id);
        void load(l.id);
      }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.arrivals();
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function act(fn: () => Promise<ArrivalsStatus | unknown>) {
    error = '';
    busy = true;
    try {
      const r = await fn();
      if (r && typeof r === 'object' && 'mode' in (r as object)) status = r as ArrivalsStatus;
      else await refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function setMode(mode: ArrivalsMode) {
    if (!status || status.mode === mode) return;
    const ok = await confirmDestructive({
      title: `Switch to ${ARRIVALS_MODE_LABELS[mode]}?`,
      message: [`The daily run: ${RUN_SWITCH_WHAT[mode]}`],
      confirmLabel: `Switch to ${ARRIVALS_MODE_LABELS[mode]}`,
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    await act(() => api.setArrivalsMode(mode));
  }

  async function load(id: string, offset = 0) {
    const fresh = newest(id);
    try {
      const r = await api.finding(finding).arrivalsList(id, offset, PAGE);
      if (!fresh()) return;
      lists = { ...lists, [id]: { ...r, offset, all: finding ? lists[id]?.all : r.total } };
    } catch (err) {
      if (!fresh()) return;
      lists = {
        ...lists,
        [id]: {
          total: lists[id]?.total ?? 0,
          items: [],
          offset,
          all: lists[id]?.all,
          error: (err as Error).message
        }
      };
    }
  }

  async function decide(id: number, decision: string) {
    await act(() => api.arrivalsDecide(id, decision));
    if (lists.chosen) await load('chosen', lists.chosen.offset ?? 0);
  }

  async function undo(batchId: number) {
    const ok = await confirmDestructive({
      title: 'Undo this batch?',
      message: [
        'The books this batch added are taken out of Calibre again. Their files stay in your download folder.'
      ],
      confirmLabel: 'Undo this batch',
      irreversible: false
    });
    if (!ok) return;
    await act(() => api.arrivalsUndo(batchId));
    await load('batches', lists.batches?.offset ?? 0);
  }

  async function downloadCsv() {
    try {
      const blob = await api.arrivalsNotImportedFile();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'not-imported.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      error = (err as Error).message;
    }
  }

  const asMode = (v: string) => v as ArrivalsMode;
  const stepName = (id: string) => STEP[id]?.n ?? '';
</script>

<div data-testid="arrivals-card">
  {#if whole}<h3 class="ar-h">New books (the daily run)</h3>{/if}
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if status}
    {#if whole}
      {#if status.pause}
        <StepNote
          title="The daily run is paused"
          text={status.pause.detail ?? status.pause.reason}
          testid="arrivals-paused"
        >
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.arrivalsResume())}
            data-testid="arrivals-resume">Resume the run</button
          >
        </StepNote>
      {/if}
      {#if status.importProblem && status.mode !== 'off'}
        <StepNote
          kind="held"
          title="The download folder is not being read"
          text="{status.importProblem}. Books added in Calibre are still checked."
          testid="arrivals-import-problem"
        />
      {/if}
      <StepBlock title={status.run ? 'In this run' : 'In the last run'}>
        <p data-testid="arrivals-summary">{arrivalsSummary(status)}</p>
        {#if status.run?.waiting}
          <StepHint><span data-testid="arrivals-waiting">{status.run.waiting}</span></StepHint>
        {/if}
        {#if status.run?.jGate?.books}
          <StepHint>
            <span data-testid="arrivals-jgate"
              >The stronger models’ second look, checked on the labeled books: {status.run.jGate
                .passed
                ? 'passed'
                : `below its bar on ${status.run.jGate.below.join(', ')} (there the first two models’ answer is used)`}.</span
            >
          </StepHint>
        {/if}
      </StepBlock>
    {/if}

    {#if whole || only?.includes('switch')}
      <StepBlock title={whole ? 'Its switch' : ''}>
        <StepSwitch
          label="The daily run"
          value={status.mode}
          {busy}
          testid="arrivals-mode"
          options={[
            { value: 'off', label: 'Off', what: RUN_SWITCH_WHAT.off },
            { value: 'analyse', label: 'Preview', what: RUN_SWITCH_WHAT.analyse },
            { value: 'on', label: 'On', what: RUN_SWITCH_WHAT.on }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
        <StepHint>
          The time of day, and the folder it looks in, are in
          <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-arrivals">Settings</a
          >.
        </StepHint>
      </StepBlock>
    {/if}

    {#if stats.length}
      <StepBlock title="All your books so far"><StepStats items={stats} /></StepBlock>
    {/if}

    {#if showQuestion && status.reviews > 0}
      <StepBlock title="Waiting on you">
        <StepList
          name="New books to look at"
          count={status.reviews}
          need="Until you decide, they are not added."
          sub="{n(
            status.reviews
          )} to decide · Until you decide, they are not added. · from the step “{stepName(
            'compare'
          )}”"
          testid="arrivals-list-reviews"
          on:close={() => {
            void refresh();
            if (lists.chosen) void load('chosen');
          }}
        >
          <Question {api} {libraryId} />
        </StepList>
      </StepBlock>
    {/if}

    {#if defs.length}
      <StepBlock title="Its lists">
        {#each defs as l (l.id)}
          <StepList
            name={l.title}
            count={lists[l.id]?.error ? null : (lists[l.id]?.all ?? null)}
            step={stepName(l.step)}
            testid="arrivals-list-{l.id}"
            on:open={() => void load(l.id)}
          >
            <StepListView
              total={lists[l.id] && !lists[l.id].error ? lists[l.id].total : null}
              offset={lists[l.id]?.offset ?? 0}
              pageSize={PAGE}
              error={lists[l.id]?.error ?? ''}
              searchHint={l.id === 'batches'
                ? 'Search for a book to see the batch that added it.'
                : ''}
              searchBy={FILE_LISTS.includes(l.id) ? 'files' : 'books'}
              search={(q) => {
                finding = q;
                return load(l.id);
              }}
              on:page={(e) => void load(l.id, e.detail)}
            >
              <Rows
                id={l.id}
                items={lists[l.id]?.items ?? []}
                {libraryId}
                {pictures}
                {busy}
                {decide}
                {undo}
              />
            </StepListView>
          </StepList>
        {/each}
      </StepBlock>
    {/if}

    {#if step === 'scan' || whole}
      <StepBlock title="Downloads">
        <StepTool
          title="The files not imported (CSV)"
          what="One row per file left out, with the reason."
        >
          <button class="c-btn c-btn-secondary c-btn-sm" on:click={downloadCsv}>Download</button>
        </StepTool>
      </StepBlock>
    {/if}

    {#if tech.length}<StepTech lines={tech} testid="arrivals-tech" />{/if}
    {#if whole}
      <StepTech
        label="Every number of the last run"
        lines={reportLines}
        testid="arrivals-details"
      />
    {/if}
  {:else if !error}
    <p class="ar-wait">Loading…</p>
  {/if}
</div>

<style>
  .ar-h {
    margin: 0 0 12px;
    font-family: 'Shippori Mincho', serif;
    font-size: 17px;
    font-weight: 700;
  }
  .ar-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
