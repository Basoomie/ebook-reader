/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  overviewLevelBooks$,
  overviewOnCollections$,
  overviewPaceDays$
} from '$lib/library/overview-settings';
import {
  addCharactersOnCompletion$,
  customThemes$,
  keepLocalStatisticsOnDeletion$,
  overwriteBookCompletion$,
  speedGoalMinMinutes$,
  startDayHoursForTracker$,
  statsWeekStart$,
  unknownBookLanguage$
} from '$lib/data/store';
import {
  ankiAudioMatchThreshold$,
  ankiAudioMaxSeconds$,
  ankiPictureMaxSide$,
  ankiPictureQuality$,
  ankiAutoEnrich$,
  ankiAutoEnrichSeconds$,
  ankiFieldMapping$,
  ankiLookBackDays$,
  ankiTagPrefix$
} from '$lib/anki/settings';
import {
  ttsChapterPauseMs$,
  ttsDialoguePauseMs$,
  speakerUnsureBelow$,
  ttsParagraphPauseMs$,
  ttsSentencePauseMs$
} from '$lib/audio/tts-settings';
import {
  summaryAutoOnFirstCompletion$,
  summaryLanguages$,
  summaryRecapAuto$,
  summarySpoilerBlur$
} from '$lib/summaries/settings';
import { reviewSpoilers$ } from '$lib/reviews/settings';
import { editionMissingLine$ } from '$lib/editions/settings';
import {
  bookSearchHistoryLimit$,
  bookSearchHistoryOn$,
  searchHistoryLimit$,
  searchHistoryOn$
} from '$lib/search-history/settings';
import {
  searchHeaderButton$,
  searchReadsAsOn$,
  searchSuggestionsOn$
} from '$lib/library/search-settings';
import {
  recentlyViewedDwellSeconds$,
  recentlyViewedKeep$,
  recentlyViewedKeepBooks$,
  recentlyViewedKeepDays$,
  recentlyViewedOn$,
  recentlyViewedBooks$,
  recentlyViewedSeries$,
  recentlyViewedAuthors$,
  recentlyViewedTags$
} from '$lib/recently-viewed/settings';
import { libraryThemes$ } from '$lib/library/settings';
import { nextInSeriesBonus$, nextInSeriesOn$ } from '$lib/library/next-in-series-settings';
import { wordCountLanguages$ } from '$lib/library/count-unit';
import { tagLabelsMixed$ } from '$lib/library/tag-terms-settings';
import { ratingSortAcrossLanguages$ } from '$lib/library/rating-sort-settings';
import {
  pictureBookMaxChars$,
  pictureBookMinSharePercent$,
  pictureBooksAutomatic$
} from '$lib/picture-reader/settings';
import { audiobookHideFor$ } from '$lib/audio/audiobook-hide';
import {
  seriesKeptMaxPercent$,
  seriesKeptMinMonths$,
  seriesKeptMinReaders$,
  seriesKeptNeighbourPercent$
} from '$lib/library/series-figures-settings';
import { parseStoredValue, SETTINGS_REGISTRY } from '$lib/sync/settings-registry';

/**
 * The live settings a pulled global value is applied to. Setting the subject
 * also writes localStorage, exactly like a change made in the settings page.
 * Only used once global settings sync is switched on (WP5).
 */
