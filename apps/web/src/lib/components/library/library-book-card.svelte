<script lang="ts">
  /**
   * A book in the library grid (WP7a; WP19b "Archive" look): cover with the series number
   * as a vermilion ribbon, a progress bar under it while part-read, the title in mincho
   * and an optional info line (author links, series number, characters, progress).
   * Tapping the cover or title opens the book; a hidden cover is revealed by the first
   * tap. The ⋮ in the cover's corner (on hover; always on touch screens and E-ink) has
   * Continue reading / Read, Book status… and Add to collection…. The cover's bottom left
   * shows "Uploaded" or the Natively level ("Level 25??" when temporary) — or, while the list is
   * sorted by Rating, Most rated or Most read, that figure (store ratings) — the bottom right
   * "on this device".
   */
  import type { CatalogBook } from '$lib/library/types';
  import { formatBookCharCount } from '$lib/library/char-counts';
  import { pagePath } from '$lib/data/env';
  import {
    authorHref,
    authorNames,
    bookDetailsHref,
    formatSeriesIndex,
    seriesNumber
  } from '$lib/library/format';
  import { STATUS_LABELS, type BookState } from '$lib/sync/book-state';
  import { faCheck, faDownload, faHeadphones, faStar } from '@fortawesome/free-solid-svg-icons';
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';
  import CoverImage from './cover-image.svelte';
  import LibraryBookMenu from './library-book-menu.svelte';
  import NativelyLevelTag from './natively-level.svelte';
  import { cardRatingText } from '$lib/library/store-ratings';
  import { libraryTitleMode$ } from '$lib/library/settings';

  export let book: CatalogBook;
  export let thumbnailUrl: string;
  export let state: BookState | undefined = undefined;
  /** "42%", "Finished" or null. */
  export let progress: string | null = null;
  /** WP19b: 0-1 while part-read (the bar under the cover), else null. */
  export let progressFraction: number | null = null;
  export let infoLine = true;
  export let blurred = false;
  export let onDevice = false;
  /** Season 2 Phase 9: its audio is downloaded on this device too. */
  export let audioOnDevice = false;
  export let selectMode = false;
  export let selected = false;
  /** Recently viewed (2026-11-24): the ⋮ menu offers Remove from Recently viewed. */
  export let forgettable = false;
  /** Next in your series (2026-11-25): the ⋮ menu offers Hide this series. */
  export let seriesHideable = false;
  /** The list's sort key: under a store ratings' sort the card shows that figure. */
  export let sortKey: string | null = null;

  const dispatch = createEventDispatcher<{
    open: CatalogBook;
    reveal: CatalogBook;
    toggle: { book: CatalogBook; shift: boolean };
    state: CatalogBook;
    collect: CatalogBook;
    remove: CatalogBook;
    forget: CatalogBook;
    hideSeries: CatalogBook;
  }>();

  /** WP19a: where an author name leads (default: that author in the Library). */
  export let authorLink: (name: string) => string = (name) => authorHref(pagePath, name);
  /** WP19c: the book's details page (title link and the ⋮ menu's Details). */
  export let detailsHref = bookDetailsHref(pagePath, book.id);

  let menuOpen = false;

  $: status = state && state.status !== 'unread' ? STATUS_LABELS[state.status] : '';
  // Author names are links (WP19a); the rest of the line is text. Each part stays whole
  // (2026-12-22): a part that doesn't fit in two lines is left out, never cut.
  $: restParts = [seriesNumber(book), formatBookCharCount(book), progress ?? status].filter(
    Boolean
  ) as string[];
  $: info = [authorNames(book), ...restParts].filter(Boolean).join(' · ');
  $: ribbon =
    book.series?.index !== null && book.series?.index !== undefined
      ? formatSeriesIndex(book.series.index)
      : '';
  $: readLabel = progressFraction !== null ? 'Continue reading' : 'Read';
  $: ratingText = cardRatingText(book, sortKey);

  /** The title: a link to the details, except in select mode (then it selects). */
  function onTitleClick(ev: MouseEvent) {
    if (selectMode) onClick(ev);
  }

  function onClick(ev: MouseEvent) {
    if (selectMode) dispatch('toggle', { book, shift: ev.shiftKey });
    else if (blurred) dispatch('reveal', book);
    else dispatch('open', book);
  }
