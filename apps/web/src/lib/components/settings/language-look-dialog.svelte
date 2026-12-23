<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The look settings of one language on this device (Settings › Reader › Languages, Edit):
   * docs/design/reader-languages.md section 14. Every change applies at once, like the
   * reader's Appearance panel, which shows the same settings for the open book.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import SettingField from '$lib/components/settings/setting-field.svelte';
  import SettingSwitch from '$lib/components/settings/setting-switch.svelte';
  import ThemeSetNote from '$lib/components/settings/theme-set-note.svelte';
  import type { ToggleOption } from '$lib/components/button-toggle-group/toggle-option';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import { customThemes$, einkMode$, theme$ } from '$lib/data/store';
  import { customFontNames$ } from '$lib/fonts/server-fonts-browser';
  import { lookOf } from '$lib/reader-language/book-look';
  import { languageLabel } from '$lib/reader-language/language-looks';
  import { lookFonts, withCurrent } from '$lib/reader-language/look-fonts';
  import { themeLook, THEME_LOOK_KEYS } from '$lib/reader-language/theme-look';

  export let language: string;
  export let existingThemes: ToggleOption<string>[] = [];

  const dispatch = createEventDispatcher<{ close: void }>();
  const id = `look-${Math.random().toString(36).slice(2, 10)}`;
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
  $: locked = THEME_LOOK_KEYS.filter((key) => set[key] !== undefined);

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
</script>

<Modal
  title="{languageLabel(language)} books"
  subtitle="On this device"
  size="md"
  testid="language-look-dialog"
  on:close={() => dispatch('close')}
