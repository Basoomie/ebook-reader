<script lang="ts">
  /**
   * "Room on this device" (docs/design/picture-reader.md 1.12, 5.3): a picture book did not
   * fit. Says how much it still needs and how much is free, and lists every library book
   * saved on this device with its size and a Remove button. The app removes nothing itself
   * (the user: "Ask me"). After a removal the book's download is tried again by itself.
   */
  import InlineConfirm from '$lib/components/confirm/inline-confirm.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import type { ConfirmCopy } from '$lib/confirm/confirm-state';
  import { database } from '$lib/data/store';
  import { formatBytes } from '$lib/diagnostics/diagnostics-text';
  import { canEstimateStorage } from '$lib/functions/secure-context';
  import { LibraryApi } from '$lib/library/api';
  import { getLibraryStore } from '$lib/library/library-db';
  import {
    removeFromDeviceQuestion,
    removeFromThisDeviceNow
  } from '$lib/library/remove-from-device';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import {
    roomRows,
    sizesToAsk,
    type RoomBook,
    type RoomRow
  } from '$lib/picture-reader/device-room';
  import { getPageDownloads } from '$lib/picture-reader/picture-books';
  import { getPictureStore, type PictureBook } from '$lib/picture-reader/picture-db';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';

  /** The book that needs the room. */
  export let bookId: string;
  /** That book is open in the reader now, so it can't be removed from here. */
  export let reading = false;
  export let resolver: (answer: 'retry' | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const downloads = getPageDownloads();
  const views = downloads.views;

  let books: RoomBook[] = [];
  let pictures: PictureBook[] = [];
  let audio: { bookId: string; bytesDone: number }[] = [];
  let fileSizes = new Map<string, number | null>();
  let free: number | null = null;
  let freeKnown = false;
  let loaded = false;
  let message = '';
  let confirming: { bookId: string; copy: ConfirmCopy } | null = null;
  let busy = false;
  let destroyed = false;

  $: rows = roomRows(books, pictures, audio, fileSizes);
  $: copy = $views[bookId]?.book ?? pictures.find((p) => p.bookId === bookId) ?? null;
  $: running = !!$views[bookId]?.running;
  $: needs = copy ? Math.max(0, copy.size - copy.bytesDone) : 0;

  async function load() {
    try {
      const [links, keys, stored] = await Promise.all([
        getLibraryStore().getAllLinks(),
        database.db.then((db) => db.getAllKeys('data')),
        getPictureStore().getAll()
      ]);
      const here = new Set(keys);
      books = links
        .filter((l) => here.has(l.localId))
        .map((l) => ({ bookId: l.bookId, title: l.title, localId: l.localId }));
      pictures = stored;
      try {
        const { getAudioOfflineStore } = await import('$lib/audio/offline/audio-offline-db');
        audio = (await getAudioOfflineStore().getAll()).map((c) => ({
          bookId: c.bookId,
          bytesDone: c.bytesDone
        }));
      } catch {
        audio = [];
      }
      await readFree();
      loaded = true;
      void askSizes();
    } catch (error) {
      message = `What is saved on this device could not be read: ${(error as Error)?.message ?? error}`;
      loaded = true;
    }
  }

  async function readFree() {
    freeKnown = false;
    free = null;
    if (!canEstimateStorage()) return;
    try {
      const { quota, usage } = await navigator.storage.estimate();
      if (typeof quota === 'number' && typeof usage === 'number') {
        free = Math.max(0, quota - usage);
        freeKnown = true;
      }
    } catch {
      // Not known.
    }
  }

  /** The text copies' sizes: about the size of the library's file, asked book by book. */
  async function askSizes() {
    const connection = await getLibraryStore()
      .getConnection()
      .catch(() => undefined);
    const ids = sizesToAsk(books, pictures, fileSizes);
    if (!connection) {
      fileSizes = new Map([...fileSizes, ...ids.map((id) => [id, null] as const)]);
      return;
    }
    const api = new LibraryApi(
      connection.serverUrl,
      connection.token,
      Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0)
    );
    for (const id of ids) {
      if (destroyed) return;
      let size: number | null = null;
      try {
        const detail = await api.book(id);
        size = detail.sources.find((s) => typeof s.fileSize === 'number')?.fileSize ?? null;
      } catch {
        size = null;
      }
      fileSizes = new Map([...fileSizes, [id, size]]);
    }
  }

  function sizeText(row: RoomRow): string {
    const parts: string[] = [];
    if (row.pages) parts.push(`pages ${formatBytes(row.pages)}`);
    if (row.audio) parts.push(`audio ${formatBytes(row.audio)}`);
    if (row.text === null) parts.push(fileSizes.has(row.bookId) ? 'size not known' : '…');
    else if (row.text) parts.push(`about ${formatBytes(row.text)}`);
    return parts.join(' · ') || 'nothing stored';
  }

  async function askRemove(row: RoomRow) {
    message = '';
    confirming = {
      bookId: row.bookId,
      copy: await removeFromDeviceQuestion({ id: row.bookId, title: row.title })
    };
  }

  async function remove(row: RoomRow) {
    busy = true;
    try {
      await removeFromThisDeviceNow({ id: row.bookId });
      confirming = null;
      await load();
      // Room again: the book that was waiting goes on by itself.
      if (row.bookId !== bookId && copy && !copy.complete) void downloads.startAfterRoom(bookId);
    } catch (error) {
      message = `Not removed: ${(error as Error)?.message ?? error}`;
    } finally {
      busy = false;
    }
  }

  function retry() {
    resolver('retry');
    dispatch('close');
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }

  onMount(() => void load());
  onDestroy(() => (destroyed = true));