</script>

<li class="c-card c-card-q relative min-w-0" data-testid="library-card" data-book-id={book.id}>
  <button
    class="c-focus block w-full rounded-sm text-left"
    aria-pressed={selectMode ? selected : undefined}
    aria-label={blurred && !selectMode ? `Show cover: ${book.title}` : book.title}
    on:click={onClick}
  >
    <div
      class="c-cover relative aspect-[2/3] w-full overflow-hidden rounded-sm"
      class:c-cover-selected={selected}
    >
      <CoverImage src={thumbnailUrl} {blurred} />
      {#if ribbon}
        <span class="c-ribbon" data-testid="series-ribbon">{ribbon}</span>
      {/if}
      {#if selectMode}
        <span
          class="absolute bottom-2 left-2 flex h-7 w-7 items-center justify-center rounded border-2 border-gray-800 bg-white text-black"
          aria-hidden="true"
        >
          {#if selected}<Fa icon={faCheck} />{/if}
        </span>
      {/if}
      <!-- One row for the bottom badges, so they never overlap: when both don't fit, the
           "on this device" mark moves up above the other (2026-12-22). -->
      <div class="c-cover-badges">
        {#if book.source === 'upload'}
          <span
            class="c-badge px-2"
            class:hidden={selectMode}
            title="Uploaded (not in Calibre)"
            data-testid="uploaded-badge"
          >
            Uploaded
          </span>
        {:else if ratingText}
          <!-- Store ratings (2026-11-25): only while sorted by one of their sorts. -->
          <span
            class="c-badge px-2 text-[0.7rem]"
            class:hidden={selectMode}
            data-testid="card-store-rating">{ratingText}</span
          >
        {:else if book.nativelyLevel}
          <!-- The Natively level (2026-11-24), bottom left as "on this device" is bottom right. -->
          <span
            class="c-badge px-2 text-[0.7rem]"
            class:hidden={selectMode}
            data-testid="card-natively-level"
            ><NativelyLevelTag
              level={book.nativelyLevel}
              variant="inline"
              testid="card-level"
            /></span
          >
        {/if}
        {#if onDevice}
          <!-- A download mark, not a tick: a tick read as "finished". -->
          <span
            class="c-badge ml-auto flex items-center gap-1.5 text-[0.7rem]"
            title={audioOnDevice ? 'Saved on this device, with its audio' : 'Saved on this device'}
            data-testid="on-device-badge"
          >
            <Fa icon={faDownload} />
            {#if audioOnDevice}
              <span data-testid="audio-on-device-badge"><Fa icon={faHeadphones} /></span>
            {/if}
            <span class="sr-only"
              >{audioOnDevice
                ? 'Saved on this device, with its audio'
                : 'Saved on this device'}</span
            >
          </span>
        {/if}
      </div>
    </div>
  </button>
  {#if progressFraction !== null}
    <div
      class="c-progress mt-1.5 h-[5px] overflow-hidden rounded-full bg-c-track"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progressFraction * 100)}
      aria-label="Progress"
      data-testid="card-progress"
    >
      <div class="h-full bg-c-fill" style="width: {Math.round(progressFraction * 100)}%" />
    </div>
  {/if}
  {#if !selectMode}
    <div class="c-card-dots absolute right-2 top-2 z-10" class:c-open={menuOpen}>
      <LibraryBookMenu
        title={book.title}
        {readLabel}
        {detailsHref}
        bind:open={menuOpen}
        on:read={() => dispatch('open', book)}
        on:state={() => dispatch('state', book)}
        {onDevice}
        on:collect={() => dispatch('collect', book)}
        on:remove={() => dispatch('remove', book)}
        {forgettable}
        on:forget={() => dispatch('forget', book)}
        {seriesHideable}
        on:hideSeries={() => dispatch('hideSeries', book)}
      />
    </div>
  {/if}
  <!-- WP19c: the title opens the book's details (in select mode it selects, as the cover). -->
  {#if $libraryTitleMode$ !== 'hide'}
    <svelte:element
      this={selectMode ? 'button' : 'a'}
      class="c-focus c-title mt-1.5 block w-full py-0.5 text-left font-mincho text-[15px] font-bold leading-snug hover:underline"
      class:c-title-clamp={$libraryTitleMode$ === 'truncate'}
      href={selectMode ? undefined : detailsHref}
      tabindex={selectMode ? -1 : undefined}
      role={selectMode ? 'button' : undefined}
      data-testid="card-title"
      on:click={onTitleClick}
    >
      {#if state?.favorite}
        <span
          class="mr-0.5 inline-block align-[-1px] text-c-seal"
          title="Favorite"
          data-testid="favorite-mark"
        >
          <Fa icon={faStar} size="xs" />
        </span>
      {/if}{book.title}
    </svelte:element>
  {/if}
  {#if infoLine && info}
    <div class="c-info mt-0.5 text-xs leading-relaxed text-c-muted" data-testid="card-info">
      <div class="c-info-row">
        {#if book.authors.length}
          <span class="c-info-part c-info-authors"
            >{#each book.authors as author, i (i)}<a
                class="c-link"
                class:pointer-events-none={selectMode}
                href={authorLink(author.name)}
                tabindex={selectMode ? -1 : undefined}
                data-testid="author-link">{author.name}</a
              >{i < book.authors.length - 1 ? ', ' : ''}{/each}</span
          >
        {/if}
        {#each restParts as part, i (i)}<span class="c-info-part">{part}</span>{/each}
      </div>
    </div>
  {/if}
</li>

<style>
  /* Truncate: two lines at most and always the height of two, so every card's title is even.
     (Tailwind's line-clamp can't be used: its display is overridden by `block`.) */
  .c-title-clamp {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    height: calc(2 * 1.375 * 15px + 0.25rem);
  }

  .c-ribbon {
    position: absolute;
    top: 0;
    left: 0.6rem;
    min-width: 1.4rem;
    padding: 0.2rem 0.3rem 0.55rem;
    background-color: var(--c-seal);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    text-align: center;
    clip-path: polygon(0 0, 100% 0, 100% 100%, 50% 78%, 0 100%);
  }

  /* Narrow covers (four a row on a phone, Home's strips) get smaller badges and corner
     buttons, so nothing on the cover overlaps (2026-12-22). */
  .c-card-q {
    container-type: inline-size;
  }

  .c-cover-badges {
    position: absolute;
    right: 0.5rem;
    bottom: 0.5rem;
    left: 0.5rem;
    display: flex;
    flex-wrap: wrap-reverse;
    align-items: flex-end;
    gap: 0.25rem;
  }

  @container (max-width: 8.5rem) {
    .c-cover-badges {
      right: 0.3rem;
      bottom: 0.3rem;
      left: 0.3rem;
    }

    .c-cover-badges :global(.c-badge) {
      height: 1.25rem;
      gap: 0.25rem;
      padding-inline: 0.375rem;
      font-size: 0.625rem;
    }

    .c-ribbon {
      left: 0.35rem;
    }

    .c-card-dots {
      top: 0.25rem;
      right: 0.25rem;
    }
  }

  @container (max-width: 6.5rem) {
    /* "Lv 25" instead of "Level 25". */
    .c-cover-badges :global(.c-nlevel-word) {
      font-size: 0;
    }

    .c-cover-badges :global(.c-nlevel-word)::before {
      content: attr(data-short);
      font-size: 0.625rem;
    }
  }

  /* The details under a cover: whole parts with a dot between them, at most two lines;
     the row's negative margin hides the dot of a part that starts a line. */
  .c-info {
    max-height: calc(2 * 1.625em);
    overflow: hidden;
  }

  .c-info-row {
    display: flex;
    flex-wrap: wrap;
    margin-left: -0.9em;
  }

  .c-info-part {
    position: relative;
    padding-left: 0.9em;
    white-space: nowrap;
  }

  .c-info-part::before {
    content: '·';
    position: absolute;
    left: 0;
    width: 0.9em;
    text-align: center;
  }

  .c-info-authors {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .c-cover-selected {
    outline: 3px solid var(--c-link);
    outline-offset: 2px;
  }
</style>
