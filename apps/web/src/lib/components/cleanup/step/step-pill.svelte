<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** A state word with a dot (the prototype's `.pill`): green "Done", amber "Partly done", red "Failed", blue "Being written", plain "Undone". */
  export let tone: '' | 'ok' | 'warn' | 'bad' | 'run' = '';
</script>

<span class="pl is-{tone || 'plain'}"><slot /></span>

<style>
  .pl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border-radius: 99px;
    padding: 2px 10px;
    background: var(--c-tint);
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
  }
  .pl::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
  }
  .is-ok {
    color: var(--c-ok);
  }
  .is-warn {
    color: var(--c-warn);
  }
  .is-bad {
    color: var(--c-danger);
  }
  .is-run {
    color: var(--c-link);
  }
</style>
