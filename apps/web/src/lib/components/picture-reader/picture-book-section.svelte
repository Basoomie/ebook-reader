<script lang="ts">
  /**
   * The book page's "Reader" section (docs/design/picture-reader.md section 4, 5.3): which
   * reader this book opens in, and, for a book read in the picture reader on this device,
   * how much of it is saved here for reading without the library server.
   */
  import { onDestroy, onMount } from 'svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { logger } from '$lib/data/logger';
  import { formatBytes } from '$lib/diagnostics/diagnostics-text';
  import { getPageDownloads, savedPercent } from '$lib/picture-reader/picture-books';
  import type { PictureBook } from '$lib/picture-reader/picture-db';
  import {
    BOOK_READERS,
    BOOK_READER_KIND,
    BOOK_READER_LABELS,
    bookReaderOf,
    getBookReader,
    setBookReader,
    type BookReader
  } from '$lib/picture-reader/reader-choice';
  import DeviceRoomDialog from './device-room-dialog.svelte';

  export let bookId: string;

  const downloads = getPageDownloads();
  const views = downloads.views;
  const id = `reader-${Math.random().toString(36).slice(2, 10)}`;

  let choice: BookReader = 'auto';
  let known = false;
  let busy = false;
  let message = '';
  let loadedFor = '';
  let destroyed = false;

  $: if (bookId && bookId !== loadedFor) void load(bookId);
  $: view = $views[bookId];
  $: copy = view?.book ?? null;
  $: running = !!view?.running;

  async function engine() {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return getSyncEngine();
  }

  async function load(forId: string) {
    loadedFor = forId;
    known = false;
    message = '';
    choice = 'auto';
    void downloads.refresh(forId).catch(() => undefined);
    try {
      const value = await getBookReader(await engine(), forId);
      if (destroyed || forId !== bookId) return;
      choice = value;
      known = true;
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
      if (forId === bookId) message = 'Which reader this book opens in could not be read.';
    }
  }

  async function pick(value: string) {
    const next = bookReaderOf(value);
    const before = choice;
    if (next === before) return;
    busy = true;
    message = '';
    choice = next;
    try {
      await setBookReader(await engine(), bookId, next);
    } catch (error) {
      choice = before;
      message = (error as Error)?.message ?? String(error);
    } finally {
      busy = false;
    }
  }

  function hint(value: BookReader, here: PictureBook | null): string {
    if (value === 'pictures') {
      return here
        ? 'One page at a time, for manga and picture books.'
        : 'One page at a time, for manga and picture books. Open the book to read it there; its pages are then saved on this device.';
    }
    const reader =
      value === 'auto'
        ? 'Automatic opens it in the text reader.'
        : 'Opens in the text reader, as every book did before.';
    return here
      ? `${reader} The pages saved on this device are removed the next time the book is opened.`
      : reader;
  }

  function copyText(c: PictureBook, isRunning: boolean): string {
    const sizes = `${formatBytes(c.bytesDone)} of ${formatBytes(c.size)}`;
    if (c.complete) {
      return `Every page is saved on this device (${formatBytes(c.size)}). The book reads without the library server.`;
    }
    if (c.error === 'space') {
      return `This device is full: ${sizes} are saved, and the book still needs ${formatBytes(
        Math.max(0, c.size - c.bytesDone)
      )}. It reads from the library server until there is room.`;
    }
    if (isRunning) return `Saving the pages on this device: ${sizes}.`;
    if (c.stoppedBy === 'user') return `Saving is paused: ${sizes} are on this device.`;
    if (c.error === 'network') {
      return `The library server cannot be reached: ${sizes} are on this device. Saving goes on by itself when the server answers.`;
    }
    if (c.error === 'missing') {
      return `The library no longer has this book’s file: ${sizes} are on this device.`;
    }
    if (c.error) return `Saving stopped (the server gave an error): ${sizes} are on this device.`;
    return `Not all pages are saved on this device yet: ${sizes}.`;
  }

  function start() {
    message = '';
    void downloads.start(bookId);
  }

  async function openRoom() {
    const again = await dialogManager.open<'retry'>(DeviceRoomDialog, { bookId });
    if (again === 'retry' && !destroyed) start();
  }

  // A choice made on another device shows here as soon as the sync brings it.
  let stopWatching: (() => void) | undefined;
  onMount(() => {
    void engine()
      .then((sync) => {
        if (destroyed) return;
        stopWatching = sync.onRemoteChange((records) => {
          const mine = records.find((r) => r.kind === BOOK_READER_KIND && r.id === bookId);
          if (!mine || busy) return;
          choice = mine.deletedAt === null ? bookReaderOf(mine.data?.reader) : 'auto';
          known = true;
        });
      })
      .catch(() => undefined);
  });

  onDestroy(() => {
    destroyed = true;
    stopWatching?.();
  });
