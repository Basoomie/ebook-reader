<script context="module" lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */
  import { STEP } from '$lib/cleanup/run-steps';

  /** A line of a run's report with each step called by its name on the page. */
  export function plainLine(line: string): string {
    return line.replace(/stage ([1-5])/g, (all, k: string) =>
      STEP[`s${k}`] ? `“${STEP[`s${k}`].n}”:` : all
    );
  }
</script>

<script lang="ts">
  /**
   * The rows of one list of the daily run (the prototype's ROWS): a book with its cover, a new
   * file that has none, a file that is not a book, the new file beside the library book it
   * equals, a choice not carried out yet, a batch of added books with its Undo. The panel that
   * shows them owns the data, the pager and every action.
   */
  import {
    CHOICE_LABELS,
    OUTCOME_LABELS,
    REVIEW_KINDS,
    addBatchRow,
    copyReason,
    fileBook,
    libraryBook,
    otherLibrary,
    pictureRow,
    readerBookHref
  } from '$lib/cleanup/arrivals-text';
  import type { BookName } from '$lib/cleanup/cleanup-api';
  import { bookByLine, bytesText, n, unnamedBook, unnamedLine } from '$lib/cleanup/cleanup-text';
  import { dayTime } from '$lib/cleanup/run-view';
  import StepBook from './step/step-book.svelte';
  import StepFile from './step/step-file.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepPill from './step/step-pill.svelte';
  import StepTool from './step/step-tool.svelte';

  /** The server's list the rows are of; a row of several lists read as one names its own (`item.list`). */
  export let id: string;
  export let items: Record<string, unknown>[];
  /** The library the page is of: a library book's cover is asked for there. */
  export let libraryId: string | null | undefined;
  /** The library's copies are told by their pictures. */
  export let pictures = false;
  /** A tile's panel: a copy is the new file beside the book you have. */
  export let tile = false;
  export let busy = false;
  export let decide: (reviewId: number, decision: string) => void = () => {};
  export let undo: (batchId: number, books: number) => void = () => {};

  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
  const lib = () => libraryId ?? null;
  /** The book of a row that records only its Calibre number, as the server names it. */
  const nameOf = (item: Record<string, unknown>) => (item.book ?? null) as BookName | null;
  const listOf = (item: Record<string, unknown>) => str(item.list) || id;
  /** How a book of "Books added in Calibre" came to be there (older servers don't say). */
  const ORIGINS: Record<string, string> = {
    hand: 'you added it in Calibre',
    format: 'made by “Books without an EPUB”',
    'lang-move': 'moved here from another library by its language'
  };
  const ARCHIVE_STATES: Record<string, string> = {
    listed: 'listed',
    unpacked: 'unpacked',
    failed: 'could not be unpacked',
    skipped: 'passed over'
  };
  const outcome = (item: Record<string, unknown>) =>
    (OUTCOME_LABELS[str(item.outcome)] ?? str(item.outcome)).toLowerCase();
  /** A file row's second line in the lists of files that are not books. */
  const fileWhy = (item: Record<string, unknown>) =>
    [str(item.detail) || outcome(item), item.size ? bytesText(item.size) : '']
      .filter(Boolean)
      .join(' · ');
  function bookOf(item: Record<string, unknown>) {
    const file = fileBook(item);
    const there = libraryBook(item, lib());
    const other = otherLibrary(item, lib());
    return {
      ...file,
      library: there?.library ?? null,
      calibreId: there?.calibreId ?? null,
      href: there?.href ?? null,
      lines: [
        ...file.lines,
        [str(item.detail) || outcome(item), other ? `the book is in ${other}` : '']
          .filter(Boolean)
          .join(' · ')
      ].filter(Boolean)
    };
  }
  $: rows = items.map((item) => {
    const list = listOf(item);
    return {
      item,
      list,
      // A tile's copy: the library book the new file equals, when the server names it.
      there:
        tile && (list === 'identical' || list === 'duplicate') ? libraryBook(item, lib()) : null,
      other: otherLibrary(item, lib()),
      batch: addBatchRow(item),
      picture: pictureRow(item),
      book: bookOf(item)
    };
  });
</script>

