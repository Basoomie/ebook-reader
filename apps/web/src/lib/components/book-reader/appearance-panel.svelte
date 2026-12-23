<script lang="ts">
  /**
   * WP10e: appearance over the book, applied live: the settings of the language the book is
   * shown with, then those of every language. All are this device's own (as in Settings > Reader); the reader re-lays out or reopens itself in place
   * when one changes (routes/b/+page.svelte). Plain for e-ink: no transitions, 48 px bordered
   * controls, Esc or Close closes; reader keys are suspended while it is open.
   */
  import PanelDismiss from '$lib/components/modal/panel-dismiss.svelte';
  import { readerPanelSwipe, sheetSwipe } from '$lib/components/modal/sheet-swipe';
  import { createEventDispatcher, onMount } from 'svelte';
  import ThemeSetNote from '$lib/components/settings/theme-set-note.svelte';
  import ButtonToggleGroup from '$lib/components/button-toggle-group/button-toggle-group.svelte';
  import { optionsForToggle } from '$lib/components/button-toggle-group/toggle-option';
  import { availableFontNames } from '$lib/data/fonts';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import {
    customThemes$,
    darkTheme$,
    einkMode$,
    followSystemTheme$,
    lightTheme$,
    theme$,
    viewMode$
  } from '$lib/data/store';
  import {
    bookLook$,
    enableTextJustification$,
    firstDimensionMargin$,
    fontFamilyGroupOne$,
    fontFamilyGroupTwo$,
    fontSize$,
    furiganaStyle$,
    hideFurigana$,
    lineHeight$,
    secondDimensionMaxValue$,
    setByTheme$,
    textIndentation$,
    textMarginMode$,
    textMarginValue$,
    writingMode$
  } from '$lib/reader-language/book-look';
  import { languageLabel, startingLook, usableShowWith } from '$lib/reader-language/language-looks';
  import { languageFrom } from '$lib/reader-language/language-words';
  import { lookFonts, withCurrent } from '$lib/reader-language/look-fonts';
  import type { OpenedLanguage } from '$lib/reader-language/opened-language';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import { availableThemes } from '$lib/data/theme-option';
  import { ViewMode } from '$lib/data/view-mode';
  import { applyAppearanceValues } from './appearance-settings';
  import { planAppearanceCopy, type DeviceAppearance } from '$lib/sync/copy-device-settings';
  import { formatAge } from '$lib/sync/position-prompt';
  import InlineConfirm from '$lib/components/confirm/inline-confirm.svelte';
  import { copyLookCopy } from '$lib/confirm/confirm-copy';

  /** The open book's language and how it was decided; none while that isn't known. */
  export let opened: OpenedLanguage | undefined = undefined;
  /** Opens the book's language window. */
  export let changeLanguage: () => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();

  const box = 'c-input';
  // The shared buttons (app.scss): soft for actions, ghost for Close, square ones for − and +.
  const stepButton = 'c-btn c-btn-secondary c-btn-icon text-xl';
  const button = 'c-btn c-btn-secondary';
  const closeButton = 'c-btn c-btn-ghost -mr-2 px-3';

  let panelEl: HTMLElement;

  // On wide screens the panel leaves the start of the page visible: vertical text starts on
  // the right, so the panel docks on the left there.
  $: dockLeft = $writingMode$ === 'vertical-rl';

  // The font, second font and size the active theme sets: changed only in the theme.
  $: locked = $setByTheme$?.keys ?? [];

  // The settings shown are those of the language the book is shown with.
  $: japanese = $bookLook$.language === 'ja';

  const optionsForParagraphs = [
    { id: 'indent', text: 'Indent' },
    { id: 'space', text: 'Space' }
  ];
  const paragraphs$ = {
    subscribe: (run: (kind: string) => void) => {
      const watching = textMarginValue$.subscribe((v) => run(v > 0 ? 'space' : 'indent'));
      return () => watching.unsubscribe();
    },
    set: setParagraphs
  };

  function setParagraphs(kind: string) {
    if (kind === (textMarginValue$.getValue() > 0 ? 'space' : 'indent')) return;
    textIndentation$.next(kind === 'indent' ? startingLook().textIndentation : 0);
    textMarginMode$.next(kind === 'indent' ? 'auto' : 'manual');
    textMarginValue$.next(kind === 'indent' ? 0 : 1);
  }

  onMount(() => panelEl?.focus());

  $: optionsForTheme = [
    ...Array.from(availableThemes.entries()),
    ...Object.entries($customThemes$)
  ].map(([id, option]) => ({
    id,
    text: 'ぁあ',
    style: { color: option.fontColor, 'background-color': option.backgroundColor },
    thickBorders: true
  }));

  // Custom fonts: server-synced ones (WP13) and this browser's own.
  $: fonts = lookFonts($bookLook$.language, $customFontNames$);
  $: allFonts = availableFontNames($customFontNames$);

  $: fontChoicesOne = withCurrent(fonts.one, $fontFamilyGroupOne$);
  $: fontChoicesTwo = withCurrent(fonts.two, $fontFamilyGroupTwo$);

  const optionsForWriting = [
    { id: 'vertical-rl', text: 'Vertical' },
    { id: 'horizontal-tb', text: 'Horizontal' }
  ];
  const optionsForView = [
    { id: ViewMode.Paginated, text: 'Pages' },
    { id: ViewMode.Continuous, text: 'Scroll' }
  ];
  // Same four styles as Settings > Reader, with plain names.
  const optionsForFurigana = [
    { id: FuriganaStyle.Partial, text: 'Faint' },
    { id: FuriganaStyle.Full, text: 'Show on hover' },
    { id: FuriganaStyle.Toggle, text: 'Show on tap' },
    { id: FuriganaStyle.Hide, text: 'Never' }
  ];

  function step(
    subject: { getValue(): number; next(v: number): void },
    by: number,
    min: number,
    max: number,
    digits = 0
  ) {
    const next = Math.min(max, Math.max(min, +(subject.getValue() + by).toFixed(digits)));
    subject.next(next);
  }

  function setNumber(
    subject: { next(v: number): void },
    event: Event,
    min: number,
    fallback: number
  ) {
    const value = Number((event.target as HTMLInputElement).value);
    subject.next(Number.isFinite(value) && value >= min ? value : fallback);
  }

  // ---- Copy from another device
  let devices: DeviceAppearance[] | undefined;
  let loadingDevices = false;
  let confirming: DeviceAppearance | undefined;
  let copyMessage = '';

  async function loadDevices() {
    loadingDevices = true;
    copyMessage = '';
    try {
      const { listOtherDevicesAppearance } = await import('$lib/sync/sync-service');
      devices = await listOtherDevicesAppearance();
    } catch {
      devices = [];
    } finally {
      loadingDevices = false;
    }
  }

  function deviceLabel(device: DeviceAppearance) {
    return device.name ?? 'Another device';
  }

  function copyFrom(device: DeviceAppearance) {
    confirming = undefined;
    try {
      const plan = planAppearanceCopy(device.values, allFonts);
      const changed = applyAppearanceValues(plan.apply);
      copyMessage = changed.length
        ? `Copied from ${deviceLabel(device)}.`
        : `${deviceLabel(device)} already looks the same.`;
      if (plan.missingFonts.length) {
        copyMessage += ` Kept your font: ${plan.missingFonts.join(', ')} is not on this device.`;
      }
    } catch (error) {
      copyMessage = `Could not copy: ${(error as Error)?.message ?? error}`;
    }
  }
