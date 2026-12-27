<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One match of "More Bookmeter matches" as a list row: the library's book with its cover, the
   * store links the match adds ("(none) → the ids"), the 読書メーター listing it found with how it
   * was found (the rules, the AI check with each model's answer, the second search), and the
   * listing's page. `decided`: a row of the user's check, whose slot holds Right / Wrong.
   */
  import { matchChange, matchSpotRow, type BookmeterMatch } from '$lib/cleanup/bookmeter-text';
  import LinkChange from './cleanup-link-change.svelte';

  export let m: BookmeterMatch;
  export let library: string | null = null;
  export let decided = false;
  export let testid = 'bookmeter-match';
</script>

<LinkChange row={decided ? matchSpotRow(m, library) : matchChange(m, library)} {decided} {testid}>
  <slot />
</LinkChange>
