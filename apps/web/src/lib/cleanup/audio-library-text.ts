/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

const AI_CLAUSES: [RegExp, string][] = [
  [/ \(and japanese-generated-new\/? for the AI books\)/g, ''],
  [/ \(and japanese-generated-new japanese-generated\)/g, ''],
  [/, [\d,]+ AI books in japanese-generated-new/g, ''],
  [/ and japanese-generated-new\//g, ''],
  // WP22b: the English switch also keeps every other file of yours with no torrent twin there.
  [
    /(?<![A-Za-z])([Tt])he five library-only files/g,
    '$1he library-only files (and your other files with no torrent twin)'
  ],
  // The old copy script's files were the Japanese library's only (the inventory copy).
  [/ and the old copy script’s files are kept in _inventory\/old-copy-script/g, ''],
  [/japanese-generated-new/g, '(no AI books)'],
  [/japanese-generated/g, '(no AI books)']
];

export function libraryText(
  text: string | null | undefined,
  library: string | null | undefined
): string {
  if (!library || library === 'japanese') return text ?? '';
  let s = text ?? '';
  for (const [re, to] of AI_CLAUSES) s = s.replace(re, to);
  return (
    s
      .replace(/japanese-new/g, `${library}-new`)
      .replace(/japanese-old/g, `${library}-old`)
      .replace(/japanese-merged/g, `${library}-merged`)
      // The English library's tags (WP22b decision 1).
      .replace(/ドラマCD/g, 'Dramatized')
      .replace(/複数ナレーター/g, 'Multiple Narrators')
      .replace(/\bjapanese\b/g, library)
      .replace(/Japanese Audiobooks/g, `${library[0].toUpperCase()}${library.slice(1)} Audiobooks`)
  );
}

/** A confirmation's words for the library (its title, paragraphs and button). */
export function libraryCopy<T extends { title: string; message: string[]; confirmLabel: string }>(
  copy: T,
  library: string | null | undefined
): T {
  if (!library || library === 'japanese') return copy;
  return {
    ...copy,
    title: libraryText(copy.title, library),
    message: copy.message.map((m) => libraryText(m, library)),
    confirmLabel: libraryText(copy.confirmLabel, library)
  };
}