{#each rows as { item, list, there, other, batch, picture, book }, i (i)}
  {#if list === 'batches'}
    <StepTool
      title={batch.title}
      what={[
        num(item.finished_at || item.created_at)
          ? dayTime(num(item.finished_at || item.created_at))
          : '',
        item.run_id ? `run ${str(item.run_id)}` : '',
        str(item.error)
      ]
        .filter(Boolean)
        .join(' · ')}
      testid="arrivals-batch"
    >
      <StepPill tone={batch.tone}>{batch.state}</StepPill>
      {#if batch.canUndo}
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          disabled={busy}
          on:click={() => undo(num(item.id), num(item.done))}
          data-testid="arrivals-undo">Undo…</button
        >
      {/if}
    </StepTool>
  {:else if list === 'chosen'}
    <StepBook
      card
      title={fileBook(item).title}
      lines={[
        ...fileBook(item).lines,
        REVIEW_KINDS[str(item.kind)] ?? str(item.kind).replace(/_/g, ' ')
      ]}
      testid="arrivals-chosen"
    >
      <span class="ar-chose"
        >Your choice: {CHOICE_LABELS[str(item.decision)] ??
          str(
            item.decision
          )}{#if !(str(item.kind) === 'add_failed' && str(item.decision) === 'retry')}{' · '}<button
            class="c-link"
            disabled={busy}
            on:click={() => decide(num(item.id), 'clear')}>Change my choice</button
          >{/if}</span
      >
    </StepBook>
  {:else if list === 'reviews'}
    <StepBook
      card
      title={fileBook(item).title}
      lines={[
        ...fileBook(item).lines,
        `${REVIEW_KINDS[str(item.kind)] ?? str(item.kind).replace(/_/g, ' ')}${
          item.decision
            ? ` · your choice: ${CHOICE_LABELS[str(item.decision)] ?? str(item.decision)}`
            : ''
        }`
      ]}
    />
  {:else if list === 'archives'}
    <StepFile
      path
      name={str(item.rel_path)}
      lines={[
        [
          ARCHIVE_STATES[str(item.state)] ?? str(item.state).replace(/_/g, ' '),
          item.books ? `${n(num(item.books))} EPUB` : '',
          bytesText(item.size)
        ]
          .filter(Boolean)
          .join(' · '),
        str(item.detail)
      ]}
    />
  {:else if list === 'not_imported' || list === 'waiting'}
    <StepFile path name={str(item.rel_path)} lines={[fileWhy(item)]} />
  {:else if list === 'pictures'}
    <StepBook
      card
      title={picture.title}
      lines={picture.lines}
      library={item.calibre_id ? lib() : null}
      calibreId={num(item.calibre_id) || null}
      href={item.calibre_id ? readerBookHref(item) : null}
    />
  {:else if list === 'hand'}
    <StepBook
      card
      title={nameOf(item)?.title || unnamedBook(item.calibre_id)}
      lines={[
        item.book === null ? unnamedLine(!item.run_id) : bookByLine(nameOf(item)),
        [
          num(item.added_at) ? `added ${dayTime(num(item.added_at))}` : '',
          ORIGINS[str(item.origin)] ?? '',
          item.run_id
            ? `checked in run ${str(item.run_id)}`
            : 'waits until it has been unchanged for a while'
        ]
          .filter(Boolean)
          .join(' · ')
      ]}
      library={nameOf(item)?.now?.library_id ?? lib()}
      calibreId={item.book === null
        ? null
        : (nameOf(item)?.now?.calibre_id ?? num(item.calibre_id)) || null}
      href={readerBookHref(item)}
    />
  {:else if there}
    <StepPair
      sides={[
        { ...fileBook(item, 'left in your download folder'), side: 'New file, not added' },
        { ...there, side: other ? `In ${other}` : 'The book you have' }
      ]}
      why={copyReason(item, pictures)}
      testid="arrivals-copy"
    />
  {:else if tile && list === 'failed'}
    <StepBook
      card
      title={fileBook(item).title}
      lines={[
        ...fileBook(item).lines,
        `${str(item.detail) ? `${str(item.detail).replace(/\.$/, '')}. ` : ''}You can add it again under Needs you.`
      ]}
    />
  {:else}
    <StepBook
      card
      title={book.title}
      lines={book.lines}
      library={book.library}
      calibreId={book.calibreId}
      href={book.href}
    />
  {/if}
{/each}

<style>
  .ar-chose {
    color: var(--c-ok);
    font-size: 14px;
    font-weight: 600;
  }
  .ar-chose button {
    font-weight: 400;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>
