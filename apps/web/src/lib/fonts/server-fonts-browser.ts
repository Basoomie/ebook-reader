/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { browser } from '$app/environment';
import { map, Subject, type Observable } from 'rxjs';
import { APPEARANCE_SETTINGS } from '$lib/components/book-reader/appearance-settings';
import { IdbFontCache } from '$lib/fonts/font-cache-db';
import { customFontNames } from '$lib/fonts/font-names';
import { OLD_USER_FONTS_KEY, planOldFontCleanup } from '$lib/fonts/old-browser-fonts';
import {
  FONT_KIND,
  ServerFonts,
  type FaceRegistry,
  type FontRecordLike
} from '$lib/fonts/server-fonts';
import {
  customThemes$,
  languageLooks$,
  fontFamilyGroupOne$,
  fontFamilyGroupTwo$
} from '$lib/data/store';
import { looksWithoutFonts } from '$lib/reader-language/look-without-font';
import { withoutFont } from '$lib/reader-language/theme-look';
import { LibraryApi } from '$lib/library/api';
import { getLibraryStore } from '$lib/library/library-db';
import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
import { logger } from '$lib/data/logger';

/**
 * The browser side of server-synced fonts (WP13): the FontFace registry, downloads with
 * this device's token, and the one ServerFonts instance of the app. Started from the
 * root layout; every failure is only logged.
 */

/**
 * A font is about to be swapped in, by its name: the last moment text drawn with another
 * font still has its old layout (the reader keeps its place from it).
 */
export const fontSwapsIn$ = new Subject<string>();

/**
 * Registers fonts with the FontFace API (works over plain http, unlike the Cache API
 * and service worker the removed per-browser fonts used). Without FontFace, an
 * @font-face rule with a blob: URL does the same.
 */
export class BrowserFaceRegistry implements FaceRegistry {
  private readonly faces = new Map<
    string,
    { faces: FontFace[] } | { style: HTMLStyleElement; urls: string[] }
  >();

  /**
   * The regular file without a weight (FontFace's "normal", as for every uploaded font),
   * other weights (a Google font's bold) with theirs, so bold text uses the real bold.
   */
  async register(
    id: string,
    name: string,
    blob: Blob,
    others: readonly { weight: number; blob: Blob }[] = []
  ): Promise<void> {
    if (this.faces.has(id)) fontSwapsIn$.next(name);
    this.unregister(id);
    const files: { weight: number | null; blob: Blob }[] = [{ weight: null, blob }, ...others];
    if (typeof FontFace === 'function' && typeof document.fonts?.add === 'function') {
      const faces: FontFace[] = [];
      for (const file of files) {
        const descriptors: FontFaceDescriptors = { display: 'swap' };
        if (file.weight !== null) descriptors.weight = String(file.weight);
        const face = new FontFace(name, await file.blob.arrayBuffer(), descriptors);
        await face.load();
        faces.push(face);
      }
      // Added only once every file loaded, so a font never shows with half its files.
      fontSwapsIn$.next(name);
      for (const face of faces) document.fonts.add(face);
      this.faces.set(id, { faces });
      return;
    }
    const urls = files.map((file) => URL.createObjectURL(file.blob));
    const style = document.createElement('style');
    style.dataset.ttuServerFont = id;
    // Names are letters, digits, spaces, - and _ only (checked by the server).
    style.textContent = files
      .map(
        (file, i) =>
          `@font-face{font-family:'${name}';font-display:swap;` +
          (file.weight === null ? '' : `font-weight:${file.weight};`) +
          `src:url('${urls[i]}')}`
      )
      .join('');
    fontSwapsIn$.next(name);
    document.head.appendChild(style);
    this.faces.set(id, { style, urls });
  }

  unregister(id: string): void {
    const entry = this.faces.get(id);
    if (!entry) return;
    this.faces.delete(id);
    if ('faces' in entry) {
      for (const face of entry.faces) document.fonts.delete(face);
    } else {
      entry.style.remove();
      for (const url of entry.urls) URL.revokeObjectURL(url);
    }
  }
}

/** SHA-256 needs crypto.subtle, which browsers offer only in a secure context. */
async function sha256(blob: Blob): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') return null;
  const digest = await subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The API client for this device's server connection, or null when not connected. */
export async function fontApi(): Promise<LibraryApi | null> {
  const connection = await getLibraryStore().getConnection();
  if (!connection) return null;
  return new LibraryApi(
    connection.serverUrl,
    connection.token,
    libraryRequestTimeoutSeconds$.getValue()
  );
}

