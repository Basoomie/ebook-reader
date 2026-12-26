/**
 * Picture reader, package 1: the pages of a book, read from its EPUB (docs/design/picture-reader.md).
 *
 * The pages are the pictures the book's spine documents show, in the spine's order: the rule the
 * PC's page reading uses (apps/gpu-worker/ocr/pages.py `main`: an <img src> or an SVG <image href>,
 * in the document's order, several pictures in one document each a page of their own). Two shapes
 * that rule does not name are pages here too:
 *   - a spine entry that is itself a picture (no document around it);
 *   - a document that holds text: a text page, kept in its place.
 * A document with neither picture nor text is no page (it is counted in the facts as empty).
 *
 * Two more shapes since rule 5 (package 6, "the odd books"; both from the library, 2026-12-25):
 *   - a document that names no picture but shows exactly one as a background, set by a stylesheet
 *     it links, its own <style> or a style attribute, on an element the document has (Kindle
 *     conversions: `<div id="page-img">` with `#page-img { background-image: url(...) }`). It is a
 *     picture page when the document has no words, and a picture of the text page when it has;
 *   - a book whose first package is one document a script fills (it names no picture), while the
 *     file offers a second package whose spine is the pictures themselves (Open Manga Format):
 *     the second package is the book.
 *
 * A document that holds text is a text page EVEN WHEN IT ALSO SHOWS PICTURES (rule 2): the page is
 * then the document itself, picture and words together, and its pictures are no pages of their
 * own. A picture page would show the picture alone and drop the words, and in the library some
 * books are exactly that: a short story in one document under its illustration (4 of the 599
 * untagged books rule 1 called picture books, 2026-12-23). So no page of pictures ever hides text,
 * and the PC's page reading names more pictures than this list has picture pages in such a book.
 *
 * Only the ZIP's directory, the package file, the contents files and the spine documents are read,
 * never a picture: a picture is known by the CRC-32 and size the directory records for it, so a
 * page stays the same page when Calibre rewrites the book's metadata.
 *
 * This is NOT the character counter and shares nothing with it (the import bundle, its version and
 * EPUB_COUNT_VERSION stay as they are): the characters counted here only tell a page of text from a
 * page of pictures.
 */
import { createHash } from 'crypto';
import path from 'path';
import { inflateRawSync } from 'zlib';
import type { ZipEntryInfo, ZipFile } from '../migration/zip-read';

/** Bump when the same file would give other pages or facts (stored facts are then read again). */
export const PAGE_RULE_VERSION = 5;

/**
 * Older rules whose stored answer ("is it a picture book") still stands until the book is read
 * again. Rule 5 only adds to rule 4: an empty document may become a picture page, and a book
 * without any picture page may be read from its second package. So a book rule 4 called a
 * picture book is one under rule 5 too, and one it did not may become one when it is read again;
 * until then it stays where it was. Without this every book the server had looked at would lose
 * its answer on the day the rule changes, and "Automatic" would send those without a label back
 * to the text reader.
 */
export const OLDER_RULES_STILL_ANSWERING: readonly number[] = [4];

/** As pages.py: a spine document larger than this is not read. */
export const MAX_DOC_BYTES = 32 * 1024 * 1024;

