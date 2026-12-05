/**
 * English books part C: what the English stage 2 reads from an EPUB beside the shared file
 * facts (file-metadata.ts): every title with its type, the creators with their sort names, the
 * file's own series field, and the text of the front and copyright pages.
 *
 * The page text is cut exactly as part B's measurement cut it (english-b/scripts/extract.py,
 * then the measure's own choice of pages), because the title and name rules were written and
 * scored on that text: a line per block, the first documents of the reading order up to
 * FRONT_CHARS, and the copyright pages among the first and the last documents. Read-only.
 */
import type { EnCreator } from './names';
import { EN_FACTS_VERSION, type EnFileFacts } from './decide';
import { XHTML_ENTITIES } from './entities';
import { asArray, attr, findEntry, text, type OpfNode, type OpfPackage } from '../file-metadata';

/** The English facts kept in a file's stage-2 evidence. */
export interface EnFileEvidence extends EnFileFacts {
  /** Every dc:creator in file order, with its role and sort name as the file gives them. */
  creators: EnCreator[];
}

/** The front of the reading order: documents until this many characters. */
const FRONT_CHARS = 6000;
/** A copyright page is looked for among this many documents at each end… */
const COPYRIGHT_DOCS = 8;
/** …in documents shorter than this (a chapter that mentions an edition is no copyright page)… */
const COPYRIGHT_MAX_CHARS = 6000;
/** …and at most this many are kept. */
const COPYRIGHT_PAGES = 4;
/** The rules read this many front documents and this much of each page. */
const PAGE_DOCS = 8;
const PAGE_CHARS = 3000;
/** Largest reading-order document read (a book in one document is read whole for its front). */
const MAX_DOC_BYTES = 16 * 1024 * 1024;

const COPYRIGHT =
  /copyright|©|all rights reserved|isbn|published by|first published|printing|edition/i;

/** Windows-1252's characters for the C1 code points, as browsers (and part B) decode them. */
const CP1252: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

function unescapeXhtml(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (m, e: string) => {
    if (e[0] === '#') {
      const hex = e[1] === 'x' || e[1] === 'X';
      const code = hex ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      const mapped = CP1252[code] ?? code;
      return Number.isFinite(mapped) &&
        mapped > 0 &&
        mapped < 0x110000 &&
        (mapped < 0xd800 || mapped > 0xdfff)
        ? String.fromCodePoint(mapped)
        : m;
    }
    if (e === 'apos') return "'";
    const code = XHTML_ENTITIES[e];
    return code === undefined ? m : String.fromCodePoint(code);
  });
}

const BLOCK =
  /<\s*(?:\/p|br\s*\/?|\/div|\/h[1-6]|\/li|\/tr|\/blockquote|\/section|hr\s*\/?)\b[^>]*>/gi;

