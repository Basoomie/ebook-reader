<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * What stops or holds a step, at the top of its panel. "stop" stays until the user acts (its
   * action goes in the slot); "held" lifts by itself when its check passes.
   */
  export let kind: 'stop' | 'held' = 'stop';
  export let text: string;
  export let testid = '';
</script>

<div
  class="sn is-{kind}"
  role={kind === 'stop' ? 'alert' : undefined}
  data-testid={testid || undefined}
>
  <div>
    <b>{kind === 'stop' ? 'Stopped until you act' : 'Held by a check'}</b>
    <span>{text}</span>
  </div>
  {#if $$slots.default}<div class="sn-acts"><slot /></div>{/if}
</div>

<style>
  .sn {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    border: var(--c-border-width) solid var(--c-line-strong);
    border-radius: 10px;
    padding: 0.7rem 0.9rem;
    background: var(--c-raised);
  }
  .sn.is-stop {
    border-color: var(--c-danger);
  }
  .sn > div:first-child {
    display: flex;
    flex: 1 1 16rem;
    flex-direction: column;
    gap: 0.15rem;
    min-width: 0;
  }
  span {
    color: var(--c-muted);
    font-size: 0.875rem;
  }
  .sn-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
</style>
