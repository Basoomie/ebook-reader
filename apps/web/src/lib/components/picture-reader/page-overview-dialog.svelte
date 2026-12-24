<script lang="ts">
  /**
   * The picture overview (docs/design/picture-reader.md section 5): every page of the book
   * small, in reading order (right to left for a book read that way), the page being read
   * marked and in view. A tap on a page resolves it (from 0); ✕, Esc or a click outside
   * resolve `undefined`.
   *
   * Only the pages in view (and a little around them) are drawn, a few at a time, each as a
   * small picture (lib/picture-reader/page-thumb.ts), so a long book stays light on a phone
   * and an E-ink reader. No blur unless the book's own blur says "always" and the pages are
   * still hidden in the reader.
   */
  import Modal from '$lib/components/modal/modal.svelte';
  import { makeThumb, ThumbQueue } from '$lib/picture-reader/page-thumb';
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';

  export let pageCount = 0;
  /** The page being read (from 0). */
  export let current = 0;
  export let direction: 'rtl' | 'ltr' = 'rtl';
  /** The reader still hides the pages (the book's blur is "always"). */
  export let blurred = false;
  export let kindOf: (page: number) => 'picture' | 'text' = () => 'picture';
  /** A page's picture (for a text page its first one), or null when it has none. */
  export let load: (page: number) => Promise<Blob | null>;
  export let resolver: (arg0: number | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const THUMB_WIDTH = 240;

  /** Per page: its small picture, 'none' (no picture, or it could not be had), or not yet. */
  let thumbs: (string | 'none' | undefined)[] = new Array(pageCount).fill(undefined);
  let grid: HTMLElement | undefined;
  let observer: IntersectionObserver | undefined;
  let closed = false;

  const queue = new ThumbQueue<number>(async (n) => {
    let url: string | null = null;
    try {
      const blob = await load(n);
      if (blob && !closed) url = await makeThumb(blob, THUMB_WIDTH);
    } catch {
      // Shown without a picture; the page itself says what is wrong when it is opened.
    }
    if (closed) {
      if (url) URL.revokeObjectURL(url);
      return;
    }
    // A new list each time: this app's components only redraw for a new value (svelte.config
    // `immutable`), never for a change inside the same list.
    const next = thumbs.slice();
    next[n] = url ?? 'none';
    thumbs = next;
  });

  function pick(target: number) {
    resolver(target);
    dispatch('close');
  }

  function cancel() {
    resolver(undefined);
    dispatch('close');
  }

  onMount(async () => {
    await tick();
    if (!grid) return;
    const tiles = [...grid.querySelectorAll<HTMLElement>('[data-page]')];
    tiles[current]?.scrollIntoView({ block: 'center' });
    if (typeof IntersectionObserver === 'undefined') {
      // No way to tell what is in view: every page, one after the other.
      for (let n = 0; n < pageCount; n += 1) queue.ask(n);
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) queue.ask(n);
          else queue.drop(n);
        }
      },
      { root: null, rootMargin: '300px 0px' }
    );
    for (const tile of tiles) observer.observe(tile);
  });

  onDestroy(() => {
    closed = true;
    observer?.disconnect();
    queue.stop();
    for (const url of thumbs) if (url && url !== 'none') URL.revokeObjectURL(url);
  });
</script>

<Modal
  title="All pages"
  subtitle="Page {(current + 1).toLocaleString()} of {pageCount.toLocaleString()}"
  size="xl"
  testid="page-overview-dialog"
  on:close={cancel}
>
  <ul class="c-overview" dir={direction} bind:this={grid} data-testid="page-overview-grid">
    {#each thumbs as thumb, n (n)}
      <li>
        <button
          type="button"
          class="c-tile"
          class:c-tile-current={n === current}
          data-page={n}
          data-testid="page-overview-tile"
          aria-label="Page {n + 1}{n === current ? ' (the page you are on)' : ''}"
          aria-current={n === current ? 'page' : undefined}
          on:click={() => pick(n)}
        >
          <span class="c-tile-picture">
            {#if thumb && thumb !== 'none'}
              <img
                src={thumb}
                alt=""
                draggable="false"
                decoding="async"
                class:c-tile-blurred={blurred}
              />
            {:else if kindOf(n) === 'text' && thumb === 'none'}
              <span class="c-tile-note">Text</span>
            {/if}
          </span>
          <span class="c-tile-number" dir="ltr">{n + 1}</span>
        </button>
      </li>
    {/each}
  </ul>
</Modal>

<style>
  .c-overview {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(5.75rem, 1fr));
    gap: 0.625rem;
    padding-top: 0.75rem;
  }

  .c-tile {
    display: flex;
    width: 100%;
    flex-direction: column;
    align-items: center;
    gap: 0.25rem;
    border-radius: 10px;
    padding: 0.25rem;
    cursor: pointer;
  }

  .c-tile:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 1px;
  }

  /* Every tile keeps a page's shape before its picture is there, so nothing jumps. */
  .c-tile-picture {
    display: flex;
    width: 100%;
    aspect-ratio: 5 / 7;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: 6px;
    background-color: var(--c-line);
  }

  .c-tile-picture img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .c-tile-blurred {
    filter: blur(8px);
  }

  .c-tile-note {
    font-size: 0.75rem;
    color: var(--c-muted);
  }

  .c-tile-number {
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    color: var(--c-muted);
  }

  .c-tile-current .c-tile-picture {
    outline: 3px solid var(--c-seal);
    outline-offset: 1px;
  }

  .c-tile-current .c-tile-number {
    font-weight: 700;
    color: inherit;
  }
</style>
