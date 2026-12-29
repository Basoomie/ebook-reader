<script lang="ts">
  import { browser, version } from '$app/environment';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import type { AppUpdate } from '$lib/app-update/app-update';
  import AppUpdateNotice from '$lib/components/app-update-notice.svelte';
  import { staleBuild as getStaleBuild, watchStaleBuild } from '$lib/app-update/stale-build';
  import StaleBuildNotice from '$lib/components/stale-build-notice.svelte';
  import DomainHint from '$lib/components/domain-hint.svelte';
  import { basePath, clearConsoleOnReload } from '$lib/data/env';
  import { dialogManager, type Dialog } from '$lib/data/dialog-manager';
  import { fontFamilyGroupOne$ } from '$lib/reader-language/book-look';
  import { cssFontName } from '$lib/fonts/font-names';
  import {
    customThemes$,
    darkTheme$,
    einkMode$,
    followSystemTheme$,
    isOnline$,
    lightTheme$,
    theme$
  } from '$lib/data/store';
  import { startAppearanceEffects } from '$lib/data/appearance-effects';
  import {
    libraryDarkTheme$,
    libraryLightTheme$,
    libraryLook$,
    libraryThemes$
  } from '$lib/library/settings';
  import { isMobile, isMobile$ } from '$lib/functions/utils';
  import { startKeyboardInset } from '$lib/functions/on-screen-keyboard';
  import { MetaTags } from 'svelte-meta-tags';
  import { onMount } from 'svelte';
  import { afterNavigate } from '$app/navigation';
  // Sets the tags you added (the list this device last saw) when it loads: before any page.
  import { refreshUserTerms } from '$lib/library/user-terms';
  import '../app.scss';

  let path = '';
  let dialogs: Dialog[] = [];
  let appUpdate: AppUpdate | undefined;
  const staleBuild = getStaleBuild(version, base);

  $: if (browser) {
    isMobile$.next(isMobile(window));
  }

  /** A library theme of your own: its colours in one style element at the end of head. */
  function setLibraryCss(css: string | null) {
    let el = document.getElementById('library-theme');
    if (css === null) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement('style');
      el.id = 'library-theme';
      document.head.appendChild(el);
    }
    el.textContent = css;
  }

  // WP10d: follow the system light/dark setting, E-ink mode. App-wide.
  onMount(() => {
    try {
      return startAppearanceEffects(
        {
          theme: theme$,
          customThemes: customThemes$,
          followSystemTheme: followSystemTheme$,
          lightTheme: lightTheme$,
          darkTheme: darkTheme$,
          einkMode: einkMode$,
          libraryLook: libraryLook$,
          libraryThemes: libraryThemes$,
          libraryLightTheme: libraryLightTheme$,
          libraryDarkTheme: libraryDarkTheme$
        },
        window.matchMedia?.('(prefers-color-scheme: dark)'),
        document.documentElement,
        (message) => console.warn(message),
        setLibraryCss
      );
    } catch (error) {
      console.warn('Appearance: not started', error);
      return undefined;
    }
  });

  // The on-screen keyboard: sheets and reader panels sit on top of it (on-screen-keyboard.ts).
  onMount(() => {
    try {
      return startKeyboardInset(window);
    } catch (error) {
      console.warn('Keyboard inset: not started', error);
      return undefined;
    }
  });

  // The tags you added to "Tags you can pick" count as one tag under both their names
  // (user-terms.ts): the server's list is asked for once the app is open, and again after
  // leaving Settings, where the list is changed. A failure keeps the list as it was.
  onMount(() => {
    void refreshUserTerms();
  });
  afterNavigate(({ from }) => {
    if (from?.url.pathname.includes('/settings')) void refreshUserTerms();
  });

  // Server-synced custom fonts (WP13): registers the fonts saved on this device, then
  // downloads new ones. Loaded separately; a failure only leaves the bundled fonts.
  onMount(() => {
    import('$lib/fonts/server-fonts-browser')
      .then(({ startServerFonts }) => startServerFonts())
      .catch((error) => console.warn('Fonts: not started', error));
  });

  // English library part G: books on this device in a word language get their word count once,
  // in the background (never while the reader is open). Loaded separately; a failure only
  // leaves those books "Counting…".
  onMount(() => {
    import('$lib/library/device-word-counts')
      .then(({ startDeviceWordCounts }) => startDeviceWordCounts())
      .catch((error) => console.warn('Word counts: not started', error));
  });

  // Record sync (WP4) runs in the background. Loaded separately so that no
  // problem in it can affect the rest of the app.
  onMount(() => {
    import('$lib/sync/sync-service')
      .then(({ startSync }) => startSync())
      .catch((error) => console.warn('Sync: not started', error));
  });

  // Enrich while offline (Season 2 §3): sentence audio that waited is added to its card
  // once the library server answers again. Loaded separately; nothing is shown here.
  onMount(() => {
    import('$lib/anki/pending/pending-service')
      .then(({ startPendingClips }) => startPendingClips())
      .catch((error) => console.warn('Anki: waiting sentence audio not started', error));
  });

  // Offline app loading and the "New version available" notice (Season 2 §2): the
  // service worker is registered here (HTTPS only). Loaded separately; a failure
  // only means no notice.
  onMount(() => {
    let stopped = false;
    import('$lib/app-update/app-update')
      .then(({ startAppUpdate }) => {
        if (stopped) return;
        appUpdate = startAppUpdate(version, base);
      })
      .catch((error) => console.warn('App update: not started', error));
    return () => {
      stopped = true;
      appUpdate?.stop();
    };
  });

  // A page left open across a deploy: a part of the app it loads later is gone from
  // the server. Shown as "The app was updated. Reload to continue."
  onMount(() => watchStaleBuild(staleBuild));

  if (clearConsoleOnReload && import.meta.hot) {
    // eslint-disable-next-line no-console
    import.meta.hot.on('vite:beforeUpdate', () => console.clear());
  }

  function closeAllDialogs() {
    dialogManager.close();
  }

  dialogManager.dialogs$.subscribe((d) => {
    dialogs = d;
  });

  page.subscribe((p) => (path = p.url.pathname));
</script>

<svelte:window bind:online={$isOnline$} />

<MetaTags
  title="ッツ Ebook Reader"
  description="Online e-book reader that supports dictionary extensions like Yomitan"
  canonical="{basePath}{path !== '/' ? path : ''}"
  openGraph={{
    type: 'website',
    images: [
      {
        url: `${basePath}/icons/regular-icon@512x512.png`,
        width: 512,
        height: 512
      }
    ]
  }}
/>

<slot />

<!-- Dialogs draw their own frame (lib/components/modal/modal.svelte: backdrop, Esc, ✕, a
     click outside). A string is only a backdrop that blocks the page while the reader runs an
     action or a side menu is open; it never closes on a click. -->
{#each dialogs as dialog}
  {#if typeof dialog.component === 'string'}
    <div class="writing-horizontal-tb fixed inset-0 z-50 h-full w-full">
      <div class="tap-highlight-transparent absolute inset-0 bg-black/[.32]" />
      {@html dialog.component}
    </div>
  {:else}
    <svelte:component this={dialog.component} {...dialog.props} on:close={closeAllDialogs} />
  {/if}
{/each}

<span style={`font-family: ${cssFontName($fontFamilyGroupOne$ || 'Noto Serif JP')}`} />

<DomainHint />

{#if appUpdate}
  <AppUpdateNotice {appUpdate} />
{/if}

<StaleBuildNotice {staleBuild} />
