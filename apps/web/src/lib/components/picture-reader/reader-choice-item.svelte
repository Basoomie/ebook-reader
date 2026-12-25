<script lang="ts">
  /**
   * The book page's ⋯ menu row "Opens in · Automatic" (decision 16): shows the book's own
   * choice of reader and opens the dialog that changes it. A choice made on another device
   * shows as soon as the sync brings it.
   */
  import { faBookOpenReader } from '@fortawesome/free-solid-svg-icons';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { logger } from '$lib/data/logger';
  import { automaticFacts } from '$lib/picture-reader/picture-books';
  import {
    BOOK_READER_KIND,
    BOOK_READER_LABELS,
    bookReaderOf,
    getBookReader,
    readerFor,
    type AutomaticFacts,
    type BookReader
  } from '$lib/picture-reader/reader-choice';
  import { pictureBooksAutomatic$ } from '$lib/picture-reader/settings';
  import { onDestroy, onMount } from 'svelte';
  import Fa from 'svelte-fa';
  import ReaderChoiceDialog from './reader-choice-dialog.svelte';

  export let bookId: string;
  export let title = '';
  /** The server's word on the book's pages (CatalogBook.pictureBook), for "Automatic". */
  export let pictureBook: boolean | undefined = undefined;
  /** The book's tags (the cleanup's picture labels among them), for "Automatic". */
  export let tags: readonly string[] | undefined = undefined;
  /** Closes the menu this row sits in. */
  export let close: () => void = () => undefined;

  let choice: BookReader | null = null;
  let destroyed = false;
  let stopWatching: (() => void) | undefined;

  // "Automatic" names the reader it comes to for this book, when that is known.
  let facts: AutomaticFacts | null = null;
  $: void automaticFacts({ id: bookId, pictureBook, tags }).then(
    (now) => (facts = { ...now, ruleOn: $pictureBooksAutomatic$ })
  );
  function shown(reader: BookReader, known: AutomaticFacts | null): string {
    if (reader !== 'auto' || !known) return BOOK_READER_LABELS[reader];
    const comes = readerFor('auto', known);
    if (comes === 'unknown') {
      // Neither labelled nor looked at by the server: such a book opens in the text reader.
      const plainText =
        known.ruleOn === true && known.pictureBook === undefined && known.labelled !== true;
      if (!plainText) return BOOK_READER_LABELS.auto;
      return `${BOOK_READER_LABELS.auto}: ${BOOK_READER_LABELS.text.toLowerCase()}`;
    }
    return `${BOOK_READER_LABELS.auto}: ${BOOK_READER_LABELS[comes].toLowerCase()}`;
  }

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
    void dialogManager.open<BookReader>(ReaderChoiceDialog, {
      bookId,
      title,
      pictureBook,
      tags,
      known: facts
    });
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
  <span class="flex-1 whitespace-nowrap">Opens in</span>
  <span
    class="whitespace-nowrap text-sm font-normal text-c-muted"
    data-testid="details-reader-choice-value"
  >
    {choice ? shown(choice, facts) : ''}
  </span>
</button>
