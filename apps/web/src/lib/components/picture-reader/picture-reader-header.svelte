<script lang="ts">
  /**
   * The picture reader's top bar (docs/design/picture-reader.md 5.2): built from the same
   * per-device list as the text reader's (`readerToolbar`, lib/reader-toolbar/), with the
   * same buttons, tooltips, order and menu. Entries that make no sense for pictures (the
   * text's look, search, highlights, the pacer, read-aloud, the reading point, the scroll
   * speed) do not show. The text reader's own header component is not used or changed.
   */
  import { browser } from '$app/environment';
  import { faBookmark as farBookmark } from '@fortawesome/free-regular-svg-icons';
  import { faBookmark as fasBookmark } from '@fortawesome/free-solid-svg-icons';
  import Popover from '$lib/components/popover/popover.svelte';
  import { baseHeaderClasses, baseIconClasses } from '$lib/css-classes';
  import { readerToolbar$ } from '$lib/data/store';
  import { dummyFn, isOnOldUrl } from '$lib/functions/utils';
  import {
    DOMAIN_HINT,
    MENU_ICON,
    MENU_TITLE,
    SAVE_PLACE_LABEL,
    SAVE_PLACE_TITLE,
    STATISTICS,
    TOOLBAR_ACTIONS,
    type HeaderEvent,
    type ToolbarAction
  } from '$lib/reader-toolbar/toolbar-entries';
  import { resolveTopBar, visibleTopBar, type TopId } from '$lib/reader-toolbar/toolbar-layout';
  import type { Placement } from '@popperjs/core';
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';

  export let hasChapterData: boolean;
  export let showFullscreenButton: boolean;
  /** The page shown is the saved place. */
  export let isBookmarkScreen: boolean;
  export let hasBookmarkData: boolean;
  /** The book is in the library catalog, so it has a status. */
  export let hasBookState = false;
  /** The book's pages are read: the overview of all pages can open. */
  export let hasPages = false;
  /** The book's pages have text (package 2): the search can open. */
  /** The book has text to search: the text of its pages, or pages of words. */
  export let canSearch = false;
  /** Enrich last Anki card can run (the book's pages have text; package 4). */
  export let canEnrich = false;

  const dispatch = createEventDispatcher<Record<HeaderEvent, void>>();

  interface MenuItem {
    key: string;
    label: string;
    title: string;
    event: HeaderEvent;
  }

  $: isOldUrl = browser && isOnOldUrl(window);
  $: statistics = isOldUrl ? DOMAIN_HINT : STATISTICS;

  /** The picture reader's own tooltips where the text reader's would be wrong here. */
  const TITLES: Partial<Record<TopId, { label: string; title: string }>> = {
    jump: { label: 'Jump to page', title: 'Jump to a page' },
    toc: { label: 'Contents and bookmarks', title: 'Chapters and bookmarks' },
    images: { label: 'All pages', title: 'All pages of this book, small' },
    search: { label: 'Search', title: 'Search the text of this book’s pages' },
    appearance: {
      label: 'Appearance',
      title: 'Page view: one or two pages, strip, zoom, the look'
    },
    otherReader: {
      label: 'Open in the text reader',
      title: 'Open this book in the text reader, from now on'
    }
  };

  let availability: Record<TopId, boolean>;
  $: availability = {
    toc: hasChapterData,
    appearance: true,
    search: canSearch,
    notes: false,
    jumpBackForward: false,
    returnMarker: false,
    speed: false,
    gap: true,
    images: hasPages,
    jump: true,
    addBookmark: true,
    pacer: false,
    readAloud: false,
    shortcuts: false,
    fullscreen: showFullscreenButton,
    settings: true,
    home: true,
    menu: true,
    savePlace: true,
    returnToSaved: hasBookmarkData,
    readingPoint: false,
    completeBook: true,
    statistics: true,
    ankiEnrich: canEnrich,
    bookStatus: hasBookState,
    addToCollection: hasBookState,
    zen: true,
    library: true,
    otherReader: hasBookState
  };

  $: visible = visibleTopBar(resolveTopBar($readerToolbar$), (id) => availability[id]);
  $: barIds = visible.bar;

  function act(id: TopId): ToolbarAction {
    const action = TOOLBAR_ACTIONS[id] as ToolbarAction;
    return { ...action, ...(TITLES[id] ?? {}) };
  }

  function menuItemsFor(id: TopId, stats: ToolbarAction): MenuItem[] {
    if (id === 'savePlace') {
      return [
        { key: id, label: SAVE_PLACE_LABEL, title: SAVE_PLACE_TITLE, event: 'bookmarkClick' }
      ];
    }
    if (id === 'statistics') return [{ key: id, ...stats }];
    return TOOLBAR_ACTIONS[id] ? [{ key: id, ...act(id) }] : [];
  }

  $: menuItems = visible.menu.flatMap((id) => menuItemsFor(id, statistics));

  // As in the text reader: the menu opens towards the middle of the screen.
  let menuPlacement: Placement = 'bottom-end';
  $: menuPlacement = barIds.indexOf('menu') >= barIds.length / 2 ? 'bottom-end' : 'bottom-start';

  let menuButton: HTMLElement | undefined;
  let menuPopover: Popover | undefined;

  function runMenuItem(event: HeaderEvent) {
    dispatch(event);
    menuPopover?.toggleOpen();
  }
