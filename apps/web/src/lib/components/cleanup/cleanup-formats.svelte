<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Books without an EPUB on /cleanup (non-epub-books.md): Off / Preview / On (On only after the
   * spot check, and it asks first), a bar with the time left for each step (converted, checked,
   * compared, written), what was found, the 30-book spot check (each EPUB can be downloaded and
   * opened; Right / Wrong), the near copies to decide (Fold it / Its own book / Leave it), and the
   * books listed and left (by reason, paged).
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    FORMATS_CHECK,
    FORMATS_PHASES,
    barFraction,
    barLine,
    bookFacts,
    bookLine,
    formatsLines,
    type FormatsBook,
    type FormatsList,
    type FormatsMode,
    type FormatsStatus
  } from '$lib/cleanup/formats-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { SIDECAR_NOTICE, STOPPED } from '$lib/cleanup/daily-ids-text';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmStartOver } from '$lib/cleanup/start-over';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { formatsOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;

  const asMode = (v: string) => v as FormatsMode;

  /** One list of the panel: your check, or one of the server's lists of books. */
  type Row = {
    which: FormatsList | 'spot';
    name: string;
    count: number | null;
    need: string;
    sub: string;
    testid: string;
  };
  /** What the step does that its switch does not say. */
  const FACTS = [
    'A copy of an EPUB book is found by comparing the two books’ text.',
    'On also folds each proven copy into its EPUB book: the copy’s file is kept there, and the copy is removed the way every copy is.',
    'The next daily run takes the converted books in.'
  ];
  const POLL_MS = 5000;
  const PAGE = 20;

  let status: FormatsStatus | null = null;
  let error = '';
  /** A list that could not be read says so itself: `error` is cleared by the next status. */
  let listError = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  let spot: FormatsBook[] | null = null;
  let list: { which: FormatsList; total: number; books: FormatsBook[]; offset: number } | null =
    null;
  let reason: string | null = null;
  let downloading: string | null = null;

  $: lines = formatsLines(status);
  $: spotOpen =
    status !== null && status.progress.phase !== 'write' && status.progress.phase !== 'done';
  $: listed = status?.counts?.listed ?? {};
  $: listedTotal = Object.values(listed).reduce((a, b) => a + b, 0);
  $: reviewCount = Object.entries(status?.counts?.proposals ?? {})
    .filter(([k]) => k.startsWith('fold:review:proposed'))
    .reduce((a, [, v]) => a + v, 0);
  // What stopped it and what must be rebuilt are said at the top; the check has its own block.
  $: notices = lines.filter((l) => l.startsWith(STOPPED) || l.startsWith(SIDECAR_NOTICE));
  $: rest = lines.filter((l) => !notices.includes(l) && !l.startsWith(FORMATS_CHECK));
  // The bars are for work under way: none while the step is Off or once it is done.
  $: bars = status && status.mode !== 'off' && status.progress.phase !== 'done' ? status.bars : [];
  $: spotRow =
    status && status.spot.total > 0
      ? [
          {
            which: 'spot' as const,
            name: `Your check of ${n(status.spot.total)} ${status.spot.total === 1 ? 'book' : 'books'}`,
            count: status.spot.total,
            need: '',
            sub: 'Download each EPUB, open it, and mark it: Right when it reads as the book should (the whole text, or every page of a picture book, in order), Wrong when anything is missing or garbled.',
            testid: 'formats-spot'
          }
        ]
      : [];
  $: groups = (
    [
      {
        title: 'Waiting on you',
        rows:
          status?.counts && reviewCount > 0
            ? [
                {
                  which: 'review',
                  name: 'Near copies of EPUB books',
                  count: reviewCount,
                  need: 'Until you decide, both books stay.',
                  sub: 'Fold each into the EPUB book, make it its own book, or leave it.',
                  testid: 'formats-show-review'
                }
              ]
            : []
      },
      {
        title: 'Its lists',
        rows: [
          ...spotRow,
          ...(status?.counts
            ? [
                {
                  which: 'convert',
                  name: 'EPUBs for their own book',
                  count: null,
                  need: '',
                  sub: '',
                  testid: 'formats-show-convert'
                },
                {
                  which: 'fold',
                  name: 'Copies to fold',
                  count: null,
                  need: '',
                  sub: '',
                  testid: 'formats-show-fold'
                },
                {
                  which: 'listed',
                  name: 'Listed and left',
                  count: listedTotal,
                  need: '',
                  sub: '',
                  testid: 'formats-show-listed'
                }
              ]
            : [])
        ]
      }
    ] as { title: string; rows: Row[] }[]
  ).filter((g) => g.rows.length);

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

  onMount(() => void refresh());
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
    if (mode === 'on') {
      const ok = await confirmDestructive(
        formatsOnCopy(toWrite(status, 'epub'), toWrite(status, 'fold'))
      );
      if (!ok) return;
    }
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

  async function startOver() {
    if (busy) return;
    await act(async () =>
      (await confirmStartOver(api, 'formats', 'Look again from the start'))
        ? api.formatsAgain()
        : status!
    );
  }

  async function loadSpot() {
    listError = '';
    try {
      spot = (await api.formatsSpot()).books;
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function loadList(which: FormatsList, offset = 0) {
    listError = '';
    try {
      const r = await api.formatsBooks(which, which === 'listed' ? reason : null, offset, PAGE);
      list = { which, ...r, offset };
    } catch (err) {
      error = listError = (err as Error).message;
    }
  }

  async function mark(book: FormatsBook, v: 'right' | 'wrong') {
    await act(() => api.setFormatsVerdict(book.uuid, book.mark === v ? null : v));
    await loadSpot();
  }

  async function choose(book: FormatsBook, choice: 'fold' | 'convert' | 'leave') {
    if (!book.change) return;
    await act(() => api.chooseFormats(book.change!.id, choice));
    if (list) await loadList(list.which, list.offset);
  }

  function pickReason(r: string | null) {
    reason = r;
    void loadList('listed', 0);
  }

  /** A list is asked for when its panel opens. */
  function openRow(which: Row['which']) {
    if (which === 'spot') void loadSpot();
    else if (which === 'listed') pickReason(null);
    else void loadList(which);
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
</script>

<div class="flex flex-col gap-4" data-testid="formats-card">
  {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
  {#if status}
    {#each notices as line}
      <p class="c-notice text-sm" role="alert" data-testid="formats-line">{line}</p>
    {/each}
    {#if status.pausedReason}
      <StepNote text={status.pausedDetail ?? status.pausedReason}>
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busy}
          on:click={() => act(() => api.formatsResume())}
          data-testid="formats-resume">Resume</button
        >
      </StepNote>
    {/if}

    {#if status.mode !== 'off'}
      <StepBlock title="Where it stands">
        <p class="font-bold" data-testid="formats-phase">
          {status.progress.phase === 'spot'
            ? status.mode === 'analyse'
              ? 'Done: the books wait for your check and On'
              : 'Your check of the books'
            : FORMATS_PHASES[status.progress.phase]}
        </p>
        {#if status.progress.phase === 'done' && status.progress.finishedAt}
          <p class="text-sm text-c-muted" data-testid="formats-finished">
            This look over every book finished {formatWhen(status.progress.finishedAt)}.
          </p>
        {/if}
        {#each bars as bar (bar.phase)}
          <div class="flex flex-col gap-1" data-testid="formats-bar-{bar.phase}">
            <div class="flex flex-wrap justify-between gap-x-4 text-sm">
              <span>{barLine(bar)}</span>
              <span>{Math.floor(barFraction(bar) * 100)} %</span>
            </div>
            <div
              class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
              role="progressbar"
              aria-label={bar.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(barFraction(bar) * 100)}
            >
              <div class="h-full bg-c-fill" style="width: {barFraction(bar) * 100}%" />
            </div>
            {#if bar.note}<span class="text-sm text-c-muted">{bar.note}</span>{/if}
          </div>
        {/each}
      </StepBlock>
    {/if}

    {#if status.counts}
      <StepBlock title="All your books so far">
        <StepStats
          items={[
            { n: n(status.counts.written.convert), label: 'EPUBs added' },
            { n: n(status.counts.written.fold), label: 'copies folded into their EPUB book' },
            { n: n(listedTotal), label: 'listed and left' }
          ]}
        />
      </StepBlock>
    {/if}

    {#each groups as group (group.title)}
      <StepBlock title={group.title}>
        {#each group.rows as row (row.which)}
          <StepList
            name={row.name}
            count={row.count}
            need={row.need}
            sub={row.sub}
            testid={row.testid}
            on:open={() => openRow(row.which)}
          >
            {#if row.which === 'spot'}
              {#if spot}
                <ul class="flex flex-col gap-2">
                  {#each spot as book (book.uuid)}
                    <li
                      class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                      data-testid="formats-spot-book"
                    >
                      <span class="font-bold">{bookLine(book)}</span>
                      <span class="text-c-muted">{bookFacts(book)}</span>
                      <div class="flex flex-wrap gap-2">
                        {#if book.hasEpub}
                          <button
                            class="c-btn c-btn-ghost c-btn-sm"
                            disabled={downloading === book.uuid}
                            on:click={() => download(book)}
                            data-testid="formats-download"
                            >{downloading === book.uuid
                              ? 'Downloading…'
                              : 'Download the EPUB'}</button
                          >
                        {/if}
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
            {:else if list && list.which === row.which}
              <div class="flex flex-col gap-2" data-testid="formats-list">
                {#if list.which === 'listed'}
                  <div class="flex flex-wrap gap-2" role="group" aria-label="Reason">
                    <button
                      class="c-chip c-chip-sm"
                      aria-pressed={reason === null}
                      on:click={() => pickReason(null)}>All</button
                    >
                    {#each Object.entries(listed) as [r, count] (r)}
                      <button
                        class="c-chip c-chip-sm h-auto max-w-full whitespace-normal py-1 text-left"
                        aria-pressed={reason === r}
                        data-testid="formats-reason-{r}"
                        on:click={() => pickReason(r)}
                        >{status.listedText[r] ?? r} ({n(count)})</button
                      >
                    {/each}
                  </div>
                {/if}
                <ul class="flex flex-col gap-2">
                  {#each list.books as book (book.uuid)}
                    <li
                      class="c-tile flex flex-col gap-1 rounded p-2 text-sm"
                      data-testid="formats-book"
                    >
                      <span class="font-bold">{bookLine(book)}</span>
                      <span class="text-c-muted"
                        >{book.formats.join(', ') || 'no file'}{bookFacts(book)
                          ? ` · ${bookFacts(book)}`
                          : ''}</span
                      >
                      {#if book.detail && book.state === 'listed'}<span>{book.detail}</span>{/if}
                      {#if book.twin}
                        <span
                          >{book.reason ?? ''} — EPUB book: {book.twin.title} (Calibre #{book.twin
                            .calibreId})</span
                        >
                      {/if}
                      {#if book.change && book.change.reason && book.change.state !== 'applied' && book.change.reason !== book.reason}
                        <span class="text-c-muted">{book.change.reason}</span>
                      {/if}
                      {#if list.which === 'review' && book.change && (book.change.state === 'proposed' || book.change.state === 'kept')}
                        <div class="flex flex-wrap gap-2">
                          {#if book.hasEpub}
                            <button
                              class="c-btn c-btn-ghost c-btn-sm"
                              disabled={downloading === book.uuid}
                              on:click={() => download(book)}>Download the EPUB</button
                            >
                          {/if}
                          <button
                            class="c-btn c-btn-secondary c-btn-sm"
                            aria-pressed={book.change.klass === 'auto' &&
                              book.change.field === 'fold'}
                            disabled={busy}
                            on:click={() => choose(book, 'fold')}
                            data-testid="formats-fold">Fold it into the EPUB book</button
                          >
                          {#if book.hasEpub}
                            <button
                              class="c-btn c-btn-secondary c-btn-sm"
                              aria-pressed={book.change.field === 'epub'}
                              disabled={busy}
                              on:click={() => choose(book, 'convert')}
                              data-testid="formats-own">Its own book</button
                            >
                          {/if}
                          <button
                            class="c-btn c-btn-secondary c-btn-sm"
                            aria-pressed={book.change.state === 'kept'}
                            disabled={busy}
                            on:click={() => choose(book, 'leave')}
                            data-testid="formats-leave">Leave it</button
                          >
                        </div>
                      {/if}
                    </li>
                  {:else}
                    <li class="text-sm text-c-muted">Nothing here.</li>
                  {/each}
                </ul>
                {#if list.total > PAGE}
                  <div class="flex items-center gap-2 text-sm">
                    <button
                      class="c-btn c-btn-ghost c-btn-sm"
                      disabled={list.offset === 0}
                      on:click={() => list && loadList(list.which, Math.max(0, list.offset - PAGE))}
                      >Previous</button
                    >
                    <span
                      >{n(list.offset + 1)}-{n(Math.min(list.total, list.offset + PAGE))} of {n(
                        list.total
                      )}</span
                    >
                    <button
                      class="c-btn c-btn-ghost c-btn-sm"
                      disabled={list.offset + PAGE >= list.total}
                      on:click={() => list && loadList(list.which, list.offset + PAGE)}>Next</button
                    >
                  </div>
                {/if}
              </div>
            {:else}
              {#if listError}
                <p class="c-notice text-sm" role="alert">{listError}</p>
              {:else}
                <p class="text-sm text-c-muted">Loading…</p>
              {/if}
            {/if}
          </StepList>
        {/each}
      </StepBlock>
    {/each}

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
        label="Books without an EPUB"
        value={status.mode}
        {busy}
        testid="formats-mode"
        options={[
          { value: 'off', label: 'Off', what: 'Nothing runs.' },
          {
            value: 'analyse',
            label: 'Preview',
            what: 'Converts each book in a side folder, checks every EPUB, and draws 30 for you to check. Writes nothing to Calibre.'
          },
          {
            value: 'on',
            label: 'On',
            what: 'Adds each checked EPUB to its book (the original file stays). Each batch can be undone.',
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
          title="Look again from the start"
          what="Finds and converts again from the start. Asks first: it clears the check marks you made."
        >
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            disabled={busy}
            on:click={startOver}
            data-testid="formats-again">Look again from the start</button
          >
        </StepTool>
      </StepBlock>
    {/if}

    <details class="text-sm">
      <summary class="cursor-pointer"
        >Every number of this step{#if rest.length > 0}{' '}({n(rest.length)}){/if}</summary
      >
      {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
      {#each rest as line}<p class="mt-1" data-testid="formats-line">{line}</p>{/each}
    </details>
  {:else if !error}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</div>
