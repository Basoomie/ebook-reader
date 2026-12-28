<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Series under two names". As a job's panel (the prototype's `stepPage` for a job outside the
   * run): a stop said at the top, where it stands, its totals so far, the question under "Waiting
   * on you", its lists (Merged, Kept separate, Your choices), its switch (every choice asks
   * first) and every number. With `question` it is only the question's own panel (the prototype's
   * `decidePanel`): the hint, "To decide / Your choices", and one card per pair.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STOPPED } from '$lib/cleanup/daily-ids-text';
  import {
    askSwitch,
    emptyPage,
    finishedLine,
    switchOptions,
    type ListPage
  } from '$lib/cleanup/link-steps';
  import { STEP } from '$lib/cleanup/run-steps';
  import {
    PAIRS_CHIPS,
    PAIRS_HINT,
    PAIRS_TITLE,
    PAIRS_UNTIL,
    seriesPairsBar,
    seriesPairsLines,
    seriesPairsState,
    type SeriesPair,
    type SeriesPairChoice,
    type SeriesPairsMode,
    type SeriesPairsStatus,
    type SeriesPairsView
  } from '$lib/cleanup/series-pairs-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { seriesPairsOnCopy } from '$lib/confirm/confirm-copy';
  import LinkSwitch from './cleanup-link-switch.svelte';
  import SeriesPairRow from './cleanup-series-pair-row.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepRun from './step/step-run.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepTech from './step/step-tech.svelte';

  export let api: CleanupApi;
  /** Only the question's panel body (opened straight from "Needs you"). */
  export let question = false;

  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const library = api.libraryId;
  const NAME = STEP.sp?.n ?? PAIRS_TITLE;
  /** The step this one waits for, by the name its panel has. */
  const WAITS = `Opens when “${STEP.s4.n}” has finished.`;
  const LISTS: { view: SeriesPairsView; name: string }[] = [
    { view: 'merge', name: 'Merged' },
    { view: 'separate', name: 'Kept separate' },
    { view: 'decided', name: 'Your choices' }
  ];
  const asView = (v: string) => v as SeriesPairsView;

  let status: SeriesPairsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let pages: Record<string, ListPage<SeriesPair>> = {};
  /** The question's view: to decide, or the choices made. */
  let asked = ['review'];
  /** How many pairs the user decided (null: not counted yet). */
  let chosen: number | null = null;
  let chosenAsked = false;
  /** The question's panel is open: its row stays while it is, whatever its count becomes. */
  let asking = false;

  // Until the status is in, the step counts as On: no way back is promised that may not exist.
  $: mode = status?.mode ?? 'on';
  $: bar = seriesPairsBar(status);
  $: lines = seriesPairsLines(status);
  $: stopped = lines.filter((l) => l.startsWith(STOPPED));
  $: counts = status?.progress.counts ?? { merge: 0, separate: 0, review: 0 };
  $: hasPairs = (status?.progress.pairs ?? 0) > 0;
  $: phase = status?.progress.phase ?? 'done';
  $: waiting =
    status && phase === 'write' && status.mode === 'on' ? status.progress.write.waiting : null;
  $: tech = status
    ? [
        ...lines.filter((l) => !l.startsWith(STOPPED)),
        finishedLine(phase, status.progress.finishedAt)
      ].filter(Boolean)
    : [];
  $: options = status
    ? switchOptions('sp').map((o) =>
        o.value === 'off' || status?.stage4Done ? o : { ...o, disabled: true, why: WAITS }
      )
    : [];
  $: if (hasPairs && !chosenAsked) {
    chosenAsked = true;
    void countChosen();
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.seriesPairs();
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

  onMount(() => {
    if (question) {
      void load('review');
      // Once, for the switch: a merge chosen while the step is On is written and stays.
      void api
        .seriesPairs()
        .then((st) => (status = st))
        .catch(() => undefined);
    } else void refresh();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function countChosen() {
    try {
      chosen = (await api.seriesPairList('decided', 0, 1)).total;
    } catch {
      chosen = null;
    }
  }

  async function setMode(mode: SeriesPairsMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(
            seriesPairsOnCopy(
              (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0),
              status.progress.counts.merge
            )
          )
        : await askSwitch('sp', mode);
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setSeriesPairsMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function load(view: string, offset = 0) {
    const fresh = newest(view);
    try {
      const r = await api.finding(finding).seriesPairList(asView(view), offset, PAGE);
      if (!fresh()) return;
      pages = { ...pages, [view]: { total: r.total, items: r.pairs, offset, error: '' } };
    } catch (err) {
      if (!fresh()) return;
      pages = {
        ...pages,
        [view]: { ...(pages[view] ?? emptyPage()), error: (err as Error).message }
      };
    }
  }

  /**
   * A choice, or taking one back. The card stays where it is and shows the choice (the list is
   * not read again, so nothing jumps); the counts follow.
   */
  async function decide(
    view: string,
    e: CustomEvent<{ pair: SeriesPair; choice: SeriesPairChoice }>
  ) {
    if (busy) return;
    error = '';
    busy = true;
    try {
      const next = await api.decideSeriesPair(e.detail.pair.id, e.detail.choice);
      const page = pages[view];
      if (page)
        pages = {
          ...pages,
          [view]: { ...page, items: page.items.map((p) => (p.id === next.id ? next : p)) }
        };
      if (!question) {
        void refresh();
        void countChosen();
      }
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if question}
  <div data-testid="series-pairs-question">
    <StepHint>{PAIRS_HINT}</StepHint>
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    <StepListView
      chips={[PAIRS_CHIPS]}
      bind:picked={asked}
      total={pages[asked[0]]?.total ?? null}
      offset={pages[asked[0]]?.offset ?? 0}
      pageSize={PAGE}
      error={pages[asked[0]]?.error ?? ''}
      searchBy="series"
      search={(q) => {
        finding = q;
        return load(asked[0]);
      }}
      on:pick={(e) => void load(e.detail.id)}
      on:page={(e) => void load(asked[0], e.detail)}
    >
      {#each pages[asked[0]]?.items ?? [] as pair (pair.id)}
        <SeriesPairRow
          {pair}
          {library}
          {busy}
          writing={mode === 'on'}
          on:decide={(e) => decide(asked[0], e)}
        />
      {/each}
    </StepListView>
  </div>
{:else}
  <div data-testid="series-pairs-card">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if status}
      {#each stopped as line}
        <StepNote text={line} testid="series-pairs-line" />
      {/each}

      {#if bar}
        <StepWork bars={[bar]} text={waiting ?? ''} testid="series-pairs-progress" />
      {:else}
        <StepBlock title="Where it stands">
          <StepRun line={seriesPairsState(status)} testid="series-pairs-phase" />
          {#if waiting}<StepHint>{waiting}</StepHint>{/if}
        </StepBlock>
      {/if}

      {#if hasPairs}
        <StepBlock title="So far">
          <StepStats
            items={[
              { n: n(counts.merge), label: 'left to merge' },
              { n: n(counts.separate), label: 'kept separate' },
              { n: n(counts.review), label: 'for you to decide' }
            ]}
          />
        </StepBlock>

        {#if counts.review > 0 || asking}
          <StepBlock title="Waiting on you">
            <StepList
              name={PAIRS_TITLE}
              count={counts.review}
              need={PAIRS_UNTIL}
              sub="{n(counts.review)} to decide · {PAIRS_UNTIL} · from the step “{NAME}”"
              testid="series-pairs-view-review"
              bind:open={asking}
              on:close={() => {
                void refresh();
                void countChosen();
              }}
            >
              <svelte:self {api} question />
            </StepList>
          </StepBlock>
        {/if}

        <StepBlock title="Its lists">
          {#each LISTS as l (l.view)}
            <StepList
              name={l.name}
              count={l.view === 'decided'
                ? chosen
                : counts[l.view === 'merge' ? 'merge' : 'separate']}
              step={NAME}
              testid="series-pairs-view-{l.view}"
              on:open={() => void load(l.view)}
            >
              <StepListView
                total={pages[l.view]?.total ?? null}
                offset={pages[l.view]?.offset ?? 0}
                pageSize={PAGE}
                error={pages[l.view]?.error ?? ''}
                testid="series-pairs-list"
                searchBy="series"
                search={(q) => {
                  finding = q;
                  return load(l.view);
                }}
                on:page={(e) => void load(l.view, e.detail)}
              >
                {#each pages[l.view]?.items ?? [] as pair (pair.id)}
                  <SeriesPairRow
                    {pair}
                    {library}
                    {busy}
                    writing={mode === 'on'}
                    on:decide={(e) => decide(l.view, e)}
                  />
                {/each}
              </StepListView>
            </StepList>
          {/each}
        </StepBlock>
      {/if}

      <LinkSwitch
        step="sp"
        mode={status.mode}
        {options}
        {busy}
        again={false}
        testid="series-pairs"
        on:pick={(e) => setMode(e.detail)}
      />

      <StepTech lines={tech} testid="series-pairs-tech" />
    {:else if !error}
      <p class="ls-wait">Loading…</p>
    {/if}
  </div>
{/if}

<style>
  .ls-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
