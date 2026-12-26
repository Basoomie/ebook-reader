/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { AnkiConnect } from '$lib/anki/anki-connect';
import {
  ANKI_PICTURE_QUALITY,
  ANKI_PICTURE_SIDE,
  ankiConnectKey$,
  ankiConnectTimeoutSeconds$,
  ankiConnectUrl$,
  ankiPictureMaxSide$,
  ankiPictureQuality$,
  withinRange
} from '$lib/anki/settings';
import { pageFileName, pageJpegBase64, withPictureSwapped, type Crop } from './page-anki';

/** The picture's size and quality as Settings > Anki has them. */
export function pictureSettings(): { maxSide: number; quality: number } {
  return {
    maxSide: withinRange(ankiPictureMaxSide$.getValue(), ANKI_PICTURE_SIDE),
    quality: withinRange(ankiPictureQuality$.getValue(), ANKI_PICTURE_QUALITY)
  };
}

/** A page's picture as a card's media file (the whole page, or the framed part). */
export function pagePictureFile(bookKey: string, page: number, blob: Blob, crop: Crop | null) {
  return {
    fileName: pageFileName(bookKey, page, crop),
    load: () => pageJpegBase64(blob, { crop, ...pictureSettings() })
  };
}

/**
 * Puts the framed part of the page where a tap wrote the whole page (the crop box opened
 * from the notice). Returns the field's new picture, so it can be framed once more.
 */
export async function framePicture(options: {
  noteId: number;
  field: string;
  written: string;
  bookKey: string;
  page: number;
  blob: Blob;
  crop: Crop | null;
}): Promise<string> {
  const anki = new AnkiConnect({
    url: ankiConnectUrl$.getValue(),
    key: ankiConnectKey$.getValue(),
    timeoutSeconds: Number(ankiConnectTimeoutSeconds$.getValue()) || 10
  });
  await anki.connect();
  const note = await anki.noteInfo(options.noteId);
  if (!note) throw new Error('the card is no longer in Anki');
  if (!(options.field in note.fields)) {
    throw new Error(`the note type has no field "${options.field}"`);
  }
  const file = pagePictureFile(options.bookKey, options.page, options.blob, options.crop);
  const stored = await anki.storeMedia(file.fileName, await file.load());
  const next = `<img src="${stored}">`;
  const value = withPictureSwapped(note.fields[options.field].value, options.written, next);
  const selection = await anki.releaseNote(options.noteId);
  try {
    await anki.updateFields(options.noteId, { [options.field]: value });
  } finally {
    await anki.restoreSelection(selection);
  }
  return next;
}
