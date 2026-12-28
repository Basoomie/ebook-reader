<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part E on /cleanup: "Text from the pages", the whole-library run of this library's
   * picture books, a job outside the daily run, drawn as the approved prototype's `stepPage`:
   * where it stands (the share read with the time left, the book being read), the totals, its
   * lists (the books next and those that could not be read; the server gives the first of
   * each), when it may read (the time window, Pause / Resume while On) and its switch (Off / On;
   * no Preview: Off already shows the list and the time it would take, user 2026-12-02).
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { OCR_OFF, OCR_OFF_HREF, OCR_OFF_WHY, isOcrOff, ocrState } from '$lib/cleanup/job-states';
  import { pagePath } from '$lib/data/env';
  import { bookDetailsHref } from '$lib/library/format';
  import {
    OCR_KIND_LABELS,
    doneShare,
    timeLeftText,
    type OcrBulkBook,
    type OcrBulkMode,
    type OcrBulkStatus,
    type OcrSettings
  } from '$lib/ocr/ocr-text';
  import { STEP, STEP_SWITCH } from '$lib/cleanup/run-steps';
  import { askSwitch, askTool } from '$lib/cleanup/step-ask';
  import StepBlock from './step/step-block.svelte';
  import StepRun from './step/step-run.svelte';
  import StepBook from './step/step-book.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as OcrBulkMode;
  const POLL_MS = 15000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const PAUSE = 'Stops the reading until you resume. The switch stays On.';
  const RESUME = 'You paused the reading. It starts again with the next book; the switch stays On.';
  /** How the step reads each kind of book (kept with its numbers). */
  const KINDS =
    'Books tagged マンガ are read as manga, books tagged 画像のみ as text pages; a book’s own page can read it again another way.';

  let status: OcrBulkStatus | null = null;
  type ListName = 'next' | 'failed';
  const LISTS: { id: ListName; name: string }[] = [
    { id: 'next', name: 'Next to read' },
    { id: 'failed', name: 'Could not be read' }
  ];
  let openList: ListName | null = null;
  let asking = false;
  let books: {
    total: number | null;
    items: (OcrBulkBook & { error?: string | null })[];
    offset: number;
    error: string;
  } = { total: null, items: [], offset: 0, error: '' };
  $: counts = {
    next: status?.next.length ? status.counts.toRead : 0,
    failed: status?.failedBooks.length ? status.counts.failed : 0
  };
  let settings: OcrSettings | null = null;
  let from = '';
  let to = '';
  let error = '';
  /** The server has no page reading (work on the PC is not set up there). */
  let off = false;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: share = status ? doneShare(status) : null;
  $: left = status ? timeLeftText(status.secondsLeft) : '';
  $: totals = status
    ? [
        {
          n: n(status.counts.toRead),
          label: `to read (${n(status.counts.manga)} manga, ${n(status.counts.other)} other)`
        },
        { n: n(status.counts.done), label: 'read' },
        ...(left ? [{ n: left, label: 'of PC time' }] : [])
      ]
    : [];

  /** The state in one line: the switch's word and the main figure. */
  $: state = status ? ocrState(status) : '';
  $: tech = status
    ? [
        KINDS,
        status.counts.failed > 0
          ? `${n(status.counts.failed)} ${status.counts.failed === 1 ? 'book' : 'books'} could not be read.`
          : ''
      ].filter(Boolean)
    : [];

  async function setMode(mode: OcrBulkMode) {
    if (!status || status.mode === mode || busy) return;
    if (!(await askSwitch('ocr', mode))) return;
    await act(() => api.setOcrBulkMode(mode));
  }

  async function setPaused(paused: boolean) {
    if (busy) return;
    if (!(await askTool(paused ? 'Pause' : 'Resume', paused ? PAUSE : RESUME))) return;
    await act(() => api.setOcrBulkPaused(paused));
  }

  async function loadBooks(offset = 0) {
    if (!openList) return;
    const fresh = newest();
    asking = true;
    try {
      const r = await api.finding(finding).ocrBulkList(openList, offset, PAGE);
      if (!fresh()) return;
      books = { ...r, offset, error: '' };
    } catch (err) {
      if (fresh()) books = { ...books, error: (err as Error).message };
    } finally {
      if (fresh()) asking = false;
    }
  }

  function showList(list: ListName) {
    openList = list;
    books = { total: null, items: [], offset: 0, error: '' };
    void loadBooks();
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.ocrBulk();
      if (openList && !asking) void loadBooks(books.offset);
      if (!settings) {
        settings = await api.ocrSettings();
        from = settings.windowFrom;
        to = settings.windowTo;
      }
      error = '';
      off = false;
    } catch (err) {
      off = isOcrOff(err);
      error = off ? '' : (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 4 : POLL_MS
      );
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function act(fn: () => Promise<OcrBulkStatus>) {
    error = '';
    busy = true;
    try {
      status = await fn();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function saveWindow() {
    error = '';
    busy = true;
    try {
      settings = await api.saveOcrSettings({ windowFrom: from, windowTo: to });
      status = await api.ocrBulk();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div data-testid="ocr-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if off}
    <StepBlock title="Where it stands">
      <StepRun line={OCR_OFF} testid="ocr-state" />
      <StepHint testid="ocr-off">
        {OCR_OFF_WHY}
        <a class="c-link" href="{pagePath}{OCR_OFF_HREF}">Open its setting</a>
      </StepHint>
    </StepBlock>
  {:else if status}
    <StepBlock title="Where it stands">
      <StepRun line={state} testid="ocr-state" />
      {#if share !== null && status.mode === 'on'}
        <div class="oc-work">
          <p>
            Reading the books: {n(status.counts.done)} read · {Math.floor(share * 100)} %{left
              ? ` · ${left} of PC time left`
              : ''}
          </p>
          <div
            class="oc-bar"
            role="progressbar"
            aria-label="Picture books read"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(share * 100)}
          >
            <i style="width: {share * 100}%" />
          </div>
        </div>
      {/if}
      {#if status.running}
        <StepHint testid="ocr-running">
          Reading: {status.running.title}{status.running.progress !== null
            ? ` · ${Math.floor(status.running.progress * 100)} %`
            : ' · waiting for the PC'}
        </StepHint>
      {/if}
      {#if status.beside}
        <StepHint testid="ocr-beside">
          Also reading: {status.beside.title}{status.beside.progress !== null
            ? ` · ${Math.floor(status.beside.progress * 100)} %`
            : ' · waiting for the PC'}
        </StepHint>
      {/if}
      {#if status.mode === 'on' && status.waiting}
        <StepHint testid="ocr-waiting">{status.waiting}</StepHint>
      {/if}
    </StepBlock>

    <StepBlock title="So far" testid="ocr-counts">
      <StepStats items={totals} />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each LISTS as l (l.id)}
        <StepList
          name={l.name}
          count={counts[l.id]}
          step={STEP.ocr.n}
          testid="ocr-{l.id}"
          on:open={() => showList(l.id)}
          on:close={() => (openList = null)}
        >
          <StepListView
            total={books.total}
            offset={books.offset}
            pageSize={PAGE}
            error={books.error}
            search={(q) => {
              finding = q;
              return loadBooks();
            }}
            on:page={(e) => void loadBooks(e.detail)}
          >
            {#each books.items as b (b.id)}
              <StepBook
                card
                title={b.title}
                lines={[l.id === 'failed' ? (b.error ?? 'failed') : OCR_KIND_LABELS[b.kind]]}
                href={bookDetailsHref(pagePath, b.id)}
              />
            {/each}
          </StepListView>
        </StepList>
      {/each}
    </StepBlock>

    <StepBlock title="When it may read">
      <StepTool
        title="Only between"
        what="Both empty means any time. The PC is used only while it has no other work."
      >
        <input class="c-input oc-tm" type="time" bind:value={from} aria-label="From" />
        <input class="c-input oc-tm" type="time" bind:value={to} aria-label="Until" />
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy || !settings || (from === settings.windowFrom && to === settings.windowTo)}
          on:click={saveWindow}
          data-testid="ocr-window-save">Save</button
        >
      </StepTool>
      {#if status.mode === 'on' && !status.paused}
        <StepTool title="Pause" what={PAUSE}>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => setPaused(true)}
            data-testid="ocr-pause">Pause</button
          >
        </StepTool>
      {:else if status.mode === 'on'}
        <StepTool title="Resume" what={RESUME}>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => setPaused(false)}
            data-testid="ocr-pause">Resume</button
          >
        </StepTool>
      {/if}
    </StepBlock>

    <StepBlock title="Its switch">
      <StepSwitch
        label={STEP.ocr.n}
        value={status.mode === 'on' ? 'on' : 'off'}
        {busy}
        testid="ocr-mode"
        options={[
          { value: 'off', label: 'Off', what: STEP_SWITCH.ocr[0] },
          { value: 'on', label: 'On', what: STEP_SWITCH.ocr[2] ?? '' }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    <StepTech lines={tech} testid="ocr-tech" />
  {:else if !error}
    <p class="oc-wait">Loading…</p>
  {/if}
</div>

<style>
  .oc-work {
    margin-top: 10px;
  }
  .oc-work p {
    margin: 0 0 6px;
    font-size: 14px;
  }
  .oc-bar {
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .oc-bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
    transition: width 0.4s;
  }
  @media (prefers-reduced-motion: reduce) {
    .oc-bar i {
      transition: none;
    }
  }
  .oc-tm {
    width: 7rem;
  }
  .oc-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
