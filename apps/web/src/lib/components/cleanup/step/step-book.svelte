<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A book as every list and question draws it (the prototype's `.bk`): the cover (the real
   * picture, or "No cover yet" for a file that is not in the library), the title, small grey
   * lines, and "Open in the library" at the end of the last line when there is somewhere to go.
   * With `card` it is a list row of its own (`.lrow2`), with what the slot holds under it.
   */
  import BookCover from './book-cover.svelte';
  import type { AudioCoverRef } from './step-types';

  export let title: string;
  export let lines: string[] = [];
  /** Small links at the end of a line (a book's store pages), by the line's place in `lines`. */
  export let lineLinks: { label: string; url: string }[][] = [];
  export let library: string | null = null;
  export let calibreId: number | null = null;
  export let audio: AudioCoverRef | null = null;
  export let href: string | null = null;
  export let linkLabel = 'Open in the library';
  /** A bordered row of its own. */
  export let card = false;
  export let testid = '';

  $: shown = lines
    .map((text, i) => ({ text, links: lineLinks[i] ?? [] }))
    .filter((l) => l.text || l.links.length);
</script>

<div class:bk-card={card} data-testid={testid || undefined}>
  <div class="bk">
    {#if audio}
      <BookCover {audio} />
    {:else if library && calibreId}
      <BookCover {library} {calibreId} />
    {:else}
      <BookCover none />
    {/if}
    <div class="bk-tx">
      <b>{title}</b>
      {#each shown as line, i}
        <small
          >{line.text}{#each line.links as l, k (l.url)}{line.text || k ? ' · ' : ''}<a
              class="c-link"
              href={l.url}
              target="_blank"
              rel="noreferrer">{l.label}</a
            >{/each}{#if href && i === shown.length - 1}
            · <a class="c-link" {href} target="_blank" rel="noopener">{linkLabel}</a>{/if}</small
        >
      {/each}
      {#if href && !shown.length}
        <small><a class="c-link" {href} target="_blank" rel="noopener">{linkLabel}</a></small>
      {/if}
      <slot name="lines" />
    </div>
  </div>
  {#if $$slots.default}<div class="bk-acts"><slot /></div>{/if}
</div>

<style>
  .bk {
    display: flex;
    gap: 10px;
    min-width: 0;
  }
  .bk-tx {
    min-width: 0;
  }
  b {
    display: block;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    color: var(--c-muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .bk-card {
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    background: var(--c-raised);
  }
  .bk-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 10px;
  }
</style>
