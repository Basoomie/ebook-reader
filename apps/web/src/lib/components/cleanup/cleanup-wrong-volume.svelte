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
  import { formatWhen } from '$lib/notes/notes-format';
  import { dailyIdsLines } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { wrongVolumeOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepDailyList from './step/step-daily-list.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as WvMode;
  /** What the step reads and does that its switch does not say. */
  const FACTS = [
    'What it reads: openBD’s record of each ISBN (the publisher’s registration) and the Amazon and Natively pages already stored.',
    'It also finds a BOOK☆WALKER id of another author’s book with the same title, and a 読書メーター listing of the same work’s other form (the novel’s on a manga, the manga’s on a novel) with the store ids that listing’s store list gave.',
    'On puts in two things only: the ISBN RanobeDB lists for a book whose title prints no number, in place of the wrong one, and the book’s own 読書メーター listing where the saved answers prove it. The other ids come back through “Store links in a series”.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: WvStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: WvSpotItem[] | null = null;
  let shown: Record<string, { total: number; items: WvRemoval[]; offset: number }> = {};
  const SECTIONS: { id: string; wrong: boolean; label: string }[] = [
    { id: 'wrong', wrong: true, label: 'Books with an id of another book' },
    { id: 'unknown', wrong: false, label: 'ISBNs that cannot be told, left as they are' }
  ];

  $: bar = wvBar(status);
  $: lines = wvLines(status);
  $: spotText = wvSpotLine(status);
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
  $: v = status?.progress.verdicts ?? {};
  /** "From the daily run": the same lists, read from the rows the daily runs' own look keeps. */
  const DAILY_PARTS = SECTIONS.map((x) => ({ id: x.id, label: x.label }));
  const loadDaily = (part: string, offset: number, limit: number) =>
    api.wrongVolumeList(part === 'wrong', offset, limit, true);
  const dailyKey = (b: WvRemoval) => b.uuid;

  $: sections = SECTIONS.map((x) => ({
    ...x,
    count: (x.wrong ? v.wrong : v.unknown) ?? 0,
    list: shown[x.id] ?? null
  }));
  /** The marks are final once the changes are being written or were written: the server takes no more. */
  $: spotClosed = !!status && ['write', 'done'].includes(status.progress.phase);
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
    listError = '';
    try {
      spot = (await api.wrongVolumeSpot()).items;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function openSpot() {
    if (!spot) void loadSpot();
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
    listError = '';
    try {
      const r = await api.wrongVolumeList(wrong, offset, PAGE);
      shown = { ...shown, [id]: { ...r, offset } };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  function openList(id: string, wrong: boolean) {
    if (!shown[id]) void load(id, wrong);
  }
</script>

<div class="flex flex-col gap-4" data-testid="wv-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.mode !== 'off'}
      <StepBlock title="Where it stands">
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
        {:else}
          <p class="font-bold" data-testid="wv-phase">
            {status.progress.phase === 'spot'
              ? 'Your check waits for you'
              : WV_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}<p
            class="text-sm text-c-muted"
            data-testid="wv-finished"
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
          { n: n(v.wrong ?? 0), label: 'books with an id of another book' },
          { n: n(v.right ?? 0), label: 'have their own ids' },
          { n: n(v.unknown ?? 0), label: 'cannot be told' }
        ]}
      />
    </StepBlock>

    <StepBlock title="Its lists">
      {#each sections as sec (sec.id)}
        <StepList
          name={sec.label}
          count={sec.count}
          testid="wv-list-{sec.id}"
          on:open={() => openList(sec.id, sec.wrong)}
        >
          {#if sec.list}
            <div class="flex flex-col">
              {#each sec.list.items as b (b.uuid)}
                <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
                  <span>{wvBookLine(b)}</span>
                  <span class="text-c-muted">{wvListLine(b)}</span>
                </div>
              {/each}
            </div>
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
          testid="wv-list-daily"
          let:item
        >
          <div class="c-row flex flex-col border-b border-c-line py-2 text-sm">
            <span>{wvBookLine(item)}</span>
            <span class="text-c-muted">{wvListLine(item)}</span>
          </div>
        </StepDailyList>
      {/if}
      {#if status.spot.size > 0}
        <StepList
          name="Your check of {n(status.spot.size)} {status.spot.size === 1 ? 'id' : 'ids'}"
          count={status.spot.size}
          sub="Right: the id is another volume’s, the other kind of edition’s or another author’s book, not this book’s (open its page); for an ISBN put back, it is this book’s own; a 読書メーター listing put in is this book’s own listing. Wrong: otherwise (or you can’t tell)."
          testid="wv-spot"
          on:open={openSpot}
        >
          {#if spot}
            <div class="flex flex-col">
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
                  {#if spotClosed}<span class="text-sm text-c-muted" data-testid="wv-marked"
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
                        data-testid="wv-right">Right</button
                      >
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={m.verdict === 'wrong'}
                        on:click={() => mark(m, 'wrong')}
                        data-testid="wv-wrong">Wrong</button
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
      <StepBlock title="Can it be trusted?" testid="wv-spot-line">
        <StepCheck ok={status.spot.passed || !!status.emptyLook} text={checkText} />
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Ids of another volume"
        value={status.mode}
        {busy}
        testid="wv-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Those ids are not looked at.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Lists the books whose id belongs to another book. Writes nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Takes those ids off the books. Each batch can be undone.',
            disabled: !status.spot.passed && !status.emptyLook,
            why: 'On opens when your check is done: every one marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
      {#if daily.length}
        <p class="text-sm text-c-muted" data-testid="wv-daily">{daily[0]}</p>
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
            data-testid="wv-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if lines.length + more.length > 0}{' '}({n(
            lines.length + more.length
          )}){/if}</summary
      >
      {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
      {#each lines as line}<p class="mt-1" data-testid="wv-line">{line}</p>{/each}
      {#each more as line}<p class="mt-1" data-testid="wv-daily">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
