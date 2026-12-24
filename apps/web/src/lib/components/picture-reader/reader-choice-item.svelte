<script lang="ts">
  /**
   * The book page's ⋯ menu row "Opens in · Automatic" (decision 16): shows the book's own
   * choice of reader and opens the dialog that changes it. A choice made on another device
   * shows as soon as the sync brings it.
   */
  import { faBookOpenReader } from '@fortawesome/free-solid-svg-icons';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { logger } from '$lib/data/logger';
  import {
    BOOK_READER_KIND,
    BOOK_READER_LABELS,
    bookReaderOf,
    getBookReader,
    type BookReader
  } from '$lib/picture-reader/reader-choice';
  import { onDestroy, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import ReaderChoiceDialog from './reader-choice-dialog.svelte';

  export let bookId: string;
  export let title = '';
  /** Closes the menu this row sits in. */
  export let close: () => void = () => undefined;

  let choice: BookReader | null = null;
  let destroyed = false;
  let stopWatching: (() => void) | undefined;

  async function engine() {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return getSyncEngine();
  }

  onMount(async () => {
    try {
      const sync = await engine();
      if (destroyed) return;
      choice = await getBookReader(sync, bookId);
      if (destroyed) return;
      stopWatching = sync.onRemoteChange((records) => {
        const mine = records.find((r) => r.kind === BOOK_READER_KIND && r.id === bookId);
        if (mine) choice = mine.deletedAt === null ? bookReaderOf(mine.data?.reader) : 'auto';
      });
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
  });

  onDestroy(() => {
    destroyed = true;
    stopWatching?.();
  });

  function openDialog() {
    close();
    void dialogManager.open<BookReader>(ReaderChoiceDialog, { bookId, title });
  }
</script>

<button
  type="button"
  class="c-btn c-btn-ghost w-full justify-start gap-3 px-3 text-left"
  data-testid="details-reader-choice"
  data-reader={choice ?? ''}
  on:click={openDialog}
>
  <Fa icon={faBookOpenReader} />
  <span class="min-w-0 flex-1">Opens in</span>
  <span class="text-sm font-normal text-c-muted" data-testid="details-reader-choice-value">
    {choice ? BOOK_READER_LABELS[choice] : ''}
  </span>
</button>
