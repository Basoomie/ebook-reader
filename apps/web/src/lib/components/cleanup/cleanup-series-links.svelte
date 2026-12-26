<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Store links in a series on /cleanup: Off / Preview / On (On only after the spot check passed,
   * and it asks first), the step with its bar and time left, what was found, the spot check (each
   * new link with its book and the store's page, marked Right or Wrong), the folded lists of the
   * new links and of the books no link was found for.
   */
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    PART_LABELS,
    SL_HINTS,
    SL_MODE_LABELS,
    SL_PHASES,
    slBar,
    slLines,
    slLinks,
    slSpotLine,
    type SlLink,
    type SlMode,
    type SlSpotItem,
    type SlStatus
  } from '$lib/cleanup/series-links-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { seriesLinksOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: SlMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: SlStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SlSpotItem[] | null = null;
  let shown: Record<string, { total: number; items: SlLink[]; offset: number }> = {};
  const SECTIONS: { id: string; found: boolean; label: string }[] = [
    { id: 'found', found: true, label: 'New links' },
    { id: 'none', found: false, label: 'Books no link was found for (left as they are)' }
  ];

  $: bar = slBar(status);
  $: lines = slLines(status);
  $: spotText = slSpotLine(status);
  $: o = status?.progress.outcomes ?? {};
  // Every part (store lists, Amazon, Natively): the lists below take them all.
  const partSum = (outcomes: Record<string, number>, state: string) =>
    Object.entries(outcomes).reduce((n, [k, v]) => (k.endsWith(`:${state}`) ? n + v : n), 0);
  $: counts = { found: partSum(o, 'found'), none: partSum(o, 'none') } as Record<string, number>;
  $: sections = SECTIONS.map((x) => ({
    ...x,
    count: counts[x.id] ?? 0,
    list: shown[x.id] ?? null
  }));
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.seriesLinks();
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

  async function setMode(mode: SlMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        seriesLinksOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setSeriesLinksMode(mode);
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
      if (!(await confirmStartOver(api, 'series-links', 'Look again from the start'))) return;
      status = await api.seriesLinksAgain();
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
      spot = (await api.seriesLinksSpot()).items;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function spotToggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !spot) void loadSpot();
  }

  async function mark(m: SlSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setSeriesLinksVerdict(m.uuid, m.part, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.uuid === m.uuid && x.part === m.part ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: { ...r.counts, passed: r.passed } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(id: string, found: boolean, offset = 0) {
    try {
      const r = await api.seriesLinksList(null, found, offset, PAGE);
      shown = { ...shown, [id]: { ...r, offset } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function toggled(id: string, found: boolean) {
    return (e: Event) => {
      if ((e.currentTarget as HTMLDetailsElement).open && !shown[id]) void load(id, found);
    };
  }

  const bookLine = (l: SlLink) =>
    `${l.title ?? `Calibre ${l.calibreId}`}${l.series ? ` · ${l.series}${l.number !== null ? ` ${l.number}` : ''}` : ''} · Calibre ${l.calibreId}`;
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="sl-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Store links in a series</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Store links in a series">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy ||
              (mode === 'on' && status.mode !== 'on' && !status.spot.passed && !status.emptyLook)}
            title={mode === 'on' && !status.spot.passed && !status.emptyLook
              ? 'On needs the spot check first (every one marked, none wrong)'
              : undefined}
            on:click={() => setMode(mode)}
            data-testid="sl-mode-{mode}">{SL_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{SL_HINTS[status.mode]}</p>
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="sl-progress">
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
      <p class="text-sm" data-testid="sl-phase">{SL_PHASES[status.progress.phase]}</p>
    {/if}
    {#if status.progress.write.waiting && status.progress.phase === 'write'}
      <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
    {/if}
    {#each lines as line}<p class="text-sm" data-testid="sl-line">{line}</p>{/each}
    {#each dailyIdsLines(status.mode, status.rules, status.daily) as line}
      <p class="text-sm text-c-muted" data-testid="sl-daily">{line}</p>
    {/each}
    {#if spotText}<p class="text-sm" data-testid="sl-spot-line">{spotText}</p>{/if}
    {#if status.spot.size > 0}
      <details on:toggle={spotToggled} data-testid="sl-spot">
        <summary class="cursor-pointer text-sm"
          >The spot check ({n(status.spot.size)} links)</summary
        >
        <p class="mt-1 text-sm text-c-muted">
          Right: the link is this book's (open its page). Wrong: it is another book or edition (or
          you can't tell).
        </p>
        {#if spot}
          <div class="mt-1 flex flex-col">
            {#each spot as m, i (m.uuid + m.part)}
              <div
                class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                data-testid="sl-spot-item"
              >
                <span class="text-xs text-c-muted">{i + 1} · {PART_LABELS[m.part]}</span>
                <span class="text-sm font-bold">{bookLine(m)}</span>
                {#each slLinks(m.part, m.value) as k (k.kind)}
                  {#if k.url}
                    <a
                      class="text-sm underline"
                      href={k.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      >{k.label} {k.id}{m.storeTitle ? ` · ${m.storeTitle}` : ''}</a
                    >
                  {:else}
                    <span class="text-sm">{k.label} {k.id}</span>
                  {/if}
                {/each}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'right'}
                    on:click={() => mark(m, 'right')}
                    data-testid="sl-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'wrong'}
                    on:click={() => mark(m, 'wrong')}
                    data-testid="sl-wrong">Wrong</button
                  >
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </details>
    {/if}
    {#each sections as sec (sec.id)}
      {#if sec.count > 0}
        <details on:toggle={toggled(sec.id, sec.found)} data-testid="sl-list-{sec.id}">
          <summary class="cursor-pointer text-sm">{sec.label} ({n(sec.count)})</summary>
          {#if sec.list}
            <div class="mt-1 flex flex-col">
              {#each sec.list.items as l (l.uuid + l.part)}
                <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
                  <span>{bookLine(l)}</span>
                  <span class="text-c-muted"
                    >{PART_LABELS[l.part]}{l.value
                      ? ` · ${slLinks(l.part, l.value)
                          .map((k) => `${k.label} ${k.id}`)
                          .join(', ')}`
                      : ''}{l.storeTitle ? ` · ${l.storeTitle}` : ''}{l.why
                      ? ` · ${l.why}`
                      : ''}</span
                  >
                </div>
              {/each}
              {#if sec.list.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset === 0}
                    on:click={() =>
                      load(sec.id, sec.found, Math.max(0, (sec.list?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(sec.list.offset + 1)}-{n(Math.min(sec.list.total, sec.list.offset + PAGE))} of
                    {n(sec.list.total)}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset + PAGE >= sec.list.total}
                    on:click={() => load(sec.id, sec.found, (sec.list?.offset ?? 0) + PAGE)}
                    >Next</button
                  >
                </div>
              {/if}
            </div>
          {/if}
        </details>
      {/if}
    {/each}
    {#if canLookAgain}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={lookAgain}
          data-testid="sl-again">Look again from the start</button
        >
      </div>
    {/if}
  {/if}
</div>
