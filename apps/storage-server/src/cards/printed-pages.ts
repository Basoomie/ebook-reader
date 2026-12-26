/**
 * The printed page numbers an EPUB carries, placed in the reader's text.
 *
 * A file may mark where each page of the printed book starts: in the nav document's page list, in
 * the NCX page list, or with `pagebreak` elements in the text. Each mark is placed by the words
 * that follow it. A quote's page is the label of the last mark before it; where marks between two
 * placed ones could not be placed, the page is given as a range, never as a guess (the user,
 * 2026-12-25: every quote from the book says its page).
 */
import path from 'path';
import { openSourceFile } from '../calibre/source-fs';
import { ZipFile } from '../migration/zip-read';
import type { CardBook } from './book';

/** A page mark as the file gives it: its label and the words that follow it. */
export interface PageMark {
  label: string;
  after: string;
}

/** A mark placed in the reader's text. `to` is the last page it may stand for. */
export interface PlacedPage {
  position: number;
  label: string;
  to?: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, n: string) => {
    if (n[0] !== '#') return ENTITIES[n.toLowerCase()] ?? all;
    const code = n[1].toLowerCase() === 'x' ? parseInt(n.slice(2), 16) : parseInt(n.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** The text of a piece of markup: no tags, no scripts or styles, entities read. */
const textOf = (html: string): string =>
  decode(
    html
      .replace(/<(script|style|rt|rp)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();

const attrOf = (tag: string, name: string): string => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? decode(m[2] ?? m[3] ?? '') : '';
};

/** The file an href names, seen from the document that holds it. */
const target = (from: string, href: string): { file: string; id: string } => {
  const [file, id = ''] = href.split('#');
  const clean = decodeURIComponent(file);
  return {
    file: clean ? path.posix.normalize(path.posix.join(path.posix.dirname(from), clean)) : from,
    id: decodeURIComponent(id),
  };
};

/** The page marks in one document of the book, in reading order. `named`: id to label. */
export function marksIn(html: string, named: Map<string, string>): PageMark[] {
  const marks: PageMark[] = [];
  const body = html.replace(/^[\s\S]*?<body\b[^>]*>/i, (head) => ' '.repeat(head.length));
  const tags = /<([a-zA-Z][\w:-]*)\b([^>]*)>/g;
  for (let m = tags.exec(body); m; m = tags.exec(body)) {
    const tag = m[2];
    const id = attrOf(tag, 'id');
    const own =
      /\bpagebreak\b/i.test(attrOf(tag, 'epub:type')) || /doc-pagebreak/i.test(attrOf(tag, 'role'));
    if (!own && !(id && named.has(id))) continue;
    let rest = body.slice(m.index + m[0].length);
    // A mark may hold its own number as text: that is no part of the page's words.
    let inner = '';
    if (!/\/\s*$/.test(tag)) {
      const close = new RegExp(`^([^<]{0,20})</${m[1]}\\s*>`, 'i').exec(rest);
      if (close) {
        inner = close[1].trim();
        rest = rest.slice(close[0].length);
      }
    }
    const label = (
      (id && named.get(id)) ||
      attrOf(tag, 'title') ||
      attrOf(tag, 'aria-label') ||
      inner
    ).trim();
    if (!label) continue;
    marks.push({ label, after: textOf(rest.slice(0, 4000)).slice(0, 200) });
  }
  return marks;
}

/** Every page mark of an EPUB file, in reading order. A file without marks gives none. */
export async function readPageMarks(file: string): Promise<PageMark[]> {
  const zip = await ZipFile.open(file, openSourceFile);
  try {
    const read = async (name: string): Promise<string | null> => {
      const e =
        zip.get(name) ?? zip.entries.find((x) => x.name.toLowerCase() === name.toLowerCase());
      return e ? (await zip.readText(e)).replace(/^\uFEFF/, '') : null;
    };
    const container = await read('META-INF/container.xml');
    const opfName = container
      ? attrOf(/<rootfile\b([^>]*)>/i.exec(container)?.[1] ?? '', 'full-path')
      : '';
    const opf = opfName ? await read(opfName) : null;
    if (!opf) return [];
    const items = new Map<string, { href: string; type: string; props: string }>();
    for (const m of opf.matchAll(/<(?:opf:)?item\b([^>]*)>/gi))
      items.set(attrOf(m[1], 'id'), {
        href: target(opfName, attrOf(m[1], 'href')).file,
        type: attrOf(m[1], 'media-type'),
        props: attrOf(m[1], 'properties'),
      });
    const spine = [...opf.matchAll(/<(?:opf:)?itemref\b([^>]*)>/gi)]
      .map((m) => items.get(attrOf(m[1], 'idref'))?.href)
      .filter((x): x is string => !!x);
    // The lists that name the pages: file → id → label.
    const named = new Map<string, Map<string, string>>();
    const name = (from: string, href: string, label: string) => {
      const t = target(from, href);
      if (!t.id || !label.trim()) return;
      if (!named.has(t.file)) named.set(t.file, new Map());
      if (!named.get(t.file)!.has(t.id)) named.get(t.file)!.set(t.id, label.trim());
    };
    for (const it of items.values()) {
      if (/\bnav\b/.test(it.props)) {
        const nav = await read(it.href);
        const list = nav && /<nav\b[^>]*page-list[^>]*>([\s\S]*?)<\/nav>/i.exec(nav)?.[1];
        for (const a of (list || '').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi))
          name(it.href, attrOf(a[1], 'href'), textOf(a[2]));
      } else if (it.type === 'application/x-dtbncx+xml') {
        const ncx = await read(it.href);
        for (const p of (ncx || '').matchAll(/<pageTarget\b[^>]*>([\s\S]*?)<\/pageTarget>/gi))
          name(
            it.href,
            attrOf(/<content\b([^>]*)>/i.exec(p[1])?.[1] ?? '', 'src'),
            textOf(/<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(p[1])?.[1] ?? ''),
          );
      }
    }
    const marks: PageMark[] = [];
    for (const doc of spine) {
      const html = await read(doc);
      if (html) marks.push(...marksIn(html, named.get(doc) ?? new Map()));
    }
    return marks;
  } finally {
    await zip.close();
  }
}

/**
 * The marks placed in the reader's text, in rising order. A mark whose following words aren't
 * found after the mark before it is left out, and the mark before it then stands for both pages.
 */
export function placePages(book: CardBook, marks: PageMark[]): PlacedPage[] {
  const placed: PlacedPage[] = [];
  let from = 0;
  let skipped = '';
  for (const m of marks) {
    // The longest run of the following words the reader's text has: a note mark or a picture
    // may stand a few words in.
    let at: { position: number } | null = null;
    for (const n of [80, 50, 30])
      if (!at && m.after.length >= 20) at = book.findFrom(m.after.slice(0, n), 16, from);
    if (!at) {
      skipped = m.label;
      continue;
    }
    const last = placed[placed.length - 1];
    if (last && skipped) last.to = skipped;
    skipped = '';
    placed.push({ position: at.position, label: m.label });
    from = at.position;
  }
  const last = placed[placed.length - 1];
  if (last && skipped) last.to = skipped;
  return placed;
}

/** The printed page a reader position stands on; nothing before the first mark. */
export function printedPage(pages: PlacedPage[], position: number): string | undefined {
  let lo = 0;
  let hi = pages.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pages[mid].position <= position) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return undefined;
  const p = pages[found];
  return p.to ? `${p.label}–${p.to}` : p.label;
}
