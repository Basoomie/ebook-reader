<script lang="ts">
  /**
   * New or edit a custom reader theme: sections Start from, Colours, Font and size, Name, and
   * "Save theme" in the footer, with whether it is saved beside it. ✕, Esc or a click outside
   * close it, asking first when something isn't saved (modal.svelte).
   */
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import SettingsCustomThemeInput from '$lib/components/settings/settings-custom-theme-input.svelte';
  import { customThemes$, darkTheme$, lightTheme$, theme$ } from '$lib/data/store';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import {
    availableThemes,
    THEME_COLOR_KEYS,
    type CustomTheme,
    type CustomThemeValue,
    type ThemeOption,
    type ThemeTypography
  } from '$lib/data/theme-option';
  import { lookOf } from '$lib/reader-language/book-look';
  import { languageLabel, listedLanguages } from '$lib/reader-language/language-looks';
  import { lookFonts, withCurrent } from '$lib/reader-language/look-fonts';
  import { themeLook, withThemeLook } from '$lib/reader-language/theme-look';
  import { createEventDispatcher, onMount, tick } from 'svelte';

  export let selectedTheme: string;
  export let existingThemes: ToggleOption<string>[] = [];
  /** Above the reader's Appearance panel, when opened from it. */
  export let zIndex: number | undefined = undefined;

  /** The language whose font and size are shown first; else the first one the theme changes. */
  export let language = '';

  const dispatch = createEventDispatcher<{
    close: void;
  }>();

  let customTheme: Record<keyof ThemeOption, CustomThemeValue> = {
    fontColor: { hexExpression: '#ffffff', alphaValue: 1, rgbaExpression: 'rgba(255,255,255,1)' },
    backgroundColor: {
      hexExpression: '#000000',
      alphaValue: 1,
      rgbaExpression: 'rgba(0,0,0,1)'
    },
    selectionFontColor: {
      hexExpression: '#ffffff',
      alphaValue: 1,
      rgbaExpression: 'rgba(255,255,255,1)'
    },
    selectionBackgroundColor: {
      hexExpression: '#ffffff',
      alphaValue: 1,
      rgbaExpression: 'rgba(255,255,255,1)'
    },
    hintFuriganaShadowColor: {
      hexExpression: '#ffffff',
      alphaValue: 1,
      rgbaExpression: 'rgba(255,255,255,1)'
    },
    hintFuriganaFontColor: {
      hexExpression: '#ffffff',
      alphaValue: 1,
      rgbaExpression: 'rgba(255,255,255,1)'
    },
    tooltipTextFontColor: {
      hexExpression: '#ffffff',
      alphaValue: 1,
      rgbaExpression: 'rgba(255,255,255,1)'
    }
  };

  const MIN_SIZE = 8;
  const MAX_SIZE = 80;
  $: editing = !!selectedTheme && !!$customThemes$[selectedTheme];

  let themeToCopy = existingThemes[0].id;
  let themeName = '';
  let themeNameElm: HTMLInputElement;

  // The font and size the theme sets for a language, used while it is the active theme. Empty
  // is not set: the device's own is used. Every language has its button and the same three
  // fields in the same place (the user, 2026-12-23: rows that opened and went jumped around).
  interface LookForm {
    fontOne: string;
    fontTwo: string;
    /** As typed, so a wrong one stays to be corrected. */
    size: string;
  }
  const own = (id: string) => lookOf(id).settings;
  const lookForm = (set: ThemeTypography): LookForm => ({
    fontOne: set.fontFamilyGroupOne ?? '',
    fontTwo: set.fontFamilyGroupTwo ?? '',
    size: String(set.fontSize ?? '')
  });
  const setsSomething = (form: LookForm) => !!(form.fontOne || form.fontTwo || form.size);
  const sizeOk = ({ size }: LookForm) => !size || (+size >= MIN_SIZE && +size <= MAX_SIZE);

  const listed = listedLanguages();
  /** Languages this device doesn't have too: a theme is shared with every device. */
  const languageIds = (theme?: CustomTheme) => [
    ...new Set([
      ...listed.filter((l) => !l.same).map((l) => l.id),
      ...Object.keys(theme?.languages ?? {})
    ])
  ];
  const lookForms = (theme?: CustomTheme): Record<string, LookForm> =>
    Object.fromEntries(languageIds(theme).map((id) => [id, lookForm(themeLook(theme, id))]));

  let looks = lookForms();
  let picked = 'ja';
  /** The language whose size can't be used, once it was left or saved. */
  let wrongSize = '';

  $: form = looks[picked];
  // Custom fonts: the server-synced ones (WP13).
  $: fonts = lookFonts(picked, $customFontNames$);
  $: label = languageLabel(picked);
  $: alsoFor = listed.filter((l) => l.same === picked).map((l) => l.label);

  const change = (set: Partial<LookForm>) =>
    (looks = { ...looks, [picked]: { ...looks[picked], ...set } });

  function typeSize(size: string) {
    change({ size });
    if (sizeOk(looks[picked])) wrongSize = '';
  }

  function leaveSize(input: HTMLInputElement) {
    // Letters: the browser gives no value, so nothing that can't be saved stays on show.
    if (input.validity.badInput) input.value = '';
    wrongSize = sizeOk(looks[picked]) ? '' : picked;
  }

  function useOwn() {
    change(lookForm({}));
    wrongSize = '';
  }

  /** What the form holds, to tell whether anything was changed since it opened. */
  function snapshot() {
    return JSON.stringify([customTheme, themeName, looks]);
  }

  let initial = '';
  let saved = false;
  $: dirty = !!initial && initial !== JSON.stringify([customTheme, themeName, looks]);

  $: themeStyle = `color: ${customTheme.fontColor.rgbaExpression}; background-color: ${customTheme.backgroundColor.rgbaExpression}`;

  onMount(() => {
    const existingThemeObject = $customThemes$[selectedTheme];

    if (!existingThemeObject) {
      initial = snapshot();
      return;
    }

    customTheme = getThemeData(existingThemeObject);
    themeName = selectedTheme;

    looks = lookForms(existingThemeObject);
    picked = looks[language]
      ? language
      : (Object.keys(looks).find((id) => setsSomething(looks[id])) ?? 'ja');
    initial = snapshot();
  });

  function getThemeData(referenceObject: ThemeOption): Record<keyof ThemeOption, CustomThemeValue> {
    const result: any = {};
    // Colours only: a theme can also hold a font and a size.
    const entries = THEME_COLOR_KEYS.map((key) => [key, referenceObject[key]] as const);

    for (let index = 0, { length } = entries; index < length; index += 1) {
      const [key, value] = entries[index];
      const [r, g, b, a] = (value.match(/rgba\((.+)\)/)?.[1] || '0,0,0,1')
        .split(',')
        .map((x: string) => parseFloat(x.trim()));

      result[key as keyof ThemeOption] = {
        hexExpression: `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b
          .toString(16)
          .padStart(2, '0')}`,
        alphaValue: a,
        rgbaExpression: value
      };
    }

    return result;
  }

  function handleCopyTheme() {
    copyTheme(availableThemes.get(themeToCopy) || $customThemes$[themeToCopy]);
  }

  function handleColorValueChange(
    event: CustomEvent<{ attribute: keyof ThemeOption; value: string }>
  ) {
    const { attribute, value } = event.detail;
    const entry = customTheme[attribute];

    customTheme = {
      ...customTheme,
      ...{
        [attribute]: {
          hexExpression: value,
          alphaValue: entry.alphaValue,
          rgbaExpression: hexToRGB(value, entry.alphaValue)
        }
      }
    };
  }

  function handleAlphaValueChange(
    event: CustomEvent<{ attribute: keyof ThemeOption; value: number }>
  ) {
    const { attribute, value } = event.detail;
    const entry = customTheme[attribute];

    customTheme = {
      ...customTheme,
      ...{
        [attribute]: {
          hexExpression: entry.hexExpression,
          alphaValue: value,
          rgbaExpression: hexToRGB(entry.hexExpression, value)
        }
      }
    };
  }

  function handleSave() {
    themeNameElm.setCustomValidity('');

    if (!themeName) {
      themeNameElm.setCustomValidity('You have to enter a Name!');
      themeNameElm.reportValidity();
      return;
    }

    if (availableThemes.has(themeName)) {
      themeNameElm.setCustomValidity('This Name is reserved!');
      themeNameElm.reportValidity();
      return;
    }

    // Another theme of your own would be lost under the same name.
    if (themeName !== selectedTheme && $customThemes$[themeName]) {
      themeNameElm.setCustomValidity('You already have a theme with this name.');
      themeNameElm.reportValidity();
      return;
    }

    const wrong = Object.keys(looks).find((id) => !sizeOk(looks[id]));
    if (wrong) {
      picked = wrong;
      wrongSize = wrong;
      tick().then(() => document.getElementById('theme-size')?.focus());
      return;
    }

    const colors: any = {};
    const entries = [...Object.entries(customTheme)];

    for (let index = 0, { length } = entries; index < length; index += 1) {
      const [key, value] = entries[index];

      colors[key] = value.rgbaExpression;
    }

    let newTheme: CustomTheme = colors;

    for (const [id, set] of Object.entries(looks)) {
      newTheme = withThemeLook(newTheme, id, {
        ...(set.fontOne ? { fontFamilyGroupOne: set.fontOne } : {}),
        ...(set.fontTwo ? { fontFamilyGroupTwo: set.fontTwo } : {}),
        ...(set.size ? { fontSize: +set.size } : {})
      });
    }

    $customThemes$ = { ...$customThemes$, [themeName]: newTheme };
    $theme$ = themeName;

    // A renamed theme: the old name goes once the new one is in use, so the page never shows
    // without a theme in between.
    if (selectedTheme && selectedTheme !== themeName) {
      if ($lightTheme$ === selectedTheme) $lightTheme$ = themeName;
      if ($darkTheme$ === selectedTheme) $darkTheme$ = themeName;

      const { [selectedTheme]: _old, ...others } = $customThemes$;
      $customThemes$ = others;
    }

    // The window stays open and says so: closing without a word left it unclear whether the
    // theme was saved (the user, 2026-12-23).
    selectedTheme = themeName;
    initial = snapshot();
    saved = true;
  }

  function copyTheme(theme: Record<keyof ThemeOption, string> | undefined) {
    if (!theme) {
      return;
    }

    customTheme = getThemeData(theme);
  }

  function hexToRGB(h: string, alpha: number) {
    let r = '0';
    let g = '0';
    let b = '0';

    if (h.length === 4) {
      r = `0x${h[1]}${h[1]}`;
      g = `0x${h[2]}${h[2]}`;
      b = `0x${h[3]}${h[3]}`;
    } else if (h.length === 7) {
      r = `0x${h[1]}${h[2]}`;
      g = `0x${h[3]}${h[4]}`;
      b = `0x${h[5]}${h[6]}`;
    }

    return `rgba(${+r},${+g},${+b},${alpha})`;
  }
