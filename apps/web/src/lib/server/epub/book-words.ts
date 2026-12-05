/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { Section } from '$lib/data/database/books-db/versions/v3/books-db-v3';
import { wordText, wordsInText } from '$lib/functions/get-word-count';

/**
 * English books part C (stage 3, the same text): a book's words exactly as the reader counts
 * them (get-word-count.ts over the imported HTML: no furigana in <rt>, nothing hidden, a break
 * at every block element). The list's length equals the reader's word count.
 */
export interface BookWords {
  /** The words, in reading order, as written (case and accents kept). */
  words: string[];
  /**
   * The reader's chapters (main TOC sections): where each starts in `words`. A word that runs
   * across two sections (sections that aren't block elements) counts in the first.
   */
  chapters: { start: number; label: string }[];
  /** <ruby> elements in the imported HTML. */
  ruby: number;
  /** TOC entries the import found (sections that are main chapters). */
  tocEntries: number;
}

/** The words of the import's own element (`generateEpubHtml`'s `element`). */
export function bookWordsFromElement(container: Element, sections: Section[]): BookWords {
  const sectionOf = new Map(sections.map((s) => [s.reference, s]));
  const words = wordsInText(wordText(container));
  const chapters: { start: number; label: string }[] = [];
  let offset = 0;

  for (const child of Array.from(container.children)) {
    const section = sectionOf.get(child.id);

    if (!chapters.length || (section && !section.parentChapter)) {
      chapters.push({ start: Math.min(offset, words.length), label: section?.label?.trim() ?? '' });
    }
    offset += wordsInText(wordText(child)).length;
  }

  return {
    words,
    chapters,
    ruby: container.getElementsByTagName('ruby').length,
    tocEntries: sections.filter((s) => !s.parentChapter && s.label?.trim()).length
  };
}