/**
 * A deleted font this device uses: back to the bundled default, as the old dialog did. The
 * themes that name it no longer set a font.
 */
function resetDeletedFont(name: string): void {
  for (const [subject, fallback] of [
    [fontFamilyGroupOne$, APPEARANCE_SETTINGS.fontFamilyGroupOne.defaultValue as string],
    [fontFamilyGroupTwo$, APPEARANCE_SETTINGS.fontFamilyGroupTwo.defaultValue as string]
  ] as const) {
    if (subject.getValue() === name) {
      logger.warn(`Fonts: "${name}" was deleted; this device uses ${fallback} again`);
      subject.next(fallback);
    }
  }
  const themes = withoutFont(customThemes$.getValue(), name);
  if (themes) customThemes$.next(themes);
  const looks = looksWithoutFonts(languageLooks$.getValue(), (font) => font === name);
  if (looks) languageLooks$.next(looks);
}

export const serverFonts = new ServerFonts({
  cache: new IdbFontCache(),
  faces: browser
    ? new BrowserFaceRegistry()
    : { register: () => Promise.reject(new Error('no browser')), unregister: () => {} },
  async download(id, weight) {
    const api = await fontApi();
    return api ? api.downloadFont(id, { weight }) : null;
  },
  hash: sha256,
  onFontDeleted: resetDeletedFont,
  warn: (m) => logger.warn(m)
});

/** Custom fonts for the pickers: the server fonts. */
export const customFontNames$: Observable<string[]> = serverFonts.names$.pipe(
  map((names) => customFontNames(names))
);

/**
 * Once per browser: forgets the removed per-browser fonts (WP18) and puts a font group
 * that used one back to the bundled default. Never throws.
 */
function cleanUpOldBrowserFonts(): void {
  try {
    const raw = localStorage.getItem(OLD_USER_FONTS_KEY);
    if (raw === null) return;
    const plan = planOldFontCleanup(
      raw,
      { groupOne: fontFamilyGroupOne$.getValue(), groupTwo: fontFamilyGroupTwo$.getValue() },
      {
        groupOne: APPEARANCE_SETTINGS.fontFamilyGroupOne.defaultValue as string,
        groupTwo: APPEARANCE_SETTINGS.fontFamilyGroupTwo.defaultValue as string
      },
      serverFonts.names$.getValue()
    );
    if (plan.groupOne !== undefined) fontFamilyGroupOne$.next(plan.groupOne);
    if (plan.groupTwo !== undefined) fontFamilyGroupTwo$.next(plan.groupTwo);
    localStorage.removeItem(OLD_USER_FONTS_KEY);
    logger.warn(
      `Fonts: removed the per-browser fonts (${plan.removed.join(', ') || 'none'}); ` +
        'use Manage fonts to add fonts for every device'
    );
  } catch (error) {
    logger.warn(`Fonts: could not remove the per-browser fonts: ${(error as Error)?.message}`);
  }
}

let started = false;

/** Starts the font service for this tab (root layout). Never throws. */
export function startServerFonts(): void {
  if (!browser || started) return;
  started = true;
  const onRecords = (records: readonly FontRecordLike[]) => {
    const fonts = records.filter((r) => r.kind === FONT_KIND);
    if (fonts.length) void serverFonts.applyRecords(fonts);
  };
  void serverFonts
    .start()
    .then(() => import('$lib/sync/sync-service'))
    .then(({ getSyncEngine }) => getSyncEngine())
    .then(async (engine) => {
      engine.onRemoteChange(onRecords);
      engine.onLocalWrite((record) => onRecords([record]));
      void serverFonts
        .applyRecords(await engine.getAll(FONT_KIND), { initial: true })
        .then(cleanUpOldBrowserFonts);
    })
    .catch((error) => {
      serverFonts.noRecords();
      cleanUpOldBrowserFonts();
      logger.warn(`Fonts: not started: ${(error as Error)?.message ?? error}`);
    });
  window.addEventListener('online', () => void serverFonts.retry());
}

/** For the readers: wait for this family before measuring the page. */
export function isServerFontPending(name: string): boolean {
  try {
    return browser && serverFonts.isPending(name);
  } catch {
    return false;
  }
}

/** For the readers: calls `ready` once the family is no longer pending. */
export function whenServerFontReady(name: string, ready: () => void): () => void {
  try {
    return serverFonts.whenReady(name, ready);
  } catch {
    ready();
    return () => {};
  }
}
