<script lang="ts">
  /**
   * New or edit a custom reader theme: sections Start from, Colours, Font and size, Name, and
   * "Save theme" in the footer. ✕, Esc or a click outside cancel, asking first when
   * something was changed (modal.svelte).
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

  const MIN_SIZE = 8;
  const MAX_SIZE = 80;
  const editing = !!selectedTheme && !!$customThemes$[selectedTheme];

  let themeToCopy = existingThemes[0].id;
  let themeName = '';
  let themeNameElm: HTMLInputElement;

  // The font and size the theme sets for a language, used while it is the active theme. Empty
  // is not set: the device's own is used. Only the languages it sets something for are listed.
  interface LookForm {
    fontOne: string;
    fontTwo: string;
    size: number | null;
  }
  const own = (language: string) => lookOf(language).settings;
  const lookForm = (set: ThemeTypography): LookForm => ({
    fontOne: set.fontFamilyGroupOne ?? '',
    fontTwo: set.fontFamilyGroupTwo ?? '',
    size: set.fontSize ?? null
  });
  const setsNothing = (form: LookForm) => !form.fontOne && !form.fontTwo && !form.size;
  /** Languages this device doesn't have too: a theme is shared with every device. */
  const lookForms = (theme?: CustomTheme): Record<string, LookForm> =>
    Object.fromEntries(
      ['ja', ...Object.keys(theme?.languages ?? {})]
        .map((id) => [id, lookForm(themeLook(theme, id))] as const)
        .filter(([, form]) => !setsNothing(form))
    );

  let looks = lookForms();

  // Custom fonts: the server-synced ones (WP13).
  $: fonts = Object.fromEntries(
    Object.keys(looks).map((id) => [id, lookFonts(id, $customFontNames$)])
  );

  /** The language whose font and size are open for a change. */
  let open: string | null = null;
  let toAdd = '';
  $: addable = listedLanguages().filter((l) => !l.same && !looks[l.id]);

  function summary(form: LookForm) {
    return [
      form.fontOne || 'your own font',
      ...(form.fontTwo ? [`second font ${form.fontTwo}`] : []),
      form.size ? `size ${form.size}` : 'your own size'
    ].join(', ');
  }

  /** Opens a language's row; one left with nothing set goes, as nothing would be saved. */
  function show(language: string | null) {
    looks = Object.fromEntries(
      Object.entries(looks).filter(([id, form]) => id === language || !setsNothing(form))
    );
    open = language;
  }

  function addLanguage() {
    if (!toAdd) return;
    const language = toAdd;
    toAdd = '';
    looks = { ...looks, [language]: lookForm({}) };
    show(language);
  }

  function removeLanguage(language: string) {
    const { [language]: _gone, ...others } = looks;
    looks = others;
    if (open === language) open = null;
  }

  const change = (language: string, set: Partial<LookForm>) =>
    (looks = { ...looks, [language]: { ...looks[language], ...set } });

  function setSize(language: string, input: HTMLInputElement) {
    const value = Number(input.value);
    if (input.value.trim() && !(value >= MIN_SIZE && value <= MAX_SIZE)) {
      // Not usable: the field shows what is in use again.
      input.value = String(looks[language].size ?? '');
      return;
    }
    change(language, { size: value || null });
  }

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

    let newTheme: CustomTheme = colors;

    for (const [language, form] of Object.entries(looks)) {
      newTheme = withThemeLook(newTheme, language, {
        ...(form.fontOne ? { fontFamilyGroupOne: form.fontOne } : {}),
        ...(form.fontTwo ? { fontFamilyGroupTwo: form.fontTwo } : {}),
        ...(form.size ? { fontSize: form.size } : {})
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
    title="Font and size"
    hint="Only if this theme should change them. They are used while it is on; your own come back with another theme."
  >
    {#if Object.keys(looks).length}
      <ul data-testid="theme-languages">
        {#each Object.entries(looks) as [language, form] (language)}
          <li class="border-t border-c-line py-2 first:border-t-0" data-testid="theme-{language}">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="min-w-0 flex-1">
                <span class="block font-medium">{languageLabel(language)} books</span>
                <span class="block break-words text-sm text-c-muted">{summary(form)}</span>
              </span>
              <button
                type="button"
                class="c-btn c-btn-secondary c-btn-sm"
                aria-expanded={open === language}
                aria-label="{open === language ? 'Done with' : 'Edit'} {languageLabel(language)}"
                on:click={() => show(open === language ? null : language)}
                >{open === language ? 'Done' : 'Edit'}</button
              >
              <button
                type="button"
                class="c-btn c-btn-ghost c-btn-sm"
                aria-label="Remove {languageLabel(language)}"
                on:click={() => removeLanguage(language)}>Remove</button
              >
            </div>
            {#if open === language}
              <div class="grid gap-2 py-2 sm:grid-cols-2">
                <label class="c-modal-field">
                  <span class="c-modal-label">Main font (most of the text)</span>
                  <select
                    class="c-input w-full pr-10"
                    value={form.fontOne}
                    on:change={(e) => change(language, { fontOne: e.currentTarget.value })}
                    data-testid="theme-font-one-{language}"
                  >
                    <option value=""
                      >Your own ({own(language).fontFamilyGroupOne.getValue()})</option
                    >
                    {#each form.fontOne ? withCurrent(fonts[language].one, form.fontOne) : fonts[language].one as font (font)}
                      <option value={font}>{font}</option>
                    {/each}
                  </select>
                </label>
                <label class="c-modal-field">
                  <span class="c-modal-label">Second font (headings, emphasis)</span>
                  <select
                    class="c-input w-full pr-10"
                    value={form.fontTwo}
                    on:change={(e) => change(language, { fontTwo: e.currentTarget.value })}
                    data-testid="theme-font-two-{language}"
                  >
                    <option value=""
                      >Your own ({own(language).fontFamilyGroupTwo.getValue()})</option
                    >
                    {#each form.fontTwo ? withCurrent(fonts[language].two, form.fontTwo) : fonts[language].two as font (font)}
                      <option value={font}>{font}</option>
                    {/each}
                  </select>
                </label>
                <label class="c-modal-field">
                  <span class="c-modal-label">Size in px (empty: your own)</span>
                  <input
                    class="c-input w-full"
                    type="number"
                    min={MIN_SIZE}
                    max={MAX_SIZE}
                    step="1"
                    placeholder="Your own ({own(language).fontSize.getValue()})"
                    value={form.size ?? ''}
                    on:change={(e) => setSize(language, e.currentTarget)}
                    data-testid="theme-font-size-{language}"
                  />
                </label>
              </div>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if addable.length}
      <select
        class="c-input mt-2 w-full max-w-xs pr-10"
        aria-label="Set a font or size for a language"
        bind:value={toAdd}
        on:change={addLanguage}
        data-testid="theme-add-language"
      >
        <option value="">Set for a language…</option>
        {#each addable as language (language.id)}
          <option value={language.id}>{language.label} books</option>
        {/each}
      </select>
    {/if}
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
