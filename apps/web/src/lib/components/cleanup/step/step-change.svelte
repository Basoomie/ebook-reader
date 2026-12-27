<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One change of one book (the prototype's `.chg`): the book at the left; at the right the
   * field, the old value struck through → the new one in bold, and where the new value came
   * from. Without `old` and `now` the right side is one sentence (`text`), as a check's row
   * has. Buttons (Right / Wrong, Apply / Keep as is) go in the slot.
   */
  import StepBook from './step-book.svelte';
  import type { BookRef } from './step-types';

  export let book: BookRef;
  /** The field's name, or the row's small heading ("What the step decided"). */
  export let field: string;
  /** The value before; null: none shown. */
  export let old: string | null = null;
  /** The value after. */
  export let now: string | null = null;
  /** A word before the new value when there is no old one ("Was: "). */
  export let lead = '';
  /** One sentence in place of old → new. */
  export let text = '';
  /** Where the value came from. */
  export let source = '';
  export let testid = '';
</script>

<div class="cg" data-testid={testid || undefined}>
  <StepBook
    title={book.title}
    lines={book.lines ?? []}
    library={book.library ?? null}
    calibreId={book.calibreId ?? null}
    audio={book.audio ?? null}
    href={book.href ?? null}
    linkLabel={book.linkLabel ?? 'Open in the library'}
  />
  <div class="cg-ch">
    <span class="cg-f">{field}</span>
    <span class="cg-ba">
      {#if text}{text}{:else}{#if old !== null}<s>{old}</s> →
        {/if}{lead}<b>{now ?? ''}</b>{/if}
    </span>
    {#if source}<small>{source}</small>{/if}
    {#if $$slots.default}<span class="cg-acts"><slot /></span>{/if}
  </div>
</div>

<style>
  .cg {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
    gap: 12px;
    align-items: center;
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    background: var(--c-raised);
  }
  @media (max-width: 560px) {
    .cg {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .cg-f {
    display: block;
    color: var(--c-label);
    font-size: 12px;
    font-weight: 600;
  }
  .cg-ba {
    display: block;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  s {
    color: var(--c-muted);
  }
  small {
    color: var(--c-muted);
    font-size: 12px;
  }
  .cg-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 6px;
  }
</style>
