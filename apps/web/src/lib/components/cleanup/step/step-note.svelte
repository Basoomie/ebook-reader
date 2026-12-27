<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * What stops or holds a step, at the top of its panel (the prototype's `.stop` and `.held`).
   * "stop" stays until the user acts (its action goes in the slot); "held" lifts by itself when
   * its check passes. `title` replaces the usual first line (the page's own notes name the thing).
   */
  export let kind: 'stop' | 'held' = 'stop';
  export let text: string;
  export let title = '';
  export let testid = '';
</script>

<div
  class="sn is-{kind}"
  role={kind === 'stop' ? 'alert' : undefined}
  data-testid={testid || undefined}
>
  <div>
    <b>{title || (kind === 'stop' ? 'Stopped until you act' : 'Held by a check')}</b>
    {#if text || $$slots.text}<span><slot name="text">{text}</slot></span>{/if}
  </div>
  {#if $$slots.default}<div class="sn-acts"><slot /></div>{/if}
</div>

<style>
  .sn {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;
    border-radius: 10px;
    padding: 12px 14px;
  }
  .sn.is-stop {
    border: var(--c-border-width) solid var(--c-danger);
    background: color-mix(in srgb, var(--c-danger) 10%, var(--c-raised));
  }
  .sn.is-held {
    display: block;
    border: var(--c-border-width) solid var(--c-line-strong);
    background: var(--c-raised);
  }
  .sn > div:first-child {
    flex: 1 1 320px;
    min-width: 0;
  }
  b {
    display: block;
  }
  .is-stop b {
    color: var(--c-danger);
  }
  span {
    color: var(--c-muted);
    font-size: 14px;
  }
  .sn-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
