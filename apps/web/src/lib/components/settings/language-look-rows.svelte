<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The look settings of one language on this device, as rows of Settings › Reader › Languages
   * (docs/design/reader-languages.md section 15). Every change applies at once, like the
   * reader's Appearance panel, which has the most used ones for the open book. Words come from
   * the settings catalog.
   */
  import FontChoice from '$lib/components/settings/font-choice.svelte';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingField from '$lib/components/settings/setting-field.svelte';
  import SettingRow from '$lib/components/settings/setting-row.svelte';
  import SettingSwitch from '$lib/components/settings/setting-switch.svelte';
  import ThemeSetNote from '$lib/components/settings/theme-set-note.svelte';
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import { customThemes$, einkMode$, theme$ } from '$lib/data/store';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import { lookOf } from '$lib/reader-language/book-look';
  import { languageLabel } from '$lib/reader-language/language-looks';
  import { hasLanguageRow } from '$lib/reader-language/language-section';
  import { lookFonts } from '$lib/reader-language/look-fonts';
  import { themeLook } from '$lib/reader-language/theme-look';

  export let language: string;
  export let existingThemes: ToggleOption<string>[] = [];

  const {
    fontFamilyGroupOne: fontOne$,
    fontFamilyGroupTwo: fontTwo$,
    fontSize: size$,
    lineHeight: lineHeight$,
    textIndentation: indent$,
    textMarginMode: spacing$,
    textMarginValue: space$,
    firstDimensionMargin: margin$,
    secondDimensionMaxValue: limit$,
    pageColumns: columns$,
    writingMode: writing$,
    hideFurigana: hideFurigana$,
    furiganaStyle: furiganaStyle$,
    enableVerticalFontKerning: kerning$,
    enableFontVPAL: vpal$,
    verticalTextOrientation: orientation$,
    prioritizeReaderStyles: overStyles$,
    enableTextJustification: justify$,
    enableTextWrapPretty: prettyWrap$
  } = lookOf(language).settings;

  $: fonts = lookFonts(language, $customFontNames$);
  $: vertical = $writing$ === 'vertical-rl';
  $: set = $einkMode$ ? {} : themeLook($customThemes$[$theme$], language);
  $: shows = (row: string) => hasLanguageRow(language, vertical, row);
  // Without space of your own there is none left over from before.
  $: if ($spacing$ === 'auto' && $space$) space$.next(0);

  type Num = { next(v: number): void; getValue(): number };

  function setNumber(subject: Num, event: Event, min: number, max = Infinity) {
    const input = event.currentTarget as HTMLInputElement;
    const value = Number(input.value);
    if (input.value.trim() && Number.isFinite(value) && value >= min && value <= max) {
      subject.next(value);
    }
    // What can't be used isn't kept: the field shows the value in use again.
    input.value = String(subject.getValue());
  }

  function setSpacing(mode: 'auto' | 'manual') {
    spacing$.next(mode);
    space$.next(mode === 'auto' ? 0 : 1);
  }

  const FURIGANA_STYLES = {
    [FuriganaStyle.Partial]: 'Faint: greyed out, and normal once you point at or tap the word.',
    [FuriganaStyle.Full]: 'On hover: hidden until you point at the word. A tap shows it for good.',
    [FuriganaStyle.Toggle]: 'On tap: hidden until you tap the word. Another tap hides it again.',
    [FuriganaStyle.Hide]: 'Never: not shown at all.'
  };
</script>

