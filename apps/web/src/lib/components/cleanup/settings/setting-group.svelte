<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One group of the cleanup's Settings tab: its name, what it is for, and its settings. Only
   * the chosen group is shown (every group while searching); the others stay on the page,
   * hidden, so a link to a setting inside one can open it and one Save sends them all.
   */
  import { setContext } from 'svelte';

  export let key: string;
  export let name: string;
  export let intro: string;
  export let shown: boolean;
  /** Words of the intro that are a link (Settings › AI), with where it goes. */
  export let link: { text: string; href: string; testid?: string } | undefined = undefined;

  $: at = link ? intro.indexOf(link.text) : -1;

  // A setting is also found by its group's name (setting-row.svelte).
  setContext('cleanup-settings-group', name);
</script>

<section
  class="cs-group"
  data-group={key}
  hidden={!shown}
  aria-label={name}
  data-testid="cleanup-settings-group-{key}"
>
  <h3 class="cs-title">{name}</h3>
  <p class="cs-intro">
    {#if link && at >= 0}{intro.slice(0, at)}<a href={link.href} data-testid={link.testid}
        >{link.text}</a
      >{intro.slice(at + link.text.length)}{:else}{intro}{/if}
  </p>
  <slot />
</section>
