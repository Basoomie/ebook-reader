<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** "Can it be trusted?" (the prototype's `.chk`): a green ✓ or an amber ! and the check in words. */
  export let ok: boolean;
  export let text: string;
</script>

<p class="sc" class:is-warn={!ok}>
  <b aria-hidden="true">{ok ? '✓' : '!'}</b>
  <span>{text}</span>
</p>

<style>
  .sc {
    display: flex;
    gap: 8px;
    margin: 0;
    font-size: 14px;
  }
  b {
    flex: none;
    color: var(--c-ok);
  }
  .is-warn b {
    color: var(--c-warn);
  }
</style>
