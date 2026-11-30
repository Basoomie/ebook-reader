/**
 * Manga part C (docs/design/manga-library.md "C", decided 2026-11-23, stop 0 2026-11-29): what in
 * a source folder becomes one book when the import converts picture books to EPUB. Pure: the
 * catalog's rows in, the planned books out (tests run every shape found in torrents/manga).
 *
 * Read from the rows the walk already writes for every file (kind 'other': pictures, mokuro's
 * files, HTML pages, an unpacked EPUB's parts): no extra disk reads.
 *
 *   - A folder that holds pictures itself is one book (one volume per folder, never two).
 *   - A folder whose subfolders hold the pictures gives one book per subfolder.
 *   - A folder with pictures of its own AND picture subfolders (a magazine chapter inside a
 *     volume: 狼と香辛料 16) is held for you (review), as is one whose pages don't sort into an
 *     order; one with fewer than `minPages` pictures is listed (chapters, a lone cover).
 *   - mokuro: a picture folder with `<its name>.mokuro` beside it (the OCR file becomes the
 *     book's third format, if Calibre takes it).
 *   - calibre's HTML output (`<page>.html` beside `<page>_files/`) is a book of its own, always
 *     looked at by you before it is added (stop 0: its page order is not proven).
 *   - An unpacked EPUB (a folder with an `.opf` under META-INF/OPS/OEBPS, `あたしの！ 1.zip/`) is
 *     zipped back into an EPUB (stop 0), nothing converted.
 * Folder names that only describe the files (`images`, `text`, `OPS`, `…_files`) are never titles.
 */
import { createHash } from 'crypto';

export const PICTURE = /\.(jpe?g|png|gif|webp|avif|bmp|jxl)$/i;
const OPF = /\.opf$/i;
const HTML = /\.x?html?$/i;
/** Folder names that only describe the files beside them (WP21c's title guard, for books). */
const GENERIC =
  /^(images?|imgs?|pics?|pictures?|text|texts|xhtml|html|ops|oebps|item|items|contents?|pages?|data|_files|.*_files|scans?|jpe?g|png|meta-inf|styles?|css|publicimages|shadow)$/i;
/** A name that is only a volume mark: the folder above names the work (たぶん…日本史/上巻). */
const VOLUME_ONLY =
  /^(?:(?:第\s*)?[0-9０-９]{1,4}\s*(?:巻|話)?|[上中下]巻?|前編|後編|(?:vol(?:ume)?\.?|v)\s*[0-9]{1,4}|[（(][0-9０-９]{1,4}[)）])$/i;

export interface UnitFile {
  /** Path in the source folder, "/"-separated. */
  rel: string;
  size: number;
  mtime: number;
  firstSeen: number;
}

export type UnitKind = 'folder' | 'mokuro' | 'webpage' | 'epub_folder';

export interface PlannedUnit {
  kind: UnitKind;
  /** The folder (in the source folder). */
  rel: string;
  /** The files the book is made of (rel, size), in page order for picture books. */
  files: [string, number][];
  pages: number;
  bytes: number;
  /** The name a person would call it (the nearest named folder; a volume-only name with its parent). */
  titleHint: string;
  /** mokuro: the .mokuro file beside the folder. */
  mokuroRel?: string;
  mokuroSize?: number;
  /** webpage: the page calibre wrote (the conversion's input); epub_folder: the .opf. */
  entry?: string;
  /** Held for you: why (never converted by itself). */
  hold?: 'nested' | 'order' | 'webpage';
  /** Listed (not a book): why. */
  listed?: string;
  firstSeen: number;
  /** The latest change of any of its files (the unit settles from here). */
  changedAt: number;
  /** Its files' names, sizes and times: a changed folder is a new version. */
  signature: string;
}

const dirOf = (rel: string) => {
  const i = rel.lastIndexOf('/');
  return i < 0 ? '' : rel.slice(0, i);
};
const baseOf = (rel: string) => rel.slice(rel.lastIndexOf('/') + 1);

