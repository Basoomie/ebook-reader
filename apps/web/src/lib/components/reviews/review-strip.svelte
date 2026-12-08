<script context="module" lang="ts">
  /** Measures once laid out and whenever the row's size changes. */
  function measureOnMount(node: HTMLElement, fn: () => void) {
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fn()) : null;
    ro?.observe(node);
    requestAnimationFrame(() => fn());
    return { destroy: () => ro?.disconnect() };
  }
</script>

<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The review strip under the description (2026-12-02, docs/design/book-reviews.md, mockups A,
   * B, F): off by default (per device: the first source's best, or every source in turn with its
   * name on each card). Never a spoiler. Swiped on touch, arrows with a mouse, a page at a time
   * without animation on E-ink. A card, or See all, opens the reviews panel.
   */
  import { createEventDispatcher } from 'svelte';
  import type { BookReviewsAnswer, ReviewSite } from '$lib/library/api';
  import { SITE_NAMES, stripCards } from '$lib/reviews/reviews';
  import {
    reviewOrder,
    reviewSources$,
    reviewSourcesEnglish$,
    reviewStrip$
  } from '$lib/reviews/settings';

  export let answer: BookReviewsAnswer | null;

  const dispatch = createEventDispatcher<{
    open: { site: ReviewSite | null; id: string | null };
  }>();

  $: cards = stripCards(
    answer,
    reviewOrder($reviewSources$, $reviewSourcesEnglish$),
    $reviewStrip$
  );
  $: every = $reviewStrip$ === 'every';
  $: firstSite = cards[0]?.site ?? null;

  let row: HTMLDivElement;
  let atStart = true;
  let atEnd = false;
  let page = 0;
  let pages = 1;

  function measure() {
    if (!row) return;
    atStart = row.scrollLeft <= 2;
    atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 2;
    pages = Math.max(1, Math.round(row.scrollWidth / Math.max(1, row.clientWidth)));
    page = Math.min(pages - 1, Math.round(row.scrollLeft / Math.max(1, row.clientWidth)));
  }

  function turn(dir: 1 | -1) {
    if (!row) return;
    const eink = document.documentElement.classList.contains('eink');
    row.scrollBy({ left: dir * row.clientWidth, behavior: eink ? 'auto' : 'smooth' });
  }

  function stars(n: number | null) {
    const k = Math.max(0, Math.min(5, n ?? 0));
    return { on: '★'.repeat(k), off: '★'.repeat(5 - k) };
  }
</script>

