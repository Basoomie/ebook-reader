<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A card of one or more books with the reason under them (the prototype's `.pair`): two books
   * side by side under small headings ("New file" / "The book you have", "Removed copy" /
   * "Stays", "Left" / "Right"), or one book alone; then the sentence saying why, and what the
   * slot holds (buttons). On a phone the books stack.
   */
  import StepBook from './step-book.svelte';
  import type { BookSide } from './step-types';

  export let sides: BookSide[];
  /** The reason; `lead` is its bold first words ("A better copy"). */
  export let why = '';
  export let lead = '';
  export let testid = '';
</script>

<div class="pr" data-testid={testid || undefined}>
  <div class="pr-books" class:is-one={sides.length < 2}>
    {#each sides as s}
      <div>
        {#if s.side}<div class="pr-side">{s.side}</div>{/if}
        <StepBook
          title={s.title}
          lines={s.lines ?? []}
          lineLinks={s.lineLinks ?? []}
          library={s.library ?? null}
          calibreId={s.calibreId ?? null}
          audio={s.audio ?? null}
          href={s.href ?? null}
          linkLabel={s.linkLabel ?? 'Open in the library'}
        />
      </div>
    {/each}
  </div>
  {#if why || lead || $$slots.why}
    <p class="pr-why">
      {#if lead}<b>{lead}</b>{' '}{/if}<slot name="why">{why}</slot>
    </p>
  {/if}
  {#if $$slots.default}<div class="pr-acts"><slot /></div>{/if}
</div>

<style>
  .pr {
    margin-bottom: 10px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px;
    background: var(--c-raised);
  }
  .pr-books {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 12px;
  }
  .pr-books.is-one {
    grid-template-columns: minmax(0, 1fr);
  }
  @media (max-width: 520px) {
    .pr-books {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .pr-why {
    margin: 10px 0;
    color: var(--c-muted);
    font-size: 13px;
  }
  .pr-why b {
    color: var(--c-ink);
  }
  .pr-why:last-child {
    margin-bottom: 0;
  }
  .pr-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
</style>
