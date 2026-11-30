/**
 * 1.9.0 (manga part C, manga-library.md "C"): the import's picture books converted to EPUB before
 * they are compared and added. Nothing is written to Calibre here (the add is arrivals.ts's).
 *
 * The server hands out one job at a time (/cleanup-apply/arrivals/convert/claim) during a run's
 * convert phase. In this sidecar's own work folder (<formatTmpDir>/ttsu-convert-<job>/, emptied
 * first and removed after):
 *   fetch     the source, streamed read only by the server: a picture folder as a stored CBZ, an
 *             archive (zip/rar/7z/cbz/cbr/cb7, a split set's parts joined) or a Kindle file as it is,
 *             a saved web page's folder as a ZIP; its SHA-256 is reported (the add checks it);
 *   inspect   formats-helper.py with calibre's Python (calibre's own unrar reads solid RARs; 7z by
 *             calibre's py7zr), the entries grouped by the folder holding the pictures;
 *   convert   calibre's ebook-convert with the books-without-an-EPUB pass's exact commands (picture
 *             books: --no-process --dont-grayscale --keep-aspect-ratio; Kindle files: plain; a saved
 *             page: its HTML); an archive of several volume folders: every folder packed into a
 *             CBZ of its own (its second format) and converted on its own (one book per volume);
 *   upload    each EPUB (and a volume's CBZ), then the result.
 * A Kindle file locked with DRM is listed; anything that is not a picture book here is listed.
 */
import fsp from 'fs/promises';
import path from 'path';
import { shorten } from './calibredb';
import {
  countedChars,
  decideArchive,
  mokuroPagesHeld,
  type ArchiveEntry,
  type FormatWorker
} from './formats';
import { sha256File } from './quarantine';

export interface ConvertJob {
  id: number;
  kind: 'pictures' | 'archive' | 'kindle' | 'webpage';
  name: string;
  size: number;
  title: string;
  entry: string | null;
  timeoutSeconds: number;
  mokuroPagesMin: number;
  minPages: number;
}

export interface ConvertPart {
  n: number;
  prefix: string;
  images: number;
  epubSha256: string;
  epubSize: number;
  cbzSha256: string;
  cbzSize: number;
}

export interface ConvertResult {
  outcome: 'converted' | 'listed' | 'drm' | 'failed';
  kind: string | null;
  method: string | null;
  detail: string | null;
  sourceSize: number | null;
  sourceSha256: string | null;
  sourceImages: number | null;
  sourceChars: number | null;
  epubChars: number | null;
  epubSha256: string | null;
  epubSize: number | null;
  ms: number;
  entries: number | null;
  parts?: ConvertPart[];
}

export interface ConvertApi {
  claimConvertJob(): Promise<{ job: ConvertJob | null }>;
  convertJobAlive(jobId: number): Promise<unknown>;
  /** The source into `file`; false when the server's disk is busy (asked again later). */
  downloadConvertSource(jobId: number, file: string): Promise<boolean>;
  uploadConverted(
    jobId: number,
    what: 'epub' | 'cbz',
    part: number | null,
    file: string,
    sha256: string,
    size: number
  ): Promise<unknown>;
  finishConvertJob(jobId: number, result: ConvertResult): Promise<unknown>;
}

export interface ConvertContext {
  api: ConvertApi;
  tmpDir: string;
  /** The books-without-an-EPUB worker: its ebook-convert, helper and text counts. */
  formats: FormatWorker;
  log: { info(m: string): void; error(m: string): void };
  isStopped(): boolean;
  retry<T>(fn: () => Promise<T>): Promise<T>;
}

const IMG = /\.(jpe?g|png|gif|webp|bmp|avif|jxl|tiff?)$/i;
const JUNK = /(^|\/)(__MACOSX\/|\.nomedia$|thumbs\.db$|\.ds_store$|desktop\.ini$)/i;

/** The folders holding an archive's pictures (innermost folder → its pictures), pure. */
export function pictureFolders(entries: ArchiveEntry[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const e of entries) {
    const n = e.name.replace(/\\/g, '/');
    if (n.endsWith('/') || JUNK.test(n) || !IMG.test(n)) continue;
    const i = n.lastIndexOf('/');
    const dir = i < 0 ? '' : n.slice(0, i);
    const a = out.get(dir) ?? [];
    a.push(n);
    out.set(dir, a);
  }
  return out;
}

/**
 * The volumes an archive holds: its picture folders with at least `minPages` pictures each,
 * when there are two or more (one book per volume, never two); else null (one book).
 */
