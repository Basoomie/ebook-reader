<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The step "Move manga to manga-library" on /cleanup (manga part A; the redesign of
   * 2026-12-27), drawn as the prototype's `stepPage`: what stops it, "Where it stands" while it
   * works, the totals, the question "Manga held back", its list (your check of the sample, Right /
   * Wrong), the check, the switch Off / Preview / On (On only after the check, and it asks
   * first), "Run it again" and every number.
   *
   * With `question` it is the question alone (the prototype's `decidePanel` with `DEC.hold_mv`):
   * one card per held book with its cover, the reason, and Move it / Keep it here.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    MOVE_HOLD_CHIPS,
    MOVE_PHASES,
    checkText,
    holdWhy,
    moveBar,
    moveBookLines,
    moveChoice,
    moveLines,
    moveStops,
    spotLine,
    type MoveBook,
    type MoveHold,
    type MoveMode,
    type MoveStatus
  } from '$lib/cleanup/move-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { AGAIN_NEW_BOOKS, STEP, STEP_AGAIN, STEP_SWITCH } from '$lib/cleanup/run-steps';
  import { askSwitch, askTool } from '$lib/cleanup/step-ask';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { moveOnCopy } from '$lib/confirm/confirm-copy';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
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
  /** The question "Manga held back" alone (opened straight from "Needs you"). */
  export let question = false;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;
  /** The step's name with the real library's name (the page gives it). */
  export let name = STEP.mv.n;

  const asMode = (v: string) => v as MoveMode;
  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const UNTIL = 'Until you decide, they stay in this library.';
  const CHOICES = { move: 'Move it', keep: 'Keep it here' };

  let status: MoveStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  let spot: MoveBook[] | null = null;
  let spotError = '';

  // The question's page.
  let picked = ['all'];
  let held: MoveBook[] = [];
  let heldTotal: number | null = null;
  let heldOffset = 0;
  let heldError = '';
  let asked = 0;
  /** Choices made here since the page was read (a held book's id → the choice). */
  let made = new Map<number, 'move' | 'keep'>();
  /** Cards whose buttons are shown again ("Change my choice"); the choice stands until another is pressed. */
  let reopened = new Set<number>();

  $: bar = moveBar(status);
  $: heldCount = status
    ? Object.values(status.progress.counts.held).reduce((a, b) => a + (b ?? 0), 0)
    : 0;
  $: toMove = status
    ? (status.proposals['auto:proposed'] ?? 0) + (status.proposals['auto:queued'] ?? 0)
    : 0;
  $: spotOpen =
    status !== null && status.progress.phase !== 'write' && status.progress.phase !== 'done';
  $: working =
    !!status && status.mode !== 'off' && ['select', 'write'].includes(status.progress.phase);
  $: stops = moveStops(status);
  $: target = status?.target.name ?? status?.target.folder ?? 'the manga library';
  $: library = status?.source?.id ?? api.libraryId;
  // The check has its own block, and what stops the step is said at the top.
  $: tech = status ? techLines(status, stops) : [];
  $: waiting = status ? waitingText(status, !!bar, plain) : '';

  function techLines(s: MoveStatus, top: string[]): string[] {
    const out = moveLines(s).filter((l) => !top.includes(l) && l !== spotLine(s));
    const p = s.progress;
    if (s.mode !== 'off' && p.phase === 'spot')
      out.push(
        s.mode === 'analyse'
          ? 'The look over every book is done: the books wait for your check and On.'
          : 'The look over every book is done: the books wait for your check.'
      );
    if (p.phase === 'done' && p.finishedAt)
      out.push(`This look over every book finished ${formatWhen(p.finishedAt)}.`);
    return out;
  }

  /** What it is doing when there is no bar for it, and what it waits for. */
  function waitingText(s: MoveStatus, hasBar: boolean, words: (t: string) => string): string {
    if (s.mode === 'off') return '';
    const p = s.progress;
    const doing = !hasBar && (p.phase === 'select' || p.phase === 'write');
    const waits =
      p.write.waiting &&
      (s.mode === 'on' ? p.phase !== 'spot' : p.phase === 'select' || p.phase === 'done');
    return [doing ? `${MOVE_PHASES[p.phase]}.` : '', waits ? words(p.write.waiting ?? '') : '']
      .filter(Boolean)
      .join(' ');
  }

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

  onMount(() => {
    if (question) {
      void loadHeld();
      // The step's switch, read once: it says whether "Move it" can still be changed.
      void api.move().then(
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
        moveOnCopy(toMove, status.progress.counts.withData, status.target.folder)
      );
      if (!ok) return;
    } else if (!(await askSwitch('mv', mode))) return;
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
      (await confirmStartOver(api, 'move', STEP_AGAIN.mv[0])) ? api.moveAgain() : status!
    );
  }

  async function resume() {
    if (busy || !status) return;
    if (!(await askTool('Resume', status.pausedDetail ?? status.pausedReason ?? '', 'Resume')))
      return;
    await act(() => api.moveResume());
  }

  async function loadSpot() {
    spotError = '';
    try {
      spot = (await api.moveSpot()).books;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function loadHeld(offset = 0) {
    const mine = ++asked;
    heldError = '';
    try {
      const reason = picked[0] === 'all' ? null : (picked[0] as MoveHold);
      const r = await api.finding(finding).moveHeld(reason, offset, PAGE);
      if (mine !== asked) return;
      made = new Map();
      reopened = new Set();
      held = r.books;
      heldTotal = r.total;
      heldOffset = offset;
    } catch (err) {
      if (mine === asked) heldError = (err as Error).message;
    }
  }

  async function verdict(book: MoveBook, v: 'right' | 'wrong') {
    await act(() => api.setMoveVerdict(book.uuid, book.verdict === v ? null : v));
    await loadSpot();
  }

  async function choose(book: MoveBook, choice: 'move' | 'keep') {
    error = '';
    busy = true;
    try {
      status = await api.chooseMove(book.changeId, choice);
      made = new Map(made).set(book.changeId, choice);
      reopened.delete(book.changeId);
      reopened = new Set(reopened);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  const bookHref = (b: MoveBook) =>
    b.readerBookId ? `/library/book?id=${encodeURIComponent(b.readerBookId)}` : null;
  $: sideOf = (b: MoveBook) => ({
    title: b.title,
    lines: moveBookLines(b),
    library,
    calibreId: b.calibreId,
    href: bookHref(b)
  });
  /** A held book that can still be answered. */
  const open = (b: MoveBook) => b.state === 'proposed' || b.state === 'kept';
  const choicesOf = (b: MoveBook) => [
    ...(b.formats.includes('EPUB') ? [{ id: 'move', label: CHOICES.move }] : []),
    { id: 'keep', label: CHOICES.keep }
  ];
  $: chosenOf = (b: MoveBook): string | null => {
    if (reopened.has(b.changeId)) return null;
    const m = made.get(b.changeId);
    return m ? CHOICES[m] : moveChoice(b);
  };
  const asChoice = (v: string) => (v === 'move' ? 'move' : 'keep');
  /**
   * Whether another choice can still replace the one made: "Keep it here" always; "Move it" only
   * while the step is not On (On moves the book at once, and the server then refuses a change).
   */
  $: changeableOf = (b: MoveBook): boolean =>
    chosenOf(b) !== CHOICES.move || (!!status && status.mode !== 'on');
</script>

{#if question}
  <div data-testid="move-question">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    <StepHint>
      The cleanup is not sure these belong in the other library. A choice is carried out by the next
      run and can be changed until then.
    </StepHint>
    <StepListView
      chips={MOVE_HOLD_CHIPS}
      bind:picked
      total={heldTotal}
      offset={heldOffset}
      pageSize={PAGE}
      error={heldError}
      emptyText="No book is held back for this reason."
      testid="move-held-list"
      search={(q) => {
        finding = q;
        return loadHeld();
      }}
      on:pick={() => {
        heldTotal = null;
        void loadHeld();
      }}
      on:page={(e) => void loadHeld(e.detail)}
    >
      {#each held as book (book.changeId)}
        {#if open(book)}
          <StepQuestion
            sides={[sideOf(book)]}
            why={holdWhy(book)}
            choices={choicesOf(book)}
            chosen={chosenOf(book)}
            changeable={changeableOf(book)}
            {busy}
            testid="move-held-book"
            on:choose={(e) => choose(book, asChoice(e.detail))}
            on:change={() => (reopened = new Set(reopened).add(book.changeId))}
          />
        {:else}
          <StepPair sides={[sideOf(book)]} why={holdWhy(book)} testid="move-held-book" />
        {/if}
      {/each}
    </StepListView>
  </div>
{:else}
  <div data-testid="move-card">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if status}
      {#if status.pausedReason}
        <StepNote text={status.pausedDetail ?? status.pausedReason} testid="move-paused">
          {#if status.pausedReason === 'library_changed'}
            <!-- Resuming would plan the same changed books again: the way on is a new selection. -->
            <button
              class="c-btn c-btn-primary c-btn-sm"
              disabled={busy}
              on:click={startOver}
              data-testid="move-again-paused">{STEP_AGAIN.mv[0]}</button
            >
          {:else}
            <button
              class="c-btn c-btn-primary c-btn-sm"
              disabled={busy}
              on:click={resume}
              data-testid="move-resume">Resume</button
            >
          {/if}
        </StepNote>
      {/if}
      {#each stops as line}
        <StepNote text={line.replace(/^Stopped: /, '')} testid="move-stopped" />
      {/each}

      <StepWork bars={bar ? [bar] : []} text={waiting} testid="move-progress" />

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
            need={UNTIL}
            sub="{n(heldCount)} to decide · {UNTIL} · from the step “{name}”"
            testid="move-held"
            on:close={() => void refresh()}
          >
            <svelte:self {api} question />
          </StepList>
        </StepBlock>
      {/if}

      {#if status.spot.total > 0}
        <StepBlock title="Its lists">
          <StepList
            name="Your check of {n(status.spot.total)} {status.spot.total === 1 ? 'book' : 'books'}"
            count={status.spot.total}
            step={name}
            testid="move-spot"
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
                  text="This book is manga or a picture book, and belongs in {target}"
                  source={book.matched.length ? `tagged ${book.matched.join(', ')}` : ''}
                  testid="move-spot-book"
                >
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
                </StepChange>
              {/each}
            </StepListView>
          </StepList>
        </StepBlock>

        <StepBlock title="Can it be trusted?">
          <StepCheck ok={status.spotPassed} text={checkText(status.spot)} />
        </StepBlock>
      {/if}

      <StepBlock title="Its switch">
        <StepSwitch
          label="Switch"
          value={status.mode}
          {busy}
          testid="move-mode"
          options={[
            { value: 'off', label: 'Off', what: STEP_SWITCH.mv[0] },
            { value: 'analyse', label: 'Preview', what: STEP_SWITCH.mv[1] ?? '' },
            {
              value: 'on',
              label: 'On',
              what: STEP_SWITCH.mv[2] ?? '',
              disabled: !status.spotPassed,
              why: 'On opens when your check is done: every book marked, none wrong.'
            }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>

      <StepBlock title="Run it again">
        <StepTool title={STEP_AGAIN.mv[0]} what="{STEP_AGAIN.mv[1]} {AGAIN_NEW_BOOKS}">
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy || working}
            on:click={startOver}
            data-testid="move-again">{working ? 'Working…' : STEP_AGAIN.mv[0]}</button
          >
        </StepTool>
      </StepBlock>

      <StepTech lines={tech} testid="move-lines" />
    {:else if !error}
      <StepHint>Loading…</StepHint>
    {/if}
  </div>
{/if}
