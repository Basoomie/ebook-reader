/**
 * Writes a table to a CSV or an Excel (.xlsx) file, a few hundred rows at a time, so a library
 * of any size is never held in memory. Used on the export's thread (export-worker.ts).
 *
 * Excel cells are typed: text stays text (an ISBN keeps its digits, "0123" its zero, and a
 * title that begins with "=" is never a formula), numbers are numbers and days are dates.
 */
import { once } from 'events';
import fs from 'fs';
import { crc32, createDeflateRaw, type DeflateRaw } from 'zlib';
import type { Cell } from './library-rows';

export interface TableWriter {
  write(rows: readonly Cell[][]): Promise<void>;
  /** Finishes the file. */
  end(): Promise<void>;
  /** Closes the file as it is (a failure). */
  abort(): void;
}

/** Characters neither a CSV reader nor XML takes. */
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const clean = (s: string) => s.replace(UNPRINTABLE, '').replace(/\r\n?/g, '\n');

// ---- CSV ------------------------------------------------------------------

const csvCell = (c: Cell): string => {
  if (c === null) return '';
  if (typeof c === 'number') return String(c);
  if (typeof c === 'object') return c.day;
  const s = clean(c);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** UTF-8 with a BOM (Excel shows Japanese), CRLF lines. */
export function csvWriter(file: string, header: readonly string[]): TableWriter {
  const fd = fs.openSync(file, 'w');
  const put = (rows: readonly (readonly Cell[])[]) =>
    fs.writeSync(fd, rows.map((r) => `${r.map(csvCell).join(',')}\r\n`).join(''));
  fs.writeSync(fd, '\ufeff');
  put([header]);
  return {
    write: async (rows) => {
      if (rows.length) put(rows);
    },
    end: async () => fs.closeSync(fd),
    abort: () => fs.closeSync(fd),
  };
}

// ---- Excel ----------------------------------------------------------------

export const EXCEL_MAX_ROWS = 1_048_576;
export const EXCEL_MAX_TEXT = 32_767;

const xml = (s: string) =>
  clean(s)
    // Excel reads "_x0041_" in a cell as an escaped letter: the "_" itself is escaped.
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const DAY_MS = 86_400_000;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
/** Excel's own calendar is wrong before March 1900: older days stay text. */
const EXCEL_FIRST_DAY = '1900-03-01';

/** Excel's limit counts UTF-16 units; a surrogate pair is never cut in half. */
function fit(s: string): string {
  if (s.length <= EXCEL_MAX_TEXT) return s;
  const end = EXCEL_MAX_TEXT - 1;
  return `${s.slice(0, /[\ud800-\udbff]/.test(s[end - 1]) ? end - 1 : end)}…`;
}

function excelCell(c: Cell, ref: string, style: number): string {
  const s = style ? ` s="${style}"` : '';
  if (c === null) return '';
  if (typeof c === 'number') return `<c r="${ref}"${s}><v>${c}</v></c>`;
  if (typeof c === 'object') {
    if (c.day < EXCEL_FIRST_DAY) return excelCell(c.day, ref, style);
    const serial = (Date.parse(`${c.day}T00:00:00Z`) - EXCEL_EPOCH) / DAY_MS;
    return `<c r="${ref}" s="2"><v>${serial}</v></c>`;
  }
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(fit(clean(c)))}</t></is></c>`;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const SHEET_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** Normal, bold (the header) and a date. */
const STYLES = `${XML_HEAD}<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const WIDTHS: Record<string, number> = {
  Title: 50,
  Authors: 24,
  Series: 30,
  Tags: 40,
  Description: 60,
  'Title sort': 30,
  'Calibre UUID': 38,
  'Read from Calibre': 18,
};

/** A ZIP written to a file, one compressed entry after another (each under 4 GB). */
class ZipFile {
  private readonly fd: number;
  private at = 0;
  private readonly directory: Buffer[] = [];
  private open: {
    name: Buffer;
    start: number;
    crc: number;
    size: number;
    deflate: DeflateRaw;
    ended: Promise<unknown>;
  } | null = null;

  constructor(file: string) {
    this.fd = fs.openSync(file, 'w');
  }

  /** Starts an entry; its header is written by finish(), once its sizes are known. */
  begin(name: string): void {
    const deflate = createDeflateRaw();
    deflate.on('data', (b: Buffer) => {
      fs.writeSync(this.fd, b, 0, b.length, this.at);
      this.at += b.length;
    });
    const bytes = Buffer.from(name);
    const start = this.at;
    this.at += 30 + bytes.length;
    this.open = { name: bytes, start, crc: 0, size: 0, deflate, ended: once(deflate, 'end') };
  }

  async put(text: string): Promise<void> {
    const o = this.open!;
    const b = Buffer.from(text);
    o.crc = crc32(b, o.crc);
    o.size += b.length;
    if (!o.deflate.write(b)) await once(o.deflate, 'drain');
  }

  async finish(): Promise<void> {
    const { name, start, crc, size, deflate, ended } = this.open!;
    this.open = null;
    deflate.end();
    await ended;
    if (size > 0xffffffff || this.at > 0xffffffff) {
      throw new Error('This is too much for one Excel file. Choose CSV instead.');
    }
    const head = Buffer.alloc(30 + name.length);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // UTF-8 names
    head.writeUInt16LE(8, 8); // deflated
    head.writeUInt16LE(0x21, 12); // 1980-01-01: the parts have no date of their own
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(this.at - start - head.length, 18);
    head.writeUInt32LE(size, 22);
    head.writeUInt16LE(name.length, 26);
    name.copy(head, 30);
    fs.writeSync(this.fd, head, 0, head.length, start);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30); // the same fields, from "version needed" on
    entry.writeUInt32LE(start, 42);
    name.copy(entry, 46);
    this.directory.push(entry);
  }

  async add(name: string, text: string): Promise<void> {
    this.begin(name);
    await this.put(text);
    await this.finish();
  }

  end(): void {
    const directory = Buffer.concat(this.directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.directory.length, 8);
    end.writeUInt16LE(this.directory.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(this.at, 16);
    const tail = Buffer.concat([directory, end]);
    fs.writeSync(this.fd, tail, 0, tail.length, this.at);
    this.close();
  }

  close(): void {
    fs.closeSync(this.fd);
  }
}

/**
 * One sheet "Books": the header bold, it and the first column kept in view, a filter on every
 * column. `rows` = how many rows will follow (the sheet's size is written before them).
 */
export async function excelWriter(
  file: string,
  header: readonly string[],
  rows: number,
): Promise<TableWriter> {
  if (rows + 1 > EXCEL_MAX_ROWS) {
    throw new Error(
      `An Excel sheet holds ${(EXCEL_MAX_ROWS - 1).toLocaleString('en-US')} books at most. Choose CSV instead.`,
    );
  }
  const zip = new ZipFile(file);
  const last = `${columnName(header.length - 1)}${rows + 1}`;
  const small = (name: string, body: string) => zip.add(name, XML_HEAD + body);
  await small(
    '[Content_Types].xml',
    `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${SHEET_TYPE}.styles+xml"/></Types>`,
  );
  await small(
    '_rels/.rels',
    `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  await small(
    'xl/workbook.xml',
    `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="Books" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Books!$A$1:$${columnName(header.length - 1)}$${rows + 1}</definedName></definedNames></workbook>`,
  );
  await small(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  await zip.add('xl/styles.xml', STYLES);

  let row = 1;
  const line = (cells: readonly Cell[], style: number) => {
    const n = row++;
    return `<row r="${n}">${cells.map((c, i) => excelCell(c, `${columnName(i)}${n}`, style)).join('')}</row>`;
  };
  const cols = header
    .map(
      (h, i) => `<col min="${i + 1}" max="${i + 1}" width="${WIDTHS[h] ?? 16}" customWidth="1"/>`,
    )
    .join('');
  zip.begin('xl/worksheets/sheet1.xml');
  await zip.put(
    `${XML_HEAD}<worksheet xmlns="${MAIN}"><dimension ref="A1:${last}"/><sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${line(header, 1)}`,
  );
  return {
    write: async (batch) => {
      if (batch.length) await zip.put(batch.map((r) => line(r, 0)).join(''));
    },
    end: async () => {
      await zip.put(`</sheetData><autoFilter ref="A1:${last}"/></worksheet>`);
      await zip.finish();
      zip.end();
    },
    abort: () => zip.close(),
  };
}
