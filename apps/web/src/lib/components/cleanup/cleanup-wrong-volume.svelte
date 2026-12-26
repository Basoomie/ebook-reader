<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Ids of another volume on /cleanup: Off / Preview / On (On only after the spot check passed,
   * and it asks first), the step with its bar and time left, what was found, the spot check (each
   * id to take off with its book, openBD's record and the id's own page, marked Right or Wrong),
   * the folded lists of the books losing ids and of those that can't be told.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    KEY_LABELS,
    WV_HINTS,
    WV_MODE_LABELS,
    WV_PHASES,
    idUrl,
    wvBar,
    wvBookLine,
    wvLines,
    wvListLine,
    wvSpotLine,
    wvSpotRecordLine,
    wvSpotValue,
    type WvMode,
    type WvRemoval,
    type WvSpotItem,
    type WvStatus
  } from '$lib/cleanup/wrong-volume-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { wrongVolumeOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: WvMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: WvStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: WvSpotItem[] | null = null;
  let shown: Record<string, { total: number; items: WvRemoval[]; offset: number }> = {};
  const SECTIONS: { id: string; wrong: boolean; label: string }[] = [
    { id: 'wrong', wrong: true, label: 'Books with an id of another book' },
    { id: 'unknown', wrong: false, label: 'ISBNs that can’t be told (left as they are)' }
  ];

  $: bar = wvBar(status);
  $: lines = wvLines(status);
  $: spotText = wvSpotLine(status);
  $: v = status?.progress.verdicts ?? {};
  $: sections = SECTIONS.map((x) => ({
    ...x,
    count: (x.wrong ? v.wrong : v.unknown) ?? 0,
    list: shown[x.id] ?? null
  }));
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.wrongVolume();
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

  async function setMode(mode: WvMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        wrongVolumeOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setWrongVolumeMode(mode);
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
      if (!(await confirmStartOver(api, 'wrong-volume', 'Look again from the start'))) return;
      status = await api.wrongVolumeAgain();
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
      spot = (await api.wrongVolumeSpot()).items;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function spotToggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !spot) void loadSpot();
  }

  async function mark(m: WvSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setWrongVolumeVerdict(m.book.uuid, m.key, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) =>
        x.book.uuid === m.book.uuid && x.key === m.key ? { ...x, verdict: next } : x
      );
      if (status) status = { ...status, spot: { ...r.counts, passed: r.passed } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(id: string, wrong: boolean, offset = 0) {
    try {
      const r = await api.wrongVolumeList(wrong, offset, PAGE);
      shown = { ...shown, [id]: { ...r, offset } };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function toggled(id: string, wrong: boolean) {
    return (e: Event) => {
      if ((e.currentTarget as HTMLDetailsElement).open && !shown[id]) void load(id, wrong);
    };
  }
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="wv-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">Ids of another volume</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Ids of another volume">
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
            data-testid="wv-mode-{mode}">{WV_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{WV_HINTS[status.mode]}</p>
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="wv-progress">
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
      <p class="text-sm" data-testid="wv-phase">{WV_PHASES[status.progress.phase]}</p>
    {/if}
    {#if status.progress.write.waiting && status.progress.phase === 'write'}
      <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
    {/if}
    {#each lines as line}<p class="text-sm" data-testid="wv-line">{line}</p>{/each}
    {#each dailyIdsLines(status.mode, status.rules, status.daily) as line}
      <p class="text-sm text-c-muted" data-testid="wv-daily">{line}</p>
    {/each}
    {#if spotText}<p class="text-sm" data-testid="wv-spot-line">{spotText}</p>{/if}
    {#if status.spot.size > 0}
      <details on:toggle={spotToggled} data-testid="wv-spot">
        <summary class="cursor-pointer text-sm">The spot check ({n(status.spot.size)} ids)</summary>
        <p class="mt-1 text-sm text-c-muted">
          Right: the id is another volume’s, the other kind of edition’s or another author’s book,
          not this book’s (open its page); for an ISBN put back, it is this book’s own; a
          読書メーター listing put in is this book’s own listing. Wrong: otherwise (or you can’t
          tell).
        </p>
        {#if spot}
          <div class="mt-1 flex flex-col">
            {#each spot as m, i (m.book.uuid + m.key)}
              <div
                class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                data-testid="wv-spot-item"
              >
                <span class="text-xs text-c-muted">{i + 1} · {KEY_LABELS[m.key] ?? m.key}</span>
                <span class="text-sm font-bold">{wvBookLine(m.book)}</span>
                <span class="text-sm">{wvSpotRecordLine(m.book, m.key)}</span>
                {#if idUrl(m.key, wvSpotValue(m.book, m.key))}
                  <a
                    class="text-sm underline"
                    href={idUrl(m.key, wvSpotValue(m.book, m.key))}
                    target="_blank"
                    rel="noopener noreferrer"
                    >{KEY_LABELS[m.key] ?? m.key} {wvSpotValue(m.book, m.key)}</a
                  >
                {/if}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'right'}
                    on:click={() => mark(m, 'right')}
                    data-testid="wv-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={m.verdict === 'wrong'}
                    on:click={() => mark(m, 'wrong')}
                    data-testid="wv-wrong">Wrong</button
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
        <details on:toggle={toggled(sec.id, sec.wrong)} data-testid="wv-list-{sec.id}">
          <summary class="cursor-pointer text-sm">{sec.label} ({n(sec.count)})</summary>
          {#if sec.list}
            <div class="mt-1 flex flex-col">
              {#each sec.list.items as b (b.uuid)}
                <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
                  <span>{wvBookLine(b)}</span>
                  <span class="text-c-muted">{wvListLine(b)}</span>
                </div>
              {/each}
              {#if sec.list.total > PAGE}
                <div class="flex items-center gap-2 text-sm">
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset === 0}
                    on:click={() =>
                      load(sec.id, sec.wrong, Math.max(0, (sec.list?.offset ?? 0) - PAGE))}
                    >Previous</button
                  >
                  <span
                    >{n(sec.list.offset + 1)}-{n(Math.min(sec.list.total, sec.list.offset + PAGE))} of
                    {n(sec.list.total)}</span
                  >
                  <button
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={sec.list.offset + PAGE >= sec.list.total}
                    on:click={() => load(sec.id, sec.wrong, (sec.list?.offset ?? 0) + PAGE)}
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
          data-testid="wv-again">Look again from the start</button
        >
      </div>
    {/if}
  {/if}
</div>