<h3 class="lang-head">Text of {languageLabel(language)} books</h3>
<SettingRow id="font-main" let:labelId>
  <svelte:fragment slot="description">
    {#if set.fontFamilyGroupOne}
      <ThemeSetNote theme={$theme$} {existingThemes} {language} />
    {/if}
  </svelte:fragment>
  <FontChoice
    fonts={fonts.one}
    value={set.fontFamilyGroupOne ?? $fontOne$}
    disabled={!!set.fontFamilyGroupOne}
    labelledby={labelId}
    testid="look-font-one"
    on:change={({ detail }) => fontOne$.next(detail)}
  />
</SettingRow>
<SettingRow id="font-sans" let:labelId>
  <svelte:fragment slot="description">
    {#if set.fontFamilyGroupTwo}
      <ThemeSetNote theme={$theme$} {existingThemes} {language} />
    {/if}
  </svelte:fragment>
  <FontChoice
    fonts={fonts.two}
    value={set.fontFamilyGroupTwo ?? $fontTwo$}
    disabled={!!set.fontFamilyGroupTwo}
    labelledby={labelId}
    testid="look-font-two"
    on:change={({ detail }) => fontTwo$.next(detail)}
  />
</SettingRow>
<SettingRow id="font-size" let:labelId>
  <svelte:fragment slot="description">
    {#if set.fontSize !== undefined}
      <ThemeSetNote theme={$theme$} {existingThemes} {language} />
    {/if}
  </svelte:fragment>
  <SettingField unit="px">
    <input
      type="number"
      min="8"
      max="80"
      aria-labelledby={labelId}
      value={set.fontSize ?? $size$}
      disabled={set.fontSize !== undefined}
      data-testid="look-size"
      on:change={(e) => setNumber(size$, e, 8, 80)}
    />
  </SettingField>
</SettingRow>
<SettingRow id="line-height" let:labelId>
  <SettingField>
    <input
      type="number"
      step="0.05"
      min="1"
      max="4"
      aria-labelledby={labelId}
      value={$lineHeight$}
      data-testid="look-line-height"
      on:change={(e) => setNumber(lineHeight$, e, 1, 4)}
    />
  </SettingField>
</SettingRow>
<SettingRow id="first-indent" let:labelId>
  <SettingField unit="rem">
    <input
      type="number"
      step="0.25"
      min="0"
      aria-labelledby={labelId}
      value={$indent$}
      data-testid="look-indent"
      on:change={(e) => setNumber(indent$, e, 0)}
    />
  </SettingField>
</SettingRow>
<SettingRow id="paragraph-spacing" let:labelId>
  <SettingChoice
    options={[
      { id: 'auto', text: 'None' },
      { id: 'manual', text: 'Set' }
    ]}
    value={$spacing$}
    labelledby={labelId}
    testid="look-spacing"
    on:change={({ detail }) => setSpacing(detail)}
  />
</SettingRow>
{#if $spacing$ === 'manual'}
  <SettingRow id="paragraph-margins" child let:labelId>
    <SettingField unit="rem">
      <input
        type="number"
        step="0.5"
        min="0"
        aria-labelledby={labelId}
        value={$space$}
        data-testid="look-space"
        on:change={(e) => setNumber(space$, e, 0)}
      />
    </SettingField>
  </SettingRow>
{/if}
<SettingRow id="justify" layout="inline" let:labelId>
  <SettingSwitch
    checked={$justify$}
    labelledby={labelId}
    testid="look-justify"
    on:change={({ detail }) => justify$.next(detail)}
  />
</SettingRow>
<SettingRow id="pretty-wrap" layout="inline" let:labelId>
  <SettingSwitch
    checked={$prettyWrap$}
    labelledby={labelId}
    testid="look-pretty"
    on:change={({ detail }) => prettyWrap$.next(detail)}
  />
</SettingRow>
<SettingRow id="prioritize-styles" layout="inline" let:labelId>
  <SettingSwitch
    checked={$overStyles$}
    labelledby={labelId}
    testid="look-over"
    on:change={({ detail }) => overStyles$.next(detail)}
  />
</SettingRow>
<h3 class="lang-head">Page of {languageLabel(language)} books</h3>
<SettingRow id="writing-direction" let:labelId>
  <SettingChoice
    options={[
      { id: 'vertical-rl', text: 'Vertical' },
      { id: 'horizontal-tb', text: 'Horizontal' }
    ]}
    value={$writing$}
    labelledby={labelId}
    testid="look-writing"
    on:change={({ detail }) => writing$.next(detail)}
  />
</SettingRow>
<SettingRow
  id="page-margin"
  description={vertical
    ? 'Empty space at the left and right of the screen.'
    : 'Empty space at the top and bottom of the screen.'}
  let:labelId
>
  <SettingField unit="px">
    <input
      type="number"
      step="10"
      min="0"
      aria-labelledby={labelId}
      value={$margin$}
      data-testid="look-margin"
      on:change={(e) => setNumber(margin$, e, 0)}
    />
  </SettingField>
</SettingRow>
<SettingRow
  id="longest-line"
  description={vertical
    ? 'How tall a line of vertical text may get, for large screens. 0: as tall as the screen allows.'
    : 'How wide a line of text may get, for large screens. 0: as wide as the screen allows.'}
  let:labelId
>
  <SettingField unit="px">
    <input
      type="number"
      step="50"
      min="0"
      aria-labelledby={labelId}
      value={$limit$}
      data-testid="look-limit"
      on:change={(e) => setNumber(limit$, e, 0)}
    />
  </SettingField>
</SettingRow>
{#if shows('page-columns')}
  <SettingRow id="page-columns" tags={['pages']} let:labelId>
    <SettingField unit="columns">
      <input
        type="number"
        step="1"
        min="0"
        aria-labelledby={labelId}
        value={$columns$}
        data-testid="look-columns"
        on:change={(e) => setNumber(columns$, e, 0)}
      />
    </SettingField>
  </SettingRow>
{/if}
{#if shows('font-kerning')}
  <SettingRow id="font-kerning" layout="inline" let:labelId>
    <SettingSwitch
      checked={$kerning$}
      labelledby={labelId}
      testid="look-kerning"
      on:change={({ detail }) => kerning$.next(detail)}
    />
  </SettingRow>
  <SettingRow id="font-vpal" layout="inline" let:labelId>
    <SettingSwitch
      checked={$vpal$}
      labelledby={labelId}
      testid="look-vpal"
      on:change={({ detail }) => vpal$.next(detail)}
    />
  </SettingRow>
  <SettingRow
    id="text-orientation"
    description={$orientation$ === 'upright'
      ? 'Upright: they stand up like Japanese characters.'
      : 'Sideways: they are turned 90° clockwise and run with the line.'}
    let:labelId
  >
    <SettingChoice
      options={[
        { id: 'mixed', text: 'Sideways' },
        { id: 'upright', text: 'Upright' }
      ]}
      value={$orientation$}
      labelledby={labelId}
      testid="look-orientation"
      on:change={({ detail }) => orientation$.next(detail)}
    />
  </SettingRow>
{/if}
{#if shows('hide-furigana')}
  <h3 class="lang-head">Furigana</h3>
  <SettingRow id="hide-furigana" layout="inline" let:labelId>
    <SettingSwitch
      checked={$hideFurigana$}
      labelledby={labelId}
      testid="look-furigana"
      on:change={({ detail }) => hideFurigana$.next(detail)}
    />
  </SettingRow>
  {#if $hideFurigana$}
    <SettingRow
      id="furigana-style"
      child
      description={FURIGANA_STYLES[$furiganaStyle$]}
      let:labelId
    >
      <SettingChoice
        options={[
          { id: FuriganaStyle.Partial, text: 'Faint' },
          { id: FuriganaStyle.Full, text: 'On hover' },
          { id: FuriganaStyle.Toggle, text: 'On tap' },
          { id: FuriganaStyle.Hide, text: 'Never' }
        ]}
        value={$furiganaStyle$}
        labelledby={labelId}
        testid="look-furigana-style"
        on:change={({ detail }) => furiganaStyle$.next(detail)}
      />
    </SettingRow>
  {/if}
{/if}
