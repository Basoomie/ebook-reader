<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One link of "More direct links" as a list row: the library's book with its cover, the site,
   * "(none) → the store's id", where the link came from, and the store's page. `decided`: a row of
   * the user's check, whose slot holds Right / Wrong.
   */
  import { linkChange, linkSpotRow, type LinkItem } from '$lib/cleanup/links-text';
  import LinkChange from './cleanup-link-change.svelte';

  export let m: LinkItem;
  export let library: string | null = null;
  export let decided = false;
  export let testid = 'links-item';
</script>

<LinkChange row={decided ? linkSpotRow(m, library) : linkChange(m, library)} {decided} {testid}>
  <slot />
</LinkChange>
