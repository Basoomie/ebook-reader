<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Season 2 Phase 12: Settings > Anki, "Sentence audio read by TTS": where the voice for books
   * without an audiobook is chosen. The choice itself is in Settings > Audiobooks, "Default
   * voice per language" (one place for every use of the voice; it was here until 2026-12-24).
   */
  import SettingRow from '$lib/components/settings/setting-row.svelte';
  import { pagePath } from '$lib/data/env';
  import { settingsTabHref } from '$lib/settings/settings-tab';
</script>

<SettingRow id="anki-pc-audio" layout="stack" testid="anki-pc-audio">
  <a
    class="c-link inline-flex min-h-[2.75rem] items-center"
    href="{settingsTabHref(pagePath, 'Audiobooks')}#s-audio-default-voices"
    data-testid="anki-pc-audio-link">Choose the voice in Settings > Audiobooks</a
  >
</SettingRow>
