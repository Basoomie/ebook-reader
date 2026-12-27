<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The list "Checked on the labeled books" (the prototype's `gate` list): what is checked, how
   * often the step got it right, the bar it needs, and whether it passes. `heads` renames the
   * columns for a check that counts other things; extra columns of a row go in `more`.
   */
  import StepHint from './step/step-hint.svelte';

  export let rows: {
    label: string;
    right: string;
    bar: string;
    /** null: not measured, no mark. */
    ok: boolean | null;
    more?: string[];
  }[];
  export let heads: string[] = ['What is checked', 'Right', 'Needs at least'];
  /** The sentence over the table; '' for none. */
  export let hint =
    'Labeled books are books whose right answers were checked by hand. Before this step may write a field, it must get that field right on them at least as often as the bar says.';
  export let testid = '';
</script>

{#if hint}<StepHint>{hint}</StepHint>{/if}
<div class="gt-w" data-testid={testid || undefined}>
  <table class="gt">
    <tr>
      {#each heads as h}<th>{h}</th>{/each}
      <th></th>
    </tr>
    {#each rows as row (row.label)}
      <tr>
        <td>{row.label}</td>
        <td>{row.right}</td>
        <td>{row.bar}</td>
        {#each row.more ?? [] as cell}<td>{cell}</td>{/each}
        <td class={row.ok === null ? '' : row.ok ? 'gt-ok' : 'gt-bad'}>
          {row.ok === null ? '' : row.ok ? '✓ passes' : '✗ held back'}
        </td>
      </tr>
    {/each}
  </table>
</div>

<style>
  .gt-w {
    overflow-x: auto;
  }
  .gt {
    border-collapse: collapse;
    width: 100%;
    font-size: 14px;
  }
  .gt td,
  .gt th {
    border-bottom: var(--c-border-width) solid var(--c-line);
    padding: 8px 6px;
    text-align: left;
    vertical-align: top;
  }
  .gt th {
    color: var(--c-muted);
    font-size: 13px;
    font-weight: 500;
  }
  .gt-ok {
    color: var(--c-ok);
    white-space: nowrap;
  }
  .gt-bad {
    color: var(--c-danger);
    white-space: nowrap;
  }
</style>