export const GLOBAL_SETTING_SUBJECTS: Record<string, { next(value: never): void }> = {
  customThemes: customThemes$,
  unknownBookLanguage: unknownBookLanguage$,
  libraryThemes: libraryThemes$,
  startDayHoursForTracker: startDayHoursForTracker$,
  statsWeekStart: statsWeekStart$,
  speedGoalMinMinutes: speedGoalMinMinutes$,
  keepLocalStatisticsOnDeletion: keepLocalStatisticsOnDeletion$,
  overwriteBookCompletion: overwriteBookCompletion$,
  addCharactersOnCompletion: addCharactersOnCompletion$,
  ankiFieldMapping: ankiFieldMapping$,
  ankiLookBackDays: ankiLookBackDays$,
  ankiTagPrefix: ankiTagPrefix$,
  ankiAudioMatchThreshold: ankiAudioMatchThreshold$,
  ankiAudioMaxSeconds: ankiAudioMaxSeconds$,
  ankiPictureMaxSide: ankiPictureMaxSide$,
  ankiPictureQuality: ankiPictureQuality$,
  ankiAutoEnrich: ankiAutoEnrich$,
  ankiAutoEnrichSeconds: ankiAutoEnrichSeconds$,
  ttsSentencePauseMs: ttsSentencePauseMs$,
  ttsParagraphPauseMs: ttsParagraphPauseMs$,
  ttsChapterPauseMs: ttsChapterPauseMs$,
  ttsDialoguePauseMs: ttsDialoguePauseMs$,
  speakerUnsureBelow: speakerUnsureBelow$,
  summaryLanguages: summaryLanguages$,
  summarySpoilerBlur: summarySpoilerBlur$,
  // Book reviews (2026-12-02): spoilers the same on every device, as the summaries' blur.
  reviewSpoilers: reviewSpoilers$,
  editionMissingLine: editionMissingLine$,
  summaryAutoOnFirstCompletion: summaryAutoOnFirstCompletion$,
  summaryRecapAuto: summaryRecapAuto$,
  searchHistoryOn: searchHistoryOn$,
  searchHistoryLimit: searchHistoryLimit$,
  bookSearchHistoryOn: bookSearchHistoryOn$,
  bookSearchHistoryLimit: bookSearchHistoryLimit$,
  searchSuggestionsOn: searchSuggestionsOn$,
  searchReadsAsOn: searchReadsAsOn$,
  searchHeaderButton: searchHeaderButton$,
  recentlyViewedOn: recentlyViewedOn$,
  recentlyViewedDwellSeconds: recentlyViewedDwellSeconds$,
  recentlyViewedKeep: recentlyViewedKeep$,
  recentlyViewedKeepBooks: recentlyViewedKeepBooks$,
  recentlyViewedKeepDays: recentlyViewedKeepDays$,
  recentlyViewedBooks: recentlyViewedBooks$,
  recentlyViewedSeries: recentlyViewedSeries$,
  recentlyViewedAuthors: recentlyViewedAuthors$,
  recentlyViewedTags: recentlyViewedTags$,
  nextInSeriesOn: nextInSeriesOn$,
  nextInSeriesBonus: nextInSeriesBonus$,
  wordCountLanguages: wordCountLanguages$,
  tagLabelsMixed: tagLabelsMixed$,
  ratingSortAcrossLanguages: ratingSortAcrossLanguages$,
  pictureBooksAutomatic: pictureBooksAutomatic$,
  pictureBookMinSharePercent: pictureBookMinSharePercent$,
  pictureBookMaxChars: pictureBookMaxChars$,
  audiobookHideFor: audiobookHideFor$,
  seriesKeptMinReaders: seriesKeptMinReaders$,
  seriesKeptNeighbourPercent: seriesKeptNeighbourPercent$,
  seriesKeptMaxPercent: seriesKeptMaxPercent$,
  seriesKeptMinMonths: seriesKeptMinMonths$,
  overviewOnCollections: overviewOnCollections$,
  overviewLevelBooks: overviewLevelBooks$,
  overviewPaceDays: overviewPaceDays$
};

/** Applies one global setting. null (never set on the source device) leaves this device's value. */
export function applyGlobalSettingValue(key: string, raw: string | null): void {
  const subject = GLOBAL_SETTING_SUBJECTS[key];
  const spec = SETTINGS_REGISTRY[key];
  if (!subject || !spec || raw === null) return;
  subject.next(parseStoredValue(spec.type, raw) as never);
}
