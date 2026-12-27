<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part D1: a picture pair's pages side by side, so a pair is decided by looking (the
   * prototype's ghost button “Show the pages” on a picture pair's card): the
   * covers, the pages each copy has that the other lacks (up to 4 each), and a page from the
   * middle. Loaded when shown; each picture a small JPEG cut by the server.
   */
  import { onDestroy } from 'svelte';
  import type { CleanupApi, Stage3Pair } from '$lib/cleanup/cleanup-api';

  export let api: CleanupApi;
  export let pair: Stage3Pair;

  interface Cell {
    side: 'a' | 'b';
    at: number;
    label: string;
    url: string | null;
    failed: boolean;
  }

  let open = false;
  let cells: Cell[] = [];
  const urls: string[] = [];

  function plan(): Cell[] {
    const pic = pair.pictures!;
    const out: Cell[] = [];
    const add = (side: 'a' | 'b', at: number, label: string) => {
      if (at >= 0 && !out.some((c) => c.side === side && c.at === at))
        out.push({ side, at, label, url: null, failed: false });
    };
    add('a', 0, 'Left: first picture');
    add('b', 0, 'Right: first picture');
    for (const at of pic.present.unmatchedA.slice(0, 4))
      add('a', at, `Left only: picture ${at + 1}`);
    for (const at of pic.present.unmatchedB.slice(0, 4))
      add('b', at, `Right only: picture ${at + 1}`);
    const midA = Math.floor(pic.same.pagesA / 2);
    const midB = Math.floor(pic.same.pagesB / 2);
    add('a', midA, `Left: picture ${midA + 1}`);
    add('b', midB, `Right: picture ${midB + 1}`);
    return out;
  }

  async function show() {
    open = true;
    cells = plan();
    for (const c of cells) {
      try {
        c.url = await api.stage3PairPage(pair.id, c.side, c.at);
        urls.push(c.url);
      } catch {
        c.failed = true;
      }
      cells = [...cells];
    }
  }

  onDestroy(() => {
    for (const u of urls) URL.revokeObjectURL(u);
  });
</script>

{#if !open}
  <button class="c-btn c-btn-ghost c-btn-sm" data-testid="cleanup-pair-pages-show" on:click={show}
    >Show the pages</button
  >
{:else}
  <div class="pp" data-testid="cleanup-pair-pages">
    {#each cells as c (c.side + c.at)}
      <figure>
        {#if c.url}
          <img src={c.url} alt={c.label} />
        {:else}
          <div class="pp-wait">{c.failed ? 'Couldn’t be read' : 'Loading…'}</div>
        {/if}
        <figcaption>{c.label}</figcaption>
      </figure>
    {/each}
  </div>
{/if}

<style>
  .pp {
    display: flex;
    flex: 1 0 100%;
    flex-wrap: wrap;
    gap: 8px;
  }
  figure {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    width: 112px;
  }
  img {
    width: 100%;
    max-height: 160px;
    object-fit: contain;
  }
  .pp-wait {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 160px;
    color: var(--c-muted);
    font-size: 12px;
  }
  figcaption {
    color: var(--c-muted);
    font-size: 12px;
  }
</style>
