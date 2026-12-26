<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Series under two names on /cleanup (tier 4, Part 3): Off / Preview / On (On asks first),
   * the step with its bar and time left, what was found, and the list of pairs by view (to
   * decide, merged, kept separate, your choices), paged, with Merge / Keep separate / Forget my
   * choice on each pair.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    SERIES_PAIRS_PHASES,
    seriesPairsBar,
    seriesPairsLines,
    type SeriesPair,
    type SeriesPairChoice,
    type SeriesPairsMode,
    type SeriesPairsStatus,
    type SeriesPairsView
  } from '$lib/cleanup/series-pairs-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { STOPPED } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver, type StartOverCard } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { seriesPairsOnCopy } from '$lib/confirm/confirm-copy';
  import { STEP } from '$lib/cleanup/run-steps';
  import SeriesPairRow from './cleanup-series-pair-row.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as SeriesPairsMode;
  /** The step this one waits for, by the name its panel has. */
  const STORES = STEP.s4.n;
  const WAITS = `Opens when “${STORES}” has finished.`;
  /** The server counts what starting over loses under this name; the shared list of names lacks it. */
  const START_OVER = 'series-pairs';
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: SeriesPairsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let view: SeriesPairsView = 'review';
  let list: { total: number; pairs: SeriesPair[]; offset: number } | null = null;
  /** The list whose panel is open: its row stays while it is, whatever its count becomes. */
  let opened: SeriesPairsView | null = null;

  $: bar = seriesPairsBar(status);
  $: lines = seriesPairsLines(status);
  $: stopped = lines.filter((l) => l.startsWith(STOPPED));
  $: numbers = lines.filter((l) => !l.startsWith(STOPPED));
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['write', 'done'].includes(status.progress.phase);
  $: counts = status?.progress.counts ?? { merge: 0, separate: 0, review: 0 };
  $: hasPairs = (status?.progress.pairs ?? 0) > 0;
  $: groups = (
    hasPairs
      ? [
          {
            title: 'Waiting on you',
            rows:
              counts.review > 0 || opened === 'review'
                ? [
                    {
                      view: 'review' as SeriesPairsView,
                      name: 'Series under two names',
                      count: counts.review as number | null,
                      need: 'Until you decide, they stay two series.',
                      sub: 'One series may be stored under two names. The stores do not settle it.'
                    }
                  ]
                : []
          },
          {
            title: 'Its lists',
            rows: [
              {
                view: 'merge' as SeriesPairsView,
                name: 'Merged',
                count: counts.merge as number | null,
                need: '',
                sub: ''
              },
              {
                view: 'separate' as SeriesPairsView,
                name: 'Kept separate',
                count: counts.separate as number | null,
                need: '',
                sub: ''
              },
              {
                view: 'decided' as SeriesPairsView,
                name: 'Your choices',
                count: null as number | null,
                need: '',
                sub: 'The pairs you decided yourself.'
              }
            ]
          }
        ]
      : []
  ).filter((g) => g.rows.length > 0);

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

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function setMode(mode: SeriesPairsMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        seriesPairsOnCopy(
          (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0),
          status.progress.counts.merge
        )
      ))
    )
      return;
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

  async function lookAgain() {
    if (busy) return;
    error = '';
    busy = true;
    try {
      if (!(await confirmStartOver(api, START_OVER, 'Look again from the start'))) return;
      status = await api.seriesPairsAgain();
      list = null;
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function load(offset = 0) {
    try {
      const r = await api.seriesPairList(view, offset, PAGE);
      list = { ...r, offset };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function pickView(v: SeriesPairsView) {
    view = v;
    void load(0);
  }

  /** A list's panel opens: its own rows, never the list shown before. */
  function openView(v: SeriesPairsView) {
    opened = v;
    list = null;
    pickView(v);
  }

  async function decide(e: CustomEvent<{ pair: SeriesPair; choice: SeriesPairChoice }>) {
    error = '';
    busy = true;
    try {
      await api.decideSeriesPair(e.detail.pair.id, e.detail.choice);
      await load(list?.offset ?? 0);
      void refresh();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex flex-col gap-4" data-testid="series-pairs-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#each stopped as line}
      <p class="c-notice text-sm" role="alert" data-testid="series-pairs-line">{line}</p>
    {/each}

    {#if bar || status.mode !== 'off'}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="series-pairs-progress">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{bar.label}</span>
              <span>{Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}</span>
            </div>
            <div
              class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
              role="progressbar"
              aria-label={bar.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(bar.fraction * 100)}
            >
              <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
            </div>
          </div>
        {:else}
          <p class="font-bold" data-testid="series-pairs-phase">
            {status.mode === 'analyse' && status.progress.phase === 'write'
              ? 'Done: the merges wait for On'
              : SERIES_PAIRS_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}
          <p class="text-sm text-c-muted" data-testid="series-pairs-finished">
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>
        {/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write' && status.mode === 'on'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    {#if hasPairs}
      <StepBlock title="All your books so far">
        <StepStats
          items={[
            { n: n(counts.merge), label: 'pairs to merge' },
            { n: n(counts.separate), label: 'kept separate' },
            { n: n(counts.review), label: 'for you to decide' }
          ]}
        />
      </StepBlock>
    {/if}

    {#each groups as group (group.title)}
      <StepBlock title={group.title}>
        {#each group.rows as row (row.view)}
          <StepList
            name={row.name}
            count={row.count}
            need={row.need}
            sub={row.sub}
            testid="series-pairs-view-{row.view}"
            on:open={() => openView(row.view)}
            on:close={() => (opened = null)}
          >
            {#if list && view === row.view}
              <ul class="flex flex-col gap-2" data-testid="series-pairs-list">
                {#each list.pairs as pair (pair.id)}
                  <SeriesPairRow {pair} {busy} on:decide={decide} />
                {:else}
                  <li class="text-sm text-c-muted">Nothing here.</li>
                {/each}
              </ul>
              {#if list.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={list.offset === 0}
                    on:click={() => load(Math.max(0, (list?.offset ?? 0) - PAGE))}>Previous</button
                  >
                  <span
                    >{n(list.offset + 1)}-{n(Math.min(list.total, list.offset + PAGE))} of {n(
                      list.total
                    )}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={list.offset + PAGE >= list.total}
                    on:click={() => load((list?.offset ?? 0) + PAGE)}>Next</button
                  >
                </div>
              {/if}
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          </StepList>
        {/each}
      </StepBlock>
    {/each}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Series under two names"
        value={status.mode}
        {busy}
        testid="series-pairs-mode"
        options={[
          {
            value: 'off',
            label: 'Off',
            what: 'Nothing runs.'
          },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Finds the pairs and lists the merges. Changes nothing in Calibre.',
            disabled: !status.stage4Done,
            why: WAITS
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the merges. Each batch can be undone.',
            disabled: !status.stage4Done,
            why: WAITS
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if canLookAgain}
      <StepBlock title="Run it again">
        <StepTool
          title="Look again from the start"
          what="Finds the pairs again from the books as they are now. Merges already written stay written; merges listed and not yet written are listed again if they still hold. Your own choices stay."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={lookAgain}
            data-testid="series-pairs-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    {#if numbers.length > 0}
      <details class="text-sm">
        <summary class="cursor-pointer">Every number of this step ({n(numbers.length)})</summary>
        {#each numbers as line}<p class="mt-1" data-testid="series-pairs-line">{line}</p>{/each}
      </details>
    {/if}
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
