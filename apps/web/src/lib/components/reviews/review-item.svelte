<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One review in the reviews panel (2026-12-02, docs/design/book-reviews.md): who and when,
   * Amazon's stars and title, the text (long ones fold), ★ナイス or ♥ favourites, and a link to
   * the review on its site. A spoiler (the site's flag, or the writer's own ネタバレ) is blurred
   * until tapped while `mode` is 'blur'; Natively's marked parts are blurred inline the same way.
   * The text is plain page text, so Yomitan works on it.
   */
  import type { BookReview, ReviewSite } from '$lib/library/api';
  import { reviewUrl, SITE_NAMES, spoilerWord, wholeSpoiler } from '$lib/reviews/reviews';
  import type { ReviewSpoilers } from '$lib/reviews/settings';

  export let site: ReviewSite;
  export let siteId: string;
  export let review: BookReview;
  export let mode: ReviewSpoilers;
  export let highlight = false;

  const LONG = 360;

  let revealed = false;
  let expanded = false;
  let shownParts = new Set<number>();

  $: blurred = mode === 'blur' && !revealed && wholeSpoiler(review);
  $: long = review.text.length > LONG;
  $: stars = review.stars ?? 0;

  function showPart(i: number) {
    shownParts = new Set([...shownParts, i]);
  }
</script>

<article
  class="c-rv"
  class:c-rv-on={highlight}
  data-review-id={review.id}
  data-testid="review-item"
>
  <div class="flex items-baseline justify-between gap-3 text-xs text-c-muted">
    {#if site === 'amazon_jp' && review.stars}
      <span class="c-rv-stars" aria-label="{stars} out of 5 stars"
        >{'★'.repeat(stars)}<span class="c-rv-off">{'★'.repeat(5 - stars)}</span></span
      >
    {:else}
      <b class="truncate text-sm font-semibold text-c-ink">{review.author ?? ''}</b>
    {/if}
    <span class="shrink-0"
      >{#if site === 'goodreads' && review.stars}<span
          class="c-rv-stars"
          aria-label="{stars} out of 5 stars"
          >{'★'.repeat(stars)}<span class="c-rv-off">{'★'.repeat(5 - stars)}</span></span
        >{review.date ? ' · ' : ''}{/if}{review.date ?? ''}{#if review.verified}{review.date
          ? ' · '
          : ''}Amazonで購入{/if}</span
    >
  </div>
  {#if review.title}<h4 class="mt-1.5 text-sm font-semibold">{review.title}</h4>{/if}

  <div class="relative">
    {#if blurred}
      <p class="c-rv-text c-rv-blur" aria-hidden="true">{review.text}</p>
      <div class="absolute inset-0 flex items-center justify-center">
        <button
          type="button"
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={() => (revealed = true)}
          data-testid="review-reveal"
        >
          {#if site === 'goodreads'}{review.spoiler === 'self' ? 'Says it has spoilers' : 'Spoiler'}
            · Tap to show{:else}{review.spoiler === 'self' ? 'Says ネタバレ' : 'ネタバレ'} · Tap to show{/if}
        </button>
      </div>
    {:else if review.parts && review.parts.length}
      <p class="c-rv-text" class:c-rv-fold={long && !expanded}>
        {#each review.parts as part, i (i)}{#if part.spoiler && mode === 'blur' && !shownParts.has(i)}<button
              type="button"
              class="c-rv-part"
              title="A spoiler: tap to show"
              aria-label="A spoiler: tap to show"
              on:click={() => showPart(i)}>{part.text}</button
            >{:else}<span>{part.text}</span>{/if}{/each}
      </p>
    {:else}
      <p class="c-rv-text" class:c-rv-fold={long && !expanded}>{review.text}</p>
    {/if}
  </div>
  {#if long && !blurred}
    <button
      type="button"
      class="c-btn c-btn-ghost c-btn-sm -ml-2 mt-1"
      aria-expanded={expanded}
      on:click={() => (expanded = !expanded)}>{expanded ? 'Less' : 'More'}</button
    >
  {/if}

  <div class="mt-2 flex items-center justify-between gap-3 text-xs text-c-muted">
    <span>
      {#if site === 'goodreads'}<span class="c-rv-nice"
          >{review.favorites ?? 0} like{review.favorites === 1 ? '' : 's'}</span
        >
      {:else if review.nice !== null}<span class="c-rv-nice">★{review.nice} ナイス</span>
      {:else if review.favorites !== null}<span class="c-rv-nice">♥ {review.favorites}</span>
      {:else if site === 'amazon_jp' && review.author}{review.author}{/if}
    </span>
    <a
      class="text-c-link"
      href={reviewUrl(site, siteId, review)}
      target="_blank"
      rel="noopener noreferrer">On {SITE_NAMES[site]} ↗</a
    >
  </div>
</article>

<style>
  .c-rv {
    border-bottom: var(--c-border-width, 1px) solid var(--c-line);
    padding: 0.75rem 0;
  }

  .c-rv-on {
    background: var(--c-tint);
    margin-inline: -0.75rem;
    padding-inline: 0.75rem;
    border-radius: 10px;
  }

  .c-rv-text {
    margin-top: 0.375rem;
    font-size: 0.9rem;
    line-height: 1.75;
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  .c-rv-fold {
    display: -webkit-box;
    -webkit-line-clamp: 6;
    line-clamp: 6;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .c-rv-blur {
    filter: blur(6px);
    user-select: none;
    max-height: 7.5rem;
    overflow: hidden;
  }

  .c-rv-part {
    filter: blur(5px);
    background: var(--c-tint);
    border-radius: 4px;
    cursor: pointer;
    font: inherit;
    text-align: inherit;
    color: inherit;
    display: inline;
    padding: 0;
    border: 0;
  }

  .c-rv-stars,
  .c-rv-nice {
    color: var(--c-gold);
    font-weight: 600;
    letter-spacing: 0.05em;
  }

  .c-rv-off {
    opacity: 0.3;
  }

  :global(html.eink) .c-rv-blur,
  :global(html.eink) .c-rv-part {
    filter: none;
    color: transparent;
    background: var(--c-line);
  }
</style>
