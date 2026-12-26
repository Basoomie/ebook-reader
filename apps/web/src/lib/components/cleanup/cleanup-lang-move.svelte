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
    LANG_MOVE_PHASES,
    LANG_REVIEW_REASONS,
    langBookLine,
    langCanMove,
    langFactsLine,
    langMoveBar,
    langMoveLines,
    langReviewLine,
    langSpotLine,
    type LangMoveBook,
    type LangMoveStatus,
    type LangOtherBook
  } from '$lib/cleanup/lang-move-text';
  import type { MoveMode } from '$lib/cleanup/move-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { SIDECAR_NOTICE, STOPPED } from '$lib/cleanup/daily-ids-text';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { langMoveOnCopy } from '$lib/confirm/confirm-copy';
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

  let status: LangMoveStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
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
  // Why Preview and On are closed while not exactly one cleanup library is in English (the lines' first).
  $: targetLine = status && status.targets.length !== 1 ? (lines[0] ?? '') : '';
  // The check has its own block.
  $: spotLine = status && status.spot.total > 0 ? langSpotLine(status) : '';
  // What stopped it and what must be rebuilt are said at the top, not among the numbers.
  $: notices = lines.filter((l) => l.startsWith(STOPPED) || l.startsWith(SIDECAR_NOTICE));
  $: rest = lines.filter((l) => l !== targetLine && l !== spotLine && !notices.includes(l));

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
    listError = '';
    try {
      spot = (await api.langMoveSpot()).books;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function loadReview(offset = 0) {
    listError = '';
    try {
      const r = await api.langMoveReview(reason, offset, PAGE);
      review = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function loadOther(offset = 0) {
    listError = '';
    try {
      const r = await api.langMoveOther(offset, PAGE);
      other = { ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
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

<div class="flex flex-col gap-4" data-testid="lang-move-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#each notices as line}
      <p class="c-notice text-sm" role="alert" data-testid="lang-move-line">{line}</p>
    {/each}
    {#if status.pausedReason}
      <StepNote text={status.pausedDetail ?? status.pausedReason}>
        {#if status.pausedReason === 'library_changed'}
          <!-- Resuming would plan the same changed books again: the way on is a new read. -->
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="lang-move-again-paused">Read again</button
          >
        {:else}
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={() => act(() => api.langMoveResume())}
            data-testid="lang-move-resume">Resume</button
          >
        {/if}
      </StepNote>
    {/if}

    {#if status.mode !== 'off'}
      <StepBlock title="Where it stands">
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
        {:else}
          <p class="font-bold" data-testid="lang-move-phase">
            {status.phase === 'spot'
              ? status.mode === 'analyse'
                ? 'Done: the books wait for your check and On'
                : 'Your check of the books'
              : LANG_MOVE_PHASES[status.phase]}
          </p>
        {/if}
        {#if status.waiting}
          <p class="text-sm text-c-muted" data-testid="lang-move-waiting">{status.waiting}</p>
        {/if}
      </StepBlock>
    {/if}

    <StepBlock title="All your books so far">
      <StepStats
        items={[
          { n: n(status.moved), label: 'moved' },
          { n: n(otherCount), label: 'listed only' }
        ]}
      />
    </StepBlock>

    {#if reviewCount > 0}
      <StepBlock title="Waiting on you">
        <StepList
          name="Books that may be English"
          count={reviewCount}
          need="Until you decide, they stay in this library."
          sub="The cleanup is not sure these are in English, or something keeps them from moving."
          testid="lang-move-review"
          on:open={() => void loadReview()}
        >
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

    <StepBlock title="Its lists">
      {#if status.spot.total > 0}
        <StepList
          name="Your check of {n(status.spot.total)} {status.spot.total === 1 ? 'book' : 'books'}"
          count={status.spot.total}
          sub="Open each book and mark it: Right when its text is in English and it belongs in the English library, Wrong when it is a Japanese book (or mostly Japanese)."
          testid="lang-move-spot"
          on:open={() => void loadSpot()}
        >
          {#if spot}
            <ul class="flex flex-col gap-2">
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
                  {#if book.sampleJa}<q class="break-words text-c-muted" lang="ja"
                      >{book.sampleJa}</q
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
          {:else}
            {#if listError}
              <p class="c-notice text-sm" role="alert">{listError}</p>
            {:else}
              <p class="text-sm text-c-muted">Loading…</p>
            {/if}
          {/if}
        </StepList>
      {/if}
      <StepList
        name="Listed only"
        count={otherCount}
        sub="Books in another language than English or Japanese, or that couldn’t be read: never moved."
        testid="lang-move-other"
        on:open={() => void loadOther()}
      >
        {#if other}
          <ul class="flex flex-col gap-2">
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
        {:else}
          {#if listError}
            <p class="c-notice text-sm" role="alert">{listError}</p>
          {:else}
            <p class="text-sm text-c-muted">Loading…</p>
          {/if}
        {/if}
      </StepList>
    </StepBlock>

    {#if status.spot.total > 0}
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
        label="Move books in English"
        value={status.mode}
        {busy}
        testid="lang-move-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing runs.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Reads every book, lists the ones in English and draws some for you to check. Moves nothing.',
            disabled: status.targets.length !== 1,
            why: targetLine
          },
          {
            value: 'on',
            label: 'On',
            what: 'Moves the books a batch at a time: each is added there, checked, then removed here. Each batch can be undone.',
            disabled: status.targets.length !== 1 || !status.spotPassed,
            why:
              status.targets.length !== 1
                ? targetLine
                : 'On opens when your check is done: every book marked, none wrong.'
          }
        ]}
        on:pick={(e) => setMode(asMode(e.detail))}
      />
    </StepBlock>

    {#if status.mode !== 'off' && status.phase !== 'write' && status.phase !== 'read'}
      <StepBlock title="Run it again">
        <StepTool
          title="Read again"
          what="Reads the text of every book again. Asks first: it clears the check marks you made."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="lang-move-again">Read again</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if rest.length > 0}{' '}({n(rest.length)}){/if}</summary
      >
      <p class="mt-1">Only books with an EPUB are read; picture books are not.</p>
      {#each rest as line}<p class="mt-1" data-testid="lang-move-line">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