</script>

<Modal
  title={editing ? 'Edit theme' : 'New theme'}
  subtitle={editing ? selectedTheme : 'Its name is at the bottom'}
  size="md"
  {dirty}
  {zIndex}
  testid="custom-theme-dialog"
  on:close={() => dispatch('close')}
>
  <ModalSection title="Start from" hint="Copy the colours of a theme, then change them below.">
    <div class="flex flex-wrap gap-2">
      <select
        class="c-input min-w-0 flex-1 pr-10"
        aria-label="Theme to copy"
        bind:value={themeToCopy}
      >
        {#each existingThemes as theme (theme.id)}
          <option value={theme.id}>
            {theme.id}
          </option>
        {/each}
      </select>
      <button type="button" class="c-btn c-btn-secondary" on:click={handleCopyTheme}>
        Copy colours
      </button>
    </div>
  </ModalSection>

  <ModalSection title="Colours">
    <div class="grid grid-cols-[minmax(0,1fr)_3.5rem_4.5rem] items-center gap-x-3 gap-y-2">
      <span />
      <span class="text-xs text-c-muted">Colour</span>
      <span class="text-xs text-c-muted">Opacity</span>
      <SettingsCustomThemeInput
        label="Font"
        attribute="fontColor"
        values={customTheme.fontColor}
        on:color={handleColorValueChange}
        on:alpha={handleAlphaValueChange}
      />
      <SettingsCustomThemeInput
        label="Background"
        attribute="backgroundColor"
        values={customTheme.backgroundColor}
        on:color={handleColorValueChange}
        on:alpha={handleAlphaValueChange}
      />
      <SettingsCustomThemeInput
        label="Furigana Partial Hide Font"
        attribute="hintFuriganaFontColor"
        values={customTheme.hintFuriganaFontColor}
        on:color={handleColorValueChange}
        on:alpha={handleAlphaValueChange}
      />
      <SettingsCustomThemeInput
        label="Furigana Partial/Full Hide Shadow"
        attribute="hintFuriganaShadowColor"
        values={customTheme.hintFuriganaShadowColor}
        on:color={handleColorValueChange}
        on:alpha={handleAlphaValueChange}
      />
      <SettingsCustomThemeInput
        label="Footer Font"
        attribute="tooltipTextFontColor"
        values={customTheme.tooltipTextFontColor}
        on:color={handleColorValueChange}
        on:alpha={handleAlphaValueChange}
      />
    </div>
  </ModalSection>

  <ModalSection
    title="Font and size"
    hint="Used while this theme is on. Leave a field on “Your own” and the theme doesn’t change it. A dot marks a language it changes."
  >
    <div
      class="flex flex-wrap gap-2"
      role="group"
      aria-label="Language"
      data-testid="theme-languages"
    >
      {#each Object.entries(looks) as [id, set] (id)}
        <button
          type="button"
          class="c-chip relative"
          aria-pressed={id === picked}
          data-testid="theme-language-{id}"
          on:click={() => (picked = id)}
          >{languageLabel(id)}{#if setsSomething(set)}<span
              class="theme-dot"
              aria-hidden="true"
            /><span class="sr-only">, changed by this theme</span>{/if}</button
        >
      {/each}
    </div>
    {#key picked}
      <div class="mt-3 grid gap-3 sm:grid-cols-2">
        <label class="c-modal-field">
          <span class="c-modal-label">Main font (most of the text)</span>
          <select
            class="c-input w-full pr-10"
            value={form.fontOne}
            on:change={(e) => change({ fontOne: e.currentTarget.value })}
            data-testid="theme-font-one"
          >
            <option value="">Your own ({own(picked).fontFamilyGroupOne.getValue()})</option>
            {#each form.fontOne ? withCurrent(fonts.one, form.fontOne) : fonts.one as font (font)}
              <option value={font}>{font}</option>
            {/each}
          </select>
        </label>
        <label class="c-modal-field">
          <span class="c-modal-label">Second font (headings, emphasis)</span>
          <select
            class="c-input w-full pr-10"
            value={form.fontTwo}
            on:change={(e) => change({ fontTwo: e.currentTarget.value })}
            data-testid="theme-font-two"
          >
            <option value="">Your own ({own(picked).fontFamilyGroupTwo.getValue()})</option>
            {#each form.fontTwo ? withCurrent(fonts.two, form.fontTwo) : fonts.two as font (font)}
              <option value={font}>{font}</option>
            {/each}
          </select>
        </label>
        <label class="c-modal-field">
          <span class="c-modal-label">Size in px, {MIN_SIZE} to {MAX_SIZE}</span>
          <input
            id="theme-size"
            class="c-input w-full"
            type="number"
            min={MIN_SIZE}
            max={MAX_SIZE}
            step="1"
            placeholder="Your own ({own(picked).fontSize.getValue()})"
            aria-invalid={wrongSize === picked}
            aria-describedby="theme-look-state"
            value={form.size}
            on:input={(e) => typeSize(e.currentTarget.value)}
            on:change={(e) => leaveSize(e.currentTarget)}
            data-testid="theme-font-size"
          />
        </label>
      </div>
    {/key}
    <div class="theme-state mt-3 flex items-center justify-between gap-3">
      <p
        id="theme-look-state"
        class="min-w-0 text-sm text-c-muted"
        class:theme-wrong={wrongSize === picked}
        aria-live="polite"
        data-testid="theme-look-state"
      >
        {#if wrongSize === picked}
          Pick a size from {MIN_SIZE} to {MAX_SIZE}.
        {:else}
          {setsSomething(form)
            ? `This theme changes ${label} books.`
            : `This theme changes nothing for ${label} books.`}
          {#if alsoFor.length}
            {alsoFor.join(', ')} books use {label}’s.
          {/if}
        {/if}
      </p>
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm flex-none"
        class:invisible={!setsSomething(form)}
        data-testid="theme-use-own"
        on:click={useOwn}>Back to your own</button
      >
    </div>
  </ModalSection>

  <ModalSection title="Name">
    <div class="flex flex-wrap items-center gap-2">
      <input
        class="c-input min-w-[12rem] flex-1"
        type="text"
        aria-label="Theme name"
        placeholder="Theme name"
        bind:value={themeName}
        bind:this={themeNameElm}
      />
      <span
        class="flex h-12 w-20 items-center justify-center rounded-lg border border-c-strong text-lg"
        style={themeStyle}
        aria-label="Preview"
        title="Preview"
      >
        ぁあ
      </span>
    </div>
  </ModalSection>

  <svelte:fragment slot="status">
    <span role="status" class:theme-told={dirty || saved} data-testid="theme-save-state"
      >{dirty ? 'Not saved yet' : saved ? '✓ Theme saved' : 'No changes yet'}</span
    >
  </svelte:fragment>
  <svelte:fragment slot="footer">
    <button type="button" class="c-btn c-btn-primary" on:click={handleSave}>Save theme</button>
  </svelte:fragment>
</Modal>

<style>
  /* Two lines' room, so the fields and the buttons below never move. */
  .theme-state {
    min-height: 3.75rem;
  }

  /* Beside the name, in the button's own padding: the button stays as wide as it was. */
  .theme-dot {
    position: absolute;
    top: 50%;
    right: 0.35rem;
    width: 0.375rem;
    height: 0.375rem;
    margin-top: -0.1875rem;
    border-radius: 50%;
    background-color: currentColor;
  }

  .theme-told {
    color: var(--c-ink);
    font-weight: 600;
  }

  .theme-wrong {
    color: var(--c-danger);
    font-weight: 600;
  }
</style>
