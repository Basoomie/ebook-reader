<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Set by theme X", with Edit theme: beside a font or size the active theme sets, which is
   * changed only in the theme (docs/design/reader-languages.md, decision D).
   */
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import SettingsCustomTheme from '$lib/components/settings/settings-custom-theme.svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import type { ThemeLookKey } from '$lib/reader-language/theme-look';

  export let theme: string;
  /** What to name as set; none for a note beside the one setting it is about. */
  export let keys: ThemeLookKey[] = [];
  export let existingThemes: ToggleOption<string>[];
  /** The language it is about: the theme's window opens on it. */
  export let language = '';

  const NAMES: Record<ThemeLookKey, string> = {
    fontFamilyGroupOne: 'font',
    fontFamilyGroupTwo: 'second font',
    fontSize: 'size'
  };

  function edit() {
    dialogManager.dialogs$.next([
      {
        component: SettingsCustomTheme,
        // Above the Appearance panel (z 55).
        props: { selectedTheme: theme, existingThemes, language, zIndex: 60 }
      }
    ]);
  }
</script>

<div class="flex flex-wrap items-center justify-between gap-2" data-testid="set-by-theme">
  <span class="min-w-0 break-words text-sm">
    Set by theme {theme}{keys.length ? `: ${keys.map((key) => NAMES[key]).join(', ')}` : ''}
  </span>
  <button type="button" class="c-btn c-btn-secondary c-btn-sm" on:click={edit}>Edit theme</button>
</div>