/** A document's visible text, a line per block (part B's text_of). */
export function pageTextEn(xhtml: string): string {
  return unescapeXhtml(
    xhtml
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<head\b[\s\S]*?<\/head>/gi, ' ')
      .replace(BLOCK, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

interface Doc {
  name: string;
  text: string;
}

/**
 * The pages the rules read, from the reading order's documents in order: the first PAGE_DOCS
 * of the front (the documents up to FRONT_CHARS), then the copyright pages that aren't among
 * them; each document once, PAGE_CHARS of it.
 */
export function pagesFromDocs(first: readonly Doc[], last: readonly Doc[]): string[] {
  const front: Doc[] = [];
  let used = 0;
  for (const d of first) {
    if (used >= FRONT_CHARS) break;
    const t = d.text.slice(0, FRONT_CHARS - used);
    front.push({ name: d.name, text: t });
    used += t.length;
  }
  const copyright: Doc[] = [];
  for (const d of [...first.slice(0, COPYRIGHT_DOCS), ...last]) {
    if (d.text.length >= COPYRIGHT_MAX_CHARS || !COPYRIGHT.test(d.text)) continue;
    if (copyright.some((c) => c.name === d.name)) continue;
    copyright.push({ name: d.name, text: d.text.slice(0, PAGE_CHARS) });
  }
  const pages = new Map<string, string>();
  for (const d of [...front.slice(0, PAGE_DOCS), ...copyright.slice(0, COPYRIGHT_PAGES)]) {
    const t = d.text.slice(0, PAGE_CHARS);
    if ((pages.get(d.name) ?? '').length < t.length) pages.set(d.name, t);
  }
  return [...pages.values()];
}

/** `#id` → the text of the first `<meta refines="#id" property="…">` of that property. */
function refined(metas: readonly OpfNode[], property: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of metas) {
    if (attr(m, 'property') !== property) continue;
    const ref = (attr(m, 'refines') ?? '').replace(/^#/, '');
    const value = text(m).trim();
    if (ref && value && !out.has(ref)) out.set(ref, value);
  }
  return out;
}

/** The English reading of an open package (readFileMetadata's `extra`). */
export async function readEnFileFacts(
  opf: OpfPackage,
  metas: readonly OpfNode[],
): Promise<{ en: EnFileEvidence }> {
  const md = opf.metadata;
  const types = refined(metas, 'title-type');
  const roles = refined(metas, 'role');
  const sortNames = refined(metas, 'file-as');
  const titles = asArray(md['dc:title'])
    .map((t) => ({ text: text(t).trim(), type: types.get(attr(t, 'id') ?? '') ?? null }))
    .filter((t) => t.text !== '');
  const creators: EnCreator[] = [];
  for (const c of asArray(md['dc:creator'])) {
    const name = text(c).trim();
    if (!name) continue;
    const id = attr(c, 'id') ?? '';
    creators.push({
      name,
      role: (attr(c, 'role') ?? roles.get(id))?.trim().toLowerCase() || null,
      fileAs: (attr(c, 'file-as') ?? sortNames.get(id))?.trim() || null,
    });
  }
  const meta = (name: string) =>
    metas.find((m) => attr(m, 'name') === name || attr(m, 'property') === name);
  const calibreSeries = meta('calibre:series');
  const collection = meta('belongs-to-collection');
  const name = (
    (calibreSeries ? attr(calibreSeries, 'content') : undefined) ??
    (collection ? text(collection) : '')
  ).trim();
  const calibreIndex = meta('calibre:series_index');
  const position = meta('group-position');
  const index = Number(
    (calibreIndex ? attr(calibreIndex, 'content') : undefined) ??
      (position ? text(position) : undefined) ??
      NaN,
  );

  // The reading order's documents that exist, in order; only the two ends are read.
  const entries = opf.spine
    .map((s) => attr(s, 'idref'))
    .map((id) => (id ? opf.manifest.find((i) => attr(i, 'id') === id) : undefined))
    .map((item) => (item ? attr(item, 'href') : undefined))
    .map((href) => (href ? findEntry(opf.zip, opf.dir, href) : undefined))
    .filter((e): e is NonNullable<typeof e> => !!e && e.size <= MAX_DOC_BYTES);
  const cache = new Map<string, string>();
  const read = async (i: number): Promise<Doc> => {
    const e = entries[i];
    if (!cache.has(e.name)) {
      let t = '';
      try {
        t = pageTextEn((await opf.zip.readBytes(e, MAX_DOC_BYTES)).toString('utf8'));
      } catch {
        // A document that can't be read gives no page.
      }
      cache.set(e.name, t);
    }
    return { name: e.name, text: cache.get(e.name)! };
  };
  const first: Doc[] = [];
  let used = 0;
  for (let i = 0; i < entries.length && (used < FRONT_CHARS || i < COPYRIGHT_DOCS); i++) {
    const d = await read(i);
    first.push(d);
    used += d.text.length;
  }
  const last: Doc[] = [];
  for (let i = Math.max(0, entries.length - COPYRIGHT_DOCS); i < entries.length; i++) {
    last.push(await read(i));
  }
  return {
    en: {
      v: EN_FACTS_VERSION,
      titles,
      creators,
      series: name ? { name, index: Number.isFinite(index) ? index : null } : null,
      pages: pagesFromDocs(first, last),
    },
  };
}
