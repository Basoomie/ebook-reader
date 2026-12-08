/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';
import { DEFAULT_TAG_LABEL_MODE, type TagLabelMode } from './tag-terms';

/**
 * "Tag names when the view mixes languages" (one tag across languages, 2026-12-07; tag-terms.ts):
 * 'both' both labels of a stage-5 term ("ファンタジー · Fantasy"), 'used' both only where the view
 * holds books with both, 'most' the label most books in view carry. Every device; the server reads
 * it (catalog/tag-groups.ts `tagLabelModeOf`) for the Tags tab and the Overview.
 */
export const tagLabelsMixed$ = writableStringLocalStorageSubject<TagLabelMode>()(
  'tagLabelsMixed',
  DEFAULT_TAG_LABEL_MODE
);
