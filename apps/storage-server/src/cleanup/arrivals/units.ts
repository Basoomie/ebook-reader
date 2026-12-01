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
 *   - A folder with pictures of its own AND picture subfolders (decided 2026-11-30, "page by
 *     page"): a subfolder whose name gives another volume number and holds a book's pages is a
 *     volume of its own (`NTR Netsuzou Trap/… 1`); any other subfolder (単ページ, 見開き,
 *     (+color), 特典, leaflet) is the volume's extras, compared page by page with its pages before
 *     the conversion (extras.ts). A folder whose pages don't sort into an order is held for you;
 *     one with fewer than `minPages` pictures is listed (chapters, a lone cover).
 *   - mokuro: a picture folder with `<its name>.mokuro` beside it (the OCR file becomes the
 *     book's third format, if Calibre takes it).
 *   - calibre's HTML output (`<page>.html` beside `<page>_files/`) is a book of its own, always
 *     looked at by you before it is added (stop 0: its page order is not proven).
 *   - An unpacked EPUB (a folder with an `.opf` under META-INF/OPS/OEBPS, `あたしの！ 1.zip/`) is
 *     zipped back into an EPUB (stop 0), nothing converted.
 * Folder names that only describe the files (`images`, `text`, `OPS`, `…_files`) are never titles.
 */
import { createHash } from 'crypto';
import { parseName } from './identify-names';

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
  /**
   * The volume's extras: the pictures of its non-volume subfolders (rel, size), in order. The
   * book gets those not already among its pages (decided before the conversion, extras.ts); the
   * original kept beside the EPUB gets them all.
   */
  extras?: [string, number][];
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
  return compareKeys(naturalKey(a), naturalKey(b)) || (a < b ? -1 : a > b ? 1 : 0);
}

function compareKeys(x: (string | number)[], y: (string | number)[]): number {
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const p = x[i];
    const q = y[i];
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p - q;
    return String(p) < String(q) ? -1 : 1;
  }
  return x.length - y.length;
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
 * `turn` is awaited every few thousand files and every few folders (the server's thread gets a
 * turn: old/'s 125,000 files took 0.5 s in one piece).
 */
export async function planUnits(
  files: UnitFile[],
  minPages: number,
  turn: () => Promise<void> = async () => {},
): Promise<PlannedUnit[]> {
  let steps = 0;
  const tick = async (n = 1) => {
    steps += n;
    if (steps >= 2000) {
      steps = 0;
      await turn();
    }
  };
  const byDir = new Map<string, UnitFile[]>();
  for (const f of files) {
    await tick();
    const d = dirOf(f.rel);
    let a = byDir.get(d);
    if (!a) byDir.set(d, (a = []));
    a.push(f);
  }
  const byRel = new Map(files.map((f) => [f.rel, f]));
  // Sort keys made once per name (a comparison that builds them is 1 s for old/'s 125,000 files).
  const keys = new Map<string, (string | number)[]>();
  const keyOf = (n: string) => {
    let k = keys.get(n);
    if (!k) keys.set(n, (k = naturalKey(n)));
    return k;
  };
  const natural = (a: string, b: string) =>
    compareKeys(keyOf(a), keyOf(b)) || (a < b ? -1 : a > b ? 1 : 0);
  const dirs = [...byDir.keys()];
  // Every folder that holds pictures, and every ancestor of one (to see nesting).
  const pictureDirs = new Set(dirs.filter((d) => byDir.get(d)!.some((f) => PICTURE.test(f.rel))));
  const claimed = new Set<string>();
  const out: PlannedUnit[] = [];
  const under = (root: string, d: string) => root === '' || d === root || d.startsWith(`${root}/`);
  const filesUnder = (root: string) =>
    files.filter((f) => under(root, dirOf(f.rel))).sort((a, b) => natural(a.rel, b.rel));

  // 1. Unpacked EPUBs: an .opf in a folder named OPS/OEBPS/item (or beside META-INF/mimetype).
  const special = files.filter((f) => OPF.test(f.rel) || HTML.test(f.rel));
  await tick(files.length);
  for (const f of special) {
    if (!OPF.test(f.rel)) continue;
    await tick(500);
    const d = dirOf(f.rel);
    const parent = dirOf(d);
    let root: string | null = null;
    if (/^(ops|oebps|item)$/i.test(baseOf(d)) && d !== '') root = parent;
    else if (byRel.has(d ? `${d}/mimetype` : 'mimetype')) root = d;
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
  for (const f of special) {
    if (!HTML.test(f.rel)) continue;
    await tick(50);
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

  // 3. Plan 2, decision 3 (2026-12-01): a volume folder of magazine chapters (狼と香辛料 第16巻
  // holding 第094話-第101話) is one book: its chapters joined in order, when the folder holds no
  // pictures itself, names a volume, and every picture subfolder is a numbered chapter, the
  // numbers running on with no gap. Anything else is left to the rules below (each too short).
  for (const d of [...new Set([...pictureDirs].map(dirOf))].sort()) {
    await tick(50);
    if (d === '' || pictureDirs.has(d) || [...claimed].some((c) => under(c, d))) continue;
    const chapters = joinedChapters(d, [...pictureDirs]);
    if (!chapters) continue;
    const pages = chapters.flatMap((c) =>
      byDir
        .get(c)!
        .filter((f) => PICTURE.test(f.rel))
        .sort((a, b) => natural(baseOf(a.rel), baseOf(b.rel))),
    );
    if (pages.length < minPages) continue;
    claimed.add(d);
    out.push({
      kind: 'folder',
      rel: d,
      files: pages.map((x) => [x.rel, x.size] as [string, number]),
      pages: pages.length,
      bytes: pages.reduce((s, x) => s + x.size, 0),
      titleHint: titleHintOf(d),
      firstSeen: Math.max(...pages.map((x) => x.firstSeen)),
      changedAt: Math.max(...pages.map((x) => x.mtime)),
      signature: signatureOf(pages),
    });
  }

  // 4. Picture folders. Folders above another picture folder (not a generic one such as images/).
  const sorted = [...pictureDirs].sort();
  const above = new Set<string>();
  const pictureChildren = new Map<string, number>();
  for (const p of sorted) pictureChildren.set(dirOf(p), (pictureChildren.get(dirOf(p)) ?? 0) + 1);
  for (const p of sorted) {
    if (GENERIC.test(baseOf(p))) continue;
    for (let a = dirOf(p); ; a = dirOf(a)) {
      above.add(a);
      if (a === '') break;
    }
  }
  for (const d of sorted) {
    await tick((byDir.get(d)?.length ?? 0) * 4);
    if ([...claimed].some((c) => under(c, d))) continue;
    // A folder named _ocr (mokuro's own output) holds no pages.
    if (d.split('/').includes('_ocr')) continue;
    const own = byDir
      .get(d)!
      .filter((f) => PICTURE.test(f.rel))
      .sort((a, b) => natural(baseOf(a.rel), baseOf(b.rel)));
    const nested = above.has(d);
    // Its picture subfolders: volumes of their own (another volume number, a book's pages) stay
    // books of their own; the others are this volume's extras (claimed: never books themselves).
    let extraFiles: UnitFile[] = [];
    let volumesInside = false;
    if (nested && own.length >= minPages) {
      const ownVolume = parseName(baseOf(d)).volume;
      const inside = sorted.filter((p) => p !== d && under(d, p) && !GENERIC.test(baseOf(p)));
      const isVolume = (p: string) => {
        const v = parseName(baseOf(p)).volume;
        const pics = (byDir.get(p) ?? []).filter((f) => PICTURE.test(f.rel)).length;
        return v !== null && v !== ownVolume && pics >= minPages;
      };
      const volumes = inside.filter(isVolume);
      volumesInside = volumes.length > 0;
      const extraDirs = inside.filter((p) => !volumes.some((v) => under(v, p)));
      for (const p of extraDirs) {
        claimed.add(p);
        extraFiles.push(
          ...(byDir.get(p) ?? [])
            .filter((f) => PICTURE.test(f.rel))
            .sort((a, b) => natural(baseOf(a.rel), baseOf(b.rel))),
        );
      }
    }
    extraFiles = extraFiles.filter((f, i, a) => a.findIndex((x) => x.rel === f.rel) === i);
    // Pictures in a generic subfolder (images/) belong to the folder above, when it is the only
    // picture folder there (`10_files`, `11_files` side by side stay books of their own).
    const pages = own;
    let rel = d;
    if (GENERIC.test(baseOf(d)) && d.includes('/')) {
      const up = dirOf(d);
      if (!pictureDirs.has(up) && (pictureChildren.get(up) ?? 0) === 1) rel = up;
    }
    const mokuroRel = `${rel}.mokuro`;
    const mok = byRel.get(mokuroRel) ?? null;
    const isMokuro = mok !== null;
    const unit: PlannedUnit = {
      kind: isMokuro ? 'mokuro' : 'folder',
      rel,
      files: pages.map((x) => [x.rel, x.size] as [string, number]),
      pages: pages.length,
      bytes: pages.reduce((s, x) => s + x.size, 0),
      titleHint: titleHintOf(rel),
      ...(isMokuro ? { mokuroRel, mokuroSize: mok!.size } : {}),
      ...(extraFiles.length
        ? { extras: extraFiles.map((x) => [x.rel, x.size] as [string, number]) }
        : {}),
      firstSeen: Math.max(
        ...pages.map((x) => x.firstSeen),
        ...extraFiles.map((x) => x.firstSeen),
        mok?.firstSeen ?? 0,
      ),
      changedAt: Math.max(
        ...pages.map((x) => x.mtime),
        ...extraFiles.map((x) => x.mtime),
        mok?.mtime ?? 0,
      ),
      signature: signatureOf(pages, [...(mok ? [mok] : []), ...extraFiles]),
    };
    if (rel === '')
      unit.listed = 'Pictures at the top of the source folder (no folder names the book)';
    else if (pages.length < minPages)
      unit.listed = `${pages.length} picture${pages.length === 1 ? '' : 's'}: too few for a book (a book needs ${minPages})`;
    else if (nested && !extraFiles.length && !volumesInside) unit.hold = 'nested';
    else if (!pagesOrdered(pages.map((x) => baseOf(x.rel)))) unit.hold = 'order';
    out.push(unit);
  }
  await turn();
  return out.sort((a, b) => natural(a.rel, b.rel));
}

/** A chapter folder's number (「第094話」, 「#95」, 「Chapter 96」), or null. */
export function chapterNumber(name: string): number | null {
  const t = name.normalize('NFKC');
  const m = /第\s*(\d{1,4})\s*話|(?:^|[\s#])(?:ch(?:apter)?\.?\s*|#)(\d{1,4})(?!\d)/i.exec(t);
  return m ? Number(m[1] ?? m[2]) : null;
}

/**
 * Plan 2, decision 3 (pure): the chapter folders a volume folder is joined from, in order, or null.
 * The folder names a volume; it has at least two picture subfolders, all its direct children, each
 * a numbered chapter, the numbers running on with no gap and no repeat; no picture folder deeper.
 */
export function joinedChapters(folder: string, pictureDirs: string[]): string[] | null {
  if (parseName(baseOf(folder)).volume === null) return null;
  const inside = pictureDirs.filter((p) => p.startsWith(`${folder}/`));
  if (inside.length < 2 || inside.some((p) => dirOf(p) !== folder)) return null;
  const nums = inside.map((p) => [p, chapterNumber(baseOf(p))] as const);
  if (nums.some(([, n]) => n === null)) return null;
  const order = [...nums].sort((a, b) => a[1]! - b[1]!);
  for (let i = 1; i < order.length; i++) if (order[i][1]! !== order[i - 1][1]! + 1) return null;
  return order.map(([p]) => p);
}
