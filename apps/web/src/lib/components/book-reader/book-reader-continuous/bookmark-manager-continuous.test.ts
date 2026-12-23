/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { BookmarkManagerContinuous } from './bookmark-manager-continuous';

describe('BookmarkManagerContinuous', () => {
  it('says where it jumps before the page moves, so a resize in between returns there', () => {
    const steps: string[] = [];
    const calculator = { verticalMode: false, getScrollPosByCharCount: () => 10082 };
    const manager = new BookmarkManagerContinuous(
      calculator as never,
      { scrollTo: ({ top }: ScrollToOptions) => steps.push(`scroll ${top}`) } as never,
      0,
      (count) => steps.push(`count ${count}`)
    );
    manager.scrollToBookmark({ exploredCharCount: 695 } as never);
    expect(steps).toEqual(['count 695', 'scroll 10082']);
  });
});
