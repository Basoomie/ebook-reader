<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Books without an EPUB" on /cleanup (non-epub-books.md), a job outside the daily run, drawn
   * as the approved prototype's `stepPage`: what stops it, where it stands, the totals, the
   * question "Near copies of EPUB books", its lists (your check of 30 converted books last),
   * whether it can be trusted, its switch (On only after the check, and it asks first), "Run it
   * again" and every remaining number. With `question` it is that question alone (the
   * prototype's `decidePanel` with `DEC.fold`), as "Needs you" opens it.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    FORMATS_CHECK,
    FORMATS_HELPER,
    barFraction,
    barLine,
    bookFacts,
    bookRowLines,
    formatsLines,
    formatsState,
    listedLine,
    nearCopyChoice,
    nearCopyWhy,
    type FormatsBook,
    type FormatsList,
    type FormatsMode,
    type FormatsStatus
  } from '$lib/cleanup/formats-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STOPPED } from '$lib/cleanup/daily-ids-text';
  import { AGAIN_NEW_BOOKS, STEP, STEP_AGAIN, STEP_SWITCH } from '$lib/cleanup/run-steps';
  import { askSwitch, askTool } from '$lib/cleanup/step-ask';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { formatsWaiting } from '$lib/cleanup/job-states';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { formatsOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepRun from './step/step-run.svelte';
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
  import type { BookSide, Choice } from './step/step-types';

  export let api: CleanupApi;
  /** Only the question "Near copies of EPUB books" (opened straight from "Needs you"). */
  export let question = false;

  const asMode = (v: string) => v as FormatsMode;
  type Paged = 'convert' | 'fold' | 'listed' | 'review';
  type Page = { total: number | null; books: FormatsBook[]; offset: number; error: string };

  const UNTIL = 'Until you decide, both books stay.';
  const QUESTION = 'Near copies of EPUB books';
  const CHOICES: Record<'fold' | 'convert' | 'leave', string> = {
    fold: 'Fold it into the EPUB book',
    convert: 'Its own book',
    leave: 'Leave it'
  };
  /** The step's lists of books (lists6.js), in the prototype's order. */
  const LISTS: { which: Paged; name: string }[] = [
    { which: 'convert', name: 'EPUBs for their own book' },
    { which: 'fold', name: 'Copies to fold' },
    { which: 'listed', name: 'Listed and left' }
  ];
  /** What the step does that its switch does not say (kept with its numbers). */
  const FACTS = [
    'A copy of an EPUB book is found by comparing the two books’ text.',
    'On also folds each proven copy into its EPUB book: the copy’s file is kept there, and the copy is removed the way every copy is.',
    'The next daily run takes the converted books in.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const NONE: Page = { total: null, books: [], offset: 0, error: '' };

  let status: FormatsStatus | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: FormatsBook[] | null = null;
  let spotError = '';
  let pages: Partial<Record<Paged, Page>> = {};
  /** The pressed reason chip of "Listed and left" ('' = All). */
  let reason = [''];
  let downloading: string | null = null;
  /** Choices made or reopened here since the list was read (a change's id → its words; null: to decide). */
  let made = new Map<number, string | null>();

  $: lines = formatsLines(status);
  $: spotOpen =
    status !== null && status.progress.phase !== 'write' && status.progress.phase !== 'done';
  $: listed = status?.counts?.listed ?? {};
  $: listedTotal = Object.values(listed).reduce((a, b) => a + b, 0);
  $: reviewCount = status ? formatsWaiting(status) : 0;
  // What stopped it and what must be updated are said at the top; the check has its own block.
  $: stopped = lines.filter((l) => l.startsWith(STOPPED));
  $: helper = lines.filter((l) => l.startsWith(FORMATS_HELPER));
  $: rest = lines.filter(
    (l) => !stopped.includes(l) && !helper.includes(l) && !l.startsWith(FORMATS_CHECK)
  );
  $: tech = status
    ? [
        ...FACTS,
        ...rest,
        listedLine(status),
        status.progress.phase === 'done' && status.progress.finishedAt
          ? `This look over every book finished ${formatWhen(status.progress.finishedAt)}.`
          : ''
      ].filter(Boolean)
    : [];
  // The bars are for work under way: none while the step is Off or once it is done.
  $: bars = status && status.mode !== 'off' && status.progress.phase !== 'done' ? status.bars : [];
  $: working = !!status && status.mode !== 'off' && status.progress.phase === 'write';
  $: reasonChips = [
    [
      { id: '', label: 'All' },
      ...Object.keys(listed).map((r) => ({ id: r, label: status?.listedText[r] ?? r }))
    ]
  ];
  $: pageOf = (which: Paged): Page => pages[which] ?? NONE;
  $: countOf = (which: Paged): number | null =>
    which === 'listed' ? listedTotal : pageOf(which).error ? null : pageOf(which).total;

  // A row says how many its list holds, so the two lists without a count of their own are asked
  // for once the step is shown.
  let counted = false;
  $: if (status?.counts && !counted && !question) {
    counted = true;
    void loadList('convert');
    void loadList('fold');
  }

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.formats();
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
    if (question) void loadList('review');
    else void refresh();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  function toWrite(s: FormatsStatus, field: string): number {
    const p = s.counts?.proposals ?? {};
    return (p[`${field}:auto:proposed`] ?? 0) + (p[`${field}:auto:queued`] ?? 0);
  }

  async function setMode(mode: FormatsMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(formatsOnCopy(toWrite(status, 'epub'), toWrite(status, 'fold')))
        : await askSwitch('fm', mode);
    if (!ok) return;
    await act(() => api.setFormatsMode(mode));
  }

  async function act(fn: () => Promise<FormatsStatus>) {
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

  async function resume() {
    if (busy || !status) return;
    if (!(await askTool('Resume', status.pausedDetail ?? status.pausedReason ?? ''))) return;
    await act(() => api.formatsResume());
  }

  async function startOver() {
    if (busy || !status) return;
    const now = status;
    await act(async () => {
      // With check marks or choices to lose, the question names them; else the plain one.
      const loss = await api.startOverLoss('formats');
      const ok =
        loss.marks + loss.open + loss.choices > 0
          ? await confirmStartOver(api, 'formats', STEP_AGAIN.fm[0])
          : await askTool(STEP_AGAIN.fm[0], STEP_AGAIN.fm[1]);
      return ok ? api.formatsAgain() : now;
    });
    counted = false;
  }

  async function loadSpot() {
    spotError = '';
    try {
      spot = (await api.formatsSpot()).books;
    } catch (err) {
      spotError = (err as Error).message;
    }
  }

  async function loadList(which: Paged, offset = 0) {
    const fresh = newest(which);
    try {
      const r = await api
        .finding(finding)
        .formatsBooks(which, which === 'listed' ? reason[0] || null : null, offset, PAGE);
      if (!fresh()) return;
      if (which === 'review') made = new Map();
      pages = { ...pages, [which]: { total: r.total, books: r.books, offset, error: '' } };
    } catch (err) {
      if (!fresh()) return;
      pages = {
        ...pages,
        [which]: { ...(pages[which] ?? NONE), books: [], offset, error: (err as Error).message }
      };
    }
  }

  async function mark(book: FormatsBook, v: 'right' | 'wrong') {
    await act(() => api.setFormatsVerdict(book.uuid, book.mark === v ? null : v));
    await loadSpot();
  }

  /** A choice is sent at once; the row stays, saying what was chosen. */
  async function choose(book: FormatsBook, choice: string) {
    if (!book.change || !(choice in CHOICES)) return;
    const id = book.change.id;
    const c = choice as keyof typeof CHOICES;
    error = '';
    busy = true;
    try {
      const s = await api.chooseFormats(id, c);
      if (!question) status = s;
      made = new Map(made).set(id, CHOICES[c]);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  /**
   * "Change my choice": the buttons come back; the earlier choice stands until another is pressed.
   * Offered for "Leave it" only: the server takes no other choice once a book is to be folded or
   * made its own book.
   */
  function reopen(book: FormatsBook) {
    if (book.change) made = new Map(made).set(book.change.id, null);
  }

  /** Downloads the checked EPUB (with the token), so it can be opened in a reader. */
  async function download(book: FormatsBook) {
    downloading = book.uuid;
    try {
      const blob = await api.formatsEpub(book.uuid);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${book.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)}.epub`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      downloading = null;
    }
  }

  const lib = () => api.libraryId;
  /** A near copy's two books: the converted one, and the EPUB book it is near. */
  function sidesOf(b: FormatsBook): BookSide[] {
    const own: BookSide = {
      side: b.twin ? 'Converted book' : '',
      title: b.title,
      lines: bookRowLines(b),
      library: lib(),
      calibreId: b.calibreId
    };
    return b.twin
      ? [
          own,
          {
            side: 'EPUB book you have',
            title: b.twin.title,
            lines: ['EPUB'],
            library: lib(),
            calibreId: b.twin.calibreId
          }
        ]
      : [own];
  }
  /** A book of a list: what it is, why it was listed, and the EPUB book a copy belongs to. */
  function rowLines(b: FormatsBook): string[] {
    return [
      ...bookRowLines(b),
      b.detail && b.state === 'listed' ? b.detail : '',
      b.twin ? [b.reason ?? '', `EPUB book: ${b.twin.title}`].filter(Boolean).join(' · ') : '',
      b.change && b.change.reason && b.change.state !== 'applied' && b.change.reason !== b.reason
        ? b.change.reason
        : ''
    ].filter(Boolean);
  }
  const choicesOf = (b: FormatsBook): Choice[] =>
    (['fold', 'convert', 'leave'] as const)
      .filter((c) => c !== 'convert' || b.hasEpub)
      .map((c) => ({ id: c, label: CHOICES[c] }));
  const open = (b: FormatsBook) =>
    !!b.change && (b.change.state === 'proposed' || b.change.state === 'kept');
  $: chosenOf = (b: FormatsBook): string | null =>
    b.change && made.has(b.change.id) ? (made.get(b.change.id) ?? null) : nearCopyChoice(b);
  $: review = pageOf('review');
</script>

{#if question}
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  <StepHint>
    A converted book is a near copy of an EPUB book you have. A choice is carried out by the next
    run and can be changed until then.
  </StepHint>
  <StepListView
    total={review.error ? null : review.total}
    offset={review.offset}
    pageSize={PAGE}
    error={review.error}
    emptyText="No near copy waits for you."
    testid="formats-list"
    search={(q) => {
      finding = q;
      return loadList('review');
    }}
    on:page={(e) => void loadList('review', e.detail)}
  >
    {#each review.books as book (book.uuid)}
      {#if open(book)}
        <StepQuestion
          sides={sidesOf(book)}
          why={nearCopyWhy(book)}
          choices={choicesOf(book)}
          chosen={chosenOf(book)}
          changeable={chosenOf(book) === CHOICES.leave}
          {busy}
          testid="formats-book"
          on:choose={(e) => choose(book, e.detail)}
          on:change={() => reopen(book)}
        >
          {#if book.hasEpub}
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={downloading === book.uuid}
              on:click={() => download(book)}
              data-testid="formats-download"
              >{downloading === book.uuid ? 'Downloading…' : 'Download the EPUB'}</button
            >
          {/if}
        </StepQuestion>
      {:else}
        <StepPair sides={sidesOf(book)} why={nearCopyWhy(book)} testid="formats-book" />
      {/if}
    {/each}
  </StepListView>
{:else}
  <div data-testid="formats-card">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if status}
      {#each stopped as line}
        <StepNote text={line.slice(STOPPED.length)} testid="formats-line" />
      {/each}
      {#each helper as line}
        <StepNote
          kind="held"
          title="Nothing is being converted"
          text={line}
          testid="formats-line"
        />
      {/each}
      {#if status.pausedReason}
        <StepNote text={status.pausedDetail ?? status.pausedReason}>
          <button
            class="c-btn c-btn-primary c-btn-sm"
            disabled={busy}
            on:click={resume}
            data-testid="formats-resume">Resume</button
          >
        </StepNote>
      {/if}

      <StepBlock title="Where it stands">
        <StepRun line={formatsState(status)} testid="formats-phase" />
        {#each bars as bar (bar.phase)}
          <div class="fm-work" data-testid="formats-bar-{bar.phase}">
            <p>{barLine(bar)} · {Math.floor(barFraction(bar) * 100)} %</p>
            <div
              class="fm-bar"
              role="progressbar"
              aria-label={bar.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(barFraction(bar) * 100)}
            >
              <i style="width: {barFraction(bar) * 100}%" />
            </div>
            {#if bar.note}<StepHint>{bar.note}</StepHint>{/if}
          </div>
        {/each}
      </StepBlock>

      {#if status.counts}
        <StepBlock title="So far">
          <StepStats
            items={[
              { n: n(status.counts.written.convert), label: 'EPUBs added' },
              { n: n(status.counts.written.fold), label: 'copies folded into their EPUB book' },
              { n: n(listedTotal), label: 'listed and left' }
            ]}
          />
        </StepBlock>

        {#if reviewCount > 0}
          <StepBlock title="Waiting on you">
            <StepList
              name={QUESTION}
              count={reviewCount}
              need={UNTIL}
              sub="{n(reviewCount)} to decide · {UNTIL} · from the step “{STEP.fm.n}”"
              testid="formats-show-review"
              on:close={() => void refresh()}
            >
              <svelte:self {api} question />
            </StepList>
          </StepBlock>
        {/if}
      {/if}

      {#if status.counts || status.spot.total > 0}
        <StepBlock title="Its lists">
          {#if status.counts}
            {#each LISTS as l (l.which)}
              <StepList
                name={l.name}
                count={countOf(l.which)}
                step={STEP.fm.n}
                testid="formats-show-{l.which}"
                on:open={() => {
                  if (l.which === 'listed') reason = [''];
                  void loadList(l.which);
                }}
              >
                <StepListView
                  chips={l.which === 'listed' ? reasonChips : []}
                  bind:picked={reason}
                  total={pageOf(l.which).error ? null : pageOf(l.which).total}
                  offset={pageOf(l.which).offset}
                  pageSize={PAGE}
                  error={pageOf(l.which).error}
                  testid="formats-list"
                  search={(q) => {
                    finding = q;
                    return loadList(l.which);
                  }}
                  on:pick={() => void loadList('listed')}
                  on:page={(e) => void loadList(l.which, e.detail)}
                >
                  {#each pageOf(l.which).books as book (book.uuid)}
                    <StepBook
                      card
                      title={book.title}
                      lines={rowLines(book)}
                      library={lib()}
                      calibreId={book.calibreId}
                      testid="formats-book"
                    />
                  {/each}
                </StepListView>
              </StepList>
            {/each}
          {/if}
          {#if status.spot.total > 0}
            <StepList
              name="Your check of {n(status.spot.total)} {status.spot.total === 1
                ? 'book'
                : 'books'}"
              count={status.spot.total}
              step={STEP.fm.n}
              testid="formats-spot"
              on:open={() => void loadSpot()}
            >
              <StepHint>
                Download each EPUB, open it, and mark it: Right when it reads as the book should
                (the whole text, or every page of a picture book, in order), Wrong when anything is
                missing or garbled.
              </StepHint>
              <StepListView
                total={spotError ? null : spot ? spot.length : null}
                pageSize={Math.max(PAGE, spot?.length ?? 0)}
                error={spotError}
              >
                {#each spot ?? [] as book (book.uuid)}
                  <StepChange
                    book={{
                      title: book.title,
                      lines: [book.authors.join(', ')],
                      library: lib(),
                      calibreId: book.calibreId
                    }}
                    field="What the step decided"
                    text={bookFacts(book) || 'Converted to EPUB'}
                    testid="formats-spot-book"
                  >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={book.mark === 'right'}
                      disabled={busy || !spotOpen}
                      on:click={() => mark(book, 'right')}
                      data-testid="formats-right">Right</button
                    >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={book.mark === 'wrong'}
                      disabled={busy || !spotOpen}
                      on:click={() => mark(book, 'wrong')}
                      data-testid="formats-wrong">Wrong</button
                    >
                    {#if book.hasEpub}
                      <button
                        class="c-btn c-btn-ghost c-btn-sm"
                        disabled={downloading === book.uuid}
                        on:click={() => download(book)}
                        data-testid="formats-download"
                        >{downloading === book.uuid ? 'Downloading…' : 'Download the EPUB'}</button
                      >
                    {/if}
                  </StepChange>
                {/each}
              </StepListView>
            </StepList>
          {/if}
        </StepBlock>
      {/if}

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
          label={STEP.fm.n}
          value={status.mode}
          {busy}
          testid="formats-mode"
          options={[
            { value: 'off', label: 'Off', what: STEP_SWITCH.fm[0] },
            { value: 'analyse', label: 'Preview', what: STEP_SWITCH.fm[1] ?? '' },
            {
              value: 'on',
              label: 'On',
              what: STEP_SWITCH.fm[2] ?? '',
              disabled: !status.spotPassed,
              why: 'On opens when your check is done: every book marked, none wrong.'
            }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>

      <StepBlock title="Run it again">
        <StepTool title={STEP_AGAIN.fm[0]} what="{STEP_AGAIN.fm[1]} {AGAIN_NEW_BOOKS}">
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy || working}
            on:click={startOver}
            data-testid="formats-again">{working ? 'Working…' : STEP_AGAIN.fm[0]}</button
          >
        </StepTool>
      </StepBlock>

      <StepTech lines={tech} testid="formats-tech" />
    {:else if !error}
      <p class="fm-wait">Loading…</p>
    {/if}
  </div>
{/if}

<style>
  .fm-work {
    margin-top: 10px;
  }
  .fm-work p {
    margin: 0 0 6px;
    font-size: 14px;
  }
  .fm-bar {
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .fm-bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
    transition: width 0.4s;
  }
  @media (prefers-reduced-motion: reduce) {
    .fm-bar i {
      transition: none;
    }
  }
  .fm-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
