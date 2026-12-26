<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** "Can it be trusted?": one line saying whether the step's check passes, in words. */
  export let ok: boolean;
  export let text: string;
</script>

<p class="sc" class:is-warn={!ok}>
  <span class="sc-ic" aria-hidden="true">{ok ? '✓' : '!'}</span>
  <span>{text}</span>
</p>

<style>
  .sc {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
  }
  .sc-ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.4rem;
    height: 1.4rem;
    border-radius: 999px;
    background: var(--c-sel-bg);
    color: var(--c-sel-ink);
    font-size: 0.8rem;
    font-weight: 700;
  }
  .is-warn .sc-ic {
    background: var(--c-danger);
    color: var(--c-danger-ink);
  }
</style>
