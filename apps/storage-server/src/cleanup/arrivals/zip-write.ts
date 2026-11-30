/**
 * Manga part C: a ZIP of files streamed as it is read (stored, never compressed: pictures are
 * compressed already), for a picture folder's CBZ, a saved page's folder and an unpacked EPUB
 * zipped back. Deterministic: the same files (names, bytes) always give the same bytes (fixed
 * times, the order given), so the CBZ the sidecar converted and the one added to Calibre later
 * are the same file, checked by its SHA-256. Sizes come from the files' stat: a file whose size
 * changes while it is read stops the stream (the folder changed: converted again next run).
 *
 * Each entry's CRC-32 follows its data (a data descriptor), so nothing is read twice; an EPUB's
 * `mimetype` (in memory) is written first with its CRC in the header, as the EPUB format asks.
 * No ZIP64: a folder of 4 GB or more is refused (no manga volume comes close).
 */
import fs from 'fs';
import type { Writable } from 'stream';
import { crc32 } from 'zlib';

export interface ZipEntry {
  /** The name inside the ZIP ("/"-separated). */
  name: string;
  /** The file to read, or the bytes themselves. */
  file?: string;
  data?: Buffer;
  size: number;
}

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
const LIMIT = 0xffff_fff0;

export class ZipWriteError extends Error {}

function localHeader(name: Buffer, e: ZipEntry, crc: number | null): Buffer {
  const descriptor = crc === null;
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4); // version needed
  h.writeUInt16LE((descriptor ? 0x0008 : 0) | 0x0800, 6); // data descriptor, UTF-8 names
  h.writeUInt16LE(0, 8); // stored
  h.writeUInt16LE(DOS_TIME, 10);
  h.writeUInt16LE(DOS_DATE, 12);
  h.writeUInt32LE(descriptor ? 0 : crc!, 14);
  h.writeUInt32LE(descriptor ? 0 : e.size, 18);
  h.writeUInt32LE(descriptor ? 0 : e.size, 22);
  h.writeUInt16LE(name.length, 26);
  h.writeUInt16LE(0, 28);
  return Buffer.concat([h, name]);
}

/** The ZIP's size before it is written (headers, data, descriptors, central directory). */
export function storedZipSize(entries: ZipEntry[]): number {
  let n = 22;
  entries.forEach((e, i) => {
    const name = Buffer.byteLength(e.name, 'utf8');
    const descriptor = !(i === 0 && e.data);
    n += 30 + name + e.size + (descriptor ? 16 : 0) + 46 + name;
  });
  return n;
}

/**
 * Writes the ZIP to `out` (the caller ends it). Only the first entry may be given as bytes
 * without a descriptor (an EPUB's mimetype); every other entry is read from its file.
 */
export async function writeStoredZip(
  entries: ZipEntry[],
  out: Writable,
  opts: { pace?: (bytes: number) => Promise<void>; shouldStop?: () => boolean } = {},
): Promise<number> {
  if (storedZipSize(entries) > LIMIT)
    throw new ZipWriteError('The folder is 4 GB or more: too large for one book');
  const central: Buffer[] = [];
  let offset = 0;
  const write = (b: Buffer) =>
    new Promise<void>((resolve, reject) => {
      offset += b.length;
      if (out.write(b)) resolve();
      else {
        const onDrain = () => {
          out.off('error', onError);
          resolve();
        };
        const onError = (err: Error) => {
          out.off('drain', onDrain);
          reject(err);
        };
        out.once('drain', onDrain);
        out.once('error', onError);
      }
    });
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (opts.shouldStop?.()) throw new ZipWriteError('Stopped');
    const name = Buffer.from(e.name, 'utf8');
    const start = offset;
    let crc = 0;
    if (i === 0 && e.data) {
      crc = crc32(e.data);
      await write(localHeader(name, e, crc));
      await write(e.data);
    } else {
      await write(localHeader(name, e, null));
      let read = 0;
      if (e.data) {
        crc = crc32(e.data);
        read = e.data.length;
        await write(e.data);
      } else {
        const stream = fs.createReadStream(e.file!, { highWaterMark: 1024 * 1024 });
        for await (const chunk of stream as AsyncIterable<Buffer>) {
          read += chunk.length;
          if (read > e.size) {
            stream.destroy();
            throw new ZipWriteError(`${e.name} changed while it was read`);
          }
          crc = crc32(chunk, crc);
          await opts.pace?.(chunk.length);
          await write(chunk);
        }
      }
      if (read !== e.size) throw new ZipWriteError(`${e.name} changed while it was read`);
      const d = Buffer.alloc(16);
      d.writeUInt32LE(0x08074b50, 0);
      d.writeUInt32LE(crc >>> 0, 4);
      d.writeUInt32LE(e.size, 8);
      d.writeUInt32LE(e.size, 12);
      await write(d);
    }
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4); // made by
    c.writeUInt16LE(20, 6); // needed
    c.writeUInt16LE((i === 0 && e.data ? 0 : 0x0008) | 0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc >>> 0, 16);
    c.writeUInt32LE(e.size, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(0, 30); // extra, comment lengths
    c.writeUInt32LE(0, 34); // disk, internal attrs
    c.writeUInt32LE(0, 38); // external attrs
    c.writeUInt32LE(start, 42);
    central.push(Buffer.concat([c, name]));
  }
  const cdStart = offset;
  const cd = Buffer.concat(central);
  await write(cd);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(cdStart, 16);
  await write(end);
  return offset;
}

/** An EPUB's container.xml naming its package document (for an unpacked EPUB without one). */
export function containerXml(opfPath: string): Buffer {
  const esc = opfPath.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n  <rootfiles>\n    <rootfile full-path="${esc}" media-type="application/oebps-package+xml"/>\n  </rootfiles>\n</container>\n`,
    'utf8',
  );
}
