<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Library › Reviews › Reading reviews (2026-12-02, docs/design/book-reviews.md): the
   * library server's settings. How many of 読書メーター's newest reviews a book's read takes (up
   * to: a book with fewer reads them all; used the next time its reviews are read), reading ahead
   * for the books you're reading, next in your series or in a collection (with its bar), and how
   * many books have reviews kept.
   *
   * "What readers say" (2026-12-06): the AI summaries of the reviews: on for books opened in the
   * panel, and for the read-ahead list (by batch) with its bar; the model and the thresholds.
   */
  import { onDestroy, onMount } from 'svelte';
  import { getLibraryStore } from '$lib/library/library-db';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import { LibraryApi, type ReviewsProgressAnswer, type ReviewSettings } from '$lib/library/api';
  import { pagePath } from '$lib/data/env';
  import { GOODREADS_SWITCH_HREF, goodreadsOffText, SITE_NAMES } from '$lib/reviews/reviews';
  import SettingChoice from './setting-choice.svelte';
  import SettingSwitch from './setting-switch.svelte';

  const PAGE_CHOICES = [
    { id: '1', text: '40' },
    { id: '3', text: '120' },
    { id: '5', text: '200' },
    { id: '10', text: '400' },
    { id: '0', text: 'All' }
  ];

  let api: LibraryApi | null = null;
  let progress: ReviewsProgressAnswer | null = null;
  let loadError = '';
  let saveError = '';
  let timer: ReturnType<typeof setInterval> | undefined;
  let pages = '1';
  let ahead = true;
  let aheadEnglish = false;
  let rsOn = true;
  let rsAhead = true;
  let rsModel = '';
  let rsMin = 8;
  let rsNew = 5;

  async function load(first = false) {
    if (!api) return;
    try {
      progress = await api.reviewsProgress();
      if (first) {
        pages = String(progress.settings.bookmeterPages);
        ahead = progress.settings.readAhead;
        aheadEnglish = progress.settings.readAheadEnglish;
        rsOn = progress.settings.readersSay;
        rsAhead = progress.settings.readersSayAhead;
        rsModel = progress.settings.readersSayModel;
        rsMin = progress.settings.readersSayMinReviews;
        rsNew = progress.settings.readersSayRewriteNew;
      }
      loadError = '';
    } catch (err) {
      loadError = `Reviews can't be shown: ${(err as Error).message}. They need the library server.`;
    }
  }

  onMount(async () => {
    const c = await getLibraryStore().getConnection();
    if (!c) {
      loadError = 'Connect this device to the library server to see the reviews’ settings.';
      return;
    }
    const t = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
    api = new LibraryApi(c.serverUrl, c.token, t);
    await load(true);
    timer = setInterval(() => void load(), 10_000);
  });
  onDestroy(() => clearInterval(timer));

  async function save(patch: Partial<ReviewSettings>) {
    if (!api) return;
    saveError = '';
    try {
      await api.saveReviewSettings(patch);
      await load();
    } catch (err) {
      saveError = `Not saved: ${(err as Error).message}`;
    }
  }

  $: fraction = progress && progress.listed ? Math.min(1, progress.fresh / progress.listed) : 1;
  $: fractionEnglish =
    progress && progress.listedEnglish
      ? Math.min(1, progress.freshEnglish / progress.listedEnglish)
      : 1;
  $: rs = progress?.readersSay ?? null;
  $: rsFraction = rs && rs.listed ? Math.min(1, rs.done / rs.listed) : 1;

  function saveNumber(key: 'readersSayMinReviews' | 'readersSayRewriteNew', v: number) {
    if (!Number.isFinite(v) || v < 1) return;
    void save({ [key]: Math.round(v) });
  }
  const fmt = (n: number) => n.toLocaleString('en-US');
  const siteName = (site: string) => (SITE_NAMES as Record<string, string>)[site] ?? site;
</script>

