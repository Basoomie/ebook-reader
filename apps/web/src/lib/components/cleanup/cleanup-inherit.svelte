<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Replaced books on /cleanup, as the body of its step panel: the library books a new arrival
   * replaced, and the values each new copy takes over from the book it replaced. The write's bar
   * with the time left, the totals, the list (paged), Off / Preview / On (On asks first) and the
   * counts per field.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    inheritBar,
    inheritItemLine,
    inheritLines,
    inheritState,
    type InheritMode,
    type InheritStatus
  } from '$lib/cleanup/inherit-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { inheritOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as InheritMode;
  const POLL_MS = 5000;
  const PAGE = 50;

  let status: InheritStatus | null = null;
  let error = '';
  let busy = false;
  let offset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: bar = inheritBar(status);
  $: lines = inheritLines(status);
  $: toWrite = status ? (status.counts.proposed ?? 0) + (status.counts.queued ?? 0) : 0;
  $: stats = status
    ? [
        { n: n(status.counts.applied ?? 0), label: 'values written' },
        ...(toWrite > 0 ? [{ n: n(toWrite), label: 'values listed, not written' }] : []),
        { n: n(status.books.proposed ?? 0), label: 'books with values to take over' },
        { n: n(status.books.nothing ?? 0), label: 'had nothing missing' }
      ]
    : [];

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.inherit(offset);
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

  async function setMode(mode: InheritMode) {
    if (!status || status.mode === mode || busy) return;
    if (mode === 'on') {
      const values = (status.counts.proposed ?? 0) + (status.counts.queued ?? 0);
      const ok = await confirmDestructive(inheritOnCopy(values, status.books.proposed ?? 0));
      if (!ok) return;
    }
    error = '';
    busy = true;
    try {
      status = await api.setInheritMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function page(to: number) {
    offset = Math.max(0, to);
    void refresh();
  }
</script>

<div class="flex flex-col gap-4" data-testid="inherit-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if bar || (status.waiting && status.mode === 'on')}
      <StepBlock title="Where it stands">
        {#if status.waiting && status.mode === 'on'}
          <p class="text-sm" data-testid="inherit-waiting">Waiting: {status.waiting}</p>
        {/if}
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="inherit-progress">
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
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats items={stats} />
    </StepBlock>

    <StepBlock title="Its lists">
      <StepList
        name="The values"
        count={status.total}
        sub="One value per row: what the new copy has, what it gets from the book it replaced, and whether it is written."
        testid="inherit-list"
      >
        <ul class="flex flex-col gap-2 text-sm">
          {#each status.items as item (item.id)}
            <li class="c-tile flex flex-col gap-0.5 rounded p-2">
              <span class="font-bold"
                >{item.title} <span class="text-c-muted">({item.calibreId})</span></span
              >
              <span>{inheritItemLine(item)} · {inheritState(item)}</span>
            </li>
          {/each}
        </ul>
        {#if status.total > PAGE}
          <div class="flex items-center gap-2 text-sm">
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={offset === 0}
              on:click={() => page(offset - PAGE)}>Previous</button
            >
            <span
              >{n(offset + 1)}–{n(Math.min(offset + PAGE, status.total))} of {n(status.total)}</span
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={offset + PAGE >= status.total}
              on:click={() => page(offset + PAGE)}>Next</button
            >
          </div>
        {/if}
      </StepList>
    </StepBlock>

    <StepBlock title="Its switch">
      <StepSwitch
        label="Replaced books keep their details"
        value={status.mode}
        {busy}
        testid="inherit-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Replaced books are not looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Lists the values each new copy lacks. Writes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the listed values to the new copies. Each batch can be undone.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if lines.length > 0}{' '}({n(lines.length)}){/if}</summary
      >
      <p class="mt-1">
        The values taken over: series, store ids, publisher, languages, illustrators, tags,
        published date and rating.
      </p>
      <p class="mt-1">
        While On, each daily run gives the books it replaced theirs before its later steps read
        them.
      </p>
      {#if lines.length}
        <ul data-testid="inherit-lines">
          {#each lines as line (line)}<li class="mt-1">{line}</li>{/each}
        </ul>
      {/if}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
