<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Ids on several books on /cleanup: Off / Preview / On (On only after the spot check passed, and
   * it asks first), the step with its bar and time left, what was found, the spot check (each
   * removal with its id's books, marked Right or Wrong), the folded lists of the ids taken off
   * and of those no record settles (listed only).
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    SID_HINTS,
    SID_MODE_LABELS,
    SID_PHASES,
    keyLabel,
    sidBar,
    sidLines,
    sidSpotLine,
    type SidGroup,
    type SidMode,
    type SidOutcome,
    type SidSpotItem,
    type SidStatus
  } from '$lib/cleanup/shared-ids-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { sharedIdsOnCopy } from '$lib/confirm/confirm-copy';
  import GroupItem from './cleanup-shared-id-group.svelte';
  import Editions from './cleanup-shared-id-editions.svelte';

  export let api: CleanupApi;

  const MODES: SidMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: SidStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SidSpotItem[] | null = null;
  let shown: Partial<Record<SidOutcome, { total: number; items: SidGroup[]; offset: number }>> = {};
  const SECTIONS: { o: SidOutcome; label: string }[] = [
    { o: 'settled', label: 'Ids taken off the books they do not belong to' },
    { o: 'review', label: 'Ids no record settles (listed, never changed)' }
  ];

  $: bar = sidBar(status);
  $: lines = sidLines(status);
  $: spotText = sidSpotLine(status);
  $: settled = status
    ? (status.progress.outcomes['settled:evidence'] ?? 0) +
      (status.progress.outcomes['settled:record'] ?? 0) +
      (status.progress.outcomes['settled:elsewhere'] ?? 0)
    : 0;
  $: review = status?.progress.outcomes.review ?? 0;
  $: sections = SECTIONS.map((x) => ({
    ...x,
    count: x.o === 'settled' ? settled : review,
    list: shown[x.o] ?? null
  }));
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.sharedIds();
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

  async function setMode(mode: SidMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        sharedIdsOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setSharedIdsMode(mode);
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
      if (!(await confirmStartOver(api, 'shared-ids', 'Look again from the start'))) return;
      status = await api.sharedIdsAgain();
      spot = null;
      shown = {};
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function loadSpot() {
    try {
      spot = (await api.sharedIdsSpot()).items;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function spotToggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !spot) void loadSpot();
  }

  async function mark(m: SidSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setSharedIdsVerdict(m.uuid, m.key, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.key === m.key ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(outcome: SidOutcome, offset = 0) {
    try {
      const r = await api.sharedIdsList(outcome, offset, PAGE);
      shown = { ...shown, [outcome]: { ...r, offset } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function toggled(outcome: SidOutcome) {
    return (e: Event) => {
      if ((e.currentTarget as HTMLDetailsElement).open && !shown[outcome]) void load(outcome);
    };
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="sid-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Ids on several books</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Ids on several books">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy ||
              (mode === 'on' && status.mode !== 'on' && !status.spotPassed && !status.emptyLook)}
            title={mode === 'on' && !status.spotPassed && !status.emptyLook
              ? 'On needs the spot check first (every one marked, none wrong)'
              : undefined}
            on:click={() => setMode(mode)}
            data-testid="sid-mode-{mode}">{SID_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{SID_HINTS[status.mode]}</p>
    {#if status.pausedReason}
      <p class="c-notice text-sm" role="alert">
        <b>Paused:</b>
        {status.pausedDetail ?? status.pausedReason}
      </p>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="sid-progress">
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
    {:else if status.mode !== 'off'}
      <p class="text-sm" data-testid="sid-phase">{SID_PHASES[status.progress.phase]}</p>
    {/if}
    {#if status.progress.write.waiting && status.progress.phase === 'write'}
      <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
    {/if}
    {#each lines as line}<p class="text-sm" data-testid="sid-line">{line}</p>{/each}
    {#each dailyIdsLines(status.mode, status.rules, status.daily) as line}
      <p class="text-sm text-c-muted" data-testid="sid-daily">{line}</p>
    {/each}
    {#if spotText}<p class="text-sm" data-testid="sid-spot-line">{spotText}</p>{/if}
    {#if status.spot.size > 0}
      <details on:toggle={spotToggled} data-testid="sid-spot">
        <summary class="cursor-pointer text-sm"
          >The spot check ({n(status.spot.size)} books)</summary
        >
        <p class="mt-1 text-sm text-c-muted">
          Right: the book in bold is not the book this id belongs to. Wrong: it is (or you can't
          tell).
        </p>
        {#if spot}
          <div class="mt-1 flex flex-col">
            {#each spot as m, i (m.uuid + m.key)}
              <div
                class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                data-testid="sid-spot-item"
              >
                <span class="text-xs text-c-muted">{i + 1} · {keyLabel(m.key)}</span>
                {#if m.group}<GroupItem g={m.group} focus={m.uuid} />{/if}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'right'}
                    on:click={() => mark(m, 'right')}
                    data-testid="sid-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'wrong'}
                    on:click={() => mark(m, 'wrong')}
                    data-testid="sid-wrong">Wrong</button
                  >
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </details>
    {/if}
    {#each sections as sec (sec.o)}
      {#if sec.count > 0}
        <details on:toggle={toggled(sec.o)} data-testid="sid-list-{sec.o}">
          <summary class="cursor-pointer text-sm">{sec.label} ({n(sec.count)})</summary>
          {#if sec.list}
            <div class="mt-1 flex flex-col">
              {#each sec.list.items as g (g.key + g.value)}
                <div class="c-row border-b border-c-line py-2"><GroupItem {g} /></div>
              {/each}
              {#if sec.list.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset === 0}
                    on:click={() => load(sec.o, Math.max(0, (sec.list?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(sec.list.offset + 1)}-{n(Math.min(sec.list.total, sec.list.offset + PAGE))} of
                    {n(sec.list.total)}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset + PAGE >= sec.list.total}
                    on:click={() => load(sec.o, (sec.list?.offset ?? 0) + PAGE)}>Next</button
                  >
                </div>
              {/if}
            </div>
          {/if}
        </details>
      {/if}
    {/each}
    <Editions {api} {status} onStatus={(s) => (status = s)} />
    {#if canLookAgain}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={lookAgain}
          data-testid="sid-again">Look again from the start</button
        >
      </div>
    {/if}
  {/if}
</div>
