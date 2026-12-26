<script lang="ts">
  /**
   * The picture reader's "Page view" (the bar's Appearance button; docs/design/
   * picture-reader.md 5.1, package 3): this book's own view, direction and pairing, the
   * zoom, and the look and fit of every picture book on this device. Every change shows at
   * once on the page behind; nothing waits for a Save. ✕, Esc or a click outside close it.
   */
  import { createEventDispatcher } from 'svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingSwitch from '$lib/components/settings/setting-switch.svelte';
  import type { PageDirection } from '$lib/picture-reader/page-list';
  import {
    PICTURE_FITS,
    PICTURE_FIT_LABELS,
    pictureReaderDim$,
    pictureReaderFit$,
    pictureReaderGreyscale$,
    pictureReaderInvert$,
    pictureReaderKeepZoom$,
    pictureReaderPageText$
  } from '$lib/picture-reader/settings';
  import {
    PAGE_TEXT_MODES,
    PAGE_TEXT_MODE_LABELS,
    pageTextModeOf
  } from '$lib/picture-reader/page-text';
  import {
    DIM_MAX,
    dimOf,
    PICTURE_VIEW_LABELS,
    ZOOM_MAX,
    ZOOM_MIN,
    zoomStep,
    type BookView,
    type PictureView
  } from '$lib/picture-reader/views';

  export let title = '';
  /** This book's own choices; changed through `onBookView`. */
  export let bookView: BookView = {};
  /** The view shown right now (what "As in Settings" comes to on this screen). */
  export let viewNow: PictureView = 'single';
  /** The direction the book's file states, if any. */
  export let fileDirection: PageDirection | null = null;
  export let onBookView: (next: BookView) => PictureView = () => viewNow;
  export let getZoom: () => number = () => 1;
  export let setZoom: (zoom: number) => number = (z) => z;
  /** The text over this book's pages: read, not read (`none`), or not known (offline). */
  export let pageTextState: 'read' | 'none' | 'unknown' = 'unknown';
  /** The book's page in the library (where "Text from the pages" is). */
  export let bookPagePath = '';
  /** The book has pages of words, so it can be searched without the text over its pages. */
  export let wordPages = false;
  /** Answers what to open next: the page's text or the search (the reader opens it). */
  export let resolver: (arg0: 'text' | 'search' | undefined) => void;

  const textOptions = PAGE_TEXT_MODES.map((id) => ({ id, text: PAGE_TEXT_MODE_LABELS[id] }));

  function leaveFor(next: 'text' | 'search') {
    resolver(next);
    dispatch('close');
  }

  const dispatch = createEventDispatcher<{ close: void }>();

  let own = { ...bookView };
  let zoom = getZoom();

  const viewOptions = [
    { id: '', text: 'As in Settings' },
    ...(['single', 'double', 'strip'] as const).map((id) => ({
      id,
      text: PICTURE_VIEW_LABELS[id]
    }))
  ];
  $: directionOptions = [
    { id: '', text: fileDirection ? 'As the book says' : 'As in Settings' },
    { id: 'rtl', text: 'Right to left' },
    { id: 'ltr', text: 'Left to right' }
  ];
  const fitOptions = PICTURE_FITS.map((id) => ({ id, text: PICTURE_FIT_LABELS[id] }));

  function change(patch: Partial<Record<keyof BookView, unknown>>) {
    const next: Record<string, unknown> = { ...own, ...patch };
    for (const key of Object.keys(next)) if (!next[key]) delete next[key];
    own = next as BookView;
    viewNow = onBookView(own);
    zoom = getZoom();
  }

  function zoomTo(next: number) {
    zoom = setZoom(next);
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }
</script>