</script>

<div class="flex bg-gray-700 px-4 md:px-8 {baseHeaderClasses}" data-testid="picture-reader-bar">
  <div class="header-icons -mx-4 flex min-w-0 flex-1 overflow-x-auto xl:-mx-3">
    {#each barIds as id (id)}
      {#if id === 'gap'}
        <div class="header-gap" aria-hidden="true" data-toolbar-id="gap" />
      {:else if id === 'savePlace'}
        <div
          tabindex="0"
          role="button"
          title={SAVE_PLACE_TITLE}
          class={baseIconClasses}
          data-toolbar-id="savePlace"
          on:click={() => dispatch('bookmarkClick')}
          on:keyup={dummyFn}
        >
          <Fa icon={isBookmarkScreen ? fasBookmark : farBookmark} />
        </div>
      {:else if id === 'menu'}
        <div
          tabindex="0"
          role="button"
          title={MENU_TITLE}
          aria-label="Menu"
          class={baseIconClasses}
          data-popover
          data-toolbar-id="menu"
          bind:this={menuButton}
          on:click={() => menuPopover?.toggleOpen(menuButton)}
          on:keyup={dummyFn}
        >
          <Fa icon={MENU_ICON} />
        </div>
      {:else if id === 'statistics'}
        <div
          tabindex="0"
          role="button"
          title={statistics.title}
          class={baseIconClasses}
          data-toolbar-id="statistics"
          on:click={() => dispatch(statistics.event)}
          on:keyup={dummyFn}
        >
          <Fa icon={statistics.icon} />
        </div>
      {:else if TOOLBAR_ACTIONS[id]}
        <div
          tabindex="0"
          role="button"
          title={act(id).title}
          class={baseIconClasses}
          data-toolbar-id={id}
          on:click={() => dispatch(act(id).event)}
          on:keyup={dummyFn}
        >
          <Fa icon={act(id).icon} />
        </div>
      {/if}
    {/each}
  </div>

  <!-- Outside the scrolling row, which would clip it (as in the text reader). -->
  <div class="absolute left-0 top-0 h-0 w-0">
    {#if barIds.includes('menu')}
      {#key menuPlacement}
        <Popover
          placement={menuPlacement}
          fallbackPlacements={[]}
          yOffset={0}
          bind:this={menuPopover}
        >
          <div
            class="w-40 overflow-y-auto bg-gray-700 md:w-32"
            style="max-height: calc(100vh - 4rem); max-height: calc(100dvh - 4rem)"
            data-testid="reader-toolbar-menu"
            slot="content"
          >
            {#each menuItems as item (item.key)}
              <div
                tabindex="0"
                role="button"
                class="px-4 py-2 text-sm hover:bg-white hover:text-gray-700"
                title={item.title}
                data-toolbar-menu-item={item.key}
                on:click={() => runMenuItem(item.event)}
                on:keyup={dummyFn}
              >
                {item.label}
              </div>
            {/each}
          </div>
        </Popover>
      {/key}
    {/if}
  </div>
</div>

<style>
  .header-icons {
    scrollbar-width: none;
  }

  .header-icons::-webkit-scrollbar {
    display: none;
  }

  .header-icons > div {
    flex-shrink: 0;
  }

  .header-icons > .header-gap {
    flex: 1 1 0;
    min-width: 0;
  }
</style>
