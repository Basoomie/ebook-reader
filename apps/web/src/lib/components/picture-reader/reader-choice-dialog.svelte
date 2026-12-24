<script lang="ts">
  /**
   * "This book opens in" (docs/design/picture-reader.md section 4, decision 16): the book's own
   * choice of reader, opened from the book page's ⋯ menu. A tap on a row saves it and closes;
   * ✕, Esc or a click outside change nothing. Resolves the choice now in effect.
   */
  import { faCheck } from '@fortawesome/free-solid-svg-icons';
  import Modal from '$lib/components/modal/modal.svelte';
  import { logger } from '$lib/data/logger';
  import { automaticFacts } from '$lib/picture-reader/picture-books';
  import {
    automaticHint,
    hasPictureLabel,
    BOOK_READERS,
    BOOK_READER_HINTS,
    BOOK_READER_LABELS,
    getBookReader,
    setBookReader,
    type AutomaticFacts,
    type BookReader
  } from '$lib/picture-reader/reader-choice';
  import { pictureBooksAutomatic$ } from '$lib/picture-reader/settings';
  import { createEventDispatcher, onMount } from 'svelte';
  import Fa from 'svelte-fa';

  export let bookId: string;
  export let title = '';
  /** The server's word on the book's pages (CatalogBook.pictureBook), for "Automatic". */
  export let pictureBook: boolean | undefined = undefined;
  /** The book's tags (the cleanup's picture labels among them), for "Automatic". */
  export let tags: readonly string[] | undefined = undefined;
  /** What the menu row already knows of the book, so the line under Automatic does not change after opening. */
  export let known: AutomaticFacts | null = null;
  export let resolver: (arg0: BookReader | undefined) => void;

  // What "Automatic" does for this book; follows the switch if it changes while this is open.
  let facts: AutomaticFacts = known ?? {
    ruleOn: $pictureBooksAutomatic$,
    pictureBook,
    labelled: hasPictureLabel(tags),
    hasNotes: false
  };
  $: void automaticFacts({ id: bookId, pictureBook, tags }).then(
    (now) => (facts = { ...now, ruleOn: $pictureBooksAutomatic$ })
  );
  const hintOf = (reader: BookReader, known: AutomaticFacts) =>
    reader === 'auto' ? automaticHint(known) : BOOK_READER_HINTS[reader];

  let choice: BookReader | null = null;
  let busy: BookReader | null = null;
  let message = '';

  const dispatch = createEventDispatcher<{ close: void }>();

  async function engine() {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return getSyncEngine();
  }

  onMount(async () => {
    try {
      choice = await getBookReader(await engine(), bookId);
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
      message = 'Which reader this book opens in could not be read.';
    }
  });

  function finish(value: BookReader | undefined) {
    resolver(value);
    dispatch('close');
  }

  async function pick(next: BookReader) {
    if (busy || choice === null) return;
    if (next === choice) {
      finish(choice);
      return;
    }
    busy = next;
    message = '';
    try {
      await setBookReader(await engine(), bookId, next);
      choice = next;
      finish(next);
    } catch (error) {
      message = (error as Error)?.message ?? String(error);
    } finally {
      busy = null;
    }
  }
</script>

<Modal
  title="This book opens in"
  subtitle={title}
  size="sm"
  testid="reader-choice-dialog"
  on:close={() => finish(undefined)}
>
  <div class="flex flex-col gap-1 pt-3" role="radiogroup" aria-label="This book opens in">
    {#each BOOK_READERS as reader (reader)}
      <button
        type="button"
        class="c-btn c-btn-ghost c-choice h-auto w-full justify-start gap-3 px-3 py-2 text-left"
        role="radio"
        aria-checked={choice === reader}
        aria-busy={busy === reader}
        disabled={choice === null || busy !== null}
        data-testid="reader-choice-{reader}"
        on:click={() => void pick(reader)}
      >
        <span class="c-choice-mark" aria-hidden="true">
          {#if choice === reader}<Fa icon={faCheck} />{/if}
        </span>
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{BOOK_READER_LABELS[reader]}</span>
          <span
            class="block whitespace-normal text-sm font-normal text-c-muted"
            data-testid="reader-choice-hint-{reader}"
          >
            {hintOf(reader, facts)}
          </span>
        </span>
      </button>
    {/each}
  </div>
  {#if message}
    <p class="c-modal-error" role="alert" data-testid="reader-choice-message">
      <span aria-hidden="true">⚠</span>{message}
    </p>
  {/if}
</Modal>

<style>
  .c-choice[aria-checked='true'] {
    background-color: var(--c-raised);
  }

  .c-choice-mark {
    display: inline-flex;
    width: 1rem;
    flex: none;
    justify-content: center;
  }
</style>
