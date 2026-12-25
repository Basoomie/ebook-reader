<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** No model reads this language yet: what needs one, and where to add it. */
  import { pagePath } from '$lib/data/env';
  import { settingsTabHref } from '$lib/settings/settings-tab';

  export let language: string;
</script>

<div class="c-notice mt-2 text-sm" role="alert" data-testid="no-voice-model">
  <p>
    No voice model for {language} yet. Read aloud, audiobooks made on the PC and Anki sentence audio
    need one.
  </p>
  <a class="c-link" href="{settingsTabHref(pagePath, 'Audiobooks')}#s-audio-models">
    Add a model in Settings › Audiobooks
  </a>
</div>