/** Natural order ("2.jpg" before "10.jpg"), case and width folded. */
export function naturalKey(name: string): (string | number)[] {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .split(/(\d+)/)
    .map((t) => (/^\d+$/.test(t) ? Number(t) : t));
}

export function naturalCompare(a: string, b: string): number {
  const x = naturalKey(a);
  const y = naturalKey(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p - q;
    return String(p) < String(q) ? -1 : 1;
  }
  return x.length - y.length || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Whether a folder's page names give an order: every name carries a number, or they sort by
 * name without numbers only when there are few. Names without a number among many pages
 * (scrambled names) have no order a person could check.
 */
export function pagesOrdered(names: string[]): boolean {
  if (names.length <= 3) return true;
  const numbered = names.filter((n) => /\d/.test(n.replace(PICTURE, ''))).length;
  return numbered >= names.length - 1;
}

/** The name of a folder as a title: generic names skipped, a volume-only name with its parent's. */
export function titleHintOf(folderRel: string, pairTop = ''): string {
  const parts = folderRel.split('/').filter(Boolean);
  let i = parts.length - 1;
  while (i >= 0 && GENERIC.test(parts[i])) i--;
  if (i < 0) return pairTop || folderRel || '';
  const own = parts[i];
  if (VOLUME_ONLY.test(own.normalize('NFKC').trim()) && i > 0) {
    let j = i - 1;
    while (j >= 0 && GENERIC.test(parts[j])) j--;
    if (j >= 0) return `${parts[j]} ${own}`;
  }
  return own;
}

function signatureOf(files: UnitFile[], extra: UnitFile[] = []): string {
  const h = createHash('sha1');
  for (const f of [...files, ...extra]) h.update(`${f.rel}\u0000${f.size}\u0000${f.mtime}\n`);
  return h.digest('hex');
}

/**
 * The books a source folder's files make. `files` are the folder's 'other' rows (pictures and the
 * files beside them); `minPages`: fewer pictures than this in a folder is not a book (listed).
 */
export function planUnits(files: UnitFile[], minPages: number): PlannedUnit[] {
  const byDir = new Map<string, UnitFile[]>();
  for (const f of files) {
    const d = dirOf(f.rel);
    let a = byDir.get(d);
    if (!a) byDir.set(d, (a = []));
    a.push(f);
  }
  const relSet = new Set(files.map((f) => f.rel));
  const dirs = [...byDir.keys()];
  // Every folder that holds pictures, and every ancestor of one (to see nesting).
  const pictureDirs = new Set(dirs.filter((d) => byDir.get(d)!.some((f) => PICTURE.test(f.rel))));
  const claimed = new Set<string>();
  const out: PlannedUnit[] = [];
  const under = (root: string, d: string) => root === '' || d === root || d.startsWith(`${root}/`);
  const filesUnder = (root: string) =>
    files.filter((f) => under(root, dirOf(f.rel))).sort((a, b) => naturalCompare(a.rel, b.rel));

  // 1. Unpacked EPUBs: an .opf in a folder named OPS/OEBPS/item (or beside META-INF/mimetype).
  for (const f of files) {
    if (!OPF.test(f.rel)) continue;
    const d = dirOf(f.rel);
    const parent = dirOf(d);
    let root: string | null = null;
    if (/^(ops|oebps|item)$/i.test(baseOf(d)) && d !== '') root = parent;
    else if (relSet.has(d ? `${d}/mimetype` : 'mimetype')) root = d;
    if (root === null || root === '' || [...claimed].some((c) => under(c, root!))) continue;
    claimed.add(root);
    const all = filesUnder(root);
    out.push({
      kind: 'epub_folder',
      rel: root,
      files: all.map((x) => [x.rel, x.size] as [string, number]),
      pages: all.filter((x) => PICTURE.test(x.rel)).length,
      bytes: all.reduce((s, x) => s + x.size, 0),
      titleHint: titleHintOf(root).replace(/\.(zip|epub)$/i, ''),
      entry: f.rel,
      firstSeen: Math.max(...all.map((x) => x.firstSeen)),
      changedAt: Math.max(...all.map((x) => x.mtime)),
      signature: signatureOf(all),
    });
  }

  // 2. calibre's HTML output: <stem>.html beside <stem>_files/ holding pictures.
  for (const f of files) {
    if (!HTML.test(f.rel)) continue;
    const d = dirOf(f.rel);
    if ([...claimed].some((c) => under(c, d))) continue;
    const stem = baseOf(f.rel).replace(HTML, '');
    const filesDir = d ? `${d}/${stem}_files` : `${stem}_files`;
    if (![...pictureDirs].some((p) => under(filesDir, p))) continue;
    if (d === '') continue;
    claimed.add(d);
    const all = filesUnder(d);
    out.push({
      kind: 'webpage',
      rel: d,
      files: all.map((x) => [x.rel, x.size] as [string, number]),
      pages: all.filter((x) => PICTURE.test(x.rel)).length,
      bytes: all.reduce((s, x) => s + x.size, 0),
      titleHint: titleHintOf(d),
      entry: f.rel,
      hold: 'webpage',
      firstSeen: Math.max(...all.map((x) => x.firstSeen)),
      changedAt: Math.max(...all.map((x) => x.mtime)),
      signature: signatureOf(all),
    });
  }

  // 3. Picture folders. Folders above another picture folder (not a generic one such as images/).
  const sorted = [...pictureDirs].sort();
  const above = new Set<string>();
  for (const p of sorted) {
    if (GENERIC.test(baseOf(p))) continue;
    for (let a = dirOf(p); ; a = dirOf(a)) {
      above.add(a);
      if (a === '') break;
    }
  }
  for (const d of sorted) {
    if ([...claimed].some((c) => under(c, d))) continue;
    // A folder named _ocr (mokuro's own output) holds no pages.
    if (d.split('/').includes('_ocr')) continue;
    const own = byDir
      .get(d)!
      .filter((f) => PICTURE.test(f.rel))
      .sort((a, b) => naturalCompare(baseOf(a.rel), baseOf(b.rel)));
    const nested = above.has(d);
    // Pictures in generic subfolders (images/) belong to the folder above them.
    const pages = own;
    let rel = d;
    if (GENERIC.test(baseOf(d)) && d.includes('/')) {
      const up = dirOf(d);
      if (!pictureDirs.has(up)) rel = up;
    }
    const mokuroRel = `${rel}.mokuro`;
    const isMokuro = relSet.has(mokuroRel);
    const mok = isMokuro ? files.find((f) => f.rel === mokuroRel)! : null;
    const unit: PlannedUnit = {
      kind: isMokuro ? 'mokuro' : 'folder',
      rel,
      files: pages.map((x) => [x.rel, x.size] as [string, number]),
      pages: pages.length,
      bytes: pages.reduce((s, x) => s + x.size, 0),
      titleHint: titleHintOf(rel),
      ...(isMokuro ? { mokuroRel, mokuroSize: mok!.size } : {}),
      firstSeen: Math.max(...pages.map((x) => x.firstSeen), mok?.firstSeen ?? 0),
      changedAt: Math.max(...pages.map((x) => x.mtime), mok?.mtime ?? 0),
      signature: signatureOf(pages, mok ? [mok] : []),
    };
    if (rel === '')
      unit.listed = 'Pictures at the top of the source folder (no folder names the book)';
    else if (pages.length < minPages)
      unit.listed = `${pages.length} picture${pages.length === 1 ? '' : 's'}: too few for a book (a book needs ${minPages})`;
    else if (nested) unit.hold = 'nested';
    else if (!pagesOrdered(pages.map((x) => baseOf(x.rel)))) unit.hold = 'order';
    out.push(unit);
  }
  return out.sort((a, b) => naturalCompare(a.rel, b.rel));
}
