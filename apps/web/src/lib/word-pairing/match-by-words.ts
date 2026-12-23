/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Match for books in a language written with spaces (docs/design/audiobook-languages.md
 * section 4g): places the subtitle lines with pair-words.ts and writes them into the book just
 * as whispersync's matcher does (the same spans, stamps and figures), so playing, clips, Save,
 * Reset and other devices know no difference.
 */
import type { DiffDetail, Subtitle } from '$lib/whispersync/lib/general';
import {
  getTTUParent,
  normalizeString,
  type MatchInput,
  type MatchResult
} from '$lib/whispersync/lib/match';
import {
  caluclatePercentage,
  getBaseLineCSSSelectorForId,
  parseHTML,
  throwIfAborted
} from '$lib/whispersync/lib/util';
import { bookTextOf, type TextPiece } from './book-text';
import { MIN_FOUND, placeLines } from './pair-words';

/**
 * The setting's default: below this share of lines the recording doesn't read this book's text. Measured 2026-12-23, 11
 * recordings against 11 books: right pairs 82 % and up, another translation or a book that
 * shares passages 35 % and less, another book 3 % and less.
 */
export const FITS_FROM = 60;

const yieldOnce = () => new Promise((resolve) => setTimeout(resolve));

export async function matchByWords(input: MatchInput): Promise<MatchResult> {
  const { subtitles, signal } = input;
  const doc = input.doc ?? globalThis.document;
  const report = async (progress: number) => {
    input.onProgress?.(progress);
    await yieldOnce();
    throwIfAborted(signal);
  };

  throwIfAborted(signal);
  await report(5);
  const bookHTML = parseHTML(new DOMParser(), input.elementHtml);
  const before = bookHTML.textContent ?? '';
  const hint = input.hint?.();
  const whole = hint ? bookTextOf(bookHTML).text : '';
  const { text, pieces } = bookTextOf(
    bookHTML,
    hint &&
      ((node) => {
        if (node.textContent !== hint.nodeContent || getTTUParent(node)?.id !== hint.parentId) {
          return false;
        }
        node.parentElement!.dataset.ttuWhispersyncStartNode = '';
        return true;
      })
  );
  await report(20);
  const lines = subtitles.map((s) => s.text);
  const minFound = (input.settings.wordsFound?.() ?? MIN_FOUND * 100) / 100;
  const places = placeLines(lines, text, minFound);
  await report(50);
  // Judged on the whole book at the measured share, whatever the setting or the start point.
  const usual = hint || minFound !== MIN_FOUND ? placeLines(lines, whole || text) : places;
  const fit = lines.length ? (100 * usual.filter(Boolean).length) / lines.length : 100;
  await report(70);

  const subtitlesForDownload: Subtitle[] = [];
  const subtitleDiffDetails: DiffDetail[] = [];
  const unmatchedSubtitles: Subtitle[] = [];
  const placed: { start: number; end: number; id: string }[] = [];
  subtitles.forEach((subtitle, n) => {
    const place = places[n];
    if (!place) {
      unmatchedSubtitles.push(subtitle);
      subtitlesForDownload.push({ ...subtitle });
      return;
    }
    placed.push({ ...place, id: subtitle.id });
    const inBook = text.slice(place.start, place.end).replace(/\s+/g, ' ');
    if (normalizeString(inBook, true) === normalizeString(subtitle.text, true)) {
      subtitlesForDownload.push({ ...subtitle });
      return;
    }
    subtitlesForDownload.push({ ...subtitle, text: inBook });
    subtitleDiffDetails.push({ id: subtitle.id, original: subtitle.text, adjusted: inBook });
  });

  wrap(doc, pieces, placed);
  if ((bookHTML.textContent ?? '') !== before) throw new Error('the book’s text would change');
  await report(100);

  if (bookHTML.firstElementChild instanceof HTMLElement) {
    const { dataset } = bookHTML.firstElementChild;
    dataset.ttuWhispersyncMatchedBy = input.subtitleFileName();
    dataset.ttuWhispersyncMatchedOn = `${Date.now()}`;
    dataset.ttuWhispersyncMatchedSource = 'default';
  }

  const rate = (n: number, of: number) => `${n} / ${of} (${caluclatePercentage(n, of, false)}%)`;
  return {
    bookHTML,
    matchedSubtitles: placed.length,
    lineMatchRate: rate(placed.length, subtitles.length),
    bookSubtitleDiffRate: rate(subtitleDiffDetails.length, placed.length),
    subtitlesForDownload,
    subtitleDiffDetails,
    unmatchedSubtitles,
    ...(fit < (input.settings.warnBelow?.() ?? FITS_FROM) ? { poorFit: Math.round(fit) } : {})
  };
}

/**
 * Puts each placed line in spans of its own id, one per piece of text it covers. Spaces between
 * two lines go inside a span: the reader's text index skips text that is only spaces, so the
 * words on either side would run together in search, notes and Enrich.
 */
function wrap(
  doc: Document,
  pieces: TextPiece[],
  placed: { start: number; end: number; id: string }[]
): void {
  let first = 0;
  for (const { node, at } of pieces) {
    const text = node.data;
    const stop = at + text.length;
    while (first < placed.length && placed[first].end <= at) first += 1;
    if (first >= placed.length) return;
    if (placed[first].start >= stop || !/\S/.test(text)) continue;
    const parts = doc.createDocumentFragment();
    let from = 0;
    let span: HTMLSpanElement | null = null;
    for (let n = first; n < placed.length && placed[n].start < stop; n += 1) {
      const start = Math.max(0, placed[n].start - at);
      const end = Math.min(text.length, placed[n].end - at);
      if (!/\S/.test(text.slice(start, end))) continue;
      const gap = text.slice(from, start);
      const spaces = !/\S/.test(gap);
      if (gap && spaces && span) span.append(gap);
      else if (gap && !spaces) parts.append(doc.createTextNode(gap));
      const lead: string = gap && spaces && !span ? gap : '';
      span = doc.createElement('span');
      span.classList.add(getBaseLineCSSSelectorForId(placed[n].id));
      span.append(doc.createTextNode(lead + text.slice(start, end)));
      parts.append(span);
      from = end;
    }
    const rest = text.slice(from);
    if (rest && span && !/\S/.test(rest)) span.append(rest);
    else if (rest) parts.append(doc.createTextNode(rest));
    for (const el of Array.from(parts.children)) el.normalize();
    node.replaceWith(parts);
  }
}