<div class="space-y-4" data-testid="reviews-server-settings">
  {#if loadError}
    <p class="text-sm text-c-muted">{loadError}</p>
  {:else if !progress}
    <p class="text-sm text-c-muted">Loading…</p>
  {:else}
    <p class="text-sm" data-testid="reviews-kept">
      {Object.entries(progress.sets)
        .map(([site, n]) => `${siteName(site)} ${fmt(n)}`)
        .join(' · ') || 'No reviews kept yet.'}
    </p>
    <div class="space-y-1.5">
      <span class="text-sm" id="reviews-pages-label">Reviews read from 読書メーター</span>
      <SettingChoice
        options={PAGE_CHOICES}
        bind:value={pages}
        labelledby="reviews-pages-label"
        testid="reviews-pages"
        on:change={(e) => void save({ bookmeterPages: Number(e.detail) })}
      />
      <p class="text-xs text-c-muted">
        Up to this many of the newest; a book with fewer reads all of them. The panel shows the 10
        with the most ナイス. 40 covers the whole list for about 75 % of the library’s books, 200
        about 90 %, All every review (the biggest lists take minutes, behind the cleanup). Used the
        next time a book’s reviews are read.
      </p>
    </div>
    <div class="space-y-1.5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm" id="reviews-ahead-label">Read ahead</span>
        <SettingSwitch
          bind:checked={ahead}
          labelledby="reviews-ahead-label"
          testid="reviews-ahead"
          on:change={(e) => void save({ readAhead: e.detail })}
        />
      </div>
      <p class="text-xs text-c-muted">
        読書メーター reviews of the books you’re reading, next in your series or in a collection,
        read before you open them (behind the cleanup).
      </p>
      {#if progress.aheadOn && progress.listed}
        <div
          class="flex flex-wrap justify-between gap-2 text-sm"
          data-testid="reviews-ahead-progress"
        >
          <span>{fmt(progress.fresh)} of {fmt(progress.listed)} books read</span>
          {#if progress.waiting}<span class="text-c-muted">{fmt(progress.waiting)} waiting</span
            >{/if}
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label="Reading reviews ahead"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(fraction * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {fraction * 100}%" />
        </div>
      {/if}
    </div>
    <div class="space-y-1.5">
      <div class="flex items-center justify-between gap-3">
        <span class="text-sm" id="reviews-ahead-en-label">Read ahead: English books</span>
        <SettingSwitch
          bind:checked={aheadEnglish}
          labelledby="reviews-ahead-en-label"
          testid="reviews-ahead-english"
          on:change={(e) => void save({ readAheadEnglish: e.detail })}
        />
      </div>
      <p class="text-xs text-c-muted">
        Goodreads reviews of the same English books, read ahead behind the cleanup. Goodreads pages
        are asked only while Store ratings also fetch Goodreads and Amazon US (Book page › Store
        ratings); until then English books show the reviews already on the library server.
      </p>
      {#if progress.aheadEnglishOn && goodreadsOffText(progress.goodreadsOff)}
        <p class="text-sm" data-testid="reviews-goodreads-off">
          {goodreadsOffText(progress.goodreadsOff)}
          <a class="underline" href="{pagePath}{GOODREADS_SWITCH_HREF}">Open Store ratings</a>
        </p>
      {/if}
      {#if progress.aheadEnglishOn && progress.listedEnglish}
        <div
          class="flex flex-wrap justify-between gap-2 text-sm"
          data-testid="reviews-ahead-english-progress"
        >
          <span>{fmt(progress.freshEnglish)} of {fmt(progress.listedEnglish)} books read</span>
        </div>
        <div
          class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
          role="progressbar"
          aria-label="Reading English reviews ahead"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(fractionEnglish * 100)}
        >
          <div class="h-full bg-c-fill" style="width: {fractionEnglish * 100}%" />
        </div>
      {/if}
    </div>
    {#if rs}
      <div class="space-y-2" data-testid="readers-say-server">
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm" id="rs-on-label">What readers say (AI)</span>
          <SettingSwitch
            bind:checked={rsOn}
            labelledby="rs-on-label"
            testid="readers-say-on"
            on:change={(e) => void save({ readersSay: e.detail })}
          />
        </div>
        <p class="text-xs text-c-muted">
          A short AI summary of a book’s spoiler-free reviews, written when you open its reviews
          (about 20 seconds, about $0.06 a book), checked point by point. It counts toward the
          monthly AI limit (Settings › AI).
        </p>
        {#if rsOn}
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm" id="rs-ahead-label">Also write them ahead</span>
            <SettingSwitch
              bind:checked={rsAhead}
              labelledby="rs-ahead-label"
              testid="readers-say-ahead"
              on:change={(e) => void save({ readersSayAhead: e.detail })}
            />
          </div>
          <p class="text-xs text-c-muted">
            For the books read ahead above, by batch at half the price, once their reviews are read.
          </p>
          {#if rs.on && rs.listed}
            <div
              class="flex flex-wrap justify-between gap-2 text-sm"
              data-testid="readers-say-progress"
            >
              <span>{fmt(rs.done)} of {fmt(rs.listed)} books written</span>
              {#if rs.wait}<span class="text-c-muted">Waiting: {rs.wait}</span
                >{:else if rs.open}<span class="text-c-muted">{fmt(rs.open)} being written</span
                >{/if}
            </div>
            <div
              class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
              role="progressbar"
              aria-label="Writing review summaries ahead"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.floor(rsFraction * 100)}
            >
              <div class="h-full bg-c-fill" style="width: {rsFraction * 100}%" />
            </div>
          {/if}
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Model</span>
            <select
              class="c-input max-w-[14rem]"
              bind:value={rsModel}
              data-testid="readers-say-model"
              on:change={() => void save({ readersSayModel: rsModel })}
            >
              {#each progress.models.includes(rsModel) ? progress.models : [rsModel, ...progress.models] as m (m)}
                <option value={m}>{m}</option>
              {/each}
            </select>
          </label>
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Reviews a book needs</span>
            <input
              class="c-input w-20"
              type="number"
              min="1"
              max="100"
              bind:value={rsMin}
              data-testid="readers-say-min"
              on:change={() => saveNumber('readersSayMinReviews', rsMin)}
            />
          </label>
          <label class="flex items-center justify-between gap-3 text-sm">
            <span>Written again after new reviews</span>
            <input
              class="c-input w-20"
              type="number"
              min="1"
              max="100"
              bind:value={rsNew}
              data-testid="readers-say-new"
              on:change={() => saveNumber('readersSayRewriteNew', rsNew)}
            />
          </label>
          <p class="text-xs text-c-muted">
            Spoiler-free reviews from 読書メーター and Amazon (or {progress.settings
              .readersSayMinBookmeter} from 読書メーター alone); fewer, and no summary is shown. A summary
            is written again after this many new reviews, or {progress.settings
              .readersSayRewriteShare} % more.
          </p>
        {/if}
      </div>
    {/if}
    {#if saveError}<p class="text-sm text-c-seal">{saveError}</p>{/if}
    {#if progress.lastError}<p class="text-xs text-c-muted">
        Last problem: {progress.lastError}
      </p>{/if}
  {/if}
</div>
