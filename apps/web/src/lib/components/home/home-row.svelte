<script lang="ts" context="module">
  import type { CatalogBook, CatalogGroup } from '$lib/library/types';

  /**
   * Recently viewed part 2 (2026-11-30): a card of a row that mixes books with series,
   * authors and tags. `key` is the Recently viewed record id.
   */
  export type HomeRowItem =
    | { key: string; book: CatalogBook; group?: undefined }
    | {
        key: string;
        group: CatalogGroup;
        book?: undefined;
        href: string;
        kindLabel: string;
        tiles: { src: string; blurred: boolean }[];
        readCount: number;
      };

  /** What a Home row shows (`items`: in place of `books`, for a mixed row). */
  export type HomeRowView =
    | { status: 'loading' }
    | { status: 'ok'; books: CatalogBook[]; items?: HomeRowItem[] }
    | { status: 'error'; message: string };
</script>

<script lang="ts">
  /**
   * One Home row (WP7b): a title with its book count, "See all" and a horizontally scrolling strip of book
   * cards (the Library's cards: blur, status, progress, "Uploaded"). WP19b: a mincho
   * heading with a gold rule; Continue reading shows its first book large ("hero") with a
   * Continue button. E-ink plain: no scroll snapping, animation or transitions; 48 px
   * controls.
   */
  import CoverImage from '$lib/components/library/cover-image.svelte';
  import LibraryBookCard from '$lib/components/library/library-book-card.svelte';
  import LibraryGroupCard from '$lib/components/library/library-group-card.svelte';
  import ViewedGroupMenu from '$lib/components/library/viewed-group-menu.svelte';
  import { pagePath } from '$lib/data/env';
  import { STRIP_COVER_MAX, coverSize } from '$lib/library/cover-size';
  import { formatBookCharCount } from '$lib/library/char-counts';
  import { authorHref, bookDetailsHref, plural, seriesNumber } from '$lib/library/format';
  import { libraryCoverSize$ } from '$lib/library/settings';
  import type { BookState } from '$lib/sync/book-state';
  import { createEventDispatcher } from 'svelte';

  export let title: string;
  export let href: string | null = null;
  export let view: HomeRowView;
  /** How many books the list "See all" opens has; null until counted (or if it can't be). */
  export let count: number | null = null;
  export let emptyText = 'Nothing here yet.';
  /** What the count counts (a mixed row: "items"). */
  export let countWords: [string, string] = ['book', 'books'];
  export let thumbnailUrl: (book: CatalogBook) => string;
  export let stateOf: (book: CatalogBook) => BookState | undefined;
  export let progressOf: (book: CatalogBook) => string | null;
  /** WP19b: 0-1 while part-read (the bar under a cover). */
  export let fractionOf: (book: CatalogBook) => number | null = () => null;
  export let blurredOf: (book: CatalogBook) => boolean;
  export let onDevice: Set<string>;
  /** Season 2 Phase 9: books whose audio is downloaded here. */
  export let audioOnDevice: Set<string> = new Set();
  export let infoLine = true;
  /** WP19b: show the first book large (Continue reading). */
  export let hero = false;
  /** Recently viewed: each card's ⋮ menu offers Remove from Recently viewed. */
  export let forgettable = false;
  /** Next in your series: each card's ⋮ menu offers Hide this series. */
  export let seriesHideable = false;
  /** The hero's progress (100% included) and time left, or null when nothing is known. */
  export let heroProgressOf: (book: CatalogBook) => {
    fraction: number;
    /** Characters read and the book's count, when the count is known. */
    chars: { read: number; total: number } | null;
    /** English library part G: the same for a book counted in words. */
    words?: { read: number; total: number } | null;
    timeLeft: string | null;
  } | null = () => null;

  const dispatch = createEventDispatcher<{
    open: CatalogBook;
    reveal: CatalogBook;
    state: CatalogBook;
    collect: CatalogBook;
    remove: CatalogBook;
    forget: CatalogBook;
    hideSeries: CatalogBook;
    forgetGroup: HomeRowItem;
    revealGroup: HomeRowItem;
    retry: void;
  }>();

  // Never wider than the old slider's largest: one cover a row is for grids, not strips.
  $: size = Math.min(STRIP_COVER_MAX, coverSize($libraryCoverSize$));
  $: books = view.status === 'ok' ? view.books : [];
  $: items = view.status === 'ok' ? (view.items ?? null) : null;
  $: heroBook = hero && books.length ? books[0] : null;
  $: strip = heroBook ? books.slice(1) : books;
  $: heroProgress = heroBook ? heroProgressOf(heroBook) : null;
  $: heroInfo = heroBook
    ? [
        heroBook.series?.name ?? '',
        seriesNumber(heroBook),
        // The progress line shows the count when it is known.
        heroProgress?.chars ? '' : formatBookCharCount(heroBook)
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  $: heroProgressParts = heroProgress
    ? [
        heroProgress.words
          ? `${heroProgress.words.read.toLocaleString('en')} / ${heroProgress.words.total.toLocaleString('en')} words`
          : heroProgress.chars
            ? `${heroProgress.chars.read.toLocaleString('en')} / ${heroProgress.chars.total.toLocaleString('en')} chars`
            : '',
        `${Math.floor(heroProgress.fraction * 100)}%`,
        heroProgress.timeLeft ? `${heroProgress.timeLeft} left` : ''
      ].filter(Boolean)
    : [];

  function openHero() {
    if (!heroBook) return;
    if (blurredOf(heroBook)) dispatch('reveal', heroBook);
    else dispatch('open', heroBook);
  }
</script>

<section class="pb-6" data-testid="home-row" data-row-title={title}>
  <div class="flex items-center gap-4 pb-3">
    <!-- A long title shortens before the count does. -->
    <div class="flex min-w-0 items-baseline gap-2.5">
      <h2 class="min-w-0 truncate font-mincho text-xl font-bold sm:text-2xl">{title}</h2>
      {#if count !== null}
        <span
          class="shrink-0 whitespace-nowrap text-sm tabular-nums text-c-muted"
          data-testid="home-row-count">{plural(count, countWords[0], countWords[1])}</span
        >
      {/if}
    </div>
    <span class="c-section-rule" />
    {#if href}
      <a class="c-link flex min-h-[3rem] shrink-0 items-center text-sm" {href}>See all</a>
    {/if}
  </div>
  {#if view.status === 'loading'}
    <p class="py-4 text-sm text-c-muted">Loading…</p>
  {:else if view.status === 'error'}
    <div class="flex flex-wrap items-center gap-3 py-2 text-sm" role="alert">
      <span>{view.message}</span>
      <button class="c-btn c-btn-secondary" on:click={() => dispatch('retry')}>Retry</button>
    </div>
  {:else if (items ?? view.books).length === 0}
    <p class="py-2 text-sm text-c-muted">{emptyText}</p>
  {:else}
    {#if heroBook}
      <div class="c-hero mb-4 flex max-w-2xl gap-4 rounded p-4" data-testid="home-hero">
        <button
          class="c-cover c-focus aspect-[2/3] w-24 shrink-0 self-start overflow-hidden rounded-sm sm:w-28"
          aria-label={heroBook.title}
          on:click={openHero}
        >
          <CoverImage src={thumbnailUrl(heroBook)} blurred={blurredOf(heroBook)} />
        </button>
        <div class="flex min-w-0 grow flex-col gap-1.5">
          <a
            class="c-focus line-clamp-2 font-mincho text-lg font-bold leading-snug hover:underline"
            href={bookDetailsHref(pagePath, heroBook.id)}
            data-testid="home-hero-title"
          >
            {heroBook.title}
          </a>
          <div class="truncate text-sm">
            {#each heroBook.authors as author, i (i)}<a
                class="c-link"
                href={authorHref(pagePath, author.name)}>{author.name}</a
              >{i < heroBook.authors.length - 1 ? ', ' : ''}{/each}
          </div>
          {#if heroInfo}
            <p class="truncate text-sm text-c-muted" data-testid="home-hero-info">{heroInfo}</p>
          {/if}
          {#if heroProgress}
            <div class="c-progress mt-1 h-1.5 max-w-xs overflow-hidden rounded-full bg-c-track">
              <div
                class="h-full bg-c-fill"
                style="width: {Math.round(heroProgress.fraction * 100)}%"
              />
            </div>
            <!-- Each part stays whole; a line breaks only between parts (2026-12-22). -->
            <p class="text-xs text-c-muted" data-testid="home-hero-progress">
              {#each heroProgressParts as part, i (i)}{i ? ' · ' : ''}<span
                  class="whitespace-nowrap">{part}</span
                >{/each}
            </p>
          {/if}
          <div class="mt-auto pt-1">
            <button
              class="c-btn c-btn-primary"
              data-testid="home-hero-continue"
              on:click={openHero}
            >
              Continue reading
            </button>
          </div>
        </div>
      </div>
    {/if}
    {#if items}
      <ul
        class="c-strip grid grid-flow-col gap-4 pb-2 {size
          ? ''
          : 'auto-cols-[7rem] sm:auto-cols-[8.5rem]'}"
        style={size ? `grid-auto-columns: ${size}px` : undefined}
        data-testid="home-row-books"
      >
        {#each items as item (item.key)}
          {#if item.book}
            <LibraryBookCard
              book={item.book}
              thumbnailUrl={thumbnailUrl(item.book)}
              state={stateOf(item.book)}
              progress={progressOf(item.book)}
              progressFraction={fractionOf(item.book)}
              blurred={blurredOf(item.book)}
              onDevice={onDevice.has(item.book.id)}
              audioOnDevice={audioOnDevice.has(item.book.id)}
              {infoLine}
              on:open={(ev) => dispatch('open', ev.detail)}
              on:reveal={(ev) => dispatch('reveal', ev.detail)}
              on:state={(ev) => dispatch('state', ev.detail)}
              on:collect={(ev) => dispatch('collect', ev.detail)}
              on:remove={(ev) => dispatch('remove', ev.detail)}
              {forgettable}
              on:forget={(ev) => dispatch('forget', ev.detail)}
            />
          {:else if item.group}
            <LibraryGroupCard
              group={item.group}
              href={item.href}
              tiles={item.tiles}
              readCount={item.readCount}
              kindLabel={item.kindLabel}
              {infoLine}
              menu={forgettable}
              on:reveal={() => dispatch('revealGroup', item)}
            >
              <ViewedGroupMenu
                slot="menu"
                title={item.group.name ?? ''}
                on:forget={() => dispatch('forgetGroup', item)}
              />
            </LibraryGroupCard>
          {/if}
        {/each}
      </ul>
    {:else if strip.length}
      <!-- WP19a: the Library's cover size, else the automatic widths. -->
      <ul
        class="c-strip grid grid-flow-col gap-4 pb-2 {size
          ? ''
          : 'auto-cols-[7rem] sm:auto-cols-[8.5rem]'}"
        style={size ? `grid-auto-columns: ${size}px` : undefined}
        data-testid="home-row-books"
      >
        {#each strip as book (book.id)}
          <LibraryBookCard
            {book}
            thumbnailUrl={thumbnailUrl(book)}
            state={stateOf(book)}
            progress={progressOf(book)}
            progressFraction={fractionOf(book)}
            blurred={blurredOf(book)}
            onDevice={onDevice.has(book.id)}
            audioOnDevice={audioOnDevice.has(book.id)}
            {infoLine}
            on:open={(ev) => dispatch('open', ev.detail)}
            on:reveal={(ev) => dispatch('reveal', ev.detail)}
            on:state={(ev) => dispatch('state', ev.detail)}
            on:collect={(ev) => dispatch('collect', ev.detail)}
            on:remove={(ev) => dispatch('remove', ev.detail)}
            {forgettable}
            on:forget={(ev) => dispatch('forget', ev.detail)}
            {seriesHideable}
            on:hideSeries={(ev) => dispatch('hideSeries', ev.detail)}
          />
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .c-hero {
    background-color: var(--c-raised);
    border: var(--c-border-width) solid var(--c-line);
  }

  /* Room for the covers' hover lift inside the scrolling strip. */
  .c-strip {
    padding-top: 6px;
  }
</style>
