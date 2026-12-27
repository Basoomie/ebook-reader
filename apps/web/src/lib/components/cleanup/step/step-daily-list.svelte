<script lang="ts" generics="T">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "From the daily run", one of a step's lists: the rows the step keeps for the books each
   * daily run hands it, apart from the rows of its own look at every book. They are read by the
   * step's own list (`load`, with the server's `run=new`) and drawn by the step's own row (the
   * slot), a page at a time; `parts` are the step's lists, picked here with chips. The row has
   * no count: the server counts these only when the list is asked for. A server from before
   * this answers its usual rows without `run: 'new'`; they are never shown as the daily run's.
   */
  import StepChips from './step-chips.svelte';
  import StepList from './step-list.svelte';
  import StepPager from './step-pager.svelte';

  /** The step's lists, by the names its other rows have. */
  export let parts: { id: string; label: string }[];
  export let load: (
    part: string,
    offset: number,
    limit: number
  ) => Promise<{ total: number; items: T[]; run?: 'new' }>;
  export let keyOf: (item: T) => string;
  export let testid = '';
  export let pageSize = 20;

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface $$Slots {
    default: { item: T };
  }

  let part = parts[0]?.id ?? '';
  let cur: { part: string; total: number; items: T[]; offset: number } | null = null;
  /** The server is older than this page: it has no list of the daily run's rows. */
  let unknown = false;
  let error = '';
  let asked = 0;

  async function read(next: string, offset = 0) {
    const mine = ++asked;
    part = next;
    error = '';
    if (cur && cur.part !== next) cur = null;
    try {
      const r = await load(next, offset, pageSize);
      if (mine !== asked) return;
      if (r.run !== 'new') {
        unknown = true;
        return;
      }
      cur = { part: next, total: r.total, items: r.items, offset };
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }
</script>

<StepList
  name="From the daily run"
  sub="What this step found for the books the daily runs handed it, kept apart from its own look at every book."
  {testid}
  on:open={() => void read(part)}
>
  {#if parts.length > 1}
    <StepChips
      rows={[parts.map((p) => ({ id: p.id, label: p.label }))]}
      value={[part]}
      on:pick={(e) => void read(e.detail.id)}
    />
  {/if}
  {#if error}
    <p class="c-notice text-sm" role="alert">{error}</p>
  {:else if unknown}
    <p class="text-sm text-c-muted" data-testid={testid ? `${testid}-unknown` : undefined}>
      The library server is older than this page and can’t list these yet.
    </p>
  {:else if cur}
    <div data-testid={testid ? `${testid}-rows` : undefined}>
      {#each cur.items as item (keyOf(item))}
        <slot {item} />
      {:else}
        <p class="text-sm text-c-muted">Nothing here.</p>
      {/each}
    </div>
    <StepPager
      total={cur.total}
      offset={cur.offset}
      {pageSize}
      on:page={(e) => void read(part, e.detail)}
    />
  {:else}
    <p class="text-sm text-c-muted">Loading…</p>
  {/if}
</StepList>