export function archiveVolumes(entries: ArchiveEntry[], minPages: number): string[] | null {
  const folders = [...pictureFolders(entries)].filter(([, v]) => v.length >= minPages);
  if (folders.length < 2) return null;
  return folders
    .map(([d]) => d)
    .sort((a, b) => a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' }));
}

/** What the comic input calls an archive, by its first bytes. */
async function comicExt(file: string): Promise<'cbz' | 'cbr' | 'cb7' | null> {
  const h = Buffer.alloc(6);
  const fh = await fsp.open(file, 'r');
  try {
    await fh.read(h, 0, 6, 0);
  } finally {
    await fh.close();
  }
  if (h.subarray(0, 4).toString('latin1') === 'PK\x03\x04') return 'cbz';
  if (h.subarray(0, 4).toString('latin1') === 'Rar!') return 'cbr';
  if (h.equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return 'cb7';
  return null;
}

function empty(outcome: ConvertResult['outcome'], detail: string | null): ConvertResult {
  return {
    outcome,
    kind: null,
    method: null,
    detail,
    sourceSize: null,
    sourceSha256: null,
    sourceImages: null,
    sourceChars: null,
    epubChars: null,
    epubSha256: null,
    epubSize: null,
    ms: 0,
    entries: null
  };
}

export class ConvertWorker {
  constructor(private readonly ctx: ConvertContext) {}

  /** The job's own folder: <tmpDir>/ttsu-convert-<id>. */
  workDir(jobId: number): string {
    if (!Number.isSafeInteger(jobId) || jobId <= 0) throw new Error('Bad job id');
    return path.join(this.ctx.tmpDir, `ttsu-convert-${jobId}`);
  }

  /** One job if the server has one; returns whether there was one. */
  async cycle(): Promise<boolean> {
    const { job } = await this.ctx.retry(() => this.ctx.api.claimConvertJob());
    if (!job) return false;
    this.ctx.log.info(`Convert job ${job.id}: ${job.kind} "${shorten(job.title, 80)}"`);
    const alive = setInterval(
      () => void this.ctx.api.convertJobAlive(job.id).catch(() => {}),
      60_000
    );
    const work = this.workDir(job.id);
    let result: ConvertResult;
    try {
      result = await this.doJob(job, work);
    } catch (err) {
      clearInterval(alive);
      if (this.ctx.isStopped()) return true; // handed out again after the restart
      result = empty('failed', shorten((err as Error).message, 1000));
    } finally {
      clearInterval(alive);
    }
    try {
      if (result.outcome === 'converted') {
        for (const p of result.parts ?? []) {
          await this.ctx.retry(() =>
            this.ctx.api.uploadConverted(
              job.id,
              'epub',
              p.n,
              this.partFile(work, p.n, 'epub'),
              p.epubSha256,
              p.epubSize
            )
          );
          await this.ctx.retry(() =>
            this.ctx.api.uploadConverted(
              job.id,
              'cbz',
              p.n,
              this.partFile(work, p.n, 'cbz'),
              p.cbzSha256,
              p.cbzSize
            )
          );
        }
        if (!result.parts?.length)
          await this.ctx.retry(() =>
            this.ctx.api.uploadConverted(
              job.id,
              'epub',
              null,
              path.join(work, 'out.epub'),
              result.epubSha256!,
              result.epubSize!
            )
          );
      }
      await this.ctx.retry(() => this.ctx.api.finishConvertJob(job.id, result));
      this.ctx.log.info(
        `Convert job ${job.id}: ${result.outcome}${result.parts?.length ? ` (${result.parts.length} volumes)` : ''}${result.detail ? `: ${shorten(result.detail, 200)}` : ''} in ${(result.ms / 1000).toFixed(1)} s`
      );
    } finally {
      await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    }
    return true;
  }

  private partFile(work: string, n: number, ext: 'epub' | 'cbz'): string {
    return path.join(work, `part-${n}.${ext}`);
  }

  async doJob(job: ConvertJob, work: string): Promise<ConvertResult> {
    const t0 = Date.now();
    const timeoutMs = Math.max(60, job.timeoutSeconds) * 1000;
    const fw = this.ctx.formats;
    await fsp.rm(work, { recursive: true, force: true });
    await fsp.mkdir(work, { recursive: true });
    const name = path.basename(job.name);
    if (!/^source\.[a-z0-9]{1,5}$/.test(name)) throw new Error('Bad source name');
    const src = path.join(work, name);
    // The server's disk may be busy with another job: asked again (it never reads two at once).
    for (let i = 0; ; i++) {
      if (await this.ctx.api.downloadConvertSource(job.id, src)) break;
      if (this.ctx.isStopped() || i >= 60) throw new Error('The server’s disk stayed busy');
      await new Promise((r) => setTimeout(r, 10_000));
    }
    const sourceSize = (await fsp.stat(src)).size;
    if (job.size > 0 && sourceSize !== job.size)
      throw new Error(`The source arrived incomplete (${sourceSize} of ${job.size} bytes)`);
    const res: ConvertResult = {
      ...empty('failed', null),
      sourceSize,
      sourceSha256: await sha256File(src)
    };
    const out = path.join(work, 'out.epub');
    const finish = async (method: string, kind: string, images: number | null, text: boolean) => {
      res.method = method;
      res.kind = kind;
      res.sourceImages = images;
      if (text) {
        const t = path.join(work, 'source-text.txt');
        await fw.convert(
          'convert',
          text === true && method === 'html' ? path.join(work, 'page', job.entry!) : src,
          t,
          work,
          timeoutMs
        );
        res.sourceChars = countedChars(await fsp.readFile(t, 'utf8'));
        await fsp.rm(t, { force: true });
        res.epubChars = await fw.textChars(out, 'epub', work, timeoutMs);
      }
      res.outcome = 'converted';
      res.epubSha256 = await sha256File(out);
      res.epubSize = (await fsp.stat(out)).size;
      res.ms = Date.now() - t0;
      return res;
    };
    if (job.kind === 'kindle') {
      const facts = (await fw.helper(['inspect', src], work, timeoutMs)) as {
        drm?: boolean | null;
      };
      if (facts.drm)
        return {
          ...res,
          outcome: 'drm',
          kind: 'drm',
          detail: 'Locked with DRM',
          ms: Date.now() - t0
        };
      await fw.convert('convert', src, out, work, timeoutMs);
      return finish('convert', 'plain', null, true);
    }
    if (job.kind === 'webpage') {
      if (!job.entry) throw new Error('The saved page has no HTML page named');
      const dir = path.join(work, 'page');
      await fw.helper(['extractall', src, dir], work, timeoutMs);
      const page = path.join(dir, job.entry);
      if (!path.resolve(page).startsWith(path.resolve(dir) + path.sep)) throw new Error('Bad page');
      await fw.convert('html', page, out, work, timeoutMs);
      return finish('html', 'webpage', null, true);
    }
    // Pictures: a folder's CBZ, or an archive (what is inside decides).
    const facts = (await fw.helper(['inspect', src], work, timeoutMs)) as {
      entries?: ArchiveEntry[] | null;
    };
    if (!facts.entries)
      return {
        ...res,
        outcome: 'listed',
        detail: 'The archive could not be read',
        ms: Date.now() - t0
      };
    res.entries = facts.entries.length;
    const d = decideArchive(facts.entries, job.title);
    res.kind = d.kind;
    if (job.kind === 'archive') {
      if (
        [
          'epub-inside',
          'book-inside',
          'kfx-inside',
          'pdf-inside',
          'archive-inside',
          'not-book',
          'text-archive',
          'txt-inside',
          'html',
          'htmlz',
          'unknown',
          'ocr-only'
        ].includes(d.kind) ||
        d.images === 0
      )
        return {
          ...res,
          outcome: 'listed',
          detail: d.images === 0 ? `No pictures: ${d.detail}` : d.detail,
          ms: Date.now() - t0
        };
      if (d.kind === 'series' && !/volume folders of pictures/.test(d.detail))
        return { ...res, outcome: 'listed', detail: d.detail, ms: Date.now() - t0 };
    }
    // A mokuro archive's page lists its pictures: one missing most of them is no book.
    if (d.mokuro && d.entry && job.kind === 'archive') {
      const page = path.join(work, 'mokuro-page.html');
      await fw.helper(['extract', src, d.entry, page], work, timeoutMs);
      const { listed, held } = mokuroPagesHeld(await fsp.readFile(page, 'utf8'), facts.entries);
      await fsp.rm(page, { force: true });
      if (listed > 0 && held < listed * job.mokuroPagesMin)
        return {
          ...res,
          outcome: 'listed',
          kind: 'ocr-only',
          detail: `${held} of the ${listed} pages’ pictures are in the archive`,
          ms: Date.now() - t0
        };
    }
    const volumes = job.kind === 'archive' ? archiveVolumes(facts.entries, job.minPages) : null;
    if (volumes) {
      // Several volumes in one archive: each folder its own CBZ and its own EPUB.
      const all = path.join(work, 'all');
      await fw.helper(['extractall', src, all], work, timeoutMs);
      const folders = pictureFolders(facts.entries);
      res.parts = [];
      let n = 0;
      for (const v of volumes) {
        if (this.ctx.isStopped()) throw new Error('Stopped');
        n++;
        const cbz = this.partFile(work, n, 'cbz');
        const epub = this.partFile(work, n, 'epub');
        await fw.helper(['pack', path.join(all, v), cbz], work, timeoutMs);
        await fw.convert('comic-import', cbz, epub, work, timeoutMs);
        res.parts.push({
          n,
          prefix: v,
          images: folders.get(v)?.length ?? 0,
          epubSha256: await sha256File(epub),
          epubSize: (await fsp.stat(epub)).size,
          cbzSha256: await sha256File(cbz),
          cbzSize: (await fsp.stat(cbz)).size
        });
      }
      res.outcome = 'converted';
      res.method = 'comic';
      res.kind = 'volumes';
      res.sourceImages = d.images;
      res.detail = `${volumes.length} volume folders`;
      res.ms = Date.now() - t0;
      return res;
    }
    const ext = await comicExt(src);
    if (!ext)
      return {
        ...res,
        outcome: 'listed',
        detail: 'Not an archive calibre reads',
        ms: Date.now() - t0
      };
    const comic = path.join(work, `in.${ext}`);
    await fsp.copyFile(src, comic);
    await fw.convert('comic-import', comic, out, work, timeoutMs);
    return finish('comic', d.mokuro ? 'mokuro' : 'images', d.images, false);
  }
}