<Modal title="Page view" subtitle={title} size="md" testid="page-view-dialog" on:close={close}>
  <ModalSection title="This book" hint="Kept for this book on this device.">
    <div class="pv-row">
      <span id="pv-view">View</span>
      <SettingChoice
        options={viewOptions}
        value={own.view ?? ''}
        labelledby="pv-view"
        testid="page-view-view"
        on:change={({ detail }) => change({ view: detail })}
      />
    </div>
    <p class="pv-note" data-testid="page-view-now">Showing now: {PICTURE_VIEW_LABELS[viewNow]}.</p>
    <div class="pv-row">
      <span id="pv-direction">Pages turn</span>
      <SettingChoice
        options={directionOptions}
        value={own.direction ?? ''}
        labelledby="pv-direction"
        testid="page-view-direction"
        on:change={({ detail }) => change({ direction: detail })}
      />
    </div>
    {#if viewNow === 'single'}
      <div class="pv-row">
        <span id="pv-split">
          Split wide pages
          <small>A picture that holds two pages is shown half by half.</small>
        </span>
        <SettingSwitch
          checked={!!own.split}
          labelledby="pv-split"
          testid="page-view-split"
          on:change={({ detail }) => change({ split: detail })}
        />
      </div>
    {:else if viewNow === 'double'}
      <div class="pv-row">
        <span id="pv-shift">
          Shift the pairs by one page
          <small>For a book whose two halves of a picture show on different screens.</small>
        </span>
        <SettingSwitch
          checked={!!own.shift}
          labelledby="pv-shift"
          testid="page-view-shift"
          on:change={({ detail }) => change({ shift: detail })}
        />
      </div>
    {/if}
  </ModalSection>

  <ModalSection title="Text over the pages" hint="For looking words up in a dictionary.">
    {#if pageTextState === 'read'}
      <div class="pv-row">
        <span id="pv-text">
          Show the text
          <small>It lies over each speech bubble, on the printed lines.</small>
        </span>
        <SettingChoice
          options={textOptions}
          value={pageTextModeOf($pictureReaderPageText$)}
          labelledby="pv-text"
          testid="page-view-text"
          on:change={({ detail }) => pictureReaderPageText$.next(pageTextModeOf(detail))}
        />
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="c-btn c-btn-secondary"
          data-testid="page-view-page-text"
          on:click={() => leaveFor('text')}
        >
          Text of this page
        </button>
        <button
          type="button"
          class="c-btn c-btn-secondary"
          data-testid="page-view-search"
          on:click={() => leaveFor('search')}
        >
          Search in this book
        </button>
      </div>
    {:else if pageTextState === 'none'}
      <p class="pv-note" data-testid="page-view-no-text">
        This book’s pages have not been read yet, so it shows as pictures only.
        {#if bookPagePath}
          <a class="underline" href={bookPagePath} data-testid="page-view-read-link"
            >“Text from the pages” on the book’s page</a
          > reads them on your PC.
        {/if}
      </p>
    {:else}
      <p class="pv-note" data-testid="page-view-text-unknown">
        Whether this book’s pages have been read could not be asked (no connection to the library
        server).
      </p>
    {/if}
    {#if pageTextState !== 'read' && wordPages}
      <div class="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          class="c-btn c-btn-secondary"
          data-testid="page-view-search"
          on:click={() => leaveFor('search')}
        >
          Search in this book
        </button>
      </div>
    {/if}
  </ModalSection>

  <ModalSection title="Zoom">
    <div class="pv-row">
      <span data-testid="page-view-zoom">{Math.round(zoom * 100)} %</span>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="c-btn c-btn-secondary c-btn-icon"
          aria-label="Zoom out"
          title="Zoom out (key -)"
          disabled={zoom <= ZOOM_MIN}
          data-testid="page-view-zoom-out"
          on:click={() => zoomTo(zoomStep(zoom, -1))}
        >
          −
        </button>
        <button
          type="button"
          class="c-btn c-btn-secondary c-btn-icon"
          aria-label="Zoom in"
          title="Zoom in (key +)"
          disabled={zoom >= ZOOM_MAX}
          data-testid="page-view-zoom-in"
          on:click={() => zoomTo(zoomStep(zoom, 1))}
        >
          +
        </button>
        <button
          type="button"
          class="c-btn c-btn-ghost"
          disabled={zoom <= ZOOM_MIN}
          data-testid="page-view-zoom-reset"
          on:click={() => zoomTo(ZOOM_MIN)}
        >
          Whole page
        </button>
      </div>
    </div>
    <div class="pv-row">
      <span id="pv-keep">Keep the zoom when the page turns</span>
      <SettingSwitch
        bind:checked={$pictureReaderKeepZoom$}
        labelledby="pv-keep"
        testid="page-view-keep-zoom"
      />
    </div>
  </ModalSection>

  <ModalSection title="Every picture book on this device">
    <div class="pv-row">
      <span id="pv-fit">Fit</span>
      <SettingChoice
        options={fitOptions}
        bind:value={$pictureReaderFit$}
        labelledby="pv-fit"
        testid="page-view-fit"
      />
    </div>
    <div class="pv-row">
      <span id="pv-invert">Invert the pages</span>
      <SettingSwitch
        bind:checked={$pictureReaderInvert$}
        labelledby="pv-invert"
        testid="page-view-invert"
      />
    </div>
    <div class="pv-row">
      <span id="pv-grey">Show the pages in greys</span>
      <SettingSwitch
        bind:checked={$pictureReaderGreyscale$}
        labelledby="pv-grey"
        testid="page-view-greyscale"
      />
    </div>
    <div class="pv-row">
      <label for="pv-dim">Dim the pages</label>
      <div class="flex items-center gap-2">
        <input
          id="pv-dim"
          type="range"
          class="pv-range"
          min="0"
          max={DIM_MAX}
          step="5"
          value={dimOf($pictureReaderDim$)}
          data-testid="page-view-dim"
          on:input={(e) => pictureReaderDim$.next(dimOf(e.currentTarget.value))}
        />
        <span class="w-12 text-right tabular-nums">{dimOf($pictureReaderDim$)} %</span>
      </div>
    </div>
    <p class="pv-note">
      The view for books that keep none of their own, and the rest, are in Settings › Reader ›
      Picture books.
    </p>
  </ModalSection>
</Modal>

<style>
  .pv-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 0.375rem 0;
  }

  .pv-row > span,
  .pv-row > label {
    flex: 1 1 12rem;
    min-width: 0;
  }

  .pv-row small {
    display: block;
    font-size: 0.8125rem;
    opacity: 0.75;
  }

  .pv-note {
    margin: 0.125rem 0 0.375rem;
    font-size: 0.8125rem;
    opacity: 0.75;
  }

  .pv-range {
    width: 10rem;
    max-width: 45vw;
    height: var(--c-btn-h, 48px);
  }
</style>