</script>

<!-- A tap outside the panel (or Esc) closes it without turning the page. -->
<PanelDismiss on:close={() => dispatch('close')} />

<section
  bind:this={panelEl}
  use:sheetSwipe={readerPanelSwipe(() => dispatch('close'))}
  tabindex="-1"
  class="c-reader-panel writing-horizontal-tb fixed inset-x-0 bottom-0 z-[55] max-h-[65vh] overflow-y-auto rounded-t-2xl border-t p-4 outline-none md:inset-y-0 md:max-h-none md:w-[26rem] md:rounded-none md:border-t-0"
  class:md:left-auto={!dockLeft}
  class:md:right-0={!dockLeft}
  class:md:border-l={!dockLeft}
  class:md:right-auto={dockLeft}
  class:md:left-0={dockLeft}
  class:md:border-r={dockLeft}
  data-testid="appearance-panel"
  aria-label="Appearance"
>
  <div class="mb-3 flex items-center justify-between">
    <h2 class="text-xl font-medium">Appearance</h2>
    <button class={closeButton} on:click={() => dispatch('close')}>Close</button>
  </div>

  {#if opened}
    <div class="flex items-center justify-between gap-2" data-testid="appearance-language">
      <span class="min-w-0">
        <span class="block font-medium">This book: {languageLabel(opened.language)}</span>
        <span class="block text-sm">
          {usableShowWith(opened.showWith)
            ? `shown with ${languageLabel(opened.showWith ?? '')} settings`
            : languageFrom(opened)}
        </span>
      </span>
      <button class="{button} c-btn-sm" on:click={changeLanguage}>Change</button>
    </div>
  {/if}

  <h3 class="mt-4 border-t border-c-line pt-3 text-lg font-medium">
    For {languageLabel($bookLook$.language)} books
  </h3>
  <h3 class="mt-2 mb-1 font-medium">Text</h3>
  {#if $setByTheme$}
    <div class="mb-2">
      <ThemeSetNote theme={$setByTheme$.theme} keys={locked} existingThemes={optionsForTheme} />
    </div>
  {/if}
  <label class="mb-2 block">
    <span class="block text-sm">Font</span>
    <select
      class="{box} w-full"
      bind:value={$fontFamilyGroupOne$}
      disabled={locked.includes('fontFamilyGroupOne')}
      data-testid="appearance-font-one"
    >
      {#each fontChoicesOne as font (font)}
        <option value={font}>{font}</option>
      {/each}
    </select>
  </label>
  <label class="mb-2 block">
    <span class="block text-sm">Second font (headings, emphasis)</span>
    <select
      class="{box} w-full"
      bind:value={$fontFamilyGroupTwo$}
      disabled={locked.includes('fontFamilyGroupTwo')}
      data-testid="appearance-font-two"
    >
      {#each fontChoicesTwo as font (font)}
        <option value={font}>{font}</option>
      {/each}
    </select>
  </label>
  <div class="grid grid-cols-[1fr_auto_4rem_auto] items-center gap-2">
    <span>Size</span>
    <button
      class={stepButton}
      aria-label="Smaller"
      data-testid="appearance-size-down"
      disabled={locked.includes('fontSize')}
      on:click={() => step(fontSize$, -1, 8, 80)}>−</button
    >
    <span class="text-center" data-testid="appearance-size">{$fontSize$}</span>
    <button
      class={stepButton}
      aria-label="Larger"
      data-testid="appearance-size-up"
      disabled={locked.includes('fontSize')}
      on:click={() => step(fontSize$, 1, 8, 80)}>+</button
    >
    <span>Line height</span>
    <button
      class={stepButton}
      aria-label="Tighter"
      on:click={() => step(lineHeight$, -0.05, 1, 4, 2)}>−</button
    >
    <span class="text-center" data-testid="appearance-line-height">{$lineHeight$.toFixed(2)}</span>
    <button
      class={stepButton}
      aria-label="Looser"
      data-testid="appearance-line-height-up"
      on:click={() => step(lineHeight$, 0.05, 1, 4, 2)}>+</button
    >
  </div>
  {#if japanese}
    <div class="mt-2 grid grid-cols-[1fr_6rem] items-center gap-2">
      <label for="appearance-indent">Indentation (rem)</label>
      <input
        id="appearance-indent"
        class={box}
        type="number"
        step="0.5"
        min="0"
        value={$textIndentation$}
        on:change={(e) => setNumber(textIndentation$, e, 0, 0)}
      />
    </div>
  {:else}
    <div class="mt-2 grid grid-cols-[1fr_auto] items-center gap-2">
      <span>Paragraphs</span>
      <div data-testid="appearance-paragraphs">
        <ButtonToggleGroup
          archive
          options={optionsForParagraphs}
          bind:selectedOptionId={$paragraphs$}
        />
      </div>
      <span>Straight right edge</span>
      <div data-testid="appearance-justify">
        <ButtonToggleGroup
          archive
          options={optionsForToggle}
          bind:selectedOptionId={$enableTextJustification$}
        />
      </div>
    </div>
  {/if}

  <h3 class="mt-4 mb-1 font-medium">Page</h3>
  <div class="grid grid-cols-[1fr_auto] items-center gap-2">
    <span>Writing</span>
    <div data-testid="appearance-writing">
      <ButtonToggleGroup
        archive
        options={optionsForWriting}
        bind:selectedOptionId={$writingMode$}
      />
    </div>
  </div>
  <div class="mt-2 grid grid-cols-[1fr_6rem] items-center gap-2">
    <label for="appearance-margin">Page margin (px)</label>
    <input
      id="appearance-margin"
      class={box}
      type="number"
      step="10"
      min="0"
      value={$firstDimensionMargin$}
      on:change={(e) => setNumber(firstDimensionMargin$, e, 0, 0)}
    />
    <label for="appearance-max">Text width/height limit (px, 0 = none)</label>
    <input
      id="appearance-max"
      class={box}
      type="number"
      step="50"
      min="0"
      value={$secondDimensionMaxValue$}
      on:change={(e) => setNumber(secondDimensionMaxValue$, e, 0, 0)}
    />
  </div>

  {#if japanese}
    <h3 class="mt-4 mb-1 font-medium">Furigana</h3>
    <div class="grid grid-cols-[1fr_auto] items-center gap-2">
      <span>Hide furigana</span>
      <div data-testid="appearance-furigana">
        <ButtonToggleGroup
          archive
          options={optionsForToggle}
          bind:selectedOptionId={$hideFurigana$}
        />
      </div>
    </div>
    {#if $hideFurigana$}
      <div class="mt-2">
        <ButtonToggleGroup
          archive
          options={optionsForFurigana}
          bind:selectedOptionId={$furiganaStyle$}
        />
      </div>
    {/if}
  {/if}

  <h3 class="mt-6 border-t border-c-line pt-3 text-lg font-medium">For every language</h3>
  <h3 class="mt-2 mb-1 font-medium">Theme</h3>
  {#if $followSystemTheme$}
    <p class="text-sm">When the device is light</p>
    <ButtonToggleGroup archive options={optionsForTheme} bind:selectedOptionId={$lightTheme$} />
    <p class="mt-2 text-sm">When the device is dark</p>
    <ButtonToggleGroup archive options={optionsForTheme} bind:selectedOptionId={$darkTheme$} />
  {:else}
    <ButtonToggleGroup archive options={optionsForTheme} bind:selectedOptionId={$theme$} />
  {/if}
  <div class="mt-3 grid grid-cols-[1fr_auto] items-center gap-2">
    <span>Follow the device's light/dark</span>
    <ButtonToggleGroup
      archive
      options={optionsForToggle}
      bind:selectedOptionId={$followSystemTheme$}
    />
    <span>E-ink (black on white)</span>
    <div data-testid="appearance-eink">
      <ButtonToggleGroup archive options={optionsForToggle} bind:selectedOptionId={$einkMode$} />
    </div>
  </div>
  <div class="mt-2 grid grid-cols-[1fr_auto] items-center gap-2">
    <span>Reading</span>
    <div data-testid="appearance-view">
      <ButtonToggleGroup archive options={optionsForView} bind:selectedOptionId={$viewMode$} />
    </div>
  </div>

  <h3 class="mt-4 mb-1 font-medium">Copy from another device</h3>
  <p class="mb-2 text-sm">Copies the theme and the settings of Japanese books.</p>
  {#if !devices}
    <button
      class={button}
      disabled={loadingDevices}
      on:click={loadDevices}
      data-testid="appearance-copy-list"
    >
      {loadingDevices ? 'Looking…' : 'Choose a device…'}
    </button>
  {:else if !devices.length}
    <p class="text-sm" data-testid="appearance-copy-none">
      No other device has shared its settings yet (it needs to be connected to the server and to
      have synced).
    </p>
  {:else}
    <ul>
      {#each devices as device (device.deviceId)}
        <li
          class="flex items-center justify-between gap-2 border-t border-c-line py-2"
          data-testid="appearance-copy-device"
        >
          <span>
            <span class="block font-medium">{deviceLabel(device)}</span>
            <span class="block text-sm">changed {formatAge(Date.now() - device.updatedAt)}</span>
          </span>
          <button class="{button} c-btn-sm" on:click={() => (confirming = device)}>Copy</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if confirming}
    <div class="mt-2">
      <InlineConfirm
        {...copyLookCopy(deviceLabel(confirming))}
        testid="appearance-copy-confirm"
        confirmTestid="appearance-copy-confirm-button"
        on:confirm={() => confirming && copyFrom(confirming)}
        on:cancel={() => (confirming = undefined)}
      />
    </div>
  {/if}
  {#if copyMessage}
    <p class="mt-2" role="status" data-testid="appearance-copy-message">{copyMessage}</p>
  {/if}
  <p class="mt-4 text-sm">More options, each explained, in Settings › Reader › Languages.</p>
</section>
