<script lang="ts">
  /**
   * The book page's one line about a picture book's pages on this device (decision 16): shown
   * under the Read button only while the pages are being saved or when saving stopped (paused,
   * no connection, the device full, an error). A finished copy shows nothing; "Remove from this
   * device" in the ⋯ menu removes it.
   */
  import { onDestroy } from 'svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { formatBytes } from '$lib/diagnostics/diagnostics-text';
  import { getPageDownloads, savedPercent } from '$lib/picture-reader/picture-books';
  import type { PictureBook } from '$lib/picture-reader/picture-db';
  import DeviceRoomDialog from './device-room-dialog.svelte';

  export let bookId: string;

  const downloads = getPageDownloads();
  const views = downloads.views;

  let loadedFor = '';
  let destroyed = false;

  $: if (bookId && bookId !== loadedFor) {
    loadedFor = bookId;
    void downloads.refresh(bookId).catch(() => undefined);
  }
  $: view = $views[bookId];
  $: copy = view?.book ?? null;
  $: running = !!view?.running;

  function copyText(c: PictureBook, isRunning: boolean): string {
    const sizes = `${formatBytes(c.bytesDone)} of ${formatBytes(c.size)}`;
    if (c.error === 'space') {
      return `This device is full: ${sizes} of the pages are saved here. The book reads from the library server until there is room.`;
    }
    if (isRunning) return `Saving the pages on this device: ${sizes}.`;
    if (c.stoppedBy === 'user') return `Saving the pages is paused: ${sizes} are on this device.`;
    if (c.error === 'network') {
      return `The library server cannot be reached: ${sizes} of the pages are on this device. Saving goes on by itself when the server answers.`;
    }
    if (c.error === 'missing') {
      return `The library no longer has this book’s file: ${sizes} of the pages are on this device.`;
    }
    if (c.error) {
      return `Saving the pages stopped (the server gave an error): ${sizes} are on this device.`;
    }
    return `Not all pages are saved on this device yet: ${sizes}.`;
  }

  function start() {
    void downloads.start(bookId);
  }

  async function openRoom() {
    const again = await dialogManager.open<'retry'>(DeviceRoomDialog, { bookId });
    if (again === 'retry' && !destroyed) start();
  }

  onDestroy(() => {
    destroyed = true;
  });
</script>

{#if copy && !copy.complete}
  <div
    class="c-pline"
    data-testid="book-pages-copy"
    data-state={running ? 'saving' : (copy.error ?? 'stopped')}
  >
    <div
      class="c-pline-bar"
      role="progressbar"
      aria-label="Pages saved on this device"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={savedPercent(copy)}
      data-testid="book-pages-bar"
    >
      <div style="width: {savedPercent(copy)}%" />
    </div>
    <p
      class="c-pline-text"
      role={running ? 'status' : undefined}
      aria-live={running ? 'polite' : undefined}
      data-testid="book-pages-text"
    >
      {copyText(copy, running)}
    </p>
    {#if running}
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm"
        data-testid="book-pages-stop"
        on:click={() => downloads.stop(bookId)}
      >
        Pause
      </button>
    {:else if copy.error === 'space'}
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="book-pages-room"
        on:click={() => void openRoom()}
      >
        Free up room
      </button>
    {:else}
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="book-pages-start"
        on:click={start}
      >
        {copy.stoppedBy === 'user' ? 'Continue' : copy.error ? 'Try again' : 'Save the pages'}
      </button>
    {/if}
  </div>
{/if}

<style>
  .c-pline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem 0.75rem;
    margin-top: 0.5rem;
  }

  .c-pline-bar {
    flex: 0 0 100%;
    height: 0.25rem;
    border-radius: 0.125rem;
    overflow: hidden;
    background-color: var(--c-line);
  }

  .c-pline-bar > div {
    height: 100%;
    background-color: currentColor;
    transition: width 0.3s;
  }

  .c-pline-text {
    flex: 1 1 14rem;
    min-width: 0;
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }
</style>
