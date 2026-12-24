/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { Collection, CollectionItem } from '$lib/collections/collections';
import {
  collectionMembership,
  isCoverBlurred,
  type BlurBook,
  type CoverBlurDefault,
  type CoverRules
} from '$lib/library/cover-blur';
import type { BookState } from '$lib/sync/book-state';

/**
 * Whether a book's title stays out of the Discord status: when its cover is blurred. The rules
 * count even on a device set to show every cover (that setting is about this screen, not about
 * who sees the title elsewhere).
 */
export function titleHidden(input: {
  book: BlurBook;
  state: BookState | undefined;
  rules: CoverRules;
  fallback: CoverBlurDefault;
  collections: readonly Collection[];
  items: ReadonlyMap<string, readonly CollectionItem[]>;
  onDevice: boolean;
  audioOnDevice: boolean;
}): boolean {
  return isCoverBlurred(input.state?.blur, input.book, {
    rules: input.rules,
    fallback: input.fallback === 'all' ? 'all' : 'rules',
    inCollection: collectionMembership({
      rules: input.rules,
      collections: input.collections,
      items: input.items,
      states: new Map(input.state ? [[input.book.id, input.state]] : []),
      onDevice: () => input.onDevice,
      audioOnDevice: () => input.audioOnDevice
    })
  });
}
