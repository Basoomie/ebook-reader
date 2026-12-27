/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Every localStorage-backed setting, classified for sync (WP4, design §5):
 *
 * - global: one value for all devices (lww). On once a device is the settings
 *   source (WP5, settings-source.ts); every other device takes the shared
 *   values over before publishing any. A key added here later is taken over
 *   the same way on devices that adopted before it existed (settings-sync.ts).
 * - device: this device's own value. Published as `device:<id>:<key>` so
 *   another device can copy it ("Copy settings from another device" in
 *   Settings > Data copies every device key); never applied automatically.
 * - local:  never leaves the device (the AnkiConnect keys, bookkeeping,
 *   things that are records of their own).
 *
 * A key missing here is treated as local. A test fails when a settings file
 * gains a key that isn't listed (or one listed here disappears).
 * Whispersync's own settings (lib/whispersync/lib/stores.ts) are listed too:
 * per device, except its AnkiConnect key.
 */

export type SettingScope = 'global' | 'device' | 'local';
/** How the subject stores the value in localStorage (see lib/data/internal). */
export type SettingType = 'String' | 'Number' | 'Boolean' | 'Object' | 'Array' | 'Set';

export interface SettingSpec {
  scope: SettingScope;
  type: SettingType;
}

const g = (type: SettingType): SettingSpec => ({ scope: 'global', type });
const d = (type: SettingType): SettingSpec => ({ scope: 'device', type });
const l = (type: SettingType): SettingSpec => ({ scope: 'local', type });