</script>

<section class="mt-12" aria-labelledby="details-reader" data-testid="details-reader">
  <div class="flex items-center gap-4">
    <h2 id="details-reader" class="flex items-baseline gap-3">
      <span class="font-mincho text-2xl font-bold">Reader</span>
      <span class="c-jp-label text-xs" aria-hidden="true">閲覧</span>
    </h2>
    <span class="c-section-rule" />
  </div>

  <div class="c-rpanel mt-4 rounded">
    <div class="c-rrow px-5 py-4" id="book-reader-choice">
      <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <label class="min-w-0 flex-1" for="{id}-choice">
          <span class="block font-medium">This book opens in</span>
          <span class="block text-sm text-c-muted" data-testid="book-reader-hint">
            {hint(choice, copy)}
          </span>
        </label>
        <select
          id="{id}-choice"
          class="c-input pr-10"
          value={choice}
          disabled={busy || !known}
          data-testid="book-reader-choice"
          on:change={(event) => void pick(event.currentTarget.value)}
        >
          {#each BOOK_READERS as reader (reader)}
            <option value={reader}>{BOOK_READER_LABELS[reader]}</option>
          {/each}
        </select>
      </div>
      {#if message}
        <p class="c-notice mt-3" role="alert" data-testid="book-reader-message">{message}</p>
      {/if}
    </div>

    {#if copy}
      <div
        class="c-rrow px-5 py-4"
        data-testid="book-pages-copy"
        data-state={copy.complete ? 'complete' : running ? 'saving' : (copy.error ?? 'stopped')}
      >
        <div class="text-xs text-c-muted">Pages on this device</div>
        <p
          class="break-words text-sm font-medium"
          role={running ? 'status' : undefined}
          aria-live={running ? 'polite' : undefined}
          data-testid="book-pages-text"
        >
          {copyText(copy, running)}
        </p>
        {#if !copy.complete}
          <div
            class="c-mbar mt-2"
            role="progressbar"
            aria-label="Pages saved on this device"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={savedPercent(copy)}
            data-testid="book-pages-bar"
          >
            <div style="width: {savedPercent(copy)}%" />
          </div>
          <div class="mt-3 flex flex-wrap gap-2">
            {#if running}
              <button
                type="button"
                class="c-btn c-btn-ghost"
                data-testid="book-pages-stop"
                on:click={() => downloads.stop(bookId)}
              >
                Pause
              </button>
            {:else if copy.error === 'space'}
              <button
                type="button"
                class="c-btn c-btn-secondary"
                data-testid="book-pages-room"
                on:click={() => void openRoom()}
              >
                Free up room
              </button>
            {:else}
              <button
                type="button"
                class="c-btn c-btn-secondary"
                data-testid="book-pages-start"
                on:click={start}
              >
                {copy.stoppedBy === 'user'
                  ? 'Continue'
                  : copy.error
                    ? 'Try again'
                    : 'Save the pages'}
              </button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</section>

<style>
  .c-rpanel {
    background-color: var(--c-raised);
    border: var(--c-border-width) solid var(--c-line);
  }

  .c-rrow + .c-rrow {
    border-top: var(--c-border-width) solid var(--c-line);
  }

  .c-mbar {
    height: 0.75rem;
    border: var(--c-border-width) solid currentColor;
    border-radius: 0.375rem;
    overflow: hidden;
  }

  .c-mbar > div {
    height: 100%;
    background-color: currentColor;
    transition: width 0.3s;
  }
</style>