// The same patterns as pages.py, so both name the same pictures.
const IMAGE = /\.(jpe?g|png|gif|webp|bmp|avif|jxl|tiff?|svg)$/i;
const IMG = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
const SVG_IMAGE = /<(?:svg:)?image\b[^>]*?\b(?:xlink:)?href\s*=\s*["']([^"']+)["']/gi;
// The package file's tags with or without a prefix (<opf:item>: three manga of the library).
const ITEM = /<(?:[\w-]+:)?item\b[^>]*>/gi;
const ITEMREF = /<(?:[\w-]+:)?itemref\b[^>]*>/gi;
const FULL_PATH = /full-path\s*=\s*["']([^"']+)["']/gi;
const LINK = /<link\b[^>]*>/gi;
const VIEWPORT = /<meta\b[^>]*\bname\s*=\s*["']viewport["']/i;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const STYLE_ATTR = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_RULE = /([^{}]+)\{([^{}]*)\}/g;
const BACKGROUND_URL =
  /\bbackground(?:-image)?\s*:[^;{}]*?url\(\s*(?:"([^"]+)"|'([^']+)'|([^"')\s]+))\s*\)/gi;
/** A stylesheet larger than this is not read for backgrounds. */
const MAX_CSS_BYTES = 2 * 1024 * 1024;
const attr = (name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i');
const ID = attr('id');
const HREF = attr('href');
const IDREF = attr('idref');
const PROPERTIES = attr('properties');
const MEDIA_TYPE = attr('media-type');
const DIRECTION = /<(?:[\w-]+:)?spine\b[^>]*\bpage-progression-direction\s*=\s*["'](rtl|ltr)["']/i;
const SPINE_TOC = /<(?:[\w-]+:)?spine\b[^>]*\btoc\s*=\s*["']([^"']+)["']/i;

export type PageSpread = 'left' | 'right' | 'center';

export interface PicturePage {
  kind: 'picture';
  /** The document that shows it; null for a spine entry that is the picture itself. */
  doc: string | null;
  /** The picture's path inside the EPUB. */
  path: string;
  crc32: number;
  /** The picture's size in bytes (unpacked). */
  bytes: number;
  spread?: PageSpread;
}

/** A picture a text page shows beside its words. */
export interface ShownPicture {
  path: string;
  crc32: number;
  bytes: number;
}

export interface TextPage {
  kind: 'text';
  doc: string;
  /** The document's own checksum and size, as the EPUB's directory records them. */
  crc32: number;
  bytes: number;
  /** Characters of text in the document (no spaces; ruby readings left out). */
  chars: number;
  /** The pictures the document shows beside its text, when it shows any. */
  pictures?: number;
  /** Those pictures, in the document's order (a picture named again is listed once). */
  shows?: ShownPicture[];
  /**
   * How many of `shows`, at its end, the document does not name: it shows them as a background.
   * They are drawn before the page's words.
   */
  backgrounds?: number;
  spread?: PageSpread;
}

export type BookPage = PicturePage | TextPage;

export interface PageFacts {
  /** Spine documents found in the file. */
  docs: number;
  /** Documents that show exactly one picture and no text, and spine entries that are a picture. */
  singleDocs: number;
  /** Documents that show several pictures and no text. */
  multiDocs: number;
  /** Documents with text (text pages), with or without pictures. */
  textDocs: number;
  /** Of the text documents, those that also show a picture. */
  mixedDocs: number;
  /** Documents with neither (a blank page, or a picture only a stylesheet or script shows). */
  emptyDocs: number;
  /**
   * Documents of a fixed page size (a viewport) that name several pictures and have no words:
   * one page built from layers, not a run of pages. They count as documents and in neither
   * `singleDocs` nor `multiDocs`, so a book made of them is not called a picture book (its
   * layers would each be a page; 15 labelled books of the whole-library list, 2026-12-25).
   * Kept in the list's facts only, not in the database.
   */
  layeredDocs?: number;
  /** Pictures shown (pages that are pictures). */
  picturePages: number;
  /** Every document's text, in characters. */
  chars: number;
  /** Picture files in the EPUB. */
  picturesInFile: number;
  direction: 'rtl' | 'ltr' | null;
  /** False when reading stopped early because the text passed `stopAfterChars`. */
  complete: boolean;
}

export interface ContentsEntry {
  label: string;
  /** Index into pages (0-based) of the first page at or after the entry's document. */
  page: number;
}

export interface BookPages {
  rule: number;
  /** Changes when a page, its picture or the order changes; not when only metadata does. */
  version: string;
  direction: 'rtl' | 'ltr' | null;
  pages: BookPage[];
  contents: ContentsEntry[];
  facts: PageFacts;
}

export class NotAnEpub extends Error {}

/** Spine documents read ahead together. */
const DOC_WINDOW = 64;
/** Two wanted entries this near in the file are read in one go, through what lies between. */
const READ_THROUGH_BYTES = 1024 * 1024;
/** The most one such read takes. */
const ONE_READ_BYTES = 16 * 1024 * 1024;

/**
 * Several entries' bytes, with as few reads as their places in the file allow. In many picture
 * books the documents and the pictures alternate, so reading 200 documents one by one is 200
 * seeks on the library's disk (measured over the share: 8 s for one book, against well under a
 * second when read through). An entry that cannot be taken from a shared read is read alone.
 */
async function readEntries(
  zip: ZipFile,
  wanted: readonly ZipEntryInfo[],
  ends: Map<number, number>,
): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const alone: ZipEntryInfo[] = [];
  const near: { entry: ZipEntryInfo; start: number; end: number }[] = [];
  for (const entry of wanted) {
    if (out.has(entry.name)) continue;
    const start = entry.localHeaderOffset;
    const end = ends.get(start);
    // The last entry of the file, an encrypted one, or one with more than a header and its
    // bytes before the next entry: read alone (readBytes says what is wrong with it).
    if (
      end === undefined ||
      entry.flags & 0x1 ||
      (entry.method !== 0 && entry.method !== 8) ||
      end - start > entry.compressedSize + 256 * 1024
    ) {
      alone.push(entry);
    } else near.push({ entry, start, end });
  }
  near.sort((a, b) => a.start - b.start);
  let run: typeof near = [];
  const flush = async () => {
    if (run.length === 0) return;
    const from = run[0].start;
    const buf = await zip.readRaw(from, run[run.length - 1].end - from);
    for (const { entry, start } of run) {
      const at = start - from;
      const data =
        buf.readUInt32LE(at) === 0x04034b50
          ? at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
          : -1;
      if (data < 0 || data + entry.compressedSize > buf.length) {
        alone.push(entry);
        continue;
      }
      const raw = buf.subarray(data, data + entry.compressedSize);
      out.set(
        entry.name,
        entry.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_DOC_BYTES }),
      );
    }
    run = [];
  };
  for (const item of near) {
    const first = run[0];
    const last = run[run.length - 1];
    if (
      first &&
      (item.start - last.end > READ_THROUGH_BYTES || item.end - first.start > ONE_READ_BYTES)
    ) {
      await flush();
    }
    run.push(item);
  }
  await flush();
  for (const entry of alone) {
    if (!out.has(entry.name)) out.set(entry.name, await zip.readBytes(entry, MAX_DOC_BYTES));
  }
  return out;
}