export const SETTINGS_REGISTRY: Record<string, SettingSpec> = {
  // --- lib/data/store.ts: appearance (per device) ---
  theme: d('String'),
  customThemes: g('Object'),
  followSystemTheme: d('Boolean'),
  lightTheme: d('String'),
  darkTheme: d('String'),
  einkMode: d('Boolean'),
  autoScrollMultiplier: d('Number'),
  fontFamilyGroupOne: d('String'),
  fontFamilyGroupTwo: d('String'),
  fontSize: d('Number'),
  lineHeight: d('Number'),
  textIndentation: d('Number'),
  textMarginValue: d('Number'),
  hideSpoilerImage: d('Boolean'),
  hideSpoilerImageMode: d('String'),
  hideFurigana: d('Boolean'),
  furiganaStyle: d('String'),
  writingMode: d('String'),
  enableVerticalFontKerning: d('Boolean'),
  enableFontVPAL: d('Boolean'),
  verticalTextOrientation: d('String'),
  prioritizeReaderStyles: d('Boolean'),
  enableTextJustification: d('Boolean'),
  enableTextWrapPretty: d('Boolean'),
  textMarginMode: d('String'),
  languageLooks: d('Object'),
  // Which language a book is in is the same on every device.
  unknownBookLanguage: g('String'),
  languageLookNoted: l('Boolean'),
  enableReaderWakeLock: d('Boolean'),
  showCharacterCounter: d('Boolean'),
  showPercentage: d('Boolean'),
  showFooterChapterCharacterCounter: d('Boolean'),
  showFooterChapterPercentage: d('Boolean'),
  viewMode: d('String'),
  secondDimensionMaxValue: d('Number'),
  firstDimensionMargin: d('Number'),
  pageColumns: d('Number'),
  verticalCustomReadingPosition: d('Number'),
  horizontalCustomReadingPosition: d('Number'),

  // --- reader behaviour (per device) ---
  swipeThreshold: d('Number'),
  disableWheelNavigation: d('Boolean'),
  autoPositionOnResize: d('Boolean'),
  avoidPageBreak: d('Boolean'),
  pauseTrackerOnCustomPointChange: d('Boolean'),
  customReadingPointEnabled: d('Boolean'),
  selectionToBookmarkEnabled: d('Boolean'),
  enableTapEdgeToFlip: d('Boolean'),
  zenMode: d('Boolean'),
  mouseDragPageTurn: d('Boolean'),
  mouseDragThreshold: d('Number'),
  pageTurnAnimation: d('String'),
  pageCurlDuration: d('Number'),
  jumpHistoryLimit: d('Number'),
  highlightLastColor: d('Number'),
  highlightRefindChars: d('Number'),
  highlightBarAnySelection: d('Boolean'),
  confirmClose: d('Boolean'),
  manualBookmark: d('Boolean'),
  autoBookmark: d('Boolean'),
  autoBookmarkTime: d('Number'),
  requestPersistentStorage: d('Boolean'),
  importHTMLFixMode: d('String'),
  restrictImportFixToAnchor: d('Boolean'),
  confirmStatisticsDeletion: d('Boolean'),

  // --- tracker (per device, decisions.md) ---
  statisticsEnabled: d('Boolean'),
  trackerAutoPause: d('String'),
  openTrackerOnCompletion: d('Boolean'),
  trackerAutoStartTime: d('Number'),
  trackerIdleTime: d('Number'),
  trackerLongPressTime: d('Number'),
  trackerForwardSkipThreshold: d('Number'),
  trackerBackwardSkipThreshold: d('Number'),
  trackerSkipThresholdAction: d('String'),
  trackerPopupDetection: d('Boolean'),
  adjustStatisticsAfterIdleTime: d('Boolean'),
  timeLeftRecentMinutes: d('Number'),
  timeLeftMinMinutes: d('Number'),
  bottomBarTimeLeft: d('String'),
  onTrackDot: d('Boolean'),
  onTrackDotRule: d('String'),

  // --- pacer (per device, Season 2 Phase 10) ---
  pacerMode: d('String'),
  pacerSpeed: d('Number'),
  pacerWordsPerMinute: d('Number'),
  pacerTurnPages: d('Boolean'),
  pacerKeepBehind: d('Number'),
  pacerEinkStep: d('String'),
  pacerLookupResume: d('Number'),
  pacerIdleMinutes: d('Number'),
  pacerTextlessPageSeconds: d('Number'),

  // --- read-aloud with the PC voice (per device, Season 2 Phase 12 session 3) ---
  readAloudSpeed: d('Number'),
  readAloudAheadSeconds: d('Number'),
  readAloudLookupResume: d('Number'),

  // --- statistics rules that must agree across devices (global) ---
  startDayHoursForTracker: g('Number'),
  statsWeekStart: g('Number'),
  speedGoalMinMinutes: g('Number'),
  keepLocalStatisticsOnDeletion: g('Boolean'),
  overwriteBookCompletion: g('Boolean'),
  addCharactersOnCompletion: g('Boolean'),

  // (WP15e: the old sync's settings and storage sources were removed; unlisted keys,
  // e.g. their values still in localStorage, count as local and never leave the device.)

  // --- local: the current goal (goals sync as records of their own), goal-sync bookkeeping,
  // and ttsu's one-time hint for its old web address ---
  readingGoal: l('Object'),
  lastReadingGoalsModified: l('Number'),
  domainHintSeen: l('Boolean'),
  // --- local: lib/discord-status/settings.ts, the server's answer kept (every sync refreshes it) ---
  discordStatusOn: l('Boolean'),

  // --- remembered choices (per device: copied with the device's other settings) ---
  lastBlurredTrackerItems: d('Set'),
  lastReadingDataHeatmapAggregationMode: d('String'),

  // --- lib/library/settings.ts (per device) ---
  libraryRequestTimeoutSeconds: d('Number'),
  libraryServerCheckSeconds: d('Number'),
  libraryFilter: d('String'),
  libraryView: d('String'),
  libraryInfoLine: d('Boolean'),
  libraryTitleMode: d('String'),
  librarySort: d('String'),
  libraryGroupSort: d('String'),
  collectionGroupsAs: d('String'),
  collectionSectionsBy: d('String'),
  // (cleanupLibrariesAs, the side-by-side layout of /cleanup, was removed with the cleanup pages
  // redesign, 2026-12-27: unlisted now, so an old stored value is local and never leaves the device.)
  notesBookSort: d('String'),
  notesHighlightSort: d('String'),
  libraryCoverSize: d('Number'),
  libraryAutoLoad: d('Boolean'),
  libraryBulkDownloadMode: d('String'),
  libraryDownloadConfirmGb: d('Number'),
  libraryLook: d('String'),
  libraryThemes: g('Object'), // your own library themes, shared like customThemes
  libraryLightTheme: d('String'),
  libraryDarkTheme: d('String'),
  libraryCoverBlur: d('String'),
  bookIllustrationsPosition: d('String'),
  // lib/editions/settings.ts (2026-12-08): the editions switch's place per device, the line
  // naming editions no library holds on every device.
  editionSwitchPlace: d('String'),
  editionMissingLine: g('Boolean'),

  // --- lib/sync/settings.ts (per device) ---
  recordSyncEnabled: d('Boolean'),
  syncDebounceSeconds: d('Number'),
  syncIntervalMinutes: d('Number'),
  positionPromptEnabled: d('Boolean'),
  positionPromptMinChars: d('Number'),
  readingStatusSettleSeconds: d('Number'),

  // --- lib/anki/settings.ts (WP14 "Enrich last card") ---
  ankiConnectUrl: d('String'),
  ankiConnectTimeoutSeconds: d('Number'),
  ankiNoticeSeconds: d('Number'),
  ankiConnectKey: l('String'), // AnkiConnect's key never leaves the device
  ankiFieldMapping: g('Object'),
  ankiLookBackDays: g('Number'),
  ankiTagPrefix: g('String'),
  ankiAudioMatchThreshold: g('Number'),
  ankiAudioMaxSeconds: g('Number'),
  ankiPictureMaxSide: g('Number'), // picture reader package 4: the page's picture on a card
  ankiPictureQuality: g('Number'),
  ankiAutoEnrich: g('Boolean'), // Phase 8: enrich a card made with Yomitan by itself
  ankiAutoEnrichSeconds: g('Number'), // how often auto-enrich asks Anki for new cards

  // --- lib/audio/tts-settings.ts (WP17: pauses in audiobooks made on the PC) ---
  ttsSentencePauseMs: g('Number'),
  ttsParagraphPauseMs: g('Number'),
  ttsChapterPauseMs: g('Number'),
  ttsDialoguePauseMs: g('Number'), // Season 2 Phase 12 session 4: between narration and dialogue
  speakerUnsureBelow: g('Number'), // Season 2 Phase 12 session 5: quotes to check (percent)

  // --- lib/reader-toolbar/settings.ts (per device, reader toolbars session 1). The old
  // bottom-bar switches ankiBottomBarButton, readAloudBottomBarButton and showReturnMarker
  // moved into readerBottomBar (unlisted now: their old values, if any, are local). ---
  readerToolbar: d('Array'),
  readerBottomBar: d('Array'),

  // --- lib/book-links/settings.ts (per device: the book page's links, Settings > Library) ---
  bookLinks: d('Array'),
  bookLinksPlacement: d('String'),
  bookLinksMoreAs: d('String'),
  bookLinksSearch: d('Boolean'),
  // lib/library/store-ratings.ts (per device: the store ratings' parts on the book page)
  bookRatingParts: d('Array'),
  // The English stores (Goodreads, Amazon US) this device hides (2026-12-08).
  bookRatingPartsHiddenEn: d('Array'),
  // lib/picture-reader/settings.ts (per device; picture reader package 1): the page direction
  // of a book whose file states none, the fit, and the pages made ready ahead.
  pictureReaderDirection: d('String'),
  pictureReaderFit: d('String'),
  pictureReaderPagesAhead: d('Number'),
  // Package 3: the view (auto / single / double / strip), the zoom kept over a page turn, and
  // the look (inverted, greys, darker by a percentage).
  pictureReaderView: d('String'),
  pictureReaderKeepZoom: d('Boolean'),
  pictureReaderInvert: d('Boolean'),
  pictureReaderGreyscale: d('Boolean'),
  pictureReaderDim: d('Number'),
  // Package 2: the text over the pages (when it shows, and its smallest size on screen).
  pictureReaderPageText: d('String'),
  pictureReaderPageTextMinSize: d('Number'),
  // The rule (picture reader stop 3; every device): "Automatic" follows it when the switch is
  // on; the server reads the two numbers (pages/picture-rule.ts).
  pictureBooksAutomatic: g('Boolean'),
  pictureBookMinSharePercent: g('Number'),
  pictureBookMaxChars: g('Number'),
  // lib/library/rating-sort-settings.ts: the Rating sort within each language or by the stars
  // (every device; the server reads it).
  ratingSortAcrossLanguages: g('String'),
  // lib/reviews/settings.ts (book reviews, 2026-12-02): the sources, Amazon's AI summary and the
  // strip per device; spoilers the same on every device (as the summaries' blur).
  reviewSources: d('Array'),
  reviewSourcesEnglish: d('Array'),
  reviewAmazonSummary: d('Boolean'),
  reviewStrip: d('String'),
  reviewSpoilers: g('String'),
  // "What readers say" (2026-12-06): the AI card in the panel and on the book page, per device.
  readersSayPanel: d('Boolean'),
  readersSayBookPage: d('Boolean'),

  // --- lib/summaries/settings.ts (book summaries: languages and spoiler blur the same on every
  // device; the Characters and Relationships layouts per device; the last language chosen
  // stays on the device) ---
  summaryLanguages: g('Array'),
  summarySpoilerBlur: g('String'),
  summaryCharacterLayout: d('String'),
  summaryRelationshipLayout: d('String'),
  summaryViewLang: l('String'),
  // Session 4b: the automatic-summaries switch (every device; the server reads it too) and the
  // description's own last language (this device only).
  summaryAutoOnFirstCompletion: g('Boolean'),
  descriptionViewLang: l('String'),
  // Session 5: "Update the story so far automatically" (every device; the server reads it too).
  summaryRecapAuto: g('Boolean'),

  // --- lib/search-history/settings.ts (every device, like the history itself; 2026-11-24) ---
  searchHistoryOn: g('Boolean'),
  searchHistoryLimit: g('Number'),
  bookSearchHistoryOn: g('Boolean'),
  bookSearchHistoryLimit: g('Number'),

  // --- lib/library/search-settings.ts (search palette step 1; every device; 2026-11-24) ---
  searchSuggestionsOn: g('Boolean'),
  searchReadsAsOn: g('Boolean'),
  // Search palette step 2: the header's button (every device) and Ctrl+K (this device).
  searchHeaderButton: g('Boolean'),
  searchPaletteCtrlK: d('Boolean'),

  // --- lib/recently-viewed/settings.ts (every device, like the list itself; 2026-11-24) ---
  recentlyViewedOn: g('Boolean'),
  recentlyViewedDwellSeconds: g('Number'),
  recentlyViewedKeep: g('String'),
  recentlyViewedKeepBooks: g('Number'),
  recentlyViewedKeepDays: g('Number'),
  recentlyViewedBooks: g('Boolean'),
  recentlyViewedSeries: g('Boolean'),
  recentlyViewedAuthors: g('Boolean'),
  recentlyViewedTags: g('Boolean'),

  // --- lib/library/next-in-series-settings.ts (every device; the server reads both) ---
  nextInSeriesOn: g('Boolean'),
  nextInSeriesBonus: g('Boolean'),
  // English library part G: the languages whose books count in words (the server reads it).
  wordCountLanguages: g('Array'),
  // One tag across languages (2026-12-07): the names of stage-5 tags where a view mixes
  // languages (lib/library/tag-terms-settings.ts; the server reads it).
  tagLabelsMixed: g('String'),
  // --- lib/audio/audiobook-hide.ts: the libraries and tags whose books hide the Audiobook
  // section and the reader's Audiobook menu (every device; 2026-12-04) ---
  audiobookHideFor: g('Object'),

  // --- lib/library/series-figures-settings.ts (every device; the server reads them) ---
  seriesKeptMinReaders: g('Number'),
  seriesKeptNeighbourPercent: g('Number'),
  seriesKeptMaxPercent: g('Number'),
  seriesKeptMinMonths: g('Number'),

  // --- lib/library/overview-settings.ts (the Library's Overview tab, 2026-11-28): the tab on
  // collections, "Your level" (the server reads it) and the pace window on every device; the
  // sections and the two sort switches per device, like Home's rows ---
  overviewOnCollections: g('Boolean'),
  overviewLevelBooks: g('Number'),
  overviewPaceDays: g('Number'),
  libraryOverviewSections: d('Array'),
  libraryOverviewGenreSort: d('String'),
  libraryOverviewAuthorSort: d('String'),

  // --- lib/calibre-edit/settings.ts (per device: Calibre metadata editing, Settings > Library) ---
  bookEditAs: d('String'),
  seriesEditAs: d('String'),
  bookRatingEmpty: d('String'),

  // --- lib/home/settings.ts (per device, WP7b) ---
  appOpenTarget: d('String'),
  homeRows: d('Array'),
  homeRowLength: d('Number'),

  // --- lib/whispersync/lib/stores.ts: whispersync's own settings (per device; its AnkiConnect
  // key never leaves the device, like ankiConnectKey). Not the dragged side-menu width
  // (ttu-whispersync-side-menu-width, plain localStorage in AudioBookMenu.svelte): unlisted, local. ---
  'ttu-whispersync-menu-position': d('String'),
  'ttu-whispersync-hide-footer-actions': d('Boolean'),
  'ttu-whispersync-player-playback-rate': d('Number'),
  'ttu-whispersync-reader-line-highlight-color': d('String'),
  'ttu-whispersync-reader-line-text-highlight-color': d('String'),
  'ttu-whispersync-reader-enable-line-highlight': d('Boolean'),
  'ttu-whispersync-reader-enable-line-text-highlight': d('Boolean'),
  'ttu-whispersync-reader-enable-auto-reload': d('Boolean'),
  'ttu-whispersync-reader-enable-filesystem-api': d('Boolean'),
  'ttu-whispersync-reader-enable-auto-scroll': d('Boolean'),
  'ttu-whispersync-reader-enable-tracker-auto-pause': d('Boolean'),
  'ttu-whispersync-reader-prevent-action-on-selection': d('Boolean'),
  'ttu-whispersync-reader-enable-menu-target': d('Boolean'),
  'ttu-whispersync-reader-scroll-mode': d('String'),
  'ttu-whispersync-reader-scroll-behavior': d('String'),
  'ttu-whispersync-reader-click-action': d('String'),
  'ttu-whispersync-reader-menu-open-mode': d('String'),
  'ttu-whispersync-reader-menu-pause-mode': d('String'),
  'ttu-whispersync-reader-menu-open-time': d('Number'),
  'ttu-whispersync-reader-tracker-pause-threshold': d('Number'),
  'ttu-whispersync-subtitles-enable-persist': d('Boolean'),
  'ttu-whispersync-subtitles-enable-auto-scroll': d('Boolean'),
  'ttu-whispersync-subtitles-copy-font-family': d('Boolean'),
  'ttu-whispersync-subtitles-copy-font-size': d('Boolean'),
  'ttu-whispersync-subtitles-copy-line-height': d('Boolean'),
  'ttu-whispersync-subtitles-prevent-action-on-selection': d('Boolean'),
  'ttu-whispersync-subtitles-click-action': d('String'),
  'ttu-whispersync-subtitles-actions-visibility': d('String'),
  'ttu-whispersync-subtitles-actions-visibility-time': d('Number'),
  'ttu-whispersync-subtitles-global-start-padding': d('Number'),
  'ttu-whispersync-subtitles-global-end-padding': d('Number'),
  'ttu-whispersync-subtitles-font-family': d('String'),
  'ttu-whispersync-subtitles-font-size': d('Number'),
  'ttu-whispersync-subtitles-line-height': d('Number'),
  'ttu-whispersync-player-enable-cover': d('Boolean'),
  'ttu-whispersync-player-enable-chapters': d('Boolean'),
  'ttu-whispersync-player-enable-wake-lock': d('Boolean'),
  'ttu-whispersync-player-enable-subtitle-copy': d('Boolean'),
  'ttu-whispersync-player-enable-dictionary-detection': d('Boolean'),
  'ttu-whispersync-player-auto-pause-mode': d('String'),
  'ttu-whispersync-player-rewind-time': d('Number'),
  'ttu-whispersync-player-alt-rewind-time': d('Number'),
  'ttu-whispersync-player-fast-forward-time': d('Number'),
  'ttu-whispersync-player-alt-fast-forward-time': d('Number'),
  'ttu-whispersync-player-playback-rate-decrease-time': d('Number'),
  'ttu-whispersync-player-playback-rate-increase-time': d('Number'),
  'ttu-whispersync-export-field-mode': d('String'),
  'ttu-whispersync-export-audio-processor': d('String'),
  'ttu-whispersync-export-audio-format': d('String'),
  'ttu-whispersync-export-audio-bitrate': d('Number'),
  'ttu-whispersync-export-cover-format': d('String'),
  'ttu-whispersync-export-enable-merge-selection-auto-clear': d('Boolean'),
  'ttu-whispersync-enable-ffmpeg-log': d('Boolean'),
  'ttu-whispersync-anki-add-subtitle-tag': d('Boolean'),
  'ttu-whispersync-anki-add-audio-tag': d('Boolean'),
  'ttu-whispersync-anki-allow-empty-key-field': d('Boolean'),
  'ttu-whispersync-anki-tag-list': d('String'),
  'ttu-whispersync-anki-duplicate-mode': d('String'),
  'ttu-whispersync-anki-url': d('String'),
  'ttu-whispersync-anki-key': l('String'),
  'ttu-whispersync-anki-deck': d('String'),
  'ttu-whispersync-anki-update-deck': d('String'),
  'ttu-whispersync-anki-model': d('String'),
  'ttu-whispersync-anki-update-model': d('String'),
  'ttu-whispersync-anki-sentence-field': d('String'),
  'ttu-whispersync-anki-update-sentence-field': d('String'),
  'ttu-whispersync-anki-sound-field': d('String'),
  'ttu-whispersync-anki-update-sound-field': d('String'),
  'ttu-whispersync-anki-cover-field': d('String'),
  'ttu-whispersync-anki-update-cover-field': d('String'),
  'ttu-whispersync-anki-enable-open-in-browser': d('Boolean'),
  'ttu-whispersync-action-list-of-reader': d('Array'),
  'ttu-whispersync-action-list-of-subtitles': d('Array'),
  'ttu-whispersync-action-list-of-footer': d('Array'),
  'ttu-whispersync-keybindings-enable-time-fallback': d('Boolean'),
  'ttu-whispersync-match-line-ignore-rp': d('Boolean'),
  'ttu-whispersync-match-line-similarity-threshold': d('Number'),
  'ttu-whispersync-match-line-max-attempts': d('Number'),
  'ttu-whispersync-match-words-found': d('Number'),
  'ttu-whispersync-match-warn-below': d('Number')
};

export function settingScope(key: string): SettingScope {
  return Object.prototype.hasOwnProperty.call(SETTINGS_REGISTRY, key)
    ? SETTINGS_REGISTRY[key].scope
    : 'local';
}

export function keysWithScope(scope: SettingScope): string[] {
  return Object.keys(SETTINGS_REGISTRY).filter((key) => SETTINGS_REGISTRY[key].scope === scope);
}

/** Turns a raw localStorage string into the value its subject holds (same rules as lib/data/internal). */
export function parseStoredValue(type: SettingType, raw: string): unknown {
  switch (type) {
    case 'Number':
      return +raw;
    case 'Boolean':
      return !!+raw;
    case 'Object':
      return JSON.parse(raw || '{}');
    case 'Array':
      return JSON.parse(raw || '[]');
    case 'Set':
      return new Set(JSON.parse(raw || '[]'));
    default:
      return raw;
  }
}
