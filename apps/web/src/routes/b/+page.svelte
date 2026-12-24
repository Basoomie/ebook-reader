<script lang="ts">
  /**
   * The reader's door (docs/design/picture-reader.md 3.1): `/b?id=` shows today's reader
   * (text-reader.svelte, this page as it was, moved unchanged) for every book but the picture
   * books on this device, which open in the picture reader.
   *
   * A text book must start in the same instant as before, so the door asks nothing that
   * waits: the picture books' ids are read from localStorage (picture-door.ts). Only the very
   * first visit on a device, before that list was ever written, reads them from the picture
   * store once.
   */
  import type { ComponentType, SvelteComponent } from 'svelte';
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import { logger } from '$lib/data/logger';
  import { pictureBookLocalIds } from '$lib/picture-reader/picture-books';
  import TextReader from './text-reader.svelte';

  /** The picture books here; null while the list is read for the first time on this device. */
  let pictureIds: Set<number> | null = browser ? null : new Set();
  /** Ids the picture reader gave back (its pages are not here after all). */
  let notPictures = new Set<number>();
  let PictureReader: ComponentType<SvelteComponent> | null = null;
  let loadError = '';
  /** How long the first read of the picture books' list may take before today's reader shows. */
  const DOOR_WAIT_MS = 2000;

  $: id = browser ? Number($page.url.searchParams.get('id')) : Number.NaN;
  // Read again for every book: one may have been opened in the picture reader meanwhile.
  $: if (browser) readDoor(id);
  $: isPicture = !!pictureIds && pictureIds.has(id) && !notPictures.has(id);
  $: if (isPicture && !PictureReader) void loadPictureReader();

  function readDoor(_forId: number) {
    const ids = pictureBookLocalIds();
    if (ids instanceof Set) {
      pictureIds = ids;
      return;
    }
    void ids.then((found) => {
      pictureIds = found;
    });
    // A store that does not answer must never keep a text book from opening: after a moment
    // today's reader shows, and a late answer still takes a picture book to its reader.
    setTimeout(() => {
      pictureIds ??= new Set();
    }, DOOR_WAIT_MS);
  }

  async function loadPictureReader() {
    try {
      PictureReader = (await import('$lib/components/picture-reader/picture-reader.svelte'))
        .default;
    } catch (error) {
      loadError = (error as Error)?.message ?? String(error);
      logger.warn(`Picture reader not loaded: ${loadError}`);
    }
  }

  function onNotHere(event: CustomEvent<number>) {
    notPictures = new Set([...notPictures, event.detail]);
  }
</script>

{#if !pictureIds}
  <!-- One read of the picture books' list, the first time on this device. -->
{:else if isPicture}
  {#if PictureReader}
    {#key id}
      <svelte:component this={PictureReader} localId={id} on:notHere={onNotHere} />
    {/key}
  {:else if loadError}
    <div class="fixed inset-0 flex items-center justify-center p-6 text-center">
      <p>
        The picture reader could not be loaded ({loadError}). Reload the page to try again.
      </p>
    </div>
  {/if}
{:else}
  <TextReader />
{/if}
