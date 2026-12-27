<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One book of "Bookmeter links" as a list row: the library's book with its cover, its saved
   * 読書メーター listing struck through and the listing most readers registered (or one sentence
   * where nothing changes), why, and both listings' pages. `decided`: a row of the user's check,
   * whose slot holds Right / Wrong.
   */
  import { listingChange, listingSpotRow, type ListingItem } from '$lib/cleanup/listings-text';
  import LinkChange from './cleanup-link-change.svelte';

  export let m: ListingItem;
  export let library: string | null = null;
  export let decided = false;
  export let testid = 'listings-item';
</script>

<LinkChange
  row={decided ? listingSpotRow(m, library) : listingChange(m, library)}
  {decided}
  {testid}
>
  <slot />
</LinkChange>
