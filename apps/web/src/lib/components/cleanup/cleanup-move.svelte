<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part A on /cleanup: "Move manga to the manga library". Off / Preview / On (On only
   * after the spot check, and it asks first), the step with its bar and time left, what was found,
   * the 30-book spot check (Right / Wrong, each book linked to its page), and the books held for
   * review (by reason, paged) with Move it anyway / Keep it here.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    MOVE_HOLDS,
    MOVE_PHASES,
    holdLine,
    moveBar,
    moveBookLine,
    moveLines,
    type MoveBook,
    type MoveHold,
    type MoveMode,
    type MoveStatus
  } from '$lib/cleanup/move-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { moveOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as MoveMode;
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: MoveStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: MoveBook[] | null = null;
  let held: { total: number; books: MoveBook[]; offset: number } | null = null;
  let reason: MoveHold | null = null;

  $: bar = moveBar(status);
  $: lines = moveLines(status);
  $: heldCount = status
    ? Object.values(status.progress.counts.held).reduce((a, b) => a + (b ?? 0), 0)
    : 0;
  $: toMove = status
    ? (status.proposals['auto:proposed'] ?? 0) + (status.proposals['auto:queued'] ?? 0)
    : 0;
  $: spotOpen =
    status !== null && status.progress.phase !== 'write' && status.progress.phase !== 'done';

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.move();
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

  async function setMode(mode: MoveMode) {
    if (!status || status.mode === mode || busy) return;
    if (mode === 'on') {
      const books =
        (status.proposals['auto:proposed'] ?? 0) + (status.proposals['auto:queued'] ?? 0);
      const ok = await confirmDestructive(
        moveOnCopy(books, status.progress.counts.withData, status.target.folder)
      );
      if (!ok) return;
    }
    await act(() => api.setMoveMode(mode));
  }

  async function act(fn: () => Promise<MoveStatus>) {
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

  async function startOver() {
    if (busy) return;
    await act(async () =>
      (await confirmStartOver(api, 'move', 'Select again')) ? api.moveAgain() : status!
    );
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.moveSpot()).books;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function loadHeld(offset = 0) {
    listError = '';
    try {
      const r = await api.moveHeld(reason, offset, PAGE);
      held = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function verdict(book: MoveBook, v: 'right' | 'wrong') {
    await act(() => api.setMoveVerdict(book.uuid, book.verdict === v ? null : v));
    await loadSpot();
  }

  async function choose(book: MoveBook, choice: 'move' | 'keep') {
    await act(() => api.chooseMove(book.changeId, choice));
    await loadHeld(held?.offset ?? 0);
  }

  function pickReason(r: MoveHold | null) {
    reason = r;
    void loadHeld(0);
  }

  const bookHref = (b: MoveBook) =>
    b.readerBookId ? `/library/book?id=${encodeURIComponent(b.readerBookId)}` : null;
</script>

<div class="flex flex-col gap-4" data-testid="move-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#if status.pausedReason}
      <StepNote text={status.pausedDetail ?? status.pausedReason} testid="move-paused">
        {#if status.pausedReason === 'library_changed'}
          <!-- Resuming would plan the same changed books again: the way on is a new selection. -->
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="move-again-paused">Select again</button
          >
        {:else}
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.moveResume())}
            data-testid="move-resume">Resume</button
          >
        {/if}
      </StepNote>
    {/if}

    {#if status.mode !== 'off'}
      <StepBlock title="Where it stands">
        {#if bar}
          <div class="flex flex-col gap-1" data-testid="move-progress">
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
          <p class="font-bold" data-testid="move-phase">
            {status.mode === 'analyse' && status.progress.phase === 'spot'
              ? 'Done: the books wait for your check and On'
              : MOVE_PHASES[status.progress.phase]}
          </p>
        {/if}
        {#if status.progress.phase === 'done' && status.progress.finishedAt}
          <p class="text-sm text-c-muted" data-testid="move-finished">
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>
        {/if}
        {#if status.progress.write.waiting && (status.mode === 'on' ? status.progress.phase !== 'spot' : status.progress.phase === 'select' || status.progress.phase === 'done')}
          <p class="text-sm text-c-muted" data-testid="move-waiting">
            {status.progress.write.waiting}
          </p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.moved), label: 'moved' },
          { n: n(toMove), label: 'left to move' }
        ]}
      />
    </StepBlock>

    {#if heldCount > 0}
      <StepBlock title="Waiting on you">
        <StepList
          name="Manga held back"
          count={heldCount}
          need="Until you decide, they stay in this library."
          sub="The cleanup is not sure these belong in the manga library."
          testid="move-held"
          on:open={() => void loadHeld()}
        >
          <div class="flex flex-wrap gap-2" role="group" aria-label="Show">
            <button
              class="c-chip c-chip-sm"
              aria-pressed={reason === null}
              on:click={() => pickReason(null)}>All</button
            >
            {#each MOVE_HOLDS.filter((h) => (status?.progress.counts.held[h.hold] ?? 0) > 0) as h (h.hold)}
              <button
                class="c-chip c-chip-sm"
                aria-pressed={reason === h.hold}
                data-testid="move-held-{h.hold}"
                on:click={() => pickReason(h.hold)}
                >{h.label} ({n(status?.progress.counts.held[h.hold] ?? 0)})</button
              >
            {/each}
          </div>
          {#if held}
            <ul class="flex flex-col gap-2">
              {#each held.books as book (book.changeId)}
                <li
                  class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                  data-testid="move-held-book"
                >
                  {#if bookHref(book)}
                    <a
                      class="font-bold underline"
                      href={bookHref(book)}
                      target="_blank"
                      rel="noopener">{moveBookLine(book)}</a
                    >
                  {:else}
                    <span class="font-bold">{moveBookLine(book)}</span>
                  {/if}
                  <span class="text-c-muted">{holdLine(book)}</span>
                  {#if book.state === 'proposed' || book.state === 'kept'}
                    <div class="flex flex-wrap gap-2">
                      {#if book.formats.includes('EPUB')}
                        <button
                          class="c-btn c-btn-secondary c-btn-sm"
                          aria-pressed={book.klass === 'auto'}
                          disabled={busy}
                          on:click={() => choose(book, 'move')}
                          data-testid="move-anyway">Move it anyway</button
                        >
                      {/if}
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={book.state === 'kept'}
                        disabled={busy}
                        on:click={() => choose(book, 'keep')}
                        data-testid="move-keep">Keep it here</button
                      >
                    </div>
                  {/if}
                </li>
              {:else}
                <li class="text-sm text-c-muted">Nothing here.</li>
              {/each}
            </ul>
            {#if held.total > PAGE}
              <div class="flex items-center gap-2 text-sm">
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={held.offset === 0}
                  on:click={() => loadHeld(Math.max(0, (held?.offset ?? 0) - PAGE))}
                  >Previous</button
                >
                <span
                  >{n(held.offset + 1)}-{n(Math.min(held.total, held.offset + PAGE))} of {n(
                    held.total
                  )}</span
                >
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={held.offset + PAGE >= held.total}
                  on:click={() => loadHeld((held?.offset ?? 0) + PAGE)}>Next</button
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
      </StepBlock>
    {/if}

    {#if status.spot.total > 0}
      <StepBlock title="Its lists">
        <StepList
          name="Your check of {n(status.spot.total)} {status.spot.total === 1 ? 'book' : 'books'}"
          count={status.spot.total}
          sub="Open each book and mark it: Right when it is manga or a picture book that belongs in the manga library, Wrong when it is a book with text."
          testid="move-spot"
          on:open={() => void loadSpot()}
        >
          {#if spot}
            <ul class="flex flex-col gap-2">
              {#each spot as book (book.uuid)}
                <li
                  class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                  data-testid="move-spot-book"
                >
                  {#if bookHref(book)}
                    <a
                      class="font-bold underline"
                      href={bookHref(book)}
                      target="_blank"
                      rel="noopener">{moveBookLine(book)}</a
                    >
                  {:else}
                    <span class="font-bold">{moveBookLine(book)}</span>
                  {/if}
                  <span class="text-c-muted">{book.matched.join(', ')}</span>
                  <div class="flex flex-wrap gap-2">
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={book.verdict === 'right'}
                      disabled={busy || !spotOpen}
                      on:click={() => verdict(book, 'right')}
                      data-testid="move-right">Right</button
                    >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={book.verdict === 'wrong'}
                      disabled={busy || !spotOpen}
                      on:click={() => verdict(book, 'wrong')}
                      data-testid="move-wrong">Wrong</button
                    >
                  </div>
                </li>
              {/each}
            </ul>
          {:else}
            {#if listError}
              <p class="c-notice text-sm" role="alert">{listError}</p>
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          {/if}
        </StepList>
      </StepBlock>

      <StepBlock title="Can it be trusted?">
        <StepCheck
          ok={status.spotPassed}
          text={status.spot.wrong > 0
            ? `Your check: ${n(status.spot.wrong)} of ${n(status.spot.total)} marked wrong. On stays closed until none is wrong.`
            : status.spot.open > 0
              ? `Your check: ${n(status.spot.total - status.spot.open)} of ${n(status.spot.total)} marked so far. On opens when every one is marked and none is wrong.`
              : `Your check: ${n(status.spot.right)} of ${n(status.spot.total)} marked right.`}
        />
      </StepBlock>
    {/if}

    <StepBlock title="Its switch">
      <StepSwitch
        label="Move manga"
        value={status.mode}
        {busy}
        testid="move-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing runs.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Finds the books, holds the ones that look like text, and draws 30 for you to check. Moves nothing.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Moves the books a batch at a time: each is added there, checked, then removed here. Each batch can be undone.',
            disabled: !status.spotPassed,
            why: 'On opens when your check is done: every book marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if status.mode !== 'off' && status.progress.phase !== 'write'}
      <StepBlock title="Run it again">
        <StepTool
          title="Select again"
          what="Looks through every book again and draws a new sample for your check."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="move-again">Select again</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    {#if lines.length}
      <details class="text-sm">
        <summary class="cursor-pointer">Every number of this step ({n(lines.length)})</summary>
        {#each lines as line}<p class="mt-1" data-testid="move-line">{line}</p>{/each}
      </details>
    {/if}
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
