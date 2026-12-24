<script lang="ts">
  /**
   * What to copy from another device: each language on its own, the theme, and in Settings ›
   * Data everything else (the user, 2026-12-22: "the copy from device should allow
   * granularity"; rules in lib/sync/copy-groups.ts). Nothing is ticked at first. Used by the
   * reader's Appearance panel and Settings › Data. E-ink plain.
   */
  import InlineConfirm from '$lib/components/confirm/inline-confirm.svelte';
  import { availableFontNames } from '$lib/data/fonts';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import { languageLabel, storedLooks } from '$lib/reader-language/language-looks';
  import type { DeviceSettings } from '$lib/sync/copy-device-settings';
  import {
    copyGroups,
    copyQuestion,
    namesOf,
    planCopy,
    type CopyGroup,
    type CopyGroupId
  } from '$lib/sync/copy-groups';

  export let device: DeviceSettings;
  export let deviceName: string;
  /** Settings › Data: this device's other settings can be copied too. */
  export let everything = false;

  let groups: CopyGroup[] | undefined;
  let ticked: CopyGroupId[] = [];
  let screen: string[] = [];
  let asking = false;
  let busy = false;
  let message = '';
  let latest = 0;

  $: show(device, $customFontNames$);

  /** What this device has at this moment: another tab may have changed it. */
  const target = () => ({
    fonts: availableFontNames($customFontNames$),
    looks: storedLooks(),
    // The whole screen: a computer's window may be small only for now.
    page: {
      width: Math.max(window.innerWidth, window.screen.width),
      height: Math.max(window.innerHeight, window.screen.height)
    }
  });

  async function show(from: DeviceSettings, _fonts: unknown) {
    const mine = ++latest;
    const { readsTheSame } = await import('$lib/sync/apply-device-settings');
    if (mine !== latest) return;
    groups = copyGroups(from.values, { ...target(), same: readsTheSame }, everything);
    const open = groups.filter(changes);
    ticked = ticked.filter((id) => open.some((g) => g.id === id));
    screen = screen.filter((l) => open.some((g) => g.language === l));
  }

  const changes = (g: CopyGroup) => g.differs || g.screenDiffers;
  const toggled = <T,>(list: T[], item: T) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  function tick(group: CopyGroup) {
    const { language } = group;
    ticked = toggled(ticked, group.id);
    asking = false;
    if (!language) return;
    // Only its sizes differ: ticking the language means those.
    if (!ticked.includes(group.id)) screen = screen.filter((l) => l !== language);
    else if (!group.differs) screen = [...screen, language];
  }

  $: open = (groups ?? []).filter(changes);
  $: chosen = open.filter((g) => ticked.includes(g.id));
  $: all =
    everything &&
    open.length > 1 &&
    chosen.length === open.length &&
    open.every((g) => !g.screenDiffers || screen.includes(g.language));
  $: names = namesOf(chosen, all);

  function tickAll() {
    asking = false;
    ticked = open.map((g) => g.id);
    screen = open.filter((g) => g.screenDiffers).map((g) => g.language);
  }

  const marginNote = ({ tooWide }: CopyGroup) =>
    tooWide
      ? `Its page margin (${tooWide}) leaves too little room for the text here: yours stays.`
      : '';

  function fontNote({ missingFonts }: CopyGroup) {
    const names = missingFonts.join(', ');
    return missingFonts.length > 1
      ? `${names} are not on this device: your fonts stay.`
      : `${names} is not on this device: your font stays.`;
  }

  async function copy() {
    busy = true;
    try {
      const { applyDeviceSettings } = await import('$lib/sync/apply-device-settings');
      const { apply } = planCopy(
        device.values,
        chosen.map((g) => g.id),
        screen,
        target()
      );
      const done = `Copied ${names} from ${deviceName}.${
        ticked.includes('other') ? ' Enter the AnkiConnect key again in Settings › Anki.' : ''
      }`;
      applyDeviceSettings(apply);
      ticked = [];
      screen = [];
      message = done;
      await show(device, null);
    } catch (error) {
      message = `Could not copy: ${(error as Error)?.message ?? error}`;
    } finally {
      busy = false;
      asking = false;
    }
  }
</script>

{#if groups}
  <div
    class="mt-2 flex flex-col gap-2"
    role="group"
    aria-label="What to copy"
    data-testid="copy-groups"
  >
    {#each groups as group (group.id)}
      <label class="flex min-h-[2.5rem] items-center gap-3" class:opacity-70={!changes(group)}>
        <input
          type="checkbox"
          checked={ticked.includes(group.id)}
          disabled={busy || !changes(group)}
          data-testid="copy-{group.id}"
          on:change={() => tick(group)}
        />
        <span>
          <span class="block">{group.language ? `${group.label} books` : group.label}</span>
          {#if !changes(group)}
            <span class="block text-sm">The same here already.</span>
          {:else if group.id === 'pages'}
            <span class="block text-sm">Light and dark too, and pages or scroll.</span>
          {:else if group.id === 'other'}
            <span class="block text-sm">Everything that isn’t above, E-ink and Zen mode too.</span>
          {:else if !group.differs}
            <span class="block text-sm">Only size, margins, text limit or columns differ.</span>
          {/if}
          {#if group.uses && changes(group)}
            <span class="block text-sm"
              >Uses the settings of {languageLabel(group.uses)} books.</span
            >
          {/if}
          {#if group.tooWide && !group.differs}
            <span class="block text-sm">{marginNote(group)}</span>
          {/if}
          {#if group.missingFonts.length}
            <span class="block text-sm">{fontNote(group)}</span>
          {/if}
        </span>
      </label>
      {#if group.language && group.differs && group.screenDiffers && ticked.includes(group.id)}
        <label class="ml-8 flex min-h-[2.5rem] items-center gap-3">
          <input
            type="checkbox"
            checked={screen.includes(group.language)}
            disabled={busy}
            data-testid="copy-screen-{group.language}"
            on:change={() => {
              asking = false;
              screen = toggled(screen, group.language);
            }}
          />
          <span>
            <span class="block">Size, margins, text limit and columns too</span>
            <span class="block text-sm">
              They were set for that device’s screen.
              {marginNote(group)}
            </span>
          </span>
        </label>
      {/if}
    {/each}

    {#if device.values.languageLooks === undefined}
      <p class="text-sm" data-testid="copy-languages-later">
        Its other languages can be copied after you open the reader on it once more.
      </p>
    {/if}

    {#if asking && chosen.length}
      <InlineConfirm
        {...copyQuestion(deviceName, names, chosen, screen)}
        {busy}
        testid="copy-confirm"
        confirmTestid="copy-confirm-button"
        on:confirm={copy}
        on:cancel={() => (asking = false)}
      />
    {:else if open.length}
      <div class="mt-1 flex flex-wrap gap-2">
        <button
          type="button"
          class="c-btn c-btn-secondary"
          disabled={busy || !chosen.length}
          data-testid="copy-button"
          on:click={() => {
            message = '';
            asking = true;
          }}
        >
          {chosen.length ? `Copy ${names}` : 'Tick what to copy'}
        </button>
        {#if everything && open.length > 1 && !all}
          <button
            type="button"
            class="c-btn c-btn-ghost"
            disabled={busy}
            data-testid="copy-tick-all"
            on:click={tickAll}
          >
            Tick everything
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}
{#if message}
  <p class="mt-2" role="status" data-testid="copy-message">{message}</p>
{/if}
