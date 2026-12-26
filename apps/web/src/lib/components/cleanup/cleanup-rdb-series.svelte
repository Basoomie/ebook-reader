<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Books follow RanobeDB's series on /cleanup: Off / Preview / On (On only after the spot check
   * passed, and it asks first), the step with its bar and time left, what was found, the spot
   * check (each change with the RanobeDB entry its title matched, marked Right or Wrong), and the
   * folded lists of the changes and of the books to look at or left alone.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    RDB_OUTCOME_LABELS,
    RDB_PHASES,
    ranobedbBookUrl,
    ranobedbSeriesUrl,
    rdbBar,
    rdbLines,
    rdbSeriesText,
    rdbSpotLine,
    type RdbBook,
    type RdbMode,
    type RdbOutcome,
    type RdbSpotItem,
    type RdbStatus
  } from '$lib/cleanup/rdb-series-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { dailyIdsLines, NEW_BOOKS, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { rdbSeriesOnCopy } from '$lib/confirm/confirm-copy';
  import { STEP } from '$lib/cleanup/run-steps';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepDailyList from './step/step-daily-list.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as RdbMode;
  /** A list's name where the approved wording differs from the helper's label. */
  const LIST_NAMES: Partial<Record<RdbOutcome, string>> = {
    onename: 'Books of one series under another spelling',
    review: 'Books to look at: a number another book holds, never written',
    leave: 'Books left in your own grouping'
  };
  const OUTCOMES: RdbOutcome[] = ['join', 'move', 'onename', 'edition', 'review', 'leave'];
  /** What the step reads and does that its switch does not say. */
  const FACTS = [
    'Each book is matched by its own title to RanobeDB’s series lists, side stories and spin-offs included.',
    'What On changes: a book with no series joins its series; fanbooks, short story collections and side stories go to their own series; one series under two spellings takes one spelling.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: RdbStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: RdbSpotItem[] | null = null;
  let shown: Partial<Record<RdbOutcome, { total: number; items: RdbBook[]; offset: number }>> = {};

  $: bar = rdbBar(status);
  $: lines = rdbLines(status);
  $: numbers = lines.filter((l) => l !== WAITS_FOR_STORES);
  $: dailyLines = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: newBooks = dailyLines.filter((l) => l.startsWith(NEW_BOOKS));
  $: runLines = dailyLines.filter((l) => !l.startsWith(NEW_BOOKS));
  $: spotText = rdbSpotLine(status);
  $: toWrite = status ? (status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0) : 0;
  $: checkText = !status
    ? ''
    : status.spot.size === 0
      ? spotText
      : status.spot.wrong > 0
        ? `Your check: ${n(status.spot.wrong)} of ${n(status.spot.size)} marked wrong. On stays closed, and the rules are looked at again.`
        : status.spot.open > 0
          ? `Your check: ${n(status.spot.size - status.spot.open)} of ${n(status.spot.size)} marked so far. On opens when every one is marked and none is wrong.`
          : `Your check: ${n(status.spot.right)} of ${n(status.spot.size)} marked right.`;
  /** "From the daily run": the same lists, read from the rows the daily runs' own look keeps. */
  const DAILY_PARTS = OUTCOMES.map((o) => ({
    id: o as string,
    label: LIST_NAMES[o] ?? RDB_OUTCOME_LABELS[o]
  }));
  const loadDaily = (part: string, offset: number, limit: number) =>
    api.rdbSeriesList(part as RdbOutcome, offset, limit, true);
  const dailyKey = (b: RdbBook) => b.uuid;

  $: sections = OUTCOMES.map((o) => ({
    o,
    label: LIST_NAMES[o] ?? RDB_OUTCOME_LABELS[o],
    count: status?.progress.outcomes[o] ?? 0,
    list: shown[o] ?? null
  }));
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
  $: canLookAgain =
    !!status && status.mode !== 'off' && ['spot', 'done'].includes(status.progress.phase);

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.rdbSeries();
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

  async function setMode(mode: RdbMode) {
    if (!status || status.mode === mode || busy) return;
    if (
      mode === 'on' &&
      !(await confirmDestructive(
        rdbSeriesOnCopy((status.proposals.proposed ?? 0) + (status.proposals.queued ?? 0))
      ))
    )
      return;
    error = '';
    busy = true;
    try {
      status = await api.setRdbSeriesMode(mode);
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
      if (!(await confirmStartOver(api, 'rdb-series', 'Look again from the start'))) return;
      status = await api.rdbSeriesAgain();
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
      spot = (await api.rdbSeriesSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function mark(m: RdbSpotItem, verdict: 'right' | 'wrong') {
    const next = m.verdict === verdict ? null : verdict;
    error = '';
    try {
      const r = await api.setRdbSeriesVerdict(m.uuid, next);
      // A new list (the app compiles Svelte immutable: never change an item in place).
      spot = (spot ?? []).map((x) => (x.uuid === m.uuid ? { ...x, verdict: next } : x));
      if (status) status = { ...status, spot: r.counts, spotPassed: r.passed };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function load(outcome: RdbOutcome, offset = 0) {
    listError = '';
    try {
      const r = await api.rdbSeriesList(outcome, offset, PAGE);
      shown = { ...shown, [outcome]: { ...r, offset } };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }
</script>

<div class="flex flex-col gap-4" data-testid="rdb-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if bar || status.mode !== 'off'}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="rdb-progress">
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
          <p class="font-bold" data-testid="rdb-phase">
            {status.progress.phase === 'spot'
              ? 'Your check waits for you'
              : RDB_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="rdb-finished"
          >
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>{/if}
        {#if !status.stage4Done && status.mode !== 'off'}
          <p class="text-sm text-c-muted" data-testid="rdb-line">
            Waits for “{STEP.s4.n}” to finish.
          </p>
        {/if}
        {#if status.progress.write.waiting && status.progress.phase === 'write'}
          <p class="text-sm text-c-muted">{status.progress.write.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.proposals.applied ?? 0), label: 'books written' },
          ...(toWrite > 0 ? [{ n: n(toWrite), label: 'left to write' }] : []),
          { n: n(status.progress.outcomes.review ?? 0), label: 'listed, never written' },
          { n: n(status.progress.outcomes.leave ?? 0), label: 'left in your own grouping' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each sections as sec (sec.o)}
        <StepList
          name={sec.label}
          count={sec.count}
          testid="rdb-list-{sec.o}"
          on:open={() => !shown[sec.o] && void load(sec.o)}
        >
          {#if sec.list}
            <div class="flex flex-col">
              {#each sec.list.items as b (b.uuid)}
                <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
                  <span class="font-bold">{b.title}</span>
                  <span
                    >{rdbSeriesText(b.series, b.index)}{b.name
                      ? ` → ${rdbSeriesText(b.name, b.number)}`
                      : ''}</span
                  >
                  {#if b.why}<span class="text-xs text-c-muted">{b.why}</span>{/if}
                  {#if b.entry}
                    <a
                      class="text-xs text-c-muted underline"
                      href={ranobedbBookUrl(b.entry.bid)}
                      target="_blank"
                      rel="noreferrer">RanobeDB: {b.entry.title}</a
                    >
                  {/if}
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
          testid="rdb-list-daily"
          let:item
        >
          <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
            <span class="font-bold">{item.title}</span>
            <span
              >{rdbSeriesText(item.series, item.index)}{item.name
                ? ` → ${rdbSeriesText(item.name, item.number)}`
                : ''}</span
            >
            {#if item.why}<span class="text-xs text-c-muted">{item.why}</span>{/if}
            {#if item.entry}
              <a
                class="text-xs text-c-muted underline"
                href={ranobedbBookUrl(item.entry.bid)}
                target="_blank"
                rel="noreferrer">RanobeDB: {item.entry.title}</a
              >
            {/if}
          </div>
        </StepDailyList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'book' : 'books'}"
          count={status.spot.size}
          sub="Right: the book is the RanobeDB book shown, and the new series and number are where it belongs. Wrong: it isn't, or you can't tell."
          testid="rdb-spot"
          on:open={() => !spot && void loadSpot()}
        >
          {#if spot}
            <div class="flex flex-col">
              {#each spot as m, i (m.uuid)}
                <div
                  class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                  data-testid="rdb-spot-item"
                >
                  <span class="text-xs text-c-muted">{i + 1}</span>
                  {#if m.book}
                    <span class="text-sm font-bold">{m.book.title}</span>
                    <span class="text-sm"
                      >{rdbSeriesText(m.book.series, m.book.index)} → {rdbSeriesText(
                        m.book.name,
                        m.book.number
                      )}</span
                    >
                    {#if m.book.entry}
                      <span class="text-xs text-c-muted"
                        >RanobeDB: <a
                          class="underline"
                          href={ranobedbBookUrl(m.book.entry.bid)}
                          target="_blank"
                          rel="noreferrer">{m.book.entry.title}</a
                        >
                        in
                        <a
                          class="underline"
                          href={ranobedbSeriesUrl(m.book.entry.sid)}
                          target="_blank"
                          rel="noreferrer">{m.book.entry.list}</a
                        ></span
                      >
                    {/if}
                  {/if}
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="rdb-marked"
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
                        data-testid="rdb-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="rdb-wrong">Wrong</button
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
        <div data-testid="rdb-spot-line">
          <StepCheck ok={status.spotPassed || !!status.emptyLook} text={checkText} />
        </div>
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Series from RanobeDB"
        value={status.mode}
        {busy}
        testid="rdb-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing is looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Works out each book’s series. Writes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Writes the series. Each batch can be undone.',
            disabled: !status.spotPassed && !status.emptyLook,
            why: 'On opens when your check is done: every book marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#each newBooks as line}
        <p class="text-sm text-c-muted" data-testid="rdb-daily">{line}</p>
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
            data-testid="rdb-again">Look again from the start</button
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
      {#each numbers as line}<p class="mt-1" data-testid="rdb-line">{line}</p>{/each}
      {#each runLines as line}<p class="mt-1" data-testid="rdb-daily">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
