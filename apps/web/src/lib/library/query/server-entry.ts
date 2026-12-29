/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Entry point of the storage server's copy of the search parser
 * (`apps/storage-server/vendor/library-query.cjs`, built by `pnpm build:server-query`).
 * The server parses with exactly this code and turns the result into SQL itself.
 */

export {
  parseQuery,
  usesBookState,
  usesRegex,
  QUERY_FIELDS,
  QUERY_LIMITS,
  QUERY_STATUSES
} from './parse';

// Series and author figures (docs/design/series-figures.md): the same rules on both sides.
export {
  seriesFigures,
  pickFigure,
  worksFigure,
  figureKey,
  figureSortValue,
  figureTermValue,
  figureMatches,
  DEFAULT_KEPT_RULES,
  DEFAULT_SCORE_PARAMS
} from '../series-figures';

// The Library's Overview tab (docs/design/library-overview.md): the same counting on both sides.
export { libraryOverview, lastMonths } from '../overview';

// The Filters panel (2026-12-27): the same reading of the search and the same counting.
export { panelLabel, panelPicks, withoutPanel } from './filter-panel';
export { FacetIndex, facetCounts, facetGroups, facetTotals, newBits, setBit } from '../facets';

// The Audience filter (2026-12-28).
export { AUDIENCE_TERMS, answerIs, audienceWord } from '../audience';

// One tag across languages and lang: (2026-12-07): the same terms, guard and names on both sides.
export {
  TAG_TERMS,
  TERM_SEPARATOR,
  labelGuard,
  termRaises,
  termOfLabel,
  formerNames,
  termOfGroupName,
  termGroupName,
  labelView,
  queryLabelLang,
  bookTags,
  bookHasTag,
  isTagLabelMode,
  DEFAULT_TAG_LABEL_MODE,
  // The user's two-name tags (2026-12-28): set from the cleanup's settings, in every thread.
  setUserTerms,
  userTermInputs,
  termsVersion,
  USER_TERM_PREFIX
} from '../tag-terms';
export {
  normalizeLangCode,
  shortLangCode,
  languageName,
  bookLanguages,
  languagesMatch
} from '../languages';
