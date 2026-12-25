/**
 * Manga part E: a picture book's pages and text for a mokuro reader (reader.mokuro.app reads a
 * `.mokuro` beside a CBZ of the same name, and matches each page's `img_path` to a picture
 * file name in it; it never reads an EPUB).
 *
 * - `.cbz`: the pages the OCR read, taken from the book's EPUB by the page list (manifest.json:
 *   each page's path in the EPUB and its SHA-256), named as the `.mokuro` names them (0001.jpg…),
 *   stored (pictures are compressed already). A page whose picture changed since the reading
 *   (the EPUB was replaced) is refused: the pages must be read again.
 * - `.mokuro`: the stored file with its title and volume set to the book's title.
 * Only reads: the EPUB in the Calibre library and the stored OCR files.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Writable } from 'stream';
import { writeStoredZip, type ZipEntry } from '../cleanup/arrivals/zip-write';
import { ZipFile } from '../migration/zip-read';
import { blockLines } from './page-lines';

export class OcrDownloadError extends Error {}

interface Manifest {
  pages: { page: number; file: string; path: string; sha256: string }[];
}

/** The pages of the current reading, as ZIP entries (read and checked before anything is sent). */
export async function cbzEntries(epub: string, ocrDir: string): Promise<ZipEntry[]> {
  const manifest = JSON.parse(
    await fs.promises.readFile(path.join(ocrDir, 'manifest.json'), 'utf8'),
  ) as Manifest;
  const zip = await ZipFile.open(epub, (f) => fs.promises.open(f, 'r'));
  try {
    const out: ZipEntry[] = [];
    for (const p of manifest.pages) {
      const entry = zip.get(p.path);
      if (!entry) throw new OcrDownloadError(`Page ${p.page} is no longer in the book`);
      const data = await zip.readBytes(entry, 64 * 1024 * 1024);
      if (createHash('sha256').update(data).digest('hex') !== p.sha256) {
        throw new OcrDownloadError(`Page ${p.page} changed since the pages were read`);
      }
      out.push({ name: p.file, data, size: data.length });
    }
    return out;
  } finally {
    await zip.close();
  }
}

export async function writeCbz(entries: ZipEntry[], out: Writable): Promise<void> {
  await writeStoredZip(entries, out);
}

/** A UUID-shaped id that stays the same for the same book (a mokuro reader keys volumes by it). */
function stableUuid(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The stored `.mokuro` named for the book (series as title, the book as volume). */
export async function mokuroForDownload(
  ocrDir: string,
  title: string,
  bookId: string,
  seriesName: string | null,
): Promise<Buffer> {
  const doc = JSON.parse(
    await fs.promises.readFile(path.join(ocrDir, 'book.mokuro'), 'utf8'),
  ) as Record<string, unknown>;
  const pages = (doc.pages as Record<string, unknown>[]).map((p) => {
    const blocks = (p.blocks as Record<string, unknown>[]).map((b) => {
      // Keep only mokuro's own keys: the vote's extra (mokuro_lines, conf, ndl_type) stays out.
      // The text on its printed lines again (page-lines.ts), so a mokuro reader places it.
      const { box, vertical, font_size, lines_coords } = b as Record<string, unknown>;
      const lines = blockLines(b as never);
      return {
        box,
        vertical: vertical ?? false,
        font_size: font_size ?? 0,
        lines_coords: lines_coords ?? [],
        lines,
      };
    });
    return {
      version: p.version,
      img_width: p.img_width,
      img_height: p.img_height,
      blocks,
      img_path: p.img_path,
    };
  });
  return Buffer.from(
    JSON.stringify({
      version: typeof doc.version === 'string' && /^\d/.test(doc.version) ? doc.version : '0.2.5',
      title: seriesName ?? title,
      title_uuid: stableUuid(`series:${seriesName ?? bookId}`),
      volume: title,
      volume_uuid: stableUuid(`book:${bookId}`),
      pages,
    }),
    'utf8',
  );
}
