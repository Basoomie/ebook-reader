<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The table of "Daily runs" (the prototype's `SAFE.runs`): one row per run, newest first, with
   * "Report ›" on every run that is not working. The one table for Books and Audiobooks.
   */
  import { createEventDispatcher } from 'svelte';

  export let rows: {
    id: string;
    started: string;
    why: string;
    did: string;
    took: string;
    running: boolean;
  }[];
  /** The test id of each row. */
  export let rowTestid = '';

  const dispatch = createEventDispatcher<{ report: string }>();
</script>

<div class="rn-tw">
  <table class="rn-hist">
    <tr><th>Run</th><th>Started</th><th>Why it ran</th><th>What it did</th><th>Took</th><th /></tr>
    {#each rows as r (r.id)}
      <tr data-testid={rowTestid || undefined}>
        <td>{r.id}</td>
        <td>{r.started}</td>
        <td>{r.why}</td>
        <td>{r.did}</td>
        <td>{r.took}</td>
        <td>
          {#if !r.running}
            <button class="c-btn c-btn-ghost c-btn-sm" on:click={() => dispatch('report', r.id)}
              >Report ›</button
            >
          {/if}
        </td>
      </tr>
    {/each}
  </table>
</div>

<style>
  .rn-tw {
    overflow-x: auto;
  }
  .rn-hist {
    border-collapse: collapse;
    width: 100%;
    font-size: 14px;
  }
  .rn-hist td,
  .rn-hist th {
    border-bottom: var(--c-border-width, 1px) solid var(--c-line);
    padding: 8px 6px;
    text-align: left;
    vertical-align: top;
  }
  .rn-hist th {
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 500;
  }
  .rn-hist :global(.c-btn) {
    white-space: nowrap;
  }
  /* A phone: the table fits its panel, so “Report” is reached without scrolling sideways. */
  @media (max-width: 560px) {
    .rn-hist {
      font-size: 13px;
    }
    .rn-hist td,
    .rn-hist th {
      padding: 8px 3px;
      overflow-wrap: anywhere;
    }
    .rn-hist :global(.c-btn) {
      padding-inline: 6px;
    }
  }
</style>
