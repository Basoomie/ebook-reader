/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableBooleanLocalStorageSubject } from '$lib/data/internal/writable-boolean-local-storage-subject';
import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';

/**
 * Per device: where the book page shows "日本語 | English | Manga": at the right end of the
 * ← Back row (default) or centred under the cover.
 */
export type EditionSwitchPlace = 'back' | 'cover';
export const editionSwitchPlace$ = writableStringLocalStorageSubject<EditionSwitchPlace>()(
  'editionSwitchPlace',
  'back'
);

/** The same on every device: a line naming editions RanobeDB knows that no library holds. */
export const editionMissingLine$ = writableBooleanLocalStorageSubject()(
  'editionMissingLine',
  false
);