>
  <ModalSection title="Text">
    {#if locked.length}
      <div class="mb-2">
        <ThemeSetNote theme={$theme$} keys={locked} {existingThemes} />
      </div>
    {/if}
    <div class="grid gap-2 pb-3 sm:grid-cols-2">
      <label class="c-modal-field">
        <span class="c-modal-label">Font</span>
        <select
          class="c-input w-full pr-10"
          value={set.fontFamilyGroupOne ?? $fontOne$}
          disabled={!!set.fontFamilyGroupOne}
          data-testid="look-font-one"
          on:change={(e) => fontOne$.next(e.currentTarget.value)}
        >
          {#each withCurrent(fonts.one, set.fontFamilyGroupOne ?? $fontOne$) as font (font)}
            <option value={font}>{font}</option>
          {/each}
        </select>
      </label>
      <label class="c-modal-field">
        <span class="c-modal-label">Second font (headings, emphasis)</span>
        <select
          class="c-input w-full pr-10"
          value={set.fontFamilyGroupTwo ?? $fontTwo$}
          disabled={!!set.fontFamilyGroupTwo}
          data-testid="look-font-two"
          on:change={(e) => fontTwo$.next(e.currentTarget.value)}
        >
          {#each withCurrent(fonts.two, set.fontFamilyGroupTwo ?? $fontTwo$) as font (font)}
            <option value={font}>{font}</option>
          {/each}
        </select>
      </label>
    </div>
    <div class="c-modal-row">
      <label class="c-modal-row-main c-modal-row-title" for="{id}-size">Size</label>
      <SettingField unit="px">
        <input
          id="{id}-size"
          type="number"
          min="8"
          max="80"
          value={set.fontSize ?? $size$}
          disabled={set.fontSize !== undefined}
          data-testid="look-size"
          on:change={(e) => setNumber(size$, e, 8, 80)}
        />
      </SettingField>
    </div>
    <div class="c-modal-row">
      <label class="c-modal-row-main c-modal-row-title" for="{id}-line">Line height</label>
      <SettingField>
        <input
          id="{id}-line"
          type="number"
          step="0.05"
          min="1"
          max="4"
          value={$lineHeight$}
          data-testid="look-line-height"
          on:change={(e) => setNumber(lineHeight$, e, 1, 4)}
        />
      </SettingField>
    </div>
    <div class="c-modal-row">
      <label class="c-modal-row-main c-modal-row-title" for="{id}-indent">
        Indent of a paragraph’s first line
      </label>
      <SettingField unit="rem">
        <input
          id="{id}-indent"
          type="number"
          step="0.25"
          min="0"
          value={$indent$}
          data-testid="look-indent"
          on:change={(e) => setNumber(indent$, e, 0)}
        />
      </SettingField>
    </div>
    <div class="c-modal-row">
      <div class="c-modal-row-main c-modal-row-title" id="{id}-spacing">
        Space between paragraphs
      </div>
      <SettingChoice
        options={[
          { id: 'auto', text: 'None' },
          { id: 'manual', text: 'Set' }
        ]}
        value={$spacing$}
        labelledby="{id}-spacing"
        testid="look-spacing"
        on:change={({ detail }) => setSpacing(detail)}
      />
    </div>
    {#if $spacing$ === 'manual'}
      <div class="c-modal-row">
        <label class="c-modal-row-main c-modal-row-title" for="{id}-space">
          Above and below each paragraph
        </label>
        <SettingField unit="rem">
          <input
            id="{id}-space"
            type="number"
            step="0.5"
            min="0"
            value={$space$}
            on:change={(e) => setNumber(space$, e, 0)}
          />
        </SettingField>
      </div>
    {/if}
    <div class="c-modal-row">
      <div class="c-modal-row-main c-modal-row-title" id="{id}-justify">Straight right edge</div>
      <SettingSwitch
        checked={$justify$}
        labelledby="{id}-justify"
        testid="look-justify"
        on:change={({ detail }) => justify$.next(detail)}
      />
    </div>
    <div class="c-modal-row">
      <div class="c-modal-row-main c-modal-row-title" id="{id}-pretty">
        Avoid very short last lines
      </div>
      <SettingSwitch
        checked={$prettyWrap$}
        labelledby="{id}-pretty"
        on:change={({ detail }) => prettyWrap$.next(detail)}
      />
    </div>
    <div class="c-modal-row">
      <div class="c-modal-row-main c-modal-row-title" id="{id}-over">
        These settings over the book’s own styles
      </div>
      <SettingSwitch
        checked={$overStyles$}
        labelledby="{id}-over"
        on:change={({ detail }) => overStyles$.next(detail)}
      />
    </div>
  </ModalSection>

  <ModalSection title="Page">
    <div class="c-modal-row">
      <div class="c-modal-row-main c-modal-row-title" id="{id}-writing">Writing</div>
      <SettingChoice
        options={[
          { id: 'vertical-rl', text: 'Vertical' },
          { id: 'horizontal-tb', text: 'Horizontal' }
        ]}
        value={$writing$}
        labelledby="{id}-writing"
        testid="look-writing"
        on:change={({ detail }) => writing$.next(detail)}
      />
    </div>
    <div class="c-modal-row">
      <label class="c-modal-row-main c-modal-row-title" for="{id}-margin">
        {vertical ? 'Margin, left and right' : 'Margin, top and bottom'}
      </label>
      <SettingField unit="px">
        <input
          id="{id}-margin"
          type="number"
          step="10"
          min="0"
          value={$margin$}
          data-testid="look-margin"
          on:change={(e) => setNumber(margin$, e, 0)}
        />
      </SettingField>
    </div>
    <div class="c-modal-row">
      <label class="c-modal-row-main c-modal-row-title" for="{id}-limit">
        {vertical ? 'Tallest line' : 'Widest line'} (0 = no limit)
      </label>
      <SettingField unit="px">
        <input
          id="{id}-limit"
          type="number"
          step="50"
          min="0"
          value={$limit$}
          data-testid="look-limit"
          on:change={(e) => setNumber(limit$, e, 0)}
        />
      </SettingField>
    </div>
    {#if !vertical}
      <div class="c-modal-row">
        <label class="c-modal-row-main c-modal-row-title" for="{id}-columns">
          Columns on a page (0 = by its width)
        </label>
        <SettingField>
          <input
            id="{id}-columns"
            type="number"
            step="1"
            min="0"
            value={$columns$}
            on:change={(e) => setNumber(columns$, e, 0)}
          />
        </SettingField>
      </div>
    {:else}
      <div class="c-modal-row">
        <div class="c-modal-row-main c-modal-row-title" id="{id}-kerning">Font kerning</div>
        <SettingSwitch
          checked={$kerning$}
          labelledby="{id}-kerning"
          on:change={({ detail }) => kerning$.next(detail)}
        />
      </div>
      <div class="c-modal-row">
        <div class="c-modal-row-main c-modal-row-title" id="{id}-vpal">Proportional spacing</div>
        <SettingSwitch
          checked={$vpal$}
          labelledby="{id}-vpal"
          on:change={({ detail }) => vpal$.next(detail)}
        />
      </div>
      <div class="c-modal-row">
        <div class="c-modal-row-main c-modal-row-title" id="{id}-orientation">
          Latin letters stand upright
        </div>
        <SettingSwitch
          checked={$orientation$ === 'upright'}
          labelledby="{id}-orientation"
          on:change={({ detail }) => orientation$.next(detail ? 'upright' : 'mixed')}
        />
      </div>
    {/if}
  </ModalSection>

  {#if language === 'ja'}
    <ModalSection title="Furigana">
      <div class="c-modal-row">
        <div class="c-modal-row-main c-modal-row-title" id="{id}-furigana">Hide furigana</div>
        <SettingSwitch
          checked={$hideFurigana$}
          labelledby="{id}-furigana"
          on:change={({ detail }) => hideFurigana$.next(detail)}
        />
      </div>
      {#if $hideFurigana$}
        <SettingChoice
          options={[
            { id: FuriganaStyle.Partial, text: 'Faint' },
            { id: FuriganaStyle.Full, text: 'On hover' },
            { id: FuriganaStyle.Toggle, text: 'On tap' },
            { id: FuriganaStyle.Hide, text: 'Never' }
          ]}
          value={$furiganaStyle$}
          label="How furigana is hidden"
          on:change={({ detail }) => furiganaStyle$.next(detail)}
        />
      {/if}
    </ModalSection>
  {/if}
</Modal>
