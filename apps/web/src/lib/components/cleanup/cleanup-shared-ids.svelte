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
  import { formatWhen } from '$lib/notes/notes-format';
  import { dailyIdsLines, WAITS_FOR_STORES } from '$lib/cleanup/daily-ids-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { sharedIdsOnCopy } from '$lib/confirm/confirm-copy';
  import GroupItem from './cleanup-shared-id-group.svelte';
  import Editions from './cleanup-shared-id-editions.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepDailyList from './step/step-daily-list.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as SidMode;
  /** What the step reads and does that its switch does not say. */
  const FACTS = [
    'Whose an id is comes from the books’ own pages, the ISBN printed in the book, or the id’s own record (NDL Search, Google Books, Amazon).'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: SidStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: SidSpotItem[] | null = null;
  let shown: Partial<Record<SidOutcome, { total: number; items: SidGroup[]; offset: number }>> = {};
  const SECTIONS: { o: SidOutcome; label: string }[] = [
    { o: 'settled', label: 'Ids taken off the books they do not belong to' },
    { o: 'review', label: 'Ids no record settles, never changed' }
  ];

  /** "From the daily run": the same lists, read from the rows the daily runs' own look keeps. */
  const DAILY_PARTS = SECTIONS.map((x) => ({ id: x.o as string, label: x.label }));
  const loadDaily = (part: string, offset: number, limit: number) =>
    api.sharedIdsList(part as SidOutcome, offset, limit, true);
  const dailyKey = (g: SidGroup) => g.key + g.value;

  $: bar = sidBar(status);
  $: lines = sidLines(status);
  $: spotText = sidSpotLine(status);
  $: checkText = !status
    ? ''
    : status.spot.size === 0
      ? spotText
      : status.spot.wrong > 0
        ? `Your check: ${n(status.spot.wrong)} of ${n(status.spot.size)} marked wrong. On stays closed until none is wrong.`
        : status.spot.open > 0
          ? `Your check: ${n(status.spot.size - status.spot.open)} of ${n(status.spot.size)} marked so far. On opens when every one is marked and none is wrong.`
          : `Your check: ${n(status.spot.right)} of ${n(status.spot.size)} marked right.`;
  $: daily = status ? dailyIdsLines(status.mode, status.rules, status.daily) : [];
  $: more = daily.slice(1);
  /** The step waits for the stores' step: said at the top, so not again among the numbers. */
  $: waitsForStores = !!status && !status.stage4Done && status.mode !== 'off';
  $: numbers = lines.filter((l) => l !== WAITS_FOR_STORES);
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
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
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
    listError = '';
    try {
      spot = (await api.sharedIdsSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function openSpot() {
    if (!spot) void loadSpot();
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
    listError = '';
    try {
      const r = await api.sharedIdsList(outcome, offset, PAGE);
      shown = { ...shown, [outcome]: { ...r, offset } };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function openList(outcome: SidOutcome) {
    if (!shown[outcome]) void load(outcome);
  }
</script>

<div class="flex flex-col gap-4" data-testid="sid-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if waitsForStores}
      <StepNote kind="held" text="Waits for “{STEP.s4.n}” to finish." />
    {/if}

    {#if status.mode !== 'off'}
      <StepBlock title="Where it stands">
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
        {:else}
          <p class="font-bold" data-testid="sid-phase">
            {status.progress.phase === 'spot'
              ? 'Your check waits for you'
              : SID_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="sid-finished"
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
          { n: n(settled), label: 'ids taken off' },
          {
            n: n(status.progress.outcomes.same ?? 0),
            label: 'shared by editions of one book, left alone'
          },
          { n: n(review), label: 'nobody can settle, only listed' }
        ]}
      />
    </StepBlock>

    {#if (status.choices?.count.sets ?? 0) > 0}
      <StepBlock title="Waiting on you">
        <Editions {api} {status} onStatus={(s) => (status = s)} />
      </StepBlock>
    {/if}

    <StepBlock title="Its lists">
      {#each sections as sec (sec.o)}
        <StepList
          name={sec.label}
          count={sec.count}
          testid="sid-list-{sec.o}"
          on:open={() => openList(sec.o)}
        >
          {#if sec.list}
            <div class="flex flex-col">
              {#each sec.list.items as g (g.key + g.value)}
                <div class="c-row border-b border-c-line py-2"><GroupItem {g} /></div>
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
          testid="sid-list-daily"
          let:item
        >
          <div class="c-row border-b border-c-line py-2"><GroupItem g={item} /></div>
        </StepDailyList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'book' : 'books'}"
          count={status.spot.size}
          sub="Right: the book in bold is not the book this id belongs to. Wrong: it is (or you can’t tell)."
          testid="sid-spot"
          on:open={openSpot}
        >
          {#if spot}
            <div class="flex flex-col">
              {#each spot as m, i (m.uuid + m.key)}
                <div
                  class="c-row flex flex-col gap-1 border-b border-c-line py-2"
                  data-testid="sid-spot-item"
                >
                  <span class="text-xs text-c-muted">{i + 1} · {keyLabel(m.key)}</span>
                  {#if m.group}<GroupItem g={m.group} focus={m.uuid} />{/if}
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="sid-marked"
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
                        data-testid="sid-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="sid-wrong">Wrong</button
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
      <StepBlock title="Can it be trusted?" testid="sid-spot-line">
        <StepCheck ok={status.spotPassed || !!status.emptyLook} text={checkText} />
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Ids on several books"
        value={status.mode}
        {busy}
        testid="sid-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing is looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Works out whose each shared id is. Writes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Takes the id off the books it does not belong to. Nothing is added; an id nobody can settle is only listed.',
            disabled: !status.spotPassed && !status.emptyLook,
            why: 'On opens when your check is done: every one marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#if daily.length}
        <p class="text-sm text-c-muted" data-testid="sid-daily">{daily[0]}</p>
      {/if}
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
            data-testid="sid-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if numbers.length + more.length > 0}{' '}({n(
            numbers.length + more.length
          )}){/if}</summary
      >
      {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
      {#each numbers as line}<p class="mt-1" data-testid="sid-line">{line}</p>{/each}
      {#each more as line}<p class="mt-1" data-testid="sid-daily">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