{#if cards.length}
  <section class="c-rstrip mt-6" aria-labelledby="details-reviews" data-testid="review-strip">
    <div class="flex items-baseline justify-between gap-3">
      <h2 id="details-reviews" class="flex min-w-0 items-baseline gap-3">
        <!-- Never shrunk (the phone heading wrapped 感想 a character a line); the source
             note gives way: cut short, and left out on phones. -->
        <span class="shrink-0 whitespace-nowrap font-mincho text-lg font-bold text-c-label"
          >感想</span
        >
        <span class="shrink-0 whitespace-nowrap text-sm text-c-muted">Reviews</span>
        {#if !every && firstSite}
          <span class="hidden min-w-0 truncate text-xs text-c-muted sm:inline"
            >from {SITE_NAMES[firstSite]}{firstSite === 'bookmeter' ? ' · most ナイス' : ''}</span
          >
        {/if}
      </h2>
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm shrink-0"
        data-testid="review-strip-all"
        on:click={() => dispatch('open', { site: every ? null : firstSite, id: null })}
        >See all ›</button
      >
    </div>
    <div class="relative mt-3">
      <div
        class="c-rcards"
        bind:this={row}
        on:scroll={measure}
        use:measureOnMount={measure}
        role="list"
      >
        {#each cards as c (c.site + c.review.id)}
          <div role="listitem" class="c-rcard-item">
            <button
              type="button"
              class="c-rcard"
              data-testid="review-card"
              on:click={() => dispatch('open', { site: c.site, id: c.review.id })}
            >
              <span class="flex items-center justify-between gap-2">
                {#if c.review.nice !== null}<span class="c-rcard-mark">★{c.review.nice} ナイス</span
                  >
                {:else if c.review.stars !== null}<span class="c-rcard-mark"
                    >{stars(c.review.stars).on}<span class="opacity-30"
                      >{stars(c.review.stars).off}</span
                    ></span
                  >
                {:else if c.review.favorites !== null}<span class="c-rcard-mark"
                    >♥ {c.review.favorites}</span
                  >{:else}<span />{/if}
                {#if every}<span class="c-rcard-badge">{SITE_NAMES[c.site]}</span>{/if}
              </span>
              <span class="c-rcard-text"
                >{#if c.review.title}<b>{c.review.title}</b>　{/if}{c.review.text}</span
              >
              <span class="c-rcard-who">
                <b class="truncate">{c.review.author ?? ''}</b>
                <span class="shrink-0">{c.review.date ?? ''}</span>
              </span>
            </button>
          </div>
        {/each}
      </div>
      {#if !atStart}
        <button
          type="button"
          class="c-rarrow c-rarrow-l"
          aria-label="Earlier reviews"
          on:click={() => turn(-1)}>‹</button
        >
      {/if}
      {#if !atEnd}
        <button
          type="button"
          class="c-rarrow c-rarrow-r"
          aria-label="More reviews"
          on:click={() => turn(1)}>›</button
        >
      {/if}
    </div>
    {#if pages > 1}
      <div class="c-rdots" aria-hidden="true">
        {#each Array(pages) as _, i (i)}<span class:c-rdot-on={i === page} />{/each}
      </div>
    {/if}
  </section>
{/if}

<style>
  .c-rcards {
    display: flex;
    gap: 0.875rem;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    scrollbar-width: none;
    padding: 2px;
  }

  .c-rcards::-webkit-scrollbar {
    display: none;
  }

  .c-rcard-item {
    flex: 0 0 calc((100% - 1.75rem) / 3);
    scroll-snap-align: start;
    display: flex;
  }

  .c-rcard {
    flex: 1;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-height: 10.5rem;
    padding: 0.875rem 1rem 0.75rem;
    text-align: left;
    background: var(--c-raised);
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
    color: var(--c-ink);
  }

  .c-rcard:hover {
    border-color: var(--c-gold);
  }

  @media (max-width: 1023px) {
    .c-rcard-item {
      flex-basis: calc((100% - 0.875rem) / 2);
    }
  }

  @media (max-width: 599px) {
    .c-rcard-item {
      flex-basis: 86%;
    }
  }

  .c-rcard-mark {
    color: var(--c-gold);
    font-size: 0.8rem;
    font-weight: 600;
  }

  .c-rcard-badge {
    font-size: 0.7rem;
    padding: 0.1rem 0.45rem;
    border-radius: 6px;
    background: var(--c-count-bg);
    color: var(--c-muted);
    white-space: nowrap;
  }

  .c-rcard-text {
    font-size: 0.875rem;
    line-height: 1.7;
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }

  .c-rcard-who {
    margin-top: auto;
    display: flex;
    justify-content: space-between;
    gap: 0.5rem;
    padding-top: 0.5rem;
    border-top: var(--c-border-width, 1px) solid var(--c-line);
    font-size: 0.75rem;
    color: var(--c-muted);
  }

  .c-rcard-who b {
    color: var(--c-ink);
    font-weight: 600;
  }

  .c-rarrow {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 50%;
    background: var(--c-raised);
    border: var(--c-border-width, 1px) solid var(--c-line);
    box-shadow: 0 2px 8px rgb(0 0 0 / 12%);
    color: var(--c-ink);
    font-size: 1.1rem;
  }

  .c-rarrow-l {
    left: -1rem;
  }

  .c-rarrow-r {
    right: -1rem;
  }

  /* Touch: swiped, no arrows. */
  @media (hover: none) {
    .c-rarrow {
      display: none;
    }
  }

  .c-rdots {
    display: flex;
    justify-content: center;
    gap: 6px;
    margin-top: 0.625rem;
  }

  .c-rdots span {
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: var(--c-line-strong);
  }

  .c-rdots .c-rdot-on {
    width: 16px;
    background: var(--c-ink);
  }

  :global(html.eink) .c-rcards {
    scroll-snap-type: x mandatory;
    scroll-behavior: auto;
  }
</style>