</script>

<Modal title="Room on this device" size="lg" testid="device-room-dialog" on:close={close}>
  <div class="space-y-2 py-3 text-[0.9375rem]" data-testid="device-room-summary">
    {#if copy && !copy.complete}
      <p>
        “{copy.title}” still needs <strong>{formatBytes(needs)}</strong> to be saved on this device
        ({formatBytes(copy.bytesDone)} of {formatBytes(copy.size)} are here). Until then it reads from
        the library server while the server can be reached.
      </p>
    {:else if copy}
      <p>“{copy.title}” is saved on this device.</p>
    {/if}
    <p data-testid="device-room-free">
      {#if freeKnown && free !== null}
        Free on this device, as the browser counts it: <strong>{formatBytes(free)}</strong>.
      {:else}
        The browser does not say how much room is free at this address.
      {/if}
    </p>
    <p class="text-c-muted">Nothing is removed unless you remove it here.</p>
    {#if message}
      <p class="c-modal-error" role="alert"><span aria-hidden="true">⚠</span>{message}</p>
    {/if}
  </div>

  <ModalSection title="Saved on this device" count={loaded ? rows.length : undefined}>
    {#if !loaded}
      <p class="py-2 text-c-muted">Reading…</p>
    {:else if !rows.length}
      <p class="py-2 text-c-muted">No library book is saved on this device.</p>
    {:else}
      <ul data-testid="device-room-list">
        {#each rows as row (row.bookId)}
          <li class="c-modal-row" data-testid="device-room-row">
            <div class="c-modal-row-main min-w-0">
              <span class="c-modal-row-title block break-words">{row.title}</span>
              <span class="c-modal-row-meta block">{sizeText(row)}</span>
              {#if confirming?.bookId === row.bookId}
                <div class="mt-2">
                  <InlineConfirm
                    {...confirming.copy}
                    {busy}
                    testid="device-room-confirm"
                    confirmTestid="device-room-confirm-button"
                    on:confirm={() => void remove(row)}
                    on:cancel={() => (confirming = null)}
                  />
                </div>
              {/if}
            </div>
            {#if reading && row.bookId === bookId}
              <span class="shrink-0 text-sm text-c-muted">Open now</span>
            {:else if confirming?.bookId !== row.bookId}
              <button
                type="button"
                class="c-btn c-btn-secondary c-btn-sm shrink-0"
                disabled={busy}
                on:click={() => void askRemove(row)}
              >
                Remove
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </ModalSection>

  <svelte:fragment slot="footer">
    {#if copy && !copy.complete}
      <button type="button" class="c-btn c-btn-primary" disabled={running} on:click={retry}>
        {running ? 'Saving…' : 'Try again'}
      </button>
    {/if}
  </svelte:fragment>
</Modal>
