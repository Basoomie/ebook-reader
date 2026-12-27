<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The step "Move English books to english-library" on /cleanup (move books by language; the
   * redesign of 2026-12-27), drawn as the prototype's `stepPage`: what stops it, "Where it
   * stands" while it works, the totals, the question "Books that may be English", its lists (the
   * books listed only, your check of the sample with Right / Wrong), the check, the switch Off /
   * Preview / On (On only after the check, and it asks first), "Run it again" and every number.
   *
   * With `question` it is the question alone (the prototype's `decidePanel` with `DEC.hold_lm`):
   * one card per book with its cover, a sample of its text, the reason, and Move it / Keep it
   * here.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    LANG_HELPER_NOTICE,
    LANG_MOVE_PHASES,
    LANG_REVIEW_CHIPS,
    langBookLines,
    langCanMove,
    langMoveBar,
    langMoveLines,
    langSpotLine,
    langWhy,
    type LangMoveBook,
    type LangMoveStatus,
    type LangOtherBook
  } from '$lib/cleanup/lang-move-text';
  import { checkText, moveChoice, type MoveMode } from '$lib/cleanup/move-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STOPPED } from '$lib/cleanup/daily-ids-text';
  import { AGAIN_NEW_BOOKS, STEP, STEP_AGAIN, STEP_SWITCH } from '$lib/cleanup/run-steps';
  import { askSwitch, askTool } from '$lib/cleanup/step-ask';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { langMoveOnCopy } from '$lib/confirm/confirm-copy';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepBook from './step/step-book.svelte';
  import StepChange from './step/step-change.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepQuestion from './step/step-question.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** The question "Books that may be English" alone (opened straight from "Needs you"). */
  export let question = false;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;
  /** The step's name with the real library's name, and the manga move's (the page gives them). */
  export let name = STEP.lm.n;
  export let moveName = STEP.mv.n;

  const asMode = (v: string) => v as MoveMode;
  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const UNTIL = 'Until you decide, they stay in this library.';
  const CHOICES = { move: 'Move it', keep: 'Keep it here' };

  let status: LangMoveStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  let spot: LangMoveBook[] | null = null;
  let spotError = '';
  let other: LangOtherBook[] = [];
  let otherTotal: number | null = null;
  let otherOffset = 0;
  let otherError = '';

  // The question's page.
  let picked = ['all'];
  let review: LangMoveBook[] = [];
  let reviewTotal: number | null = null;
  let reviewOffset = 0;
  let reviewError = '';
  let asked = 0;
  /** Choices made here since the page was read (a book's change id → the choice). */
  let made = new Map<number, 'move' | 'keep'>();
  /** Cards whose buttons are shown again ("Change my choice"); the choice stands until another is pressed. */
  let reopened = new Set<number>();

  $: bar = langMoveBar(status);
  $: lines = langMoveLines(status, moveName);
  $: reviewCounts = status ? { ...status.counts.review, ...status.counts.held } : {};
  $: reviewCount = Object.values(reviewCounts).reduce((a, b) => a + (b ?? 0), 0);
  // Books that couldn't be read are among them (reason "unreadable").
  $: otherCount = status ? Object.values(status.counts.other).reduce((a, b) => a + (b ?? 0), 0) : 0;
  $: spotOpen = status !== null && status.phase !== 'write' && status.phase !== 'done';
  $: working =
    !!status && status.mode !== 'off' && ['read', 'select', 'write'].includes(status.phase);
  // Why Preview and On are closed while not exactly one cleanup library is in English (the lines' first).
  $: targetLine = status && status.targets.length !== 1 ? (lines[0] ?? '') : '';
  // The check has its own block.
  $: spotLine = status && status.spot.total > 0 ? langSpotLine(status) : '';
  // What stopped it and what must be rebuilt are said at the top, not among the numbers.
  $: notices = lines.filter((l) => l.startsWith(STOPPED) || l.startsWith(LANG_HELPER_NOTICE));
  $: rest = lines.filter((l) => l !== targetLine && l !== spotLine && !notices.includes(l));
  $: tech = status
    ? [
        'Only books with an EPUB are read; picture books are not.',
        ...rest,
        ...(status.mode !== 'off' && status.phase === 'spot'
          ? [
              status.mode === 'analyse'
                ? 'The read of every book is done: the books wait for your check and On.'
                : 'The read of every book is done: the books wait for your check.'
            ]
          : [])
      ]
    : [];
  $: waiting = status
    ? [
        !bar && working ? `${LANG_MOVE_PHASES[status.phase]}.` : '',
        status.mode !== 'off' ? plain(status.waiting ?? '') : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  $: target = status?.target?.name ?? 'the English library';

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

  onMount(() => {
    if (question) {
      void loadReview();
      // The step's switch, read once: it says whether "Move it" can still be changed.
      void api.langMove().then(
        (s) => {
          if (!destroyed) status = s;
        },
        () => undefined
      );
    } else void refresh();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function setMode(mode: MoveMode) {
    if (!status || status.mode === mode || busy) return;
    if (mode === 'on') {
      const ok = await confirmDestructive(
        langMoveOnCopy(status.counts.move, status.counts.withData, target)
      );
      if (!ok) return;
    } else if (!(await askSwitch('lm', mode))) return;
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
      (await confirmStartOver(api, 'lang-move', STEP_AGAIN.lm[0])) ? api.langMoveAgain() : status!
    );
  }

  async function resume() {
    if (busy || !status) return;
    if (!(await askTool('Resume', status.pausedDetail ?? status.pausedReason ?? '', 'Resume')))
      return;
    await act(() => api.langMoveResume());
  }

  async function loadSpot() {
    spotError = '';
    try {
      spot = (await api.langMoveSpot()).books;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function loadReview(offset = 0) {
    const mine = ++asked;
    reviewError = '';
    try {
      const r = await api
        .finding(finding)
        .langMoveReview(picked[0] === 'all' ? null : picked[0], offset, PAGE);
      if (mine !== asked) return;
      made = new Map();
      reopened = new Set();
      review = r.books;
      reviewTotal = r.total;
      reviewOffset = offset;
    } catch (err) {
      if (mine === asked) reviewError = (err as Error).message;
    }
  }

  async function loadOther(offset = 0) {
    const fresh = newest('other');
    otherError = '';
    try {
      const r = await api.finding(finding).langMoveOther(offset, PAGE);
      if (!fresh()) return;
      other = r.books;
      otherTotal = r.total;
      otherOffset = offset;
    } catch (err) {
      if (!fresh()) return;
      otherError = (err as Error).message;
    }
  }

  async function verdict(book: LangMoveBook, v: 'right' | 'wrong') {
    await act(() => api.setLangMoveVerdict(book.uuid, book.verdict === v ? null : v));
    await loadSpot();
  }

  async function choose(book: LangMoveBook, choice: 'move' | 'keep') {
    error = '';
    busy = true;
    try {
      status = await api.chooseLangMove(book.changeId, choice);
      made = new Map(made).set(book.changeId, choice);
      reopened.delete(book.changeId);
      reopened = new Set(reopened);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  const bookHref = (id: string | null) =>
    id ? `/library/book?id=${encodeURIComponent(id)}` : null;
  /** The book's own library: the step reads several. */
  const sideOf = (b: LangMoveBook) => ({
    title: b.title,
    lines: langBookLines(b),
    library: b.libraryId || api.libraryId,
    calibreId: b.calibreId,
    href: bookHref(b.readerBookId)
  });
  const otherLines = (b: LangOtherBook) => [
    `${b.reasonText}${b.error ? `: ${b.error}` : ''}`,
    ...(b.error ? [] : langBookLines({ ...b, sampleJa: '' }))
  ];
  /** A book that can still be answered. */
  const open = (b: LangMoveBook) => b.state === 'proposed' || b.state === 'kept';
  const choicesOf = (b: LangMoveBook) => [
    ...(langCanMove(b) ? [{ id: 'move', label: CHOICES.move }] : []),
    { id: 'keep', label: CHOICES.keep }
  ];
  $: chosenOf = (b: LangMoveBook): string | null => {
    if (reopened.has(b.changeId)) return null;
    const m = made.get(b.changeId);
    return m ? CHOICES[m] : moveChoice(b);
  };
  const asChoice = (v: string) => (v === 'move' ? 'move' : 'keep');
  /**
   * Whether another choice can still replace the one made: "Keep it here" always; "Move it" only
   * while the step is not On (On moves the book at once, and the server then refuses a change).
   */
  $: changeableOf = (b: LangMoveBook): boolean =>
    chosenOf(b) !== CHOICES.move || (!!status && status.mode !== 'on');
</script>

{#if question}
  <div data-testid="lang-move-question">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    <StepHint>
      The cleanup is not sure these belong in the other library. A choice is carried out by the next
      run and can be changed until then.
    </StepHint>
    <StepListView
      chips={LANG_REVIEW_CHIPS}
      bind:picked
      total={reviewTotal}
      offset={reviewOffset}
      pageSize={PAGE}
      error={reviewError}
      emptyText="No book waits for this reason."
      testid="lang-move-review-list"
      search={(q) => {
        finding = q;
        return loadReview();
      }}
      on:pick={() => {
        reviewTotal = null;
        void loadReview();
      }}
      on:page={(e) => void loadReview(e.detail)}
    >
      {#each review as book (book.changeId)}
        {#if open(book)}
          <StepQuestion
            sides={[sideOf(book)]}
            why={langWhy(book)}
            choices={choicesOf(book)}
            chosen={chosenOf(book)}
            changeable={changeableOf(book)}
            {busy}
            testid="lang-move-review-book"
            on:choose={(e) => choose(book, asChoice(e.detail))}
            on:change={() => (reopened = new Set(reopened).add(book.changeId))}
          />
        {:else}
          <StepPair
            sides={[sideOf(book)]}
            why={book.state === 'applied' ? 'Moved.' : langWhy(book)}
            testid="lang-move-review-book"
          />
        {/if}
      {/each}
    </StepListView>
  </div>
{:else}
  <div data-testid="lang-move-card">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if status}
      {#if status.pausedReason}
        <StepNote text={status.pausedDetail ?? status.pausedReason} testid="lang-move-paused">
          {#if status.pausedReason === 'library_changed'}
            <!-- Resuming would plan the same changed books again: the way on is a new read. -->
            <button
              class="c-btn c-btn-primary c-btn-sm"
              disabled={busy}
              on:click={startOver}
              data-testid="lang-move-again-paused">{STEP_AGAIN.lm[0]}</button
            >
          {:else}
            <button
              class="c-btn c-btn-primary c-btn-sm"
              disabled={busy}
              on:click={resume}
              data-testid="lang-move-resume">Resume</button
            >
          {/if}
        </StepNote>
      {/if}
      {#each notices as line}
        <StepNote text={line.replace(STOPPED, '')} testid="lang-move-line" />
      {/each}

      <StepWork bars={bar ? [bar] : []} text={waiting} testid="lang-move-progress" />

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
            need={UNTIL}
            sub="{n(reviewCount)} to decide · {UNTIL} · from the step “{name}”"
            testid="lang-move-review"
            on:close={() => void refresh()}
          >
            <svelte:self {api} question />
          </StepList>
        </StepBlock>
      {/if}

      <StepBlock title="Its lists">
        <StepList
          name="Listed only: another language, or unreadable"
          count={otherCount}
          step={name}
          testid="lang-move-other"
          on:open={() => void loadOther()}
        >
          <StepListView
            total={otherTotal}
            offset={otherOffset}
            pageSize={PAGE}
            error={otherError}
            search={(q) => {
              finding = q;
              return loadOther();
            }}
            on:page={(e) => void loadOther(e.detail)}
          >
            {#each other as book (book.libraryId + book.uuid)}
              <StepBook
                card
                title={book.title ?? `Calibre book ${book.calibreId}`}
                lines={otherLines(book)}
                library={book.libraryId || api.libraryId}
                calibreId={book.calibreId}
                href={bookHref(book.readerBookId)}
                testid="lang-move-other-book"
              />
            {/each}
          </StepListView>
        </StepList>
        {#if status.spot.total > 0}
          <StepList
            name="Your check of {n(status.spot.total)} {status.spot.total === 1 ? 'book' : 'books'}"
            count={status.spot.total}
            step={name}
            testid="lang-move-spot"
            on:open={() => void loadSpot()}
          >
            <StepListView
              total={spot ? spot.length : null}
              pageSize={Math.max(20, spot?.length ?? 0)}
              error={spotError}
            >
              {#each spot ?? [] as book (book.uuid)}
                <StepChange
                  book={sideOf(book)}
                  field="What the step decided"
                  text="This book is in English, and belongs in {target}"
                  testid="lang-move-spot-book"
                >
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
                </StepChange>
              {/each}
            </StepListView>
          </StepList>
        {/if}
      </StepBlock>

      {#if status.spot.total > 0}
        <StepBlock title="Can it be trusted?">
          <StepCheck ok={status.spotPassed} text={checkText(status.spot)} />
        </StepBlock>
      {/if}

      <StepBlock title="Its switch">
        <StepSwitch
          label="Switch"
          value={status.mode}
          {busy}
          testid="lang-move-mode"
          options={[
            { value: 'off', label: 'Off', what: STEP_SWITCH.lm[0] },
            {
              value: 'analyse',
              label: 'Preview',
              what: STEP_SWITCH.lm[1] ?? '',
              disabled: status.targets.length !== 1,
              why: targetLine
            },
            {
              value: 'on',
              label: 'On',
              what: STEP_SWITCH.lm[2] ?? '',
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

      <StepBlock title="Run it again">
        <StepTool title={STEP_AGAIN.lm[0]} what="{STEP_AGAIN.lm[1]} {AGAIN_NEW_BOOKS}">
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy || working}
            on:click={startOver}
            data-testid="lang-move-again">{working ? 'Working…' : STEP_AGAIN.lm[0]}</button
          >
        </StepTool>
      </StepBlock>

      <StepTech lines={tech} testid="lang-move-lines" />
    {:else if !error}
      <StepHint>Loading…</StepHint>
    {/if}
  </div>
{/if}