/** Python's urllib.parse.unquote(errors='strict'), the raw text when it is not UTF-8. */
function unquote(ref: string): string {
  if (!ref.includes('%')) return ref;
  const bytes: number[] = [];
  const enc = Buffer.from(ref, 'utf8');
  const hex = (c: number) =>
    c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
  for (let i = 0; i < enc.length; i++) {
    if (enc[i] === 37 && i + 2 < enc.length && hex(enc[i + 1]) >= 0 && hex(enc[i + 2]) >= 0) {
      bytes.push(hex(enc[i + 1]) * 16 + hex(enc[i + 2]));
      i += 2;
    } else {
      bytes.push(enc[i]);
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return ref;
  }
}

/** pages.py `resolve`: a reference in `from`, as a path inside the EPUB. */
export function resolveRef(from: string, ref: string): string {
  const p = path.posix.normalize(path.posix.join(path.posix.dirname(from), unquote(ref)));
  return p.startsWith('./') ? p.slice(2) : p;
}

/** pages.py `picture_refs`: the pictures a document shows, in the document's order. */
export function pictureRefs(markup: string): string[] {
  const found: [number, string][] = [];
  for (const m of markup.matchAll(IMG)) found.push([m.index ?? 0, m[1]]);
  for (const m of markup.matchAll(SVG_IMAGE)) found.push([m.index ?? 0, m[1]]);
  found.sort((a, b) => a[0] - b[0]);
  const out: string[] = [];
  for (const [, ref] of found) {
    const bare = ref.trim().split('#')[0].split('?')[0];
    if (IMAGE.test(bare)) out.push(bare);
  }
  return out;
}

/**
 * What a stylesheet's rules are matched against: the ids, classes and tags a document's body has,
 * each with where it first stands (the pictures of a page are listed in that order).
 */
export interface DocNames {
  ids: Map<string, number>;
  classes: Map<string, number>;
  tags: Map<string, number>;
  /** Where the body starts in the markup (positions count from the start of the markup). */
  bodyAt: number;
}

export function docNames(markup: string): DocNames {
  const bodyAt = Math.max(0, markup.search(/<body\b/i));
  const names: DocNames = { ids: new Map(), classes: new Map(), tags: new Map(), bodyAt };
  const first = (map: Map<string, number>, name: string, at: number) => {
    if (name && !map.has(name)) map.set(name, at);
  };
  for (const m of markup.slice(bodyAt).matchAll(/<([a-zA-Z][\w:-]*)\b([^>]*)>/g)) {
    const at = bodyAt + m.index;
    first(names.tags, m[1].toLowerCase(), at);
    const id = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[2]);
    if (id) first(names.ids, (id[1] ?? id[2]).trim(), at);
    const cls = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[2]);
    if (cls) for (const c of (cls[1] ?? cls[2]).split(/\s+/)) first(names.classes, c, at);
  }
  return names;
}

/**
 * Where the element a selector names first stands in the document, when the document has every
 * id, class and tag the selector names (combinators are not followed: `div.a > p#b` needs a div,
 * a p, class a and id b; the place is that of its last name). Undefined when it does not, and for
 * a selector with a pseudo-class, an attribute test or `*`: it cannot be told here.
 */
