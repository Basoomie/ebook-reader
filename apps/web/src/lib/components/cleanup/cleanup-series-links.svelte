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
  import { dailyIdsLines, NEW_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    PART_LABELS,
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
  import { STEP } from '$lib/cleanup/run-steps';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { seriesLinksOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepDailyList from './step/step-daily-list.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as SlMode;
  /** What the step reads and does that its switch does not say. */
  const FACTS = [
    'The links looked for are the ones the other books of the series have: ISBN, honto, ebookjapan, U-NEXT, Rakuten, BOOK☆WALKER, Amazon and Natively.',
    'Where they are read from: the store list of the book’s 読書メーター listing; for Amazon, its Kindle search; for Natively, the series’ Natively page.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: SlStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SlSpotItem[] | null = null;
  let shown: Record<string, { total: number; items: SlLink[]; offset: number }> = {};
  const SECTIONS: { id: string; found: boolean; label: string; sub: string }[] = [
    { id: 'found', found: true, label: 'New links', sub: '' },
    {
      id: 'none',
      found: false,
      label: 'Books no link was found for',
      sub: 'They are left as they are.'
    }
  ];

  $: bar = slBar(status);
  $: lines = slLines(status);
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: newBooks = dailyLines.filter((l) => l.startsWith(NEW_BOOKS));
  $: runLines = dailyLines.filter((l) => !l.startsWith(NEW_BOOKS));
  /** The step waits for the stores' step: said at the top, so not again among the numbers. */
  $: waitsForStores = status?.stage4Done === false && status.mode !== 'off';
  $: numbers = lines.filter((l) => l !== WAITS_FOR_STORES);
  $: spotText = slSpotLine(status);
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: checkText = !status
    ? ''
    : status.spot.size === 0
      ? spotText
      : status.spot.wrong > 0
        ? `Your check: ${n(status.spot.wrong)} of ${n(status.spot.size)} marked wrong. On stays closed until none is wrong.`
        : status.spot.open > 0
          ? `Your check: ${n(status.spot.size - status.spot.open)} of ${n(status.spot.size)} marked so far. On opens when every one is marked and none is wrong.`
          : `Your check: ${n(status.spot.right)} of ${n(status.spot.size)} marked right.`;
  $: o = status?.progress.outcomes ?? {};
  // Every part (store lists, Amazon, Natively): the lists below take them all.
  const partSum = (outcomes: Record<string, number>, state: string) =>
    Object.entries(outcomes).reduce((n, [k, v]) => (k.endsWith(`:${state}`) ? n + v : n), 0);
  $: counts = { found: partSum(o, 'found'), none: partSum(o, 'none') } as Record<string, number>;
  /** "From the daily run": the same lists, read from the rows the daily runs' own look keeps. */
  const DAILY_PARTS = SECTIONS.map((x) => ({ id: x.id, label: x.label }));
  const loadDaily = (part: string, offset: number, limit: number) =>
    api.seriesLinksList(null, part === 'found', offset, limit, true);
  const dailyKey = (l: SlLink) => l.uuid + l.part;

  $: sections = SECTIONS.map((x) => ({
    ...x,
    count: counts[x.id] ?? 0,
    list: shown[x.id] ?? null
  }));
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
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
    listError = '';
    try {
      spot = (await api.seriesLinksSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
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
    listError = '';
    try {
      const r = await api.seriesLinksList(null, found, offset, PAGE);
      shown = { ...shown, [id]: { ...r, offset } };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  const bookLine = (l: SlLink) =>
    `${l.title ?? `Calibre ${l.calibreId}`}${l.series ? ` · ${l.series}${l.number !== null ? ` ${l.number}` : ''}` : ''} · Calibre ${l.calibreId}`;
</script>

<div class="flex flex-col gap-4" data-testid="sl-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}
    {#if bar || status.mode !== 'off'}
      <StepBlock title="Where it stands">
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
        {:else}
          <p class="font-bold" data-testid="sl-phase">
            {status.progress.phase === 'spot'
              ? 'Your check waits for you'
              : SL_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="sl-finished"
          >
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>{/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'books given links' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'books left to write' }] : []),
          { n: n(counts.none), label: 'no link found, left as they are' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each sections as sec (sec.id)}
        <StepList
          name={sec.label}
          count={sec.count}
          sub={sec.sub}
          testid="sl-list-{sec.id}"
          on:open={() => !shown[sec.id] && void load(sec.id, sec.found)}
        >
          {#if sec.list}
            <div class="flex flex-col">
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
              {:else}
                <p class="text-sm text-c-muted">Nothing here.</p>
              {/each}
            </div>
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
          {:else}
            {#if listError}
              <p class="c-notice text-sm" role="alert">{listError}</p>
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          {/if}
        </StepList>
      {/each}
      {#if status.daily}
        <StepDailyList
          parts={DAILY_PARTS}
          load={loadDaily}
          keyOf={dailyKey}
          testid="sl-list-daily"
          let:item
        >
          <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
            <span>{bookLine(item)}</span>
            <span class="text-c-muted"
              >{PART_LABELS[item.part]}{item.value
                ? ` · ${slLinks(item.part, item.value)
                    .map((k) => `${k.label} ${k.id}`)
                    .join(', ')}`
                : ''}{item.storeTitle ? ` · ${item.storeTitle}` : ''}{item.why
                ? ` · ${item.why}`
                : ''}</span
            >
          </div>
        </StepDailyList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'link' : 'links'}"
          count={status.spot.size}
          sub="Right: the link is this book's (open its page). Wrong: it is another book or edition, or you can't tell."
          testid="sl-spot"
          on:open={() => !spot && void loadSpot()}
        >
          {#if spot}
            <div class="flex flex-col">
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
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="sl-marked"
                      >{m.verdict === 'right'
                        ? 'You marked it right.'
                        : m.verdict === 'wrong'
                          ? 'You marked it wrong.'
                          : 'Not marked.'}</span
                    >{:else}<div class="flex flex-wrap gap-2">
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
                    </div>{/if}
                </div>
              {/each}
            </div>
          {:else}
            {#if listError}
              <p class="c-notice text-sm" role="alert">{listError}</p>
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          {/if}
        </StepList>
      {/if}
    </StepBlock>

    {#if checkText}
      <StepBlock title="Can it be trusted?">
        <div data-testid="sl-spot-line">
          <StepCheck ok={status.spot.passed || !!status.emptyLook} text={checkText} />
        </div>
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Store links in a series"
        value={status.mode}
        {busy}
        testid="sl-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Those books are not looked at.' },
          { value: 'analyse', label: 'Preview', what: 'Works out the links. Writes nothing.' },
          {
            value: 'on',
            label: 'On',
            what: 'Adds the new links. A link the book has is never changed. Each batch can be undone.',
            disabled: !status.spot.passed && !status.emptyLook,
            why: 'On opens when your check is done: every link marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#each newBooks as line}
        <p class="text-sm text-c-muted" data-testid="sl-daily">{line}</p>
      {/each}
    </StepBlock>

    {#if canLookAgain}
      <StepBlock title="Run it again">
        <StepTool
          title="Look again from the start"
          what="Checks every book again from the start. Asks first: it clears the check marks you made. New books never need this: the daily run does it for them."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={lookAgain}
            data-testid="sl-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if numbers.length + runLines.length > 0}{' '}({n(
            numbers.length + runLines.length
          )}){/if}</summary
      >
      {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
      {#each numbers as line}<p class="mt-1" data-testid="sl-line">{line}</p>{/each}
      {#each runLines as line}<p class="mt-1" data-testid="sl-daily">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
