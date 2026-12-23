/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { isOPFType, type EpubContent, type EpubOPFContent } from './types';

/**
 * Files an EPUB lists but doesn't contain (the user, 2026-12-22: "Warn, then open" for a missing
 * page, "Everything except pages" may be skipped).
 *
 * - `page`: named by the reading order, a chapter or a page that is a picture;
 * - `picture`, `style`: a picture on a page, a stylesheet;
 * - `other`: a font, the contents list, a script…
 */
export type MissingEpubFileKind = 'page' | 'picture' | 'style' | 'other';

export interface MissingEpubFile {
  /** As the manifest writes it. */
  href: string;
  kind: MissingEpubFileKind;
}

/**
 * What an import does about them:
 * - `refuse` (the default): any missing file stops it, as it always did. The cleanup compares
 *   books with this, so a damaged file is never taken for a whole one;
 * - `skip-files`: everything but a page is skipped, a missing page stops it (counting);
 * - `mark-pages`: a missing page becomes a notice page as well (the reader, which asks first).
 */
export type MissingFilesMode = 'refuse' | 'skip-files' | 'mark-pages';

/** The hrefs the reading order reads, resolved as generate-epub-html.ts does. */
export function readingOrderHrefs(contents: EpubContent | EpubOPFContent): Set<string> {
  const items = isOPFType(contents)
    ? contents['opf:package']['opf:manifest']['opf:item']
    : contents.package.manifest.item;
  const refs = isOPFType(contents)
    ? contents['opf:package']['opf:spine']['opf:itemref']
    : contents.package.spine.itemref;
  const byId = new Map(items.map((item) => [item['@_id'], item]));
  const pageHref = (id: string | undefined) => {
    const item = id ? byId.get(id) : undefined;
    const type = item?.['@_media-type'];

    return type === 'application/xhtml+xml' || type === 'text/html' ? item?.['@_href'] : undefined;
  };
  const hrefs = new Set<string>();

  for (const ref of Array.isArray(refs) ? refs : [refs]) {
    const item = byId.get(ref['@_idref']);
    const href = pageHref(ref['@_idref']) ?? pageHref(item?.['@_fallback']) ?? item?.['@_href'];

    if (href) hrefs.add(href);
  }

  return hrefs;
}

export function missingFileKind(
  href: string,
  mediaType: string | undefined,
  pages: ReadonlySet<string>
): MissingEpubFileKind {
  if (pages.has(href)) return 'page';
  if (mediaType?.startsWith('image/')) return 'picture';
  return mediaType === 'text/css' ? 'style' : 'other';
}

const missingPageAttribute = 'data-ttu-missing-page';

export const isMissingPageNotice = (html: string) => html.includes(`${missingPageAttribute}="`);

/** On the notice of a missing page; also how a stored copy says which pages it lacks. */
export function missingPageMark(href: string) {
  return `${missingPageAttribute}="${encodeURIComponent(href).replace(/'/g, '%27')}"`;
}

const escapeText = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page shown where the file lacks one. Its words are `aria-hidden`, which every count of
 * characters and words leaves out; the label gives them to a screen reader. No apostrophes: they
 * get a gap after them in vertical text.
 */
export function missingPageHtml(href: string) {
  const text = `This page is not in the file of the book (${escapeText(href)}). It may be a picture or a whole chapter.`;

  return (
    `<html><body><div ${missingPageMark(href)} role="note" aria-label="Missing page. ${text}">` +
    `<div aria-hidden="true"><p><strong>Missing page</strong></p><p>${text}</p></div></div></body></html>`
  );
}

/** What is stored of a book on this device, as far as it shows what a file must not lose. */
export interface StoredBookParts {
  elementHtml: string;
  blobs?: Record<string, unknown>;
  styleSheet?: string;
  sections?: { parentChapter?: string }[];
}

/** True when a file with missing parts would take something away from the copy already here. */
export function losesStoredParts(
  stored: StoredBookParts,
  next: StoredBookParts,
  missing: readonly MissingEpubFile[]
) {
  const chapters = (book: StoredBookParts) =>
    (book.sections ?? []).filter((section) => !section.parentChapter).length;

  return missing.some(({ href, kind }) => {
    if (kind === 'page') return !stored.elementHtml.includes(missingPageMark(href));
    if (kind === 'picture') return !!stored.blobs && href in stored.blobs;
    if (kind === 'style') return (stored.styleSheet ?? '').length > (next.styleSheet ?? '').length;
    return chapters(stored) > chapters(next);
  });
}