function selectorPlace(selector: string, names: DocNames): number | undefined {
  const sel = selector.trim();
  if (!sel || /[:[*@]/.test(sel)) return undefined;
  let at: number | undefined;
  for (const m of sel.matchAll(/([#.]?)(-?[A-Za-z_][\w-]*)/g)) {
    const map = m[1] === '#' ? names.ids : m[1] === '.' ? names.classes : names.tags;
    at = map.get(m[1] ? m[2] : m[2].toLowerCase());
    if (at === undefined) return undefined;
  }
  return at;
}

interface PlacedRef {
  ref: string;
  at: number;
}

/** A stylesheet rule that sets a background picture: its selectors and the pictures named. */
interface BackgroundRule {
  selectors: string[];
  refs: string[];
}

/**
 * The rules of a stylesheet that set a background picture. Worked out once per stylesheet: most
 * have none, and then nothing more is done for any document that links it.
 */
function backgroundRules(css: string): BackgroundRule[] {
  if (!/url\(/i.test(css)) return [];
  const out: BackgroundRule[] = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of plain.matchAll(CSS_RULE)) {
    const refs = [...rule[2].matchAll(BACKGROUND_URL)]
      .map((m) => (m[1] ?? m[2] ?? m[3]).trim().split('#')[0].split('?')[0])
      .filter((ref) => IMAGE.test(ref));
    if (refs.length) out.push({ selectors: rule[1].split(','), refs });
  }
  return out;
}

function placedBackgrounds(rules: readonly BackgroundRule[], names: DocNames): PlacedRef[] {
  const out: PlacedRef[] = [];
  for (const rule of rules) {
    const places = rule.selectors
      .map((sel) => selectorPlace(sel, names))
      .filter((at): at is number => at !== undefined);
    if (places.length === 0) continue;
    for (const ref of rule.refs) out.push({ ref, at: Math.min(...places) });
  }
  return out;
}

const inPlace = (refs: PlacedRef[]) =>
  refs
    .map((r, i) => ({ ...r, i }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map((r) => r.ref);

/**
 * The pictures a stylesheet sets as a background on something the document has, in the order
 * those elements stand in the document (references as written, relative to the stylesheet).
 */
export function backgroundRefs(css: string, names: DocNames): string[] {
  return inPlace(placedBackgrounds(backgroundRules(css), names));
}

/** The pictures a document's own style attributes set as a background, each where it stands. */
function placedInlineBackgrounds(markup: string, bodyAt: number): PlacedRef[] {
  const out: PlacedRef[] = [];
  for (const m of markup.slice(bodyAt).matchAll(STYLE_ATTR)) {
    for (const u of unescapeXml(m[1] ?? m[2] ?? '').matchAll(BACKGROUND_URL)) {
      const bare = (u[1] ?? u[2] ?? u[3]).trim().split('#')[0].split('?')[0];
      if (IMAGE.test(bare)) out.push({ ref: bare, at: bodyAt + m.index });
    }
  }
  return out;
}

/** The stylesheets a document links, as written. */
export function stylesheetRefs(markup: string): string[] {
  const out: string[] = [];
  for (const m of markup.matchAll(LINK)) {
    if (!/\brel\s*=\s*["'][^"']*\bstylesheet\b/i.test(m[0])) continue;
    const href = HREF.exec(m[0])?.[1];
    if (href && /\.css(?:[?#].*)?$/i.test(href))
      out.push(unescapeXml(href).split('#')[0].split('?')[0]);
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function unescapeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITY[body.toLowerCase()] ?? (body.toLowerCase() === 'nbsp' ? ' ' : whole);
  });
}

/** The characters of text a document shows: no markup, no spaces, no ruby readings. */
export function textChars(markup: string): number {
  const bodyAt = markup.search(/<body\b/i);
  let text = bodyAt >= 0 ? markup.slice(bodyAt) : markup;
  text = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|rt|rp|svg|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]*>/g, '');
  text = unescapeXml(text).replace(/[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g, '');
  // Code points: the second half of a surrogate pair is not a character of its own.
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0xdc00 || c > 0xdfff) n++;
  }
  return n;
}

/** A stretch of a text page's words: plain, or a word with its reading above it (ruby). */
export type TextRun = string | { rb: string; rt: string };

/**
 * What a text page shows, in the document's order: lines of words (a heading says its level) and
 * the page's pictures (`k` counts the page's `shows`). Words only, never the book's markup or
 * styles: the reader draws them itself, so nothing of a book's file is ever run on a device.
 */
export type TextBlock =
  | { kind: 'text'; level?: number; runs: TextRun[] }
  | { kind: 'picture'; k: number };

const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)\b([^>]*)>|([^<]+)/g;
const BLOCK_TAGS = new Set(
  (
    'p div li tr blockquote section article header footer aside dt dd table ul ol dl figure ' +
    'figcaption pre hr body br center address caption main nav'
  ).split(' '),
);
/** Tags whose inside is no text of the page (as `textChars`). */
const SKIPPED_TAGS = new Set(['script', 'style', 'title', 'rp', 'head']);
const SRC = attr('src');
const SVG_HREF = /\b(?:xlink:)?href\s*=\s*["']([^"']+)["']/i;

/**
 * A text page's blocks. `pictureOf` gives the place in the page's `shows` of a picture the
 * document names (undefined: not one of the page's pictures).
 */
export function textBlocks(
  markup: string,
  pictureOf: (ref: string) => number | undefined,
): TextBlock[] {
  const bodyAt = markup.search(/<body\b/i);
  const body = bodyAt >= 0 ? markup.slice(bodyAt) : markup;
  const blocks: TextBlock[] = [];
  let runs: TextRun[] = [];
  let level: number | undefined;
  let skipping: string | null = null;
  let svgDepth = 0;
  let ruby: { rb: string; rt: string } | null = null;
  let inRt = false;

  const squeeze = (text: string) => text.replace(/[\s\u00a0]+/g, ' ');
  const add = (text: string) => {
    if (!text) return;
    const last = runs[runs.length - 1];
    if (typeof last === 'string') runs[runs.length - 1] = squeeze(last + text);
    else runs.push(text);
  };
  const endRuby = () => {
    if (!ruby) return;
    const rb = ruby.rb.trim();
    const rt = ruby.rt.trim();
    if (rb && rt) runs.push({ rb, rt });
    else add(rb);
    ruby = null;
    inRt = false;
  };
  const flush = () => {
    endRuby();
    if (typeof runs[0] === 'string') runs[0] = runs[0].replace(/^ /, '');
    const end = runs.length - 1;
    if (typeof runs[end] === 'string') runs[end] = (runs[end] as string).replace(/ $/, '');
    const kept = runs.filter((r) => r !== '');
    if (kept.length) blocks.push({ kind: 'text', ...(level ? { level } : {}), runs: kept });
    runs = [];
  };

  for (const m of body.matchAll(TOKEN)) {
    const tag = m[2]?.toLowerCase().replace(/^[\w-]+:/, '');
    if (tag === undefined) {
      // Words (m[4]); a comment has neither group.
      if (m[4] === undefined || skipping || svgDepth > 0) continue;
      const text = squeeze(unescapeXml(m[4]).replace(/[\u200b-\u200d\ufeff]/g, ''));
      if (ruby) {
        if (inRt) ruby.rt += text;
        else ruby.rb += text;
      } else add(text);
      continue;
    }
    const closing = m[1] === '/';
    const selfClosing = /\/\s*$/.test(m[3] ?? '');
    if (skipping) {
      if (closing && tag === skipping) skipping = null;
      continue;
    }
    if (SKIPPED_TAGS.has(tag)) {
      if (!closing && !selfClosing) skipping = tag;
      continue;
    }
    if (tag === 'svg') {
      if (closing) svgDepth = Math.max(0, svgDepth - 1);
      else if (!selfClosing) svgDepth++;
      if (svgDepth === 0 || !closing) flush();
      continue;
    }
    if (tag === 'img' || tag === 'image') {
      if (closing) continue;
      const ref = (tag === 'img' ? SRC : SVG_HREF).exec(m[3] ?? '')?.[1];
      const bare = ref?.trim().split('#')[0].split('?')[0];
      const k = bare && IMAGE.test(bare) ? pictureOf(bare) : undefined;
      if (k === undefined) continue;
      flush();
      blocks.push({ kind: 'picture', k });
      continue;
    }
    if (svgDepth > 0) continue;
    if (tag === 'ruby') {
      endRuby();
      if (!closing) ruby = { rb: '', rt: '' };
      continue;
    }
    if (tag === 'rt') {
      inRt = !closing && !!ruby;
      continue;
    }
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      flush();
      level = closing ? undefined : Number(heading[1]);
      continue;
    }
    if (BLOCK_TAGS.has(tag)) flush();
  }
  flush();
  return blocks;
}

function plainLabel(markup: string): string {
  return unescapeXml(markup.replace(/<(rt|rp)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function spreadOf(properties: string | undefined): PageSpread | undefined {
  if (!properties) return undefined;
  const m = /(?:^|\s)(?:rendition:)?page-spread-(left|right|center)(?:\s|$)/i.exec(properties);
  return m ? (m[1].toLowerCase() as PageSpread) : undefined;
}

interface ManifestItem {
  path: string;
  properties: string;
  mediaType: string;
}

/** The contents list of the book: (label, document) pairs in order, from the nav file or the NCX. */
async function readContents(
  zip: ZipFile,
  byName: Map<string, ZipEntryInfo>,
  items: Map<string, ManifestItem>,
  opf: string,
): Promise<{ label: string; doc: string }[]> {
  const out: { label: string; doc: string }[] = [];
  const text = async (file: string): Promise<string | null> => {
    const entry = byName.get(file);
    if (!entry || entry.size > MAX_DOC_BYTES) return null;
    return (await zip.readBytes(entry, MAX_DOC_BYTES)).toString('utf8');
  };
  const nav = [...items.values()].find((i) => /(?:^|\s)nav(?:\s|$)/i.test(i.properties));
  if (nav) {
    const markup = await text(nav.path);
    if (markup) {
      const toc =
        /<nav\b[^>]*\b(?:epub:)?type\s*=\s*["'][^"']*\btoc\b[^"']*["'][^>]*>([\s\S]*?)<\/nav\s*>/i.exec(
          markup,
        );
      const scope = toc ? toc[1] : markup;
      for (const m of scope.matchAll(
        /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi,
      )) {
        const label = plainLabel(m[2]);
        const ref = unescapeXml(m[1]).split('#')[0];
        if (label && ref) out.push({ label, doc: resolveRef(nav.path, ref) });
      }
      if (out.length) return out;
    }
  }
  const tocId = SPINE_TOC.exec(opf)?.[1];
  const ncx =
    (tocId ? items.get(tocId) : undefined) ??
    [...items.values()].find((i) => i.mediaType.toLowerCase() === 'application/x-dtbncx+xml');
  if (ncx) {
    const markup = await text(ncx.path);
    if (markup) {
      for (const m of markup.matchAll(
        /<(?:ncx:)?navLabel\b[^>]*>\s*<(?:ncx:)?text\b[^>]*>([\s\S]*?)<\/(?:ncx:)?text\s*>[\s\S]*?<(?:ncx:)?content\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi,
      )) {
        const label = plainLabel(m[1]);
        const ref = unescapeXml(m[2]).split('#')[0];
        if (label && ref) out.push({ label, doc: resolveRef(ncx.path, ref) });
      }
    }
  }
  return out;
}

export interface ReadPagesOptions {
  /**
   * Stop reading documents once the text passes this many characters (the facts then say
   * `complete: false`, and the pages are not a whole list). For the library-wide pass: a book with
   * that much text is no picture book under any setting, and the rest of it need not be read.
   */
  stopAfterChars?: number;
}

/** A book's pages and facts. Throws NotAnEpub when the file has no package to read. */
export async function readBookPages(
  zip: ZipFile,
  options: ReadPagesOptions = {},
): Promise<BookPages> {
  const byName = new Map<string, ZipEntryInfo>();
  // The first entry of a name wins, as ZipFile.get.
  for (const e of zip.entries) if (!byName.has(e.name)) byName.set(e.name, e);
  const container = byName.get('META-INF/container.xml');
  if (!container) throw new NotAnEpub('No META-INF/container.xml');
  const packages = [...(await zip.readText(container)).matchAll(FULL_PATH)]
    .map((m) => m[1])
    .filter((file, i, all) => byName.has(file) && all.indexOf(file) === i);
  if (packages.length === 0) throw new NotAnEpub('No package file');
  const first = await readPackage(zip, byName, packages[0], options);
  // A first package that is only documents a script fills, in a file that offers another
  // package: the first other one that shows pictures is the book (see the top).
  if (first.scripted && first.list.facts.picturePages === 0) {
    for (const other of packages.slice(1)) {
      const next = await readPackage(zip, byName, other, options);
      if (next.list.facts.picturePages > 0) return next.list;
    }
  }
  return first.list;
}

/** One package of the file read as the book. `scripted`: every document of it loads a script. */
async function readPackage(
  zip: ZipFile,
  byName: Map<string, ZipEntryInfo>,
  opfPath: string,
  options: ReadPagesOptions,
): Promise<{ list: BookPages; scripted: boolean }> {
  const opf = await zip.readText(byName.get(opfPath)!);

  const items = new Map<string, ManifestItem>();
  for (const m of opf.matchAll(ITEM)) {
    const id = ID.exec(m[0])?.[1];
    const href = HREF.exec(m[0])?.[1];
    if (!id || !href) continue;
    let file = resolveRef(opfPath, href);
    // A reference written with XML entities (&amp;): the file's own name, when only that exists.
    if (!byName.has(file) && href.includes('&')) {
      const other = resolveRef(opfPath, unescapeXml(href));
      if (byName.has(other)) file = other;
    }
    items.set(id, {
      path: file,
      properties: PROPERTIES.exec(m[0])?.[1] ?? '',
      mediaType: MEDIA_TYPE.exec(m[0])?.[1] ?? '',
    });
  }
  const direction = (DIRECTION.exec(opf)?.[1]?.toLowerCase() ?? null) as 'rtl' | 'ltr' | null;

  const pages: BookPage[] = [];
  /** The first page at or after each spine document (for the contents list). */
  const firstPage = new Map<string, number>();
  const facts: PageFacts = {
    docs: 0,
    singleDocs: 0,
    multiDocs: 0,
    textDocs: 0,
    mixedDocs: 0,
    emptyDocs: 0,
    picturePages: 0,
    chars: 0,
    picturesInFile: 0,
    direction,
    complete: true,
  };
  /** Picture files by their path without the extension (for `pictureAt`). */
  const byStem = new Map<string, ZipEntryInfo[]>();
  for (const e of zip.entries) {
    if (!IMAGE.test(e.name)) continue;
    facts.picturesInFile++;
    const stem = e.name.replace(/\.[^./]+$/, '');
    const same = byStem.get(stem);
    if (same) same.push(e);
    else byStem.set(stem, [e]);
  }
  /**
   * The picture a document names. When no file has that name but exactly one picture has it with
   * another extension, that one: files whose pictures were converted (001.png named, 001.webp in
   * the file) without rewriting the documents.
   */
  const pictureAt = (file: string): ZipEntryInfo | undefined => {
    if (!IMAGE.test(file)) return undefined;
    const exact = byName.get(file);
    if (exact) return exact;
    const others = byStem.get(file.replace(/\.[^./]+$/, ''));
    return others?.length === 1 ? others[0] : undefined;
  };

  const spine: { item: ManifestItem; entry: ZipEntryInfo; spread: PageSpread | undefined }[] = [];
  for (const m of opf.matchAll(ITEMREF)) {
    const idref = IDREF.exec(m[0])?.[1];
    const item = idref ? items.get(idref) : undefined;
    const entry = item ? byName.get(item.path) : undefined;
    if (item && entry) spine.push({ item, entry, spread: spreadOf(PROPERTIES.exec(m[0])?.[1]) });
  }
  // Where each entry ends in the file: where the next one starts.
  const ends = new Map<number, number>();
  const starts = zip.entries.map((e) => e.localHeaderOffset).sort((a, b) => a - b);
  for (let i = 0; i + 1 < starts.length; i++) ends.set(starts[i], starts[i + 1]);
  const isDoc = (s: (typeof spine)[number]) =>
    !IMAGE.test(s.item.path) && s.entry.size <= MAX_DOC_BYTES;
  let ahead = new Map<string, Buffer>();
  let scriptDocs = 0;
  /** The background rules of the stylesheets read so far (none: not in the file, or too large). */
  const sheets = new Map<string, BackgroundRule[]>();
  const sheet = async (file: string): Promise<BackgroundRule[]> => {
    const had = sheets.get(file);
    if (had) return had;
    const entry = byName.get(file);
    const rules =
      entry && entry.size <= MAX_CSS_BYTES
        ? backgroundRules((await zip.readBytes(entry, MAX_CSS_BYTES)).toString('utf8'))
        : [];
    sheets.set(file, rules);
    return rules;
  };
  /**
   * The pictures a document that names none shows as a background: each once, in the order the
   * elements they are set on stand in the document. A book of text pays one read per stylesheet
   * and nothing per document: the document is only looked through when a rule could apply.
   */
  const backgroundsOf = async (docPath: string, markup: string): Promise<ZipEntryInfo[]> => {
    const sources: { from: string; rules: BackgroundRule[] }[] = [];
    for (const ref of stylesheetRefs(markup)) {
      const file = resolveRef(docPath, ref);
      const rules = await sheet(file);
      if (rules.length) sources.push({ from: file, rules });
    }
    for (const m of markup.matchAll(STYLE_BLOCK)) {
      const rules = backgroundRules(m[1]);
      if (rules.length) sources.push({ from: docPath, rules });
    }
    const inline = /url\(/i.test(markup);
    if (sources.length === 0 && !inline) return [];
    const names = docNames(markup);
    const placed: { picture: ZipEntryInfo; at: number }[] = [];
    const add = (from: string, refs: PlacedRef[]) => {
      for (const { ref, at } of refs) {
        const picture = pictureAt(resolveRef(from, ref));
        if (picture) placed.push({ picture, at });
      }
    };
    for (const { from, rules } of sources) add(from, placedBackgrounds(rules, names));
    if (inline) add(docPath, placedInlineBackgrounds(markup, names.bodyAt));
    const found: ZipEntryInfo[] = [];
    for (const { picture } of placed
      .map((x, i) => ({ ...x, i }))
      .sort((x, y) => x.at - y.at || x.i - y.i)) {
      if (!found.includes(picture)) found.push(picture);
    }
    return found;
  };

  for (let at = 0; at < spine.length; at++) {
    const { item, entry, spread } = spine[at];
    if (options.stopAfterChars !== undefined && facts.chars > options.stopAfterChars) {
      facts.complete = false;
      break;
    }
    if (at % DOC_WINDOW === 0) {
      ahead = await readEntries(
        zip,
        spine
          .slice(at, at + DOC_WINDOW)
          .filter(isDoc)
          .map((s) => s.entry),
        ends,
      );
    }
    if (!firstPage.has(item.path)) firstPage.set(item.path, pages.length);
    // A spine entry that is the picture itself.
    if (IMAGE.test(item.path)) {
      facts.docs++;
      facts.singleDocs++;
      facts.picturePages++;
      pages.push({
        kind: 'picture',
        doc: null,
        path: item.path,
        crc32: entry.crc32,
        bytes: entry.size,
        ...(spread ? { spread } : {}),
      });
      continue;
    }
    if (entry.size > MAX_DOC_BYTES) continue;
    facts.docs++;
    const markup = (ahead.get(entry.name) ?? (await zip.readBytes(entry, MAX_DOC_BYTES))).toString(
      'utf8',
    );
    const shown: PicturePage[] = [];
    // A picture the document names again is the same page, not another one: files made by Kindle
    // Comic Converter name the page's picture once to show it and four times more for its
    // zoomed corners.
    const named = new Set<string>();
    for (const ref of pictureRefs(markup)) {
      const file = resolveRef(item.path, ref);
      const picture = pictureAt(file);
      if (!picture || named.has(picture.name)) continue;
      named.add(picture.name);
      shown.push({
        kind: 'picture',
        doc: item.path,
        path: picture.name,
        crc32: picture.crc32,
        bytes: picture.size,
        ...(spread ? { spread } : {}),
      });
    }
    if (/<script\b/i.test(markup)) scriptDocs++;
    const chars = textChars(markup);
    facts.chars += chars;
    // A document that names no picture may show its pictures as backgrounds. Without words each
    // is a page, in the document's order (a Kindle conversion's page, or its two facing pages);
    // with words only a single one is taken, as a picture of the text page: several behind
    // words are ornaments more often than the page.
    let backgrounds = 0;
    if (shown.length === 0) {
      const behind = await backgroundsOf(item.path, markup);
      if (chars === 0 || behind.length === 1) {
        backgrounds = behind.length;
        for (const picture of behind) {
          shown.push({
            kind: 'picture',
            doc: item.path,
            path: picture.name,
            crc32: picture.crc32,
            bytes: picture.size,
            ...(spread ? { spread } : {}),
          });
        }
      }
    }
    if (chars > 0) {
      // Words on the page: the document is the page, its pictures with it (see the top).
      facts.textDocs++;
      if (shown.length > backgrounds) facts.mixedDocs++;
      pages.push({
        kind: 'text',
        doc: item.path,
        crc32: entry.crc32,
        bytes: entry.size,
        chars,
        ...(shown.length
          ? {
              pictures: shown.length,
              shows: shown.map((p) => ({ path: p.path, crc32: p.crc32, bytes: p.bytes })),
            }
          : {}),
        ...(backgrounds ? { backgrounds } : {}),
        ...(spread ? { spread } : {}),
      });
      continue;
    }
    pages.push(...shown);
    facts.picturePages += shown.length;
    if (shown.length === 1) facts.singleDocs++;
    else if (shown.length === 0) facts.emptyDocs++;
    // Several pictures the document names itself, on a page of a fixed size: one page put
    // together from layers (a page's picture under strips of its text, each a picture). Such a
    // document is not counted as picture pages (see `layeredDocs`).
    else if (backgrounds === 0 && VIEWPORT.test(markup))
      facts.layeredDocs = (facts.layeredDocs ?? 0) + 1;
    else facts.multiDocs++;
  }

  const contents: ContentsEntry[] = [];
  if (facts.complete) {
    for (const c of await readContents(zip, byName, items, opf)) {
      const page = firstPage.get(c.doc);
      if (page === undefined || page >= pages.length) continue;
      const last = contents[contents.length - 1];
      // Two entries on one page (a chapter and its first section): the first one names the page.
      if (last && last.page === page) continue;
      contents.push({ label: c.label, page });
    }
  }
  return {
    list: {
      rule: PAGE_RULE_VERSION,
      version: pagesVersion(pages, direction),
      direction,
      pages,
      contents,
      facts,
    },
    scripted: facts.docs > 0 && scriptDocs === facts.docs,
  };
}

/** The list's version: its pages, their pictures and the direction; nothing else of the file. */
export function pagesVersion(pages: readonly BookPage[], direction: string | null): string {
  const hash = createHash('sha256').update(`${PAGE_RULE_VERSION}|${direction ?? ''}`);
  for (const p of pages) {
    hash.update(
      p.kind === 'picture'
        ? `\np|${p.path}|${p.crc32}|${p.bytes}|${p.spread ?? ''}`
        : `\nt|${p.doc}|${p.crc32}|${p.bytes}|${(p.shows ?? [])
            .map((x) => `${x.path}:${x.crc32}:${x.bytes}`)
            .join(',')}|${p.spread ?? ''}`,
    );
  }
  return hash.digest('hex').slice(0, 16);
}

/** The rule's two numbers (synced settings; picture-rule.ts reads them). */
export interface PictureRule {
  /** A picture book has at least this share of single-picture pages (percent). */
  minSharePercent: number;
  /** …and at most this many characters of text. */
  maxChars: number;
}

export const DEFAULT_PICTURE_RULE: PictureRule = { minSharePercent: 90, maxChars: 2000 };
/** The most characters the rule can be set to allow (the pass stops reading a book past it). */
export const MAX_RULE_CHARS = 20000;

/** Whether the rule calls the book a picture book. */
export function isPictureBook(
  facts: Pick<PageFacts, 'docs' | 'singleDocs' | 'multiDocs' | 'chars' | 'complete'>,
  rule: PictureRule,
): boolean {
  // A document of several pictures and no words counts like one of a single picture (package 6:
  // each of its pictures is a page; 35 labelled books of the whole-library list were held back
  // only by this, and no answer the live server had given changed: 0 of 697, 2026-12-25).
  const pictureDocs = facts.singleDocs + facts.multiDocs;
  if (facts.docs === 0 || pictureDocs === 0) return false;
  if (!facts.complete || facts.chars > rule.maxChars) return false;
  return pictureDocs * 100 >= rule.minSharePercent * facts.docs;
}
