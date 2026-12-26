<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Move books by language on /cleanup: "Move books in English to <the English library>". Off /
   * Preview / On (On only after the spot check, and it asks first), the step with its bar and
   * time left, what was found, the spot check (Right / Wrong, each book linked to its page, with
   * a sample of its text), the books to look at (by reason, paged, with their text samples) with
   * Move it / Keep it here, and the books listed only (another language, unreadable).
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    LANG_MOVE_HINTS,
    LANG_MOVE_PHASES,
    LANG_REVIEW_REASONS,
    langBookLine,
    langCanMove,
    langFactsLine,
    langMoveBar,
    langMoveLines,
    langMoveTitle,
    langReviewLine,
    type LangMoveBook,
    type LangMoveStatus,
    type LangOtherBook
  } from '$lib/cleanup/lang-move-text';
  import { MOVE_MODE_LABELS, type MoveMode } from '$lib/cleanup/move-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { langMoveOnCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;

  const MODES: MoveMode[] = ['off', 'analyse', 'on'];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: LangMoveStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: LangMoveBook[] | null = null;
  let review: { total: number; books: LangMoveBook[]; offset: number } | null = null;
  let other: { total: number; books: LangOtherBook[]; offset: number } | null = null;
  let reason: string | null = null;

  $: bar = langMoveBar(status);
  $: lines = langMoveLines(status);
  $: reviewCounts = status ? { ...status.counts.review, ...status.counts.held } : {};
  $: reviewCount = Object.values(reviewCounts).reduce((a, b) => a + (b ?? 0), 0);
  // Books that couldn't be read are among them (reason "unreadable").
  $: otherCount = status ? Object.values(status.counts.other).reduce((a, b) => a + (b ?? 0), 0) : 0;
  $: spotOpen = status !== null && status.phase !== 'write' && status.phase !== 'done';

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.langMove();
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
      const ok = await confirmDestructive(
        langMoveOnCopy(
          status.counts.move,
          status.counts.withData,
          status.target?.name ?? 'the English library'
        )
      );
      if (!ok) return;
    }
    await act(() => api.setLangMoveMode(mode));
  }

  async function act(fn: () => Promise<LangMoveStatus>) {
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
      (await confirmStartOver(api, 'lang-move', 'Read again')) ? api.langMoveAgain() : status!
    );
  }

  async function loadSpot() {
    try {
      spot = (await api.langMoveSpot()).books;
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function loadReview(offset = 0) {
    try {
      const r = await api.langMoveReview(reason, offset, PAGE);
      review = { ...r, offset };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function loadOther(offset = 0) {
    try {
      const r = await api.langMoveOther(offset, PAGE);
      other = { ...r, offset };
    } catch (err) {
      error = (err as Error).message;
    }
  }

  async function verdict(book: LangMoveBook, v: 'right' | 'wrong') {
    await act(() => api.setLangMoveVerdict(book.uuid, book.verdict === v ? null : v));
    await loadSpot();
  }

  async function choose(book: LangMoveBook, choice: 'move' | 'keep') {
    await act(() => api.chooseLangMove(book.changeId, choice));
    await loadReview(review?.offset ?? 0);
  }

  function pickReason(r: string | null) {
    reason = r;
    void loadReview(0);
  }

  const bookHref = (id: string | null) =>
    id ? `/library/book?id=${encodeURIComponent(id)}` : null;
</script>

<div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="lang-move-card">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <h3 class="font-mincho font-bold">{langMoveTitle(status)}</h3>
    {#if status}
      <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Move books in English">
        {#each MODES as mode (mode)}
          <button
            class="c-btn {status.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
            role="radio"
            aria-checked={status.mode === mode}
            disabled={busy ||
              (mode !== 'off' && status.targets.length !== 1) ||
              (mode === 'on' && status.mode !== 'on' && !status.spotPassed)}
            title={mode === 'on' && !status.spotPassed
              ? 'On waits for the spot check: every book marked, none wrong'
              : undefined}
            on:click={() => setMode(mode)}
            data-testid="lang-move-mode-{mode}">{MOVE_MODE_LABELS[mode]}</button
          >
        {/each}
      </div>
    {/if}
  </div>
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    <p class="text-sm text-c-muted">{LANG_MOVE_HINTS[status.mode]}</p>
    {#if status.pausedReason}
      <div class="c-notice flex flex-wrap items-center gap-2 text-sm" role="alert">
        <span>Paused: {status.pausedDetail ?? status.pausedReason}</span>
        {#if status.pausedReason === 'library_changed'}
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="lang-move-again-paused">Read again</button
          >
        {:else}
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.langMoveResume())}
            data-testid="lang-move-resume">Resume</button
          >
        {/if}
      </div>
    {/if}
    {#if bar}
      <div class="flex flex-col gap-1" data-testid="lang-move-progress">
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
      <p class="text-sm" data-testid="lang-move-phase">
        {status.mode === 'analyse' && status.phase === 'spot'
          ? 'Done: the books wait for the spot check and On'
          : LANG_MOVE_PHASES[status.phase]}
      </p>
    {/if}
    {#if status.waiting && status.mode !== 'off'}
      <p class="text-sm text-c-muted" data-testid="lang-move-waiting">{status.waiting}</p>
    {/if}
    {#each lines as line}<p class="text-sm" data-testid="lang-move-line">{line}</p>{/each}
    {#if status.mode !== 'off' && status.phase !== 'write' && status.phase !== 'read'}
      <div>
        <button
          class="c-btn c-btn-ghost c-btn-sm"
          disabled={busy}
          on:click={startOver}
          data-testid="lang-move-again">Read again</button
        >
      </div>
    {/if}
    {#if status.spot.total > 0}
      <details
        on:toggle={(e) => {
          if (e.currentTarget.open && !spot) void loadSpot();
        }}
        data-testid="lang-move-spot"
      >
        <summary class="cursor-pointer text-sm"
          >The spot check ({n(status.spot.total - status.spot.open)} of {n(status.spot.total)} marked)</summary
        >
        <p class="mt-1 text-sm text-c-muted">
          Open each book and mark it: Right when its text is in English and it belongs in the
          English library, Wrong when it is a Japanese book (or mostly Japanese).
        </p>
        {#if spot}
          <ul class="mt-1 flex flex-col gap-2">
            {#each spot as book (book.uuid)}
              <li
                class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                data-testid="lang-move-spot-book"
              >
                {#if bookHref(book.readerBookId)}
                  <a
                    class="font-bold underline"
                    href={bookHref(book.readerBookId)}
                    target="_blank"
                    rel="noopener">{langBookLine(book)}</a
                  >
                {:else}
                  <span class="font-bold">{langBookLine(book)}</span>
                {/if}
                <span class="text-c-muted">{langFactsLine(book)}</span>
                {#if book.sampleEn}<q class="break-words text-c-muted">{book.sampleEn}</q>{/if}
                {#if book.sampleJa}<q class="break-words text-c-muted" lang="ja">{book.sampleJa}</q
                  >{/if}
                <div class="flex flex-wrap gap-2">
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={book.verdict === 'right'}
                    disabled={busy || !spotOpen}
                    on:click={() => verdict(book, 'right')}
                    data-testid="lang-move-right">Right</button
                  >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={book.verdict === 'wrong'}
                    disabled={busy || !spotOpen}
                    on:click={() => verdict(book, 'wrong')}
                    data-testid="lang-move-wrong">Wrong</button
                  >
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </details>
    {/if}
    {#if reviewCount > 0}
      <details
        on:toggle={(e) => {
          if (e.currentTarget.open && !review) void loadReview();
        }}
        data-testid="lang-move-review"
      >
        <summary class="cursor-pointer text-sm">For you to look at ({n(reviewCount)})</summary>
        <div class="mt-1 flex flex-col gap-2">
          <div class="flex flex-wrap gap-2" role="group" aria-label="Show">
            <button
              class="c-chip c-chip-sm"
              aria-pressed={reason === null}
              on:click={() => pickReason(null)}>All</button
            >
            {#each LANG_REVIEW_REASONS.filter((r) => (reviewCounts[r.reason] ?? 0) > 0) as r (r.reason)}
              <button
                class="c-chip c-chip-sm"
                aria-pressed={reason === r.reason}
                data-testid="lang-move-review-{r.reason}"
                on:click={() => pickReason(r.reason)}
                >{r.label} ({n(reviewCounts[r.reason] ?? 0)})</button
              >
            {/each}
          </div>
          {#if review}
            <ul class="flex flex-col gap-2">
              {#each review.books as book (book.changeId)}
                <li
                  class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                  data-testid="lang-move-review-book"
                >
                  {#if bookHref(book.readerBookId)}
                    <a
                      class="font-bold underline"
                      href={bookHref(book.readerBookId)}
                      target="_blank"
                      rel="noopener">{langBookLine(book)}</a
                    >
                  {:else}
                    <span class="font-bold">{langBookLine(book)}</span>
                  {/if}
                  <span class="text-c-muted">{langReviewLine(book)}</span>
                  <span class="text-c-muted">{langFactsLine(book)}</span>
                  {#if book.sampleEn}<q class="break-words text-c-muted">{book.sampleEn}</q>{/if}
                  {#if book.sampleJa}<q class="break-words text-c-muted" lang="ja"
                      >{book.sampleJa}</q
                    >{/if}
                  {#if book.state === 'proposed' || book.state === 'kept'}
                    <div class="flex flex-wrap gap-2">
                      {#if langCanMove(book)}
                        <button
                          class="c-btn c-btn-secondary c-btn-sm"
                          aria-pressed={book.klass === 'auto'}
                          disabled={busy}
                          on:click={() => choose(book, 'move')}
                          data-testid="lang-move-move">Move it</button
                        >
                      {/if}
                      <button
                        class="c-btn c-btn-secondary c-btn-sm"
                        aria-pressed={book.state === 'kept'}
                        disabled={busy}
                        on:click={() => choose(book, 'keep')}
                        data-testid="lang-move-keep">Keep it here</button
                      >
                    </div>
                  {/if}
                </li>
              {:else}
                <li class="text-sm text-c-muted">Nothing here.</li>
              {/each}
            </ul>
            {#if review.total > PAGE}
              <div class="flex items-center gap-2 text-sm">
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={review.offset === 0}
                  on:click={() => loadReview(Math.max(0, (review?.offset ?? 0) - PAGE))}
                  >Previous</button
                >
                <span
                  >{n(review.offset + 1)}-{n(Math.min(review.total, review.offset + PAGE))} of {n(
                    review.total
                  )}</span
                >
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={review.offset + PAGE >= review.total}
                  on:click={() => loadReview((review?.offset ?? 0) + PAGE)}>Next</button
                >
              </div>
            {/if}
          {/if}
        </div>
      </details>
    {/if}
    {#if otherCount > 0}
      <details
        on:toggle={(e) => {
          if (e.currentTarget.open && !other) void loadOther();
        }}
        data-testid="lang-move-other"
      >
        <summary class="cursor-pointer text-sm">Listed only ({n(otherCount)})</summary>
        <p class="mt-1 text-sm text-c-muted">
          Books in another language than English or Japanese, or that couldn’t be read: never moved.
        </p>
        {#if other}
          <ul class="mt-1 flex flex-col gap-2">
            {#each other.books as book (book.libraryId + book.uuid)}
              <li
                class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                data-testid="lang-move-other-book"
              >
                {#if bookHref(book.readerBookId)}
                  <a
                    class="font-bold underline"
                    href={bookHref(book.readerBookId)}
                    target="_blank"
                    rel="noopener">{book.title ?? `Calibre book ${book.calibreId}`}</a
                  >
                {:else}
                  <span class="font-bold">{book.title ?? `Calibre book ${book.calibreId}`}</span>
                {/if}
                <span class="text-c-muted"
                  >{book.reasonText}{book.error ? `: ${book.error}` : ''}</span
                >
                {#if !book.error}<span class="text-c-muted">{langFactsLine(book)}</span>{/if}
                {#if book.sampleEn}<q class="break-words text-c-muted">{book.sampleEn}</q>{/if}
              </li>
            {/each}
          </ul>
          {#if other.total > PAGE}
            <div class="flex items-center gap-2 text-sm">
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={other.offset === 0}
                on:click={() => loadOther(Math.max(0, (other?.offset ?? 0) - PAGE))}
                >Previous</button
              >
              <span
                >{n(other.offset + 1)}-{n(Math.min(other.total, other.offset + PAGE))} of {n(
                  other.total
                )}</span
              >
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={other.offset + PAGE >= other.total}
                on:click={() => loadOther((other?.offset ?? 0) + PAGE)}>Next</button
              >
            </div>
          {/if}
        {/if}
      </details>
    {/if}
  {/if}
</div>
