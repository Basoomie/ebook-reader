<script lang="ts">
  /**
   * A picture book's contents: its chapters as the file lists them, each with its page, and
   * the bookmarks made in this reader. Picking one resolves its page (from 0); ✕, Esc or a
   * click outside resolve `undefined`. Removing a bookmark offers Undo while the dialog is
   * open; using or removing one never moves the saved place.
   */
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import type { PageBookmark } from '$lib/picture-reader/page-bookmarks';
  import type { ContentsEntry } from '$lib/picture-reader/page-list';
  import { createEventDispatcher, onMount, tick } from 'svelte';

  export let contents: ContentsEntry[] = [];
  /** The entry the page shown belongs to (its index), or -1. */
  export let currentIndex = -1;
  /** The page shown (from 0). */
  export let page = 0;
  export let bookmarks: PageBookmark[] = [];
  /** Removes a bookmark and resolves to what puts it back. */
  export let removeBookmark: ((id: string) => Promise<() => Promise<void>>) | undefined = undefined;
  export let resolver: (arg0: number | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  let list: HTMLElement | undefined;
  let shown = bookmarks;
  let undo: { item: PageBookmark; run: () => Promise<void> } | null = null;
  let busy = false;
  let message = '';

  function pick(target: number) {
    resolver(target);
    dispatch('close');
  }

  function cancel() {
    resolver(undefined);
    dispatch('close');
  }

  async function remove(item: PageBookmark) {
    if (!removeBookmark || busy) return;
    busy = true;
    message = '';
    try {
      const run = await removeBookmark(item.id);
      shown = shown.filter((b) => b.id !== item.id);
      undo = { item, run };
    } catch (error) {
      message = (error as Error)?.message ?? String(error);
    } finally {
      busy = false;
    }
  }

  async function putBack() {
    if (!undo || busy) return;
    const { item, run } = undo;
    busy = true;
    message = '';
    try {
      await run();
      shown = [...shown, item].sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
      undo = null;
    } catch (error) {
      message = (error as Error)?.message ?? String(error);
    } finally {
      busy = false;
    }
  }

  onMount(async () => {
    await tick();
    list?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'center' });
  });
</script>

<Modal title="Contents and bookmarks" size="md" testid="picture-contents-dialog" on:close={cancel}>
  <ModalSection title="Chapters" count={contents.length}>
    {#if contents.length}
      <ul class="py-1" bind:this={list}>
        {#each contents as entry, index (index)}
          <li>
            <button
              type="button"
              class="c-btn c-btn-ghost w-full justify-between gap-4 text-left"
              aria-current={index === currentIndex ? 'true' : undefined}
              class:font-bold={index === currentIndex}
              data-testid="picture-contents-entry"
              on:click={() => pick(entry.page)}
            >
              <span class="min-w-0 flex-1 truncate">{entry.label}</span>
              <span class="tabular-nums opacity-70">{entry.page + 1}</span>
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="py-2 text-c-muted">This book’s file lists no chapters.</p>
    {/if}
  </ModalSection>

  <ModalSection title="Bookmarks" count={shown.length}>
    {#if message}
      <p class="c-modal-error" role="alert"><span aria-hidden="true">⚠</span>{message}</p>
    {/if}
    {#if shown.length}
      <ul class="py-1" data-testid="picture-bookmarks">
        {#each shown as item (item.id)}
          <li class="flex items-center gap-2">
            <button
              type="button"
              class="c-btn c-btn-ghost min-w-0 flex-1 justify-between gap-4 text-left"
              aria-current={item.page === page ? 'true' : undefined}
              class:font-bold={item.page === page}
              data-testid="picture-bookmark"
              on:click={() => pick(item.page)}
            >
              <span class="min-w-0 flex-1 truncate">{item.name}</span>
              <span class="tabular-nums opacity-70">{item.page + 1}</span>
            </button>
            {#if removeBookmark}
              <button
                type="button"
                class="c-btn c-btn-ghost c-btn-sm shrink-0"
                disabled={busy}
                aria-label="Remove the bookmark “{item.name}”"
                data-testid="picture-bookmark-remove"
                on:click={() => void remove(item)}
              >
                Remove
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p class="py-2 text-c-muted">
        No bookmarks in this book yet. “Add bookmark” (key K) keeps the page shown under a name.
      </p>
    {/if}
    {#if undo}
      <p class="flex items-center justify-between gap-3 py-2" role="status">
        <span class="min-w-0 truncate">Removed “{undo.item.name}”.</span>
        <button
          type="button"
          class="c-btn c-btn-secondary c-btn-sm shrink-0"
          disabled={busy}
          data-testid="picture-bookmark-undo"
          on:click={() => void putBack()}
        >
          Undo
        </button>
      </p>
    {/if}
  </ModalSection>
</Modal>
