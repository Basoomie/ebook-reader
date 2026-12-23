<script lang="ts">
  /**
   * New or edit a custom reader theme: sections Start from, Colours, Font, Name, and
   * "Save theme" in the footer. ✕, Esc or a click outside cancel, asking first when
   * something was changed (modal.svelte).
   */
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import SettingSwitch from '$lib/components/settings/setting-switch.svelte';
  import SettingsCustomThemeInput from '$lib/components/settings/settings-custom-theme-input.svelte';
  import {
    customThemes$,
    darkTheme$,
    fontFamilyGroupOne$,
    fontFamilyGroupTwo$,
    fontSize$,
    lightTheme$,
    theme$
  } from '$lib/data/store';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import { LocalFont } from '$lib/data/fonts';
  import {
    availableThemes,
    THEME_COLOR_KEYS,
    type CustomTheme,
    type CustomThemeValue,
    type ThemeOption,
    type ThemeTypography
  } from '$lib/data/theme-option';
  import { LOOK_LANGUAGES, themeLook, withThemeLook } from '$lib/reader-language/theme-look';
  import { createEventDispatcher, onMount } from 'svelte';

  export let selectedTheme: string;
  export let existingThemes: ToggleOption<string>[] = [];
  /** Above the reader's Appearance panel, when opened from it. */
  export let zIndex: number | undefined = undefined;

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

  const id = `custom-theme-${Math.random().toString(36).slice(2, 10)}`;
  const editing = !!selectedTheme && !!$customThemes$[selectedTheme];

  let themeToCopy = existingThemes[0].id;
  let themeName = '';
  let themeNameElm: HTMLInputElement;

  // The font and size the theme sets for each language, used while it is the active theme.
  // What isn't set starts from this device's own values.
  interface LookForm {
    includeFont: boolean;
    fontOne: string;
    fontTwo: string;
    includeSize: boolean;
    size: number;
  }
  const lookForm = (set: ThemeTypography): LookForm => ({
    includeFont: !!(set.fontFamilyGroupOne || set.fontFamilyGroupTwo),
    fontOne: set.fontFamilyGroupOne ?? $fontFamilyGroupOne$,
    fontTwo: set.fontFamilyGroupTwo ?? $fontFamilyGroupTwo$,
    includeSize: set.fontSize !== undefined,
    size: set.fontSize ?? $fontSize$
  });
  const lookForms = (theme?: CustomTheme): Record<string, LookForm> =>
    Object.fromEntries(LOOK_LANGUAGES.map(({ id }) => [id, lookForm(themeLook(theme, id))]));

  let looks = lookForms();

  // Custom fonts: the server-synced ones (WP13).
  $: userFontNames = $customFontNames$;
  $: fontsOne = [
    LocalFont.NOTOSERIFJP,
    LocalFont.KZUDMINCHO,
    LocalFont.GENEI,
    LocalFont.SHIPPORIMINCHO,
    LocalFont.KLEEONE,
    LocalFont.KLEEONESEMIBOLD,
    LocalFont.SERIF,
    ...userFontNames
  ];
  $: fontsTwo = [LocalFont.NOTOSANSJP, LocalFont.KZUDGOTHIC, LocalFont.SANSSERIF, ...userFontNames];

  /** The fonts to choose from, with the one in use even when it isn't among them. */
  const choices = (fonts: string[], current: string) =>
    fonts.includes(current) ? fonts : [current, ...fonts];

  /** What the form holds, to tell whether anything was changed since it opened. */
  function snapshot() {
    return JSON.stringify([customTheme, themeName, looks]);
  }

  let initial = '';
  let saved = false;
  $: dirty = !saved && !!initial && initial !== JSON.stringify([customTheme, themeName, looks]);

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

    const colors: any = {};
    const entries = [...Object.entries(customTheme)];

    for (let index = 0, { length } = entries; index < length; index += 1) {
      const [key, value] = entries[index];

      colors[key] = value.rgbaExpression;
    }

    const { languages } = $customThemes$[selectedTheme] ?? {};
    let newTheme: CustomTheme = languages ? { ...colors, languages } : colors;

    for (const { id: language } of LOOK_LANGUAGES) {
      const form = looks[language];

      newTheme = withThemeLook(newTheme, language, {
        ...(form.includeFont
          ? { fontFamilyGroupOne: form.fontOne, fontFamilyGroupTwo: form.fontTwo }
          : {}),
        ...(form.includeSize && Number(form.size) > 0 ? { fontSize: Number(form.size) } : {})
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

    saved = true;
    dispatch('close');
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
  subtitle={editing ? selectedTheme : ''}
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
    title="Font"
    hint="Used while this theme is on. Your own font and size come back with another theme."
  >
    <div>
      {#each LOOK_LANGUAGES as language (language.id)}
        {#if LOOK_LANGUAGES.length > 1}
          <div class="c-modal-label pt-2">{language.label}</div>
        {/if}
        <div class="c-modal-row">
          <div class="c-modal-row-main c-modal-row-title" id="{id}-font-{language.id}">
            Include a font
          </div>
          <SettingSwitch
            bind:checked={looks[language.id].includeFont}
            labelledby="{id}-font-{language.id}"
            testid="theme-include-font"
          />
        </div>
        {#if looks[language.id].includeFont}
          <div class="grid gap-2 pb-3 sm:grid-cols-2">
            <label class="c-modal-field">
              <span class="c-modal-label">Font (Group 1)</span>
              <select
                class="c-input w-full pr-10"
                bind:value={looks[language.id].fontOne}
                data-testid="theme-font-one"
              >
                {#each choices(fontsOne, looks[language.id].fontOne) as font (font)}
                  <option value={font}>{font}</option>
                {/each}
              </select>
            </label>
            <label class="c-modal-field">
              <span class="c-modal-label">Font (Group 2)</span>
              <select
                class="c-input w-full pr-10"
                bind:value={looks[language.id].fontTwo}
                data-testid="theme-font-two"
              >
                {#each choices(fontsTwo, looks[language.id].fontTwo) as font (font)}
                  <option value={font}>{font}</option>
                {/each}
              </select>
            </label>
          </div>
        {/if}
        <div class="c-modal-row">
          <div class="c-modal-row-main c-modal-row-title" id="{id}-size-{language.id}">
            Include a font size
          </div>
          <SettingSwitch
            bind:checked={looks[language.id].includeSize}
            labelledby="{id}-size-{language.id}"
            testid="theme-include-size"
          />
        </div>
        {#if looks[language.id].includeSize}
          <label class="c-modal-field pb-1">
            <span class="c-modal-label">Font size</span>
            <input
              class="c-input w-32"
              type="number"
              min="1"
              step="1"
              bind:value={looks[language.id].size}
              data-testid="theme-font-size"
            />
          </label>
        {/if}
      {/each}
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

  <svelte:fragment slot="footer">
    <button type="button" class="c-btn c-btn-primary" on:click={handleSave}>Save theme</button>
  </svelte:fragment>
</Modal>
