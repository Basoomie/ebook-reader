/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { BlobReader, BlobWriter, TextWriter, ZipReader } from '@zip.js/zip.js';
import { isOPFType, type EpubContent, type EpubOPFContent } from './types';
import {
  missingFileKind,
  missingPageHtml,
  readingOrderHrefs,
  type MissingEpubFile,
  type MissingFilesMode
} from './missing-files';

import type { Entry } from '@zip.js/zip.js';
import { XMLParser } from 'fast-xml-parser';
import initZipSettings from '../utils/init-zip-settings';
import path from 'path-browserify';

initZipSettings();

export interface ExtractEpubOptions {
  /**
   * `false` skips reading image entries: each image becomes an empty Blob of its media
   * type. Only for counting characters, where images matter by key, never by content.
   * The reader's import never sets this.
   */
  imageData?: boolean;
  /** What to do about files the book lists but doesn't contain (missing-files.ts). */
  missingFiles?: MissingFilesMode;
}

/** A listed name in web-address form ("a%20b.html"), as the file's own name ("a b.html"). */
function decodeHref(href: string) {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

export default async function extractEpub(blob: Blob, options: ExtractEpubOptions = {}) {
  const skipImageData = options.imageData === false;
  const missingFiles = options.missingFiles ?? 'refuse';
  const reader = new ZipReader(new BlobReader(blob));
  // get all entries from the zip
  const entries = await reader.getEntries();

  const result: Record<string, string | Blob> = {};
  const missing: MissingEpubFile[] = [];
  /** The file's own name of an entry whose listed name is not it (by listed name). */
  const entryNames: Record<string, string> = {};
  let contentsDirectory = '';
  let contents!: EpubContent | EpubOPFContent;
  if (entries.length) {
    const fileMap = entries.reduce<Record<string, Entry>>((acc, cur) => {
      acc[cur.filename] = cur;
      return acc;
    }, {});

    const containerXml = await fileMap['META-INF/container.xml'].getData!(new TextWriter());
    const parser = new XMLParser({
      ignoreAttributes: false
    });
    const container = parser.parse(containerXml);
    const rootFiles = container.container.rootfiles.rootfile;
    const rootFile = Array.isArray(rootFiles) ? rootFiles[0] : rootFiles;

    const contentOpfFilename = rootFile['@_full-path'];

    const contentsXml = await fileMap[contentOpfFilename].getData!(new TextWriter());
    result[contentOpfFilename] = contentsXml;

    contentsDirectory = path.dirname(contentOpfFilename);

    contents = parser.parse(contentsXml);

    let pages: Set<string> | undefined;

    await Promise.all(
      (isOPFType(contents)
        ? contents['opf:package']['opf:manifest']['opf:item']
        : contents.package.manifest.item
      ).map(async (item) => {
        const fileRelativePath = item['@_href'];
        let entry = fileMap[path.join(contentsDirectory, fileRelativePath)];

        if (!entry) {
          const entryName = path.join(contentsDirectory, decodeHref(fileRelativePath));

          entry = fileMap[entryName];
          if (entry) entryNames[fileRelativePath] = entryName;
        }

        if (!entry) {
          pages ??= readingOrderHrefs(contents);

          const kind = missingFileKind(fileRelativePath, item['@_media-type'], pages);

          if (missingFiles === 'refuse' || (kind === 'page' && missingFiles !== 'mark-pages')) {
            throw new Error(`item ${fileRelativePath} not found`);
          }

          missing.push({ href: fileRelativePath, kind });
          if (kind === 'page') result[fileRelativePath] = missingPageHtml(fileRelativePath);
          return;
        }

        if (entry.getData && !entry.directory) {
          let value: string | Blob;
          const mediaType: string = item['@_media-type'];
          if (mediaType.startsWith('image/')) {
            value = skipImageData
              ? new Blob([], { type: mediaType })
              : await entry.getData(new BlobWriter(mediaType));
          } else {
            value = await entry.getData(new TextWriter());
          }
          result[fileRelativePath] = value;
        }
      })
    );
  }

  await reader.close();
  return {
    contentsDirectory,
    contents,
    result,
    missing,
    entryNames
  };
}
