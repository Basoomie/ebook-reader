/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { ConfirmCopy } from './confirm-state';

/**
 * The words of every confirmation before a destructive action (WP19), in one place so they
 * read alike: a question naming what goes, then what happens, where, and what stays.
 * Everyday words only (no design-doc terms).
 */

function books(count: number): string {
  return count === 1 ? '1 book' : `${count.toLocaleString('en-US')} books`;
}

function quoted(name: string): string {
  return `“${name}”`;
}

// ---- This device (WP15e; replaces the old Book Manager's delete) ----------------------

/**
 * "Remove from this device" (a book's ⋮ menu and its details page). `audioSize`: the
 * book's downloaded audio, removed with it (Season 2 Phase 9), as "1.2 GB".
 */
export function removeFromDeviceCopy(title: string, audioSize?: string): ConfirmCopy {
  return {
    title: `Remove ${quoted(title)} from this device?`,
    message: [
      "The book's copy on this device is removed, together with its bookmark and the audiobook place and subtitles stored here.",
      ...(audioSize
        ? [
            `Its audio downloaded to this device (${audioSize}) is removed too; the audiobook stays linked and streams from the library server.`
          ]
        : []),
      'Reading places, statistics, highlights and notes saved with the library server stay, and so does the book in your library: open it again to download it.'
    ],
    confirmLabel: 'Remove from this device'
  };
}

/** Season 2 Phase 9: the book page's "Remove audio from this device". */
export function removeAudioCopy(size: string): ConfirmCopy {
  return {
    title: 'Remove the audio from this device?',
    message: [
      `The audio downloaded to this device (${size}) is removed. The audiobook stays linked: whispersync streams it from the library server again.`,
      'Your listening place and match stay. You can download the audio again.'
    ],
    confirmLabel: 'Remove audio'
  };
}

/** Season 2 Phase 9: "Download the current audio" over a copy of an earlier link. */
export function replaceAudioCopy(oldFile: string, size: string): ConfirmCopy {
  return {
    title: 'Replace the audio on this device?',
    message: [
      `The audio on this device (${quoted(oldFile)}, ${size}) is removed, and the audiobook linked now is downloaded instead.`,
      'Your listening place and match stay.'
    ],
    confirmLabel: 'Replace audio'
  };
}

// ---- Settings -----------------------------------------------------------------------

/** Settings > Anki: cancel sentence audio that waits to be added (Season 2 §3). */
export function cancelPendingClipCopy(word: string): ConfirmCopy {
  return {
    title: word
      ? `Stop waiting to add sentence audio to 「${word}」?`
      : 'Stop waiting to add this sentence audio?',
    message: [
      'The sentence audio is not added to the card, and what this device kept for it is removed.',
      'The card stays as it is. Enrich it again to add the audio.'
    ],
    confirmLabel: 'Stop waiting',
    cancelLabel: 'Keep waiting'
  };
}

export function disconnectCopy(): ConfirmCopy {
  return {
    title: 'Disconnect this device?',
    message: [
      'This device stops syncing with the library server and forgets its sign-in. To connect again you need a new pairing code.',
      'Books and reading data already on this device stay.'
    ],
    confirmLabel: 'Disconnect'
  };
}

/** Search history (2026-11-24): Settings' Clear buttons. */
export function clearSearchHistoryCopy(where: 'library' | 'books', count: number): ConfirmCopy {
  const what =
    where === 'library'
      ? `${count === 1 ? '1 remembered library search' : `${count} remembered library searches`}`
      : `${count === 1 ? '1 remembered search' : `${count} remembered searches`} in books`;
  return {
    title: where === 'library' ? 'Clear library search history?' : 'Clear search history in books?',
    message: [`Removes ${what}, on every device.`],
    confirmLabel: 'Clear history',
    irreversible: true
  };
}

/**
 * Recently viewed (2026-11-24): a card's ⋮ menu (one book) or Select (several). `allBooks`
 * false (part 2): the chosen cards include series, authors or tags.
 */
export function forgetViewedCopy(count: number, title = '', allBooks = true): ConfirmCopy {
  const one = count === 1;
  if (!allBooks) {
    return {
      title: `Remove ${count.toLocaleString('en-US')} items from Recently viewed?`,
      message: [
        'They are removed from the list on every device. They stay in your library; opening them again adds them back.'
      ],
      confirmLabel: 'Remove',
      irreversible: true
    };
  }
  return {
    title:
      one && title
        ? `Remove ${quoted(title)} from Recently viewed?`
        : `Remove ${books(count)} from Recently viewed?`,
    message: [
      `${one ? 'It is' : 'They are'} removed from the list on every device. ${one ? 'The book stays' : 'The books stay'} in your library; viewing ${one ? 'its' : 'their'} details again adds ${one ? 'it' : 'them'} back.`
    ],
    confirmLabel: 'Remove',
    irreversible: true
  };
}

/** Recently viewed part 2 (2026-11-30): a series, author or tag card's ⋮ button. */
export function forgetViewedGroupCopy(by: 'series' | 'author' | 'tag', name: string): ConfirmCopy {
  const what = by === 'series' ? 'series' : by === 'author' ? 'author' : 'tag';
  return {
    title: `Remove the ${what} ${quoted(name)} from Recently viewed?`,
    message: [
      `It is removed from the list on every device. The ${what === 'author' ? "author's books stay" : `${what} stays`} in your library; opening it again adds it back.`
    ],
    confirmLabel: 'Remove',
    irreversible: true
  };
}

/**
 * Recently viewed: Clear all (its page and Settings). `allBooks` false (part 2): the list
 * holds series, authors or tags too.
 */
export function clearRecentlyViewedCopy(count: number, allBooks = true): ConfirmCopy {
  if (!allBooks) {
    return {
      title: `Clear ${count === 1 ? '1 item' : `${count.toLocaleString('en-US')} items`} from Recently viewed?`,
      message: [
        'The list is emptied on every device. The books, series, authors and tags themselves stay in your library.'
      ],
      confirmLabel: 'Clear all',
      irreversible: true
    };
  }
  return {
    title: `Clear ${books(count)} from Recently viewed?`,
    message: ['The list is emptied on every device. The books themselves stay in your library.'],
    confirmLabel: 'Clear all',
    irreversible: true
  };
}

/** Settings › Library › 読書メーター: remove an account (Bookmeter sync, 2026-11-25). */
export function removeBookmeterAccountCopy(name: string): ConfirmCopy {
  return {
    title: `Stop syncing ${quoted(name)}?`,
    message: [
      'Its lists are no longer read, its 読みたい本 collection is removed on every device, and your Link and Not in my library choices for it are forgotten.',
      'Statuses it already changed stay as they are. Nothing changes on 読書メーター.'
    ],
    confirmLabel: 'Stop syncing'
  };
}

export function removeHardcoverTokenCopy(): ConfirmCopy {
  return {
    title: 'Remove the Hardcover token?',
    message: [
      'Your Hardcover shelves are no longer read until you paste a token again.',
      'Statuses already changed, your shelves as last read and your Link choices stay. Nothing changes on Hardcover.'
    ],
    confirmLabel: 'Remove'
  };
}

export function deleteThemeCopy(name: string): ConfirmCopy {
  return {
    title: `Delete the theme ${quoted(name)}?`,
    message: [
      'It is removed on every device that shares your settings. Where it is in use, another theme takes its place.'
    ],
    confirmLabel: 'Delete theme',
    irreversible: true
  };
}

export function deleteFontCopy(name: string): ConfirmCopy {
  return {
    title: `Delete ${quoted(name)} from every device?`,
    message: ['Each device removes it on its next sync. Uploading the file again brings it back.'],
    confirmLabel: 'Delete font',
    cancelLabel: 'Keep'
  };
}

// ---- Stats -----------------------------------------------------------------------------

/** End goal. `removesCompletely`: it began in its current period, so nothing of it stays. */
export function endGoalCopy(goal: string, removesCompletely: boolean): ConfirmCopy {
  return {
    title: `End the goal ${quoted(goal)}?`,
    message: [
      removesCompletely
        ? 'It started in the current period, so it is removed completely, on every device.'
        : 'It stops before the current period, on every device. Earlier periods stay in your history.',
      "Your reading statistics don't change."
    ],
    confirmLabel: 'End goal',
    irreversible: true
  };
}

/**
 * Delete a reading session (the reading log's ⋯ menu, 2026-11-22). `when`: its day and
 * clock times; `numbers`: its time and characters, as the log shows them.
 */
export function deleteSessionCopy(q: {
  title: string;
  when: string;
  numbers: string;
}): ConfirmCopy {
  return {
    title: 'Delete this reading session?',
    message: [
      `${quoted(q.title)}, ${q.when} (${q.numbers}).`,
      'It is removed from the reading log and from every total, chart and goal, on every device.',
      'To keep it listed without counting it, use Leave out of the totals instead.'
    ],
    confirmLabel: 'Delete session',
    irreversible: true
  };
}

// ---- Library and collections -----------------------------------------------------------

export function removeFromCollectionCopy(options: {
  count: number;
  title?: string;
  collection: string;
}): ConfirmCopy {
  const { count, title, collection } = options;
  const one = count === 1;
  return {
    title:
      one && title
        ? `Remove ${quoted(title)} from ${quoted(collection)}?`
        : `Remove ${books(count)} from ${quoted(collection)}?`,
    message: [
      `${one ? 'The book stays' : 'The books stay'} in your library. This changes the collection on every device; adding ${
        one ? 'it' : 'them'
      } back puts ${one ? 'it' : 'them'} at the end.`
    ],
    confirmLabel: one ? 'Remove' : `Remove ${books(count)}`
  };
}

export function removeFavoritesCopy(count: number): ConfirmCopy {
  return {
    title: `Remove ${books(count)} from Favorites?`,
    message: [
      `${count === 1 ? 'The book stays' : 'The books stay'} in your library. This changes Favorites on every device.`
    ],
    confirmLabel: 'Remove from Favorites'
  };
}

export function deleteCollectionCopy(name: string): ConfirmCopy {
  return {
    title: `Delete ${quoted(name)}?`,
    message: ['The collection goes away on every device. The books stay in your library.'],
    confirmLabel: 'Delete collection',
    irreversible: true
  };
}

// ---- Book status (also opened in the reader) ----------------------------------------------

export function startOverCopy(): ConfirmCopy {
  return {
    title: 'Start over?',
    message: [
      'You read the book again from the beginning, on every device. Your earlier reads and their stats are kept.'
    ],
    confirmLabel: 'Start over'
  };
}

/** Unread on a book that is part-read: it also goes back to the start (planSetStatus). */
export function unreadResetCopy(): ConfirmCopy {
  return {
    title: 'Set to Unread?',
    message: [
      'The book goes back to the start on every device and leaves Continue Reading. Your stats and earlier reads are kept.'
    ],
    confirmLabel: 'Set to Unread'
  };
}

/** Unread for a library selection. */
/**
 * Select mode's Download menu, above Settings > Data > "Ask before downloads larger than".
 * Removes nothing: the plain filled button.
 */
export function largeDownloadCopy(opts: {
  /** "audiobooks", "books", "covers", "SRT files". */
  what: string;
  count: number;
  size: string;
  zip: boolean;
}): ConfirmCopy {
  return {
    title: `Download ${opts.size}?`,
    message: [
      `${opts.count.toLocaleString('en-US')} ${opts.what}, ${opts.size} in all. ${
        opts.zip ? 'They arrive as one ZIP file.' : 'Each file is saved on its own.'
      }`,
      'You can change the size that asks first in Settings > Library > Downloading books.'
    ],
    confirmLabel: `Download ${opts.size}`,
    danger: false
  };
}

export function unreadManyCopy(count: number): ConfirmCopy {
  return {
    title: `Set ${books(count)} to Unread?`,
    message: [
      'Part-read books go back to the start on every device and leave Continue Reading. Your stats and earlier reads are kept.'
    ],
    confirmLabel: 'Set to Unread'
  };
}

/** `ordinal`: "2nd" (the read's place among the finished reads). */
export function removeReadCopy(ordinal: string): ConfirmCopy {
  return {
    title: `Remove the ${ordinal} read?`,
    message: [
      "It no longer counts in Times read, on every device. Your reading statistics don't change."
    ],
    confirmLabel: 'Remove read'
  };
}

// ---- Reader ------------------------------------------------------------------------------------

/** Leaving the reader when the current place isn't bookmarked ("Confirm close" on). */
export function leaveUnbookmarkedCopy(): ConfirmCopy {
  return {
    title: 'Leave without a bookmark?',
    message: ['Your current place is not bookmarked.'],
    confirmLabel: 'Leave',
    cancelLabel: 'Stay',
    danger: false
  };
}

/** Opening a library book that is already on this device under another count (WP6). */
export function openOwnCopyCopy(q: {
  title: string;
  localCharacters: number;
  calibreCharacters: number;
}): ConfirmCopy {
  return {
    title: 'Open your own copy?',
    message: [
      `You already have "${q.title}" on this device (${Number(q.localCharacters).toLocaleString()} characters). The library copy has ${Number(q.calibreCharacters).toLocaleString()} characters, so it may be a different edition.`,
      'Your copy opens and is remembered as this library book. Your copy and its progress are not changed.'
    ],
    confirmLabel: 'Open my copy',
    danger: false
  };
}

/** Opening a library book whose file lacks some of its pages. */
export function openDamagedBookCopy(q: { title: string; pages: readonly string[] }): ConfirmCopy {
  const n = q.pages.length;
  const names = q.pages.slice(0, 5).map((page) => page.split('/').pop() || page);
  const more = n - names.length;

  return {
    title: 'Open a damaged book?',
    message: [
      `The library's file of "${q.title}" lacks ${n === 1 ? 'a page' : `${n} pages`}: ${names.join(', ')}${more ? ` and ${more} more` : ''}. ${n === 1 ? 'It' : 'Each'} may be a picture or a whole chapter.`,
      'You can read the rest, with a notice at each gap. If the library has another copy of this book, open that one instead.'
    ],
    confirmLabel: 'Open anyway',
    danger: false
  };
}

/** WP7b: a migrated placeholder becomes the library copy with another count. */
export function openLibraryCopyCopy(q: {
  title: string;
  localCharacters: number;
  calibreCharacters: number;
}): ConfirmCopy {
  return {
    title: 'Open the library copy?',
    message: [
      `Your old copy of "${q.title}" had ${Number(q.localCharacters).toLocaleString()} characters; the library copy has ${Number(q.calibreCharacters).toLocaleString()}, so your place may move a little.`,
      'The library copy opens from now on. Your reading place, bookmark and stats are kept.'
    ],
    confirmLabel: 'Open the library copy',
    danger: false
  };
}

export function removeNoteCopy(): ConfirmCopy {
  return {
    title: 'Remove this note?',
    message: ['The note is removed on every device. A highlight it belongs to stays.'],
    confirmLabel: 'Remove note',
    irreversible: true
  };
}

/** The reader's Complete Book (not a removal, so the plain filled button). */
export function completeBookCopy(charactersAdded: number): ConfirmCopy {
  return {
    title: 'Mark this book as finished?',
    message: [
      `Your place moves to the end of the book and it counts as read${
        charactersAdded
          ? `. The ${charactersAdded.toLocaleString('en-US')} characters you haven't read yet are added to today's statistics`
          : ''
      }.`
    ],
    confirmLabel: 'Mark as finished',
    danger: false
  };
}

// ---- Audiobook links (book details) ----------------------------------------------------------------

const AUDIO_STAYS =
  'This applies on every device. The audio files in the audiobooks folder are not touched.';

/** A change of files resets whispersync's saved match and subtitles (server, 2026-11-13). */
const MATCH_RESET =
  "The book's audiobook match and its saved subtitles are reset, because they were made with the old files. The listening position stays.";

export function unlinkAudiobookCopy(folderName: string): ConfirmCopy {
  return {
    title: 'Unlink the audiobook?',
    message: [
      `${quoted(String(folderName))} is no longer linked to this book, and neither are its subtitles. The suggestions come back.`,
      MATCH_RESET,
      AUDIO_STAYS
    ],
    confirmLabel: 'Unlink audiobook'
  };
}

export function replaceAudiobookCopy(oldName: string, newName: string): ConfirmCopy {
  return {
    title: 'Replace the audiobook?',
    message: [
      `${quoted(String(newName))} is linked instead of ${quoted(String(oldName))}. You choose the subtitles again.`,
      MATCH_RESET,
      AUDIO_STAYS
    ],
    confirmLabel: 'Replace audiobook'
  };
}

export function noAudiobookCopy(folderName: string): ConfirmCopy {
  return {
    title: 'Mark this book as having no audiobook?',
    message: [
      `${quoted(String(folderName))} is no longer linked to this book, and no audiobooks are suggested for it.`,
      MATCH_RESET,
      AUDIO_STAYS
    ],
    confirmLabel: 'No audiobook'
  };
}

export function replaceSubtitlesCopy(oldName: string, newName: string): ConfirmCopy {
  return {
    title: 'Replace the subtitles?',
    message: [
      `${quoted(String(newName))} is linked instead of ${quoted(String(oldName))}.`,
      MATCH_RESET,
      'This applies on every device. The subtitle files are not touched.'
    ],
    confirmLabel: 'Replace subtitles'
  };
}

export function removeSubtitlesCopy(name: string): ConfirmCopy {
  return {
    title: 'Remove the subtitles?',
    message: [
      `${quoted(String(name))} is no longer linked to this audiobook.`,
      MATCH_RESET,
      'This applies on every device. The subtitle file is not touched.'
    ],
    confirmLabel: 'Remove subtitles'
  };
}

/** WP15f: "Merge into one file" writes a new file into the audiobooks folder. */
export function mergeAudiobookCopy(
  folderName: string,
  fileCount: number,
  approxSize: string
): ConfirmCopy {
  return {
    title: 'Merge into one file?',
    message: [
      `The ${fileCount} files of ${quoted(String(folderName))} are joined in the order shown into one new file of about ${approxSize}, saved in the reader's own folder for merged files (Audiobookshelf doesn't show it). Each file's chapters are kept; a file without chapters becomes one chapter.`,
      'The original files are not changed.',
      'When it is done, this book uses the new file and you choose the subtitles. Its audiobook match and saved subtitles are reset then; the listening position stays.'
    ],
    confirmLabel: 'Merge files',
    danger: false
  };
}

export function stopMergeCopy(folderName: string): ConfirmCopy {
  return {
    title: 'Stop the merge?',
    message: [
      `The merge of ${quoted(String(folderName))} stops. Nothing is added to the audiobooks folder; you can start it again later.`
    ],
    confirmLabel: 'Stop merge'
  };
}

// ---- WP16: subtitles made on the PC (SubPlz) -------------------------------------------------------

export function stopSubtitleJobCopy(bookTitle: string): ConfirmCopy {
  return {
    title: 'Stop making subtitles?',
    message: [
      `Making subtitles for ${quoted(String(bookTitle))} stops. Nothing is added to the subtitle folder; you can start it again later.`
    ],
    confirmLabel: 'Stop making subtitles'
  };
}

export function replaceSubtitlesWithJobCopy(subtitleName: string): ConfirmCopy {
  return {
    title: 'Make new subtitles for this book?',
    message: [
      `Your PC makes new subtitles from the audiobook and the book's text. When they are ready, this book uses them instead of ${quoted(String(subtitleName))}, on every device, and its audiobook match and saved subtitles are reset (the listening position stays).`,
      `${quoted(String(subtitleName))} stays in the subtitle folder.`
    ],
    confirmLabel: 'Make new subtitles',
    danger: false
  };
}

// ---- Audiobooks made on the PC (WP17) -------------------------------------------------------------

export function replaceAudiobookWithMadeCopy(audiobookName: string): ConfirmCopy {
  return {
    title: 'Make an audiobook for this book?',
    message: [
      `Your PC reads the book aloud with the voice you chose. When it is ready, this book uses the new audiobook and its subtitles instead of ${quoted(String(audiobookName))}, on every device, and its audiobook match and saved subtitles are reset (the listening position stays).`,
      `${quoted(String(audiobookName))} stays in the audiobooks folder.`
    ],
    confirmLabel: 'Make the audiobook',
    danger: false
  };
}

export function stopAudiobookJobCopy(bookTitle: string, chaptersDone: number): ConfirmCopy {
  return {
    title: 'Stop making the audiobook?',
    message: [
      `Making the audiobook of ${quoted(String(bookTitle))} stops, and the ${
        chaptersDone === 1 ? 'chapter' : `${chaptersDone} chapters`
      } read so far ${chaptersDone === 1 ? 'is' : 'are'} thrown away. Nothing is added to the audiobooks folder.`,
      'To stop for a while and go on later instead, pause the PC in Settings > Audiobooks.'
    ],
    confirmLabel: 'Stop making the audiobook'
  };
}

export function removePreviewCopy(chapterTitle: string): ConfirmCopy {
  return {
    title: 'Remove this preview?',
    message: [`The preview of ${quoted(String(chapterTitle))} is deleted.`],
    confirmLabel: 'Remove preview'
  };
}

export function deleteVoiceCopy(name: string): ConfirmCopy {
  return {
    title: 'Delete this voice?',
    message: [
      `${quoted(String(name))} is deleted from the server. Audiobooks already made with it stay as they are.`
    ],
    confirmLabel: 'Delete voice'
  };
}

export function removeTtsModelCopy(label: string): ConfirmCopy {
  return {
    title: 'Remove this model?',
    message: [
      `${quoted(String(label))} is no longer offered, and the PC deletes its files the next time it checks in. Audiobooks already made with it stay as they are.`,
      'You can add it again later; it is then downloaded again.'
    ],
    confirmLabel: 'Remove model'
  };
}

// ---- Per-character voices (Season 2 Phase 12 session 5) ---------------------------------

/** Stop working out who speaks (the answers so far are thrown away). */
export function stopSpeakersCopy(bookTitle: string): ConfirmCopy {
  return {
    title: 'Stop finding who speaks?',
    message: [
      `The PC stops working out who speaks in ${quoted(String(bookTitle))}. What it found in this run is thrown away; the characters and speakers from an earlier run, and your changes, stay.`,
      'To stop for a while and go on later instead, pause the PC in Settings > Audiobooks.'
    ],
    confirmLabel: 'Stop finding who speaks'
  };
}

/** Run again over a book that has speakers (corrections and voices are kept). */
export function runSpeakersAgainCopy(corrected: number): ConfirmCopy {
  return {
    title: 'Find who speaks again?',
    message: [
      'The PC reads the whole book again and gives every quote the speaker it finds now.',
      `${corrected ? `Your ${corrected === 1 ? 'correction' : `${corrected} corrections`}, ` : 'Your '}renamed characters and their voices stay as you set them.`
    ],
    confirmLabel: 'Find who speaks again',
    danger: false
  };
}

/** Merge one character into another. */
export function mergeCharacterCopy(from: string, into: string, quotes: number): ConfirmCopy {
  return {
    title: `Merge ${quoted(from)} into ${quoted(into)}?`,
    message: [
      `${quotes === 1 ? 'Its quote is' : `Its ${quotes} quotes are`} read by ${quoted(into)} from now on, and ${quoted(from)} becomes another name of ${quoted(into)} (later runs find it by that name too).`,
      `${quoted(from)} is removed from the list; to separate them again, add the character back and change the quotes.`
    ],
    confirmLabel: 'Merge'
  };
}

/** Start an audiobook while the book's speakers are not (yet) worked out (user, 2026-11-16). */
export function audiobookWithoutSpeakersCopy(running: boolean): ConfirmCopy {
  return {
    title: running
      ? 'Make the audiobook before the speakers are found?'
      : 'Make the audiobook without character voices?',
    message: [
      running
        ? 'The PC is still working out who speaks in this book. An audiobook started now uses what is known so far: quotes without a speaker are read with the dialogue voice.'
        : 'Who speaks each quote has not been worked out for this book, so every quote is read with the dialogue voice.',
      'Find who speaks under “Characters” to give characters their own voices; you can make a new version of the audiobook later.'
    ],
    confirmLabel: 'Make it anyway',
    danger: false
  };
}

/** Remove a speaker model from the list (Settings > Audiobooks). */
export function removeSpeakerModelCopy(label: string): ConfirmCopy {
  return {
    title: 'Remove this speaker model?',
    message: [
      `${quoted(String(label))} is no longer offered, and the PC deletes its file the next time it checks in. Speakers already found with it stay as they are.`,
      'You can add it again later; it is then downloaded again.'
    ],
    confirmLabel: 'Remove model'
  };
}

/** Season 2 Phase 12: remove a pronunciation fix (a book's or the global list). */
export function removePronunciationFixCopy(match: string, global: boolean): ConfirmCopy {
  return {
    title: `Remove the fix for ${quoted(match)}?`,
    message: [
      global
        ? 'Audio the PC makes from now on reads it as before, in every book.'
        : 'Audio the PC makes for this book from now on reads it as before.',
      'Audiobooks already made stay as they are.'
    ],
    confirmLabel: 'Remove fix'
  };
}

// ---- Whispersync (audiobook menu) -----------------------------------------------------------------

/**
 * Reset match: the reader's (the page reloads), and the book page's (Whispersync Match on the
 * book page, `reload: false`: the page stays, the reset applies on every device).
 */
export function resetMatchCopy(options: { reload?: boolean } = {}): ConfirmCopy {
  return {
    title: 'Reset the audiobook match?',
    message: [
      options.reload === false
        ? 'The book goes back to how it was before matching, on every device. The linked audio and subtitle files stay.'
        : 'The book goes back to how it was before matching, and the page reloads. The linked audio and subtitle files stay.'
    ],
    confirmLabel: 'Reset match',
    irreversible: true
  };
}

export function resetAllCopy(): ConfirmCopy {
  return {
    title: 'Reset everything for this audiobook?',
    message: [
      'The match, the saved subtitles, the playback position and the linked files are removed, and the page reloads.'
    ],
    confirmLabel: 'Reset everything',
    irreversible: true
  };
}

export function resetPlaybackCopy(): ConfirmCopy {
  return {
    title: 'Reset the playback position?',
    message: ['Playback starts again from the beginning of the audio.'],
    confirmLabel: 'Reset position'
  };
}

export function dropSavedSubtitlesCopy(): ConfirmCopy {
  return {
    title: 'Remove the saved subtitles?',
    message: [
      'The subtitles saved for this book, with your edits, are removed, also from sync. You can load the subtitle file again.'
    ],
    confirmLabel: 'Remove subtitles',
    irreversible: true
  };
}

export function dropFileCopy(kind: 'audio' | 'subtitle'): ConfirmCopy {
  return {
    title: `Unlink the ${kind} file?`,
    message: [
      `The book forgets which ${kind} file it uses. The file itself isn't touched; choose it again to use it.`
    ],
    confirmLabel: 'Unlink file'
  };
}

export function restoreSubtitlesCopy(selectedOnly: boolean): ConfirmCopy {
  return {
    title: selectedOnly ? 'Restore the selected subtitles?' : 'Restore all subtitles?',
    message: [
      `Your changes to the time and text of ${
        selectedOnly ? 'the selected' : 'all'
      } subtitles are replaced by the originals.`
    ],
    confirmLabel: 'Restore originals',
    irreversible: true
  };
}

export function clearActionListCopy(): ConfirmCopy {
  return {
    title: 'Turn off every button in this list?',
    message: [
      'All buttons in this list are unticked. Tick them again one by one, or restore the defaults.'
    ],
    confirmLabel: 'Turn all off'
  };
}

export function restoreActionListCopy(): ConfirmCopy {
  return {
    title: 'Restore the default buttons?',
    message: ['Your order and choice of buttons in this list go back to the defaults.'],
    confirmLabel: 'Restore defaults'
  };
}

/** Settings > Reader > Toolbars: "Reset to default" of one bar's list (this device only). */
export function resetToolbarCopy(bar: 'top' | 'bottom'): ConfirmCopy {
  const name = bar === 'top' ? 'top bar' : 'bottom bar';
  return {
    title: `Reset the ${name} to its default?`,
    message: [
      `The order of the ${name}’s buttons and where each one shows go back to the defaults on this device.`,
      'Other devices keep their own toolbars.'
    ],
    confirmLabel: 'Reset',
    // Nothing is deleted: the plain filled button.
    danger: false
  };
}

/** Settings > Library > Links: Reset to default. */
export function resetLinksCopy(): ConfirmCopy {
  return {
    title: 'Reset the links to their default?',
    message: [
      'Put the links back in their default order and places on this device.',
      'Other devices keep their own links.'
    ],
    confirmLabel: 'Reset',
    // Nothing is deleted: the plain filled button (as Reset of the toolbars).
    danger: false
  };
}

// ---- Library cleanup (WP20a) ----------------------------------------------------------

/** Turning stage 1 on: from then on it removes identical copies from Calibre on its own. */
export function turnOnIdenticalFilesCopy(toRemove: number | null): ConfirmCopy {
  const what =
    typeof toRemove !== 'number' || toRemove <= 0
      ? 'identical copies'
      : toRemove === 1
        ? 'the 1 identical copy'
        : `the ${toRemove.toLocaleString('en-US')} identical copies`;
  return {
    title: `Remove ${what} from Calibre?`,
    message: [
      'From now on this runs on its own, in batches: each copy is first saved to the cleanup’s safety folder, then moved to Calibre’s trash. The copy with more of your tags (or the older one) stays, and gets the removed copy’s own tags too.',
      'Reading data of a removed copy stays: when only the removed copy has any, it shows on the kept copy. Each batch can be undone on this page.'
    ],
    confirmLabel: 'Turn on and remove copies'
  };
}

/** Undo of one batch: the removed copies come back into Calibre. */
export function undoCleanupBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Bring back ${books(count)} removed in this batch?`,
    message: [
      'They are restored in Calibre, from Calibre’s trash when they are still there, otherwise added again from the cleanup’s safety folder (then with a new Calibre id). Reading data that moved to the kept copy moves back.',
      'With many books in Calibre’s trash, Calibre takes a few minutes before the first one is back.',
      'The cleanup’s safety folder stays as it is.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

/**
 * Turning stage 2 on (WP20b): from then on it writes the books' own titles, authors, covers
 * and more into Calibre on its own.
 */
export function turnOnFileMetadataCopy(counts: {
  books: number | null;
  folderMoves: number | null;
}): ConfirmCopy {
  const what =
    typeof counts.books !== 'number' || counts.books <= 0 ? 'the books' : `${books(counts.books)}`;
  return {
    title: `Write the details from the books’ own files into Calibre for ${what}?`,
    message: [
      'From now on this runs on its own, in batches: titles, first authors, covers, Amazon ids, and an empty publisher, language or illustrator are taken from each book’s own file. Titles and authors are written only where Calibre’s are worse (author “Unknown” or the Google-era tag), or tidied where they already agree; the rest waits in Review.',
      typeof counts.folderMoves === 'number' && counts.folderMoves > 0
        ? `Calibre moves the folders of ${books(counts.folderMoves)} whose title or first author changes; the reader follows.`
        : 'Calibre moves a book’s folder when its title or first author changes; the reader follows.',
      'A field you change in Calibre afterwards is left alone. Each batch can be undone on this page; a cover added where Calibre had none stays.'
    ],
    confirmLabel: 'Turn on and write'
  };
}

/** Turning stage 3 on: the worse copy of books with the same text is removed (WP20c). */
export function turnOnContentDuplicatesCopy(counts: {
  toRemove: number | null;
  review: number | null;
}): ConfirmCopy {
  const what =
    typeof counts.toRemove !== 'number' || counts.toRemove <= 0
      ? 'the copies'
      : `${counts.toRemove.toLocaleString('en-US')} ${counts.toRemove === 1 ? 'copy' : 'copies'}`;
  return {
    title: `Remove ${what} whose text another copy has?`,
    message: [
      'From now on this runs on its own, in batches: of two books with the same text, the copy that is worse on every measure (pictures, furigana, contents, cover, text) is kept in the cleanup’s safety folder and moved to Calibre’s trash. Your own tags go to the copy that stays, and reading data moves with the book.',
      typeof counts.review === 'number' && counts.review > 0
        ? `${counts.review.toLocaleString('en-US')} pairs where each copy is better somewhere, or with extra text inside the chapters, wait for your choice; nothing is removed for them.`
        : 'Pairs where each copy is better somewhere wait for your choice; nothing is removed for them.',
      'Each batch can be undone on this page.'
    ],
    confirmLabel: 'Turn on and remove'
  };
}

/**
 * Turning stage 4 on (WP20e): from then on it writes what the online sources and the AI check
 * decided into Calibre on its own.
 */
export function turnOnOnlineSourcesCopy(counts: {
  changes: number | null;
  unconfirmed: number | null;
}): ConfirmCopy {
  const what =
    typeof counts.changes !== 'number' || counts.changes <= 0
      ? 'the changes'
      : `${counts.changes.toLocaleString('en-US')} ${counts.changes === 1 ? 'change' : 'changes'}`;
  return {
    title: `Write ${what} from the online sources into Calibre?`,
    message: [
      'From now on this runs on its own, in batches: titles, authors with their readings, illustrators, series and numbers, descriptions, store links and covers are written where the rules are sure or both AI models agree.',
      typeof counts.unconfirmed === 'number' && counts.unconfirmed > 0
        ? `${counts.unconfirmed.toLocaleString('en-US')} values are the best guess where the sources or the models don’t agree; they are not written: they wait in Review with the suggestion.`
        : 'Where the sources or the models don’t agree, the best guess is not written: it waits in Review with the suggestion.',
      'Calibre moves a book’s folder when its title or first author changes; the reader follows. A value you change in Calibre afterwards is left alone. Format and edition are not written (“Genres and tags” makes them tags). Each batch can be undone on this page; a cover added where Calibre had none stays.'
    ],
    confirmLabel: 'Turn on and write'
  };
}

/**
 * Stage 4 On of an English library (English books part E): the changes the rules are sure of,
 * the spot check passed, written into Calibre in batches.
 */
export function turnOnEnglishSourcesCopy(counts: {
  changes: number | null;
  review: number | null;
}): ConfirmCopy {
  const what =
    typeof counts.changes !== 'number' || counts.changes <= 0
      ? 'the changes'
      : `${counts.changes.toLocaleString('en-US')} ${counts.changes === 1 ? 'change' : 'changes'}`;
  return {
    title: `Write ${what} from the online sources into Calibre?`,
    message: [
      'From now on this runs on its own, in batches: titles, authors, series and numbers where the rules are sure, and the Amazon US, Goodreads and ISBN ids the books lack.',
      typeof counts.review === 'number' && counts.review > 0
        ? `${counts.review.toLocaleString('en-US')} changes the rules aren’t sure of are not written: they wait in Review.`
        : 'A change the rules aren’t sure of is not written: it waits in Review.',
      'A store id another book already holds is never added. The publisher, format and edition are not written. Calibre moves a book’s folder when its title or first author changes; the reader follows. A value you change in Calibre afterwards is left alone. Each batch can be undone on this page.'
    ],
    confirmLabel: 'Turn on and write'
  };
}

/** Stage 5 On (WP20f): the genres, tags and format added to each book's tags, old tags taken off. */
export function turnOnGenresTagsCopy(counts: {
  books: number | null;
  added: number | null;
  removed: number | null;
}): ConfirmCopy {
  const books =
    typeof counts.books !== 'number' || counts.books <= 0
      ? 'the books'
      : `${counts.books.toLocaleString('en-US')} ${counts.books === 1 ? 'book' : 'books'}`;
  return {
    title: `Write genres and tags into ${books} in Calibre?`,
    message: [
      'From now on this runs on its own, in batches: each book’s genres, tags and format are added to its own tags (in Japanese), and the Google Books categories and the old workflow tags (needs-metadata, metadata-processed, …) are taken off.',
      typeof counts.added === 'number' && typeof counts.removed === 'number'
        ? `${counts.added.toLocaleString('en-US')} tags are added and ${counts.removed.toLocaleString('en-US')} taken off.`
        : 'Tags are added and old ones taken off as listed.',
      'Your own tags (PeepoHappyBooks, alpindale, TMW-collection-…) and any tag you add in Calibre stay. A tag you take off a book later is never added again. Each batch can be undone on this page.'
    ],
    confirmLabel: 'Turn on and write'
  };
}

/**
 * English stage 5 On (part F): the English genre, subject, story-tag and format labels added to
 * each book's tags; only the import's junk tags and other spellings of a label taken off.
 */
export function turnOnGenresTagsEnCopy(counts: {
  books: number | null;
  review: number | null;
  pausedTags: boolean;
}): ConfirmCopy {
  const books =
    typeof counts.books !== 'number' || counts.books <= 0
      ? 'the books'
      : `${counts.books.toLocaleString('en-US')} ${counts.books === 1 ? 'book' : 'books'}`;
  return {
    title: `Write genres and tags into ${books} in Calibre?`,
    message: [
      'From now on this runs on its own, in batches: each book’s genres, subjects, story tags and format (Novel, Light novel, Nonfiction…) are added to its tags in English. A tag that came with the import is taken off only when it is junk (General, ebook, format notes, ISBNs) or another spelling of a label the book gets (Self Help beside Self-help).',
      counts.pausedTags
        ? 'Story tags are paused by the check on the labeled books: a change that adds one waits and is not written.'
        : 'Every change the rules are sure of is written.',
      typeof counts.review === 'number' && counts.review > 0
        ? `${counts.review.toLocaleString('en-US')} labeled books with a term their label doesn’t allow wait in Review: they are not written.`
        : 'A change in Review is not written.',
      'Your own tags and any tag you add in Calibre stay. A tag you take off a book later is never added again. Each batch can be undone on this page.'
    ],
    confirmLabel: 'Turn on and write'
  };
}

/** Undo of one stage-2 batch: the old values go back into Calibre. */
export function undoFileMetadataBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Put back the old values of ${count.toLocaleString('en-US')} ${count === 1 ? 'change' : 'changes'} in this batch?`,
    message: [
      'Titles, authors, Amazon ids, publishers, languages and illustrators get their old values again, and replaced covers their old picture (kept in the cleanup’s safety folder).',
      'A cover added where Calibre had none stays: Calibre’s server can’t remove a cover. A value changed in Calibre since is left as it is.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

/** Undo of a stage-4 batch (values from the online sources). */
export function undoOnlineSourcesBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Put back the old values of ${count.toLocaleString('en-US')} ${count === 1 ? 'change' : 'changes'} in this batch?`,
    message: [
      'Titles, authors and their readings, illustrators, series and numbers, descriptions and store links get their old values again, and replaced covers their old picture (kept in the cleanup’s safety folder).',
      'A cover added where Calibre had none stays: Calibre’s server can’t remove a cover. A value changed in Calibre since is left as it is.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

/** Undo of a stage-5 batch (genres and tags, WP20f). */
export function undoGenresTagsBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Put back the old tags of ${count.toLocaleString('en-US')} ${count === 1 ? 'book' : 'books'} in this batch?`,
    message: [
      'The genres, tags and format this batch added are taken off again, and the old tags it took off are put back.',
      'Tags added or taken off in Calibre since stay as they are.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

/** Removing a saved API key or the Calibre password. */
/** Settings > Notifications: removing the webhook address or the app password. */
export function removeNotificationSecretCopy(label: string): ConfirmCopy {
  return {
    title: `Remove the saved ${label}?`,
    message: ['Nothing is sent on this channel until you enter it again.'],
    confirmLabel: `Remove ${label}`,
    irreversible: true
  };
}

/** Settings > AI: remove a saved API key. */
export function removeAiKeyCopy(label: string): ConfirmCopy {
  return {
    title: `Remove the saved ${label}?`,
    message: ['No feature can ask this provider’s models until you enter it again.'],
    confirmLabel: `Remove ${label}`,
    irreversible: true
  };
}

/** Settings > AI: take a model off the list. */
export function removeAiModelCopy(model: string): ConfirmCopy {
  return {
    title: `Delete ${model}?`,
    message: [
      'It goes from the list with its batch setting; no feature can choose it until it is added again.'
    ],
    confirmLabel: `Delete ${model}`,
    irreversible: true
  };
}

/** Audiobook cleanup: a stage's "Run the analysis again" (starts the stage over). */
export function analyseAgainCopy(stageName: string, detail: string): ConfirmCopy {
  return {
    title: `Run “${stageName}” again?`,
    message: [detail, 'Nothing is written anywhere: this is a Preview.'],
    confirmLabel: 'Run it again',
    irreversible: false
  };
}

/**
 * Starting a cleanup card over (the user, 2026-12-25: "ask first and say how many would be lost").
 * `button`: the words on the button that was pressed.
 */
export function cardStartOverCopy(
  button: string,
  loss: { marks: number; right: number; wrong: number; open: number; choices: number }
): ConfirmCopy {
  const { marks, open, choices } = loss;
  return {
    title: `${button}?`,
    message: [
      ...(marks
        ? [
            `This deletes the ${marks} ${marks === 1 ? 'mark' : 'marks'} of your check (${loss.right} Right, ${loss.wrong} Wrong). The check starts empty again.`
          ]
        : []),
      ...(choices
        ? [
            `It also deletes ${choices} ${choices === 1 ? 'choice' : 'choices'} you made in this step.`
          ]
        : []),
      ...(open
        ? [
            `${open} ${open === 1 ? 'suggestion' : 'suggestions'} not written yet ${open === 1 ? 'goes' : 'go'} too; the new look lists the ones that are still right.`
          ]
        : []),
      'What is already written to Calibre stays.'
    ],
    confirmLabel: button,
    irreversible: marks + choices > 0
  };
}

/** Audiobook stage 6 (WP21e-1): switching the build On. */
export function buildOnCopy(plan: string | null): ConfirmCopy {
  return {
    title: 'Build japanese-new now?',
    message: [
      ...(plan ? [plan] : []),
      'The helper that links files makes new folders, hard links to the torrents’ files and each book’s metadata.json in media/audiobooks/japanese-new/ and japanese-generated-new/. The live library, the torrents, Audiobookshelf and the reader are not changed.',
      'It waits for the Calibre cleanup whenever that uses the disk. The check runs when it is done.'
    ],
    confirmLabel: 'Build it',
    irreversible: false
  };
}

/** Audiobook stage 7 (WP21f-1): switching the daily new arrivals On. */
export function arrivalsOnCopy(lastPlan: string | null): ConfirmCopy {
  return {
    title: 'Add new audiobooks to the library every day?',
    message: [
      ...(lastPlan ? [lastPlan] : []),
      'From the next run on (daily, or Run now), the helper that links files adds each new book to media/audiobooks/japanese as new folders with hard links to the torrents’ files and its metadata.json. Audiobookshelf then shows them. Books already in the library change only when Settings > Audiobooks > Changes to books already in the library is On.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** WP21g: audiobook stage 8 (genres, tags and series from the Calibre ebooks) switched On. */
export function ebooksOnCopy(preview: string | null): ConfirmCopy {
  return {
    title: 'Give the paired audiobooks their ebooks’ genres, tags and series?',
    message: [
      ...(preview ? [preview] : []),
      'From the next daily run (or Run now), each audiobook paired with its Calibre volume gets that ebook’s genres and tags in Audiobookshelf, and the series where the audiobook has none from a store; a book that gains a series moves into its series folder (its reader links follow), but never while someone has listening progress or a bookmark on it. Your own Audiobookshelf edits stay yours. Calibre is only read. Takes effect only while Settings > Audiobooks > Changes to books already in the library is On.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** WP20g: the Calibre library's new arrivals switched On. */
export function booksArrivalsOnCopy(lastRun: string | null): ConfirmCopy {
  return {
    title: 'Add new books to Calibre and clean them like the rest of the library?',
    message: [
      ...(lastRun ? [lastRun] : []),
      'From the next run on (daily, Run now, or a book you add in Calibre), new EPUBs from your download folder that are not copies of library books are added to Calibre (as copies; your download files are not changed), and every new book goes through every stage of the daily run, with its changes written. A folder adds only after its first run (a Preview of every file in it) has finished. Each batch can be undone.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** WP20g: Run now of the Calibre library's new arrivals. */
export function booksArrivalsRunNowCopy(mode: 'analyse' | 'on'): ConfirmCopy {
  return {
    title: 'Run the new arrivals now?',
    message: [
      mode === 'on'
        ? 'The source folders are checked, new books are added to Calibre (from folders whose first run has finished) and are cleaned like the rest of the library, their changes written.'
        : 'Preview: the source folders are checked and new books compared with the library; nothing is added or written.'
    ],
    confirmLabel: 'Run now',
    irreversible: false
  };
}

/** WP20g: Undo of an add batch. */
export function booksArrivalsUndoCopy(books: number): ConfirmCopy {
  return {
    title: `Take the ${books} added books out of Calibre again?`,
    message: [
      'Each is saved to the cleanup’s safety folder first, then moved to Calibre’s trash (14 days). Their files are not added again by themselves.'
    ],
    confirmLabel: 'Undo',
    irreversible: false
  };
}

/** Audiobook stage 7 (WP21f-1): Run now; with the changes to books in the library (WP21f-2). */
export function arrivalsRunNowCopy(
  mode: 'analyse' | 'on',
  libraryChanges: 'off' | 'analyse' | 'on' = 'off'
): ConfirmCopy {
  const changes =
    libraryChanges === 'off'
      ? []
      : mode === 'on' && libraryChanges === 'on'
        ? [
            'Changes to books already in the library are On: each book whose decisions changed gets its new metadata.json, moves to its new folder or gets numbered file names, as listed under Library changes; then Audiobookshelf scans the library. Your edits in Audiobookshelf are kept.'
          ]
        : [
            'Changes to books already in the library are only listed (Preview): nothing is changed.'
          ];
  return {
    title: 'Run the new arrivals now?',
    message: [
      'Every step of the daily run runs again (what was read, checked and answered before is kept), new archives are unpacked into an _extracted folder, and the new books are planned.',
      mode === 'on'
        ? 'Adding new audiobooks is On: the new books are added to the library.'
        : 'Adding new audiobooks is in Preview: nothing is added to the library.',
      ...changes
    ],
    confirmLabel: 'Run now',
    irreversible: false
  };
}

/** WP21e-2: the switch to the new audiobook library. */
export function switchCopy(): ConfirmCopy {
  return {
    title: 'Switch to the new audiobook library now?',
    message: [
      'japanese is renamed japanese-old and japanese-new becomes japanese (and japanese-generated-new japanese-generated). The five library-only files get their name under the torrents’ _from-library first; the reader’s links are rewritten to the new folders (a copy of ttsu.db is made first).',
      'While it runs the reader holds its audiobooks: no scans, merges, link changes, or PC jobs that use those folders. Downloaded copies on your devices will need downloading again.',
      'Audiobookshelf must have no library on these folders (delete the old one first). Undo renames everything back until japanese-old is deleted.'
    ],
    confirmLabel: 'Switch',
    irreversible: false
  };
}

export function undoSwitchCopy(): ConfirmCopy {
  return {
    title: 'Undo the switch?',
    message: [
      'japanese goes back to japanese-new and japanese-old back to japanese; the reader’s links get their old folders again. The library-only files keep their extra name under _from-library (harmless).',
      'Audiobookshelf must have no library on these folders (delete the new one first). Merging waits again until the next switch.'
    ],
    confirmLabel: 'Undo the switch',
    irreversible: false
  };
}

export function deleteOldCopy(size: string | null): ConfirmCopy {
  return {
    title: 'Delete japanese-old?',
    message: [
      `The old library is deleted${size ? ` (${size})` : ''}, after the built library’s check runs again, its PDFs and archives are read again against their torrent twins and the old copy script’s files are kept in _inventory/old-copy-script. Anything not as the build listed it stops the deletion.`,
      'Afterwards the switch can’t be undone either. The new library and the torrents are not touched.'
    ],
    confirmLabel: 'Delete japanese-old',
    irreversible: true,
    danger: true
  };
}

export function setCoversCopy(): ConfirmCopy {
  return {
    title: 'Set the missing covers in Audiobookshelf?',
    message: [
      'For each book whose file has no cover and that Audiobookshelf shows without one: the store cover, else the old library’s cover file. Only covers are changed, one book at a time; books that have a cover are left alone.'
    ],
    confirmLabel: 'Set the covers',
    irreversible: false
  };
}

/** Leaving the cleanup's Settings tab with changes that are not saved (the modal frame's words). */
export const LEAVE_UNSAVED_COPY: ConfirmCopy = {
  title: 'Discard your changes?',
  message: ['The settings you changed are not saved yet.'],
  confirmLabel: 'Discard',
  cancelLabel: 'Keep editing'
};

// ---- Calibre metadata editing (tier 3 item 2) ----------------------------------------------

/** Undo of one entry in a book's history of changes: names the field and the value it goes back to. */
export function undoChangeCopy(field: string, value: string): ConfirmCopy {
  return {
    title: 'Undo this change?',
    message: [
      `${field} goes back to: ${value}`,
      'This writes to Calibre. The value then counts as yours, so the cleanup won’t change it again.'
    ],
    confirmLabel: 'Undo',
    // Nothing is deleted: the earlier value is written back (and can be undone in turn).
    danger: false
  };
}

/** Settings › Library › Tags you can pick: taking a tag off the list. */
export function removeTagFromListCopy(tag: string): ConfirmCopy {
  return {
    title: `Remove ${quoted(tag)} from the list?`,
    message: ['You won’t be able to pick it any more. Books that have it keep it.'],
    confirmLabel: 'Remove'
  };
}

/** Settings › Library › Tags you can pick: back to the default list. */
export function resetTagListCopy(): ConfirmCopy {
  return {
    title: 'Put the list back to the default?',
    message: ['Your books don’t change: they keep the tags they have.'],
    confirmLabel: 'Reset',
    danger: false
  };
}

/**
 * A save that changes only the case of a name other books share: Calibre renames it for every
 * book that has it (asked first; design follow-up decided 2026-11-23).
 */
export function sharedRenameCopy(
  renames: { from: string; to: string; books: number }[]
): ConfirmCopy {
  const list = Array.isArray(renames) ? renames : [];
  return {
    title: list.length === 1 ? 'Rename it for every book?' : 'Rename them for every book?',
    message: [
      ...list.map((r) => `${quoted(r.from)} becomes ${quoted(r.to)} on ${books(r.books)} more.`),
      'Calibre keeps one spelling of a name for all its books. On those books the name then counts as yours too.'
    ],
    confirmLabel: 'Save and rename',
    danger: false
  };
}

/** More Bookmeter coverage: On writes the new matches' store links to Calibre. */
export function bookmeterOnCopy(books: number): ConfirmCopy {
  return {
    title: 'Write the new Bookmeter store links to Calibre?',
    message: [
      `${books.toLocaleString()} books get their Bookmeter id and the store ids from its store list (ISBN, Rakuten, honto, ebookjapan, U-NEXT, BOOK☆WALKER, Natively) added to their identifiers. An id Calibre already has is never replaced, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** More direct links: switching it On. */
export function linksOnCopy(books: number): ConfirmCopy {
  // A look that listed nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch More direct links On?',
      message: [
        'This look listed no link, so nothing is written now.',
        'From now on each daily run writes the Amazon, RanobeDB and BOOK☆WALKER ids it finds for new books, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Write the new direct links to Calibre?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book gets' : 'books get'} the Amazon, RanobeDB and BOOK☆WALKER ids found for them (and the Natively id that follows from a new Amazon id) added to their identifiers. An id Calibre already has is never replaced, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Ids on several books: switching it On. */
export function sharedIdsOnCopy(books: number): ConfirmCopy {
  // A look that listed nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch Ids on several books On?',
      message: [
        'This look left nothing to write, so nothing is written now.',
        'From now on each daily run takes off a new book’s store id or ISBN that belongs to another book of the library, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Take the ids off the books they do not belong to?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book loses' : 'books lose'} a store id or ISBN that another book of the library holds and that belongs to that other book (by the books' own pages, their printed ISBN, or the id's own record). Nothing is added, an id no record settles is left as it is, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Ids on several books: writing the user's choices on the list of two editions. */
export function sharedIdsChoicesCopy(chosen: number): ConfirmCopy {
  return {
    title: 'Write your choices to Calibre?',
    message: [
      `Each of the ${chosen.toLocaleString()} ${chosen === 1 ? 'id' : 'ids'} you chose goes to the book you chose for it: it comes off the other books of its set, and goes on the chosen book where that book has no other value of that store. Store links you edited are never touched, and nothing else changes.`,
      'They are written in one batch; the batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Write your choices',
    irreversible: false
  };
}

/** Books follow RanobeDB's series: switching it On. */
export function rdbSeriesOnCopy(books: number): ConfirmCopy {
  // A look that left nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch Series from RanobeDB On?',
      message: [
        'This look left nothing to write, so nothing is written now.',
        'From now on each daily run puts the new books it looks at in the series RanobeDB lists them in, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Put the books in their RanobeDB series?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book gets' : 'books get'} the series RanobeDB lists it in, matched by the book's own title: books with no series join theirs, fanbooks, short story collections and side stories go to their own series, and one series under two spellings takes one. Series you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Ids of another volume: switching it On. */
export function wrongVolumeOnCopy(books: number): ConfirmCopy {
  // A look that left nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch Ids of another volume On?',
      message: [
        'This look left nothing to write, so nothing is written now.',
        'From now on each daily run takes off a new book’s ISBN whose own record is another volume or the other kind of edition, with the ids that came with it, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Take off the ids of another volume?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book loses' : 'books lose'} the ISBN whose own record (openBD) is another volume of its series or the other kind of edition (a manga’s on a novel, a novel’s on a manga), and the ids that came with it. A book whose title prints no number and whose own RanobeDB entry lists its ISBN gets that ISBN in place of the wrong one; nothing else is added, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Store links in a series: switching it On. */
export function seriesLinksOnCopy(books: number): ConfirmCopy {
  // A look that left nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch Store links in a series On?',
      message: [
        'This look left nothing to write, so nothing is written now.',
        'From now on each daily run adds to a new book the store links its series-mates have, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Add the missing store links?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book gets' : 'books get'} the store links its series-mates have (from its 読書メーター listing's store list, Amazon's Kindle search or the series' Natively page). A link a book has is never changed, a value another book holds is never added, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Bookmeter links: switching it On. */
export function listingsOnCopy(books: number): ConfirmCopy {
  // A look that left nothing: On writes nothing now, it lets the daily runs write.
  if (books === 0)
    return {
      title: 'Switch Bookmeter links On?',
      message: [
        'This look left nothing to write, so nothing is written now.',
        'From now on each daily pass changes a new book’s 読書メーター id to the listing most readers registered, in batches; each batch can be undone under “Changes made”.'
      ],
      confirmLabel: 'Switch it On',
      irreversible: false
    };
  return {
    title: 'Write the changed 読書メーター links to Calibre?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book gets its' : 'books get their'} 読書メーター id changed to the listing most readers registered. No other id is added, changed or removed, and store links you edited are never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Series under two names: switching it On. */
export function seriesPairsOnCopy(books: number, pairs: number): ConfirmCopy {
  return {
    title: 'Merge the series under two names in Calibre?',
    message: [
      `${books.toLocaleString()} ${books === 1 ? 'book' : 'books'} in ${pairs.toLocaleString()} ${pairs === 1 ? 'pair' : 'pairs'} move into the series' kept name and keep their numbers. No merge puts two books on one number, and a series you edited is never touched.`,
      'They are written in batches; each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Manga part A: switching the move to the manga library On. */
export function moveOnCopy(books: number, withData: number, target: string): ConfirmCopy {
  return {
    title: `Move ${books.toLocaleString()} ${books === 1 ? 'book' : 'books'} to ${target}?`,
    message: [
      `Each book is added to ${target} with every field (title, authors, series, store links, tags, cover, illustrator, characters, the date added and the rest), checked there, then removed from this library the usual way: kept in the cleanup’s safety folder and in Calibre's trash.`,
      withData > 0
        ? `${withData.toLocaleString()} of them have your reading data. It stays with each book: the reader keeps the very same book.`
        : 'The reader keeps the very same books.',
      'Books held for review are not moved. Each batch can be undone under “Changes made” (the books come back here).'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Move books by language: switching it On (books leave this library for the English one). */
export function langMoveOnCopy(books: number, withData: number, target: string): ConfirmCopy {
  return {
    title: `Move ${books.toLocaleString()} ${books === 1 ? 'book' : 'books'} in English to ${target}?`,
    message: [
      `Each book is added to ${target} with every field (title, authors, series, store links, tags, cover, illustrator and the rest), checked there, then removed from its library the usual way: kept in the cleanup’s safety folder and in Calibre's trash.`,
      withData > 0
        ? `${withData.toLocaleString()} of them have your reading data. It stays with each book: the reader keeps the very same book.`
        : 'The reader keeps the very same books.',
      `The English library's own steps then decide their details. Books listed for you to look at are not moved. Each batch can be undone under “Changes made” (the books come back).`
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Replaced books: switching the pass On (it writes to Calibre). */
export function inheritOnCopy(values: number, books: number): ConfirmCopy {
  return {
    title: `Write ${values.toLocaleString()} ${values === 1 ? 'value' : 'values'} to Calibre?`,
    message: [
      `${books.toLocaleString()} new ${books === 1 ? 'copy gets' : 'copies get'} the values the library ${books === 1 ? 'book' : 'books'} they replaced had and they lack (series, store ids, publisher, languages, illustrators, your tags, the published date, the rating). A value a copy has is never replaced; a store id is only added.`,
      'Each On new-arrivals run then does the same for its own replacements before its stages read the new copies.',
      'Each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

/** Books without an EPUB: switching the pass On (it writes to Calibre). */
export function formatsOnCopy(convert: number, fold: number): ConfirmCopy {
  return {
    title: `Write ${(convert + fold).toLocaleString()} ${convert + fold === 1 ? 'book' : 'books'} to Calibre?`,
    message: [
      `${convert.toLocaleString()} checked ${convert === 1 ? 'EPUB is' : 'EPUBs are'} added to their own Calibre books; each book's original file stays.`,
      `${fold.toLocaleString()} ${fold === 1 ? 'copy' : 'copies'} proven to be the same book as an EPUB book ${fold === 1 ? 'is' : 'are'} folded into it: the copy's file is added to that book when it has none of that format, the copy's own tags go with it, and the copy is removed the usual way (kept in the cleanup’s safety folder and in Calibre's trash).`,
      'The next daily run takes the converted books in (duplicates, metadata, store look-ups, genres and tags; picture books move to the manga library). Each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

// ---- Calibre's trash at disk1's pace (disk1-paced-deletes.md) -----------------------------

/** Switching the trash's deletion On: what goes for good, at what pace. */
export function trashOnCopy(entries: number, size: string, keepDays: number): ConfirmCopy {
  return {
    title: `Delete ${books(entries)} from Calibre’s trash for good?`,
    message: [
      `${books(entries)} (${size}) have been in Calibre’s trash longer than ${keepDays} days. They are deleted for good a few GB at a time, each lot waiting until the disk has written the last one; nothing is deleted while a parity check runs.`,
      'Once they are gone, Calibre’s trash can’t restore them; Undo then uses the copy in the cleanup’s safety folder while that folder still keeps it.',
      'Books removed later are deleted the same way once they pass these days, while this stays On.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: true
  };
}

/** Switching the cleanup quarantine's trim On (quarantine-trim.md). */
export function quarantineOnCopy(folders: number, size: string, keepDays: number): ConfirmCopy {
  return {
    title: `Delete ${folders === 1 ? '1 batch folder' : `${folders.toLocaleString()} batch folders`} from the cleanup’s safety folder for good?`,
    message: [
      `${size} from cleanup batches that finished more than ${keepDays} days ago. They are deleted for good a few GB at a time, each lot waiting until the disk has written the last one; nothing is deleted while a parity check runs.`,
      'Undo of those batches’ removals and moves then works only while Calibre’s trash still holds the book. Undo of field changes and covers keeps working (the cover archive has the pictures).',
      'Later batches’ folders are deleted the same way once they pass these days, while this stays On.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: true
  };
}

/** Deleting a trash folder renamed aside (old-…), with every book in it. */
export function trashFolderCopy(folder: string, entries: number, size: string): ConfirmCopy {
  return {
    title: `Delete ${quoted(folder)} from Calibre’s trash for good?`,
    message: [
      `Its ${books(entries)} (${size}) are deleted for good, a few GB at a time while the trash switch is On, then the empty folder.`,
      'Calibre never reads this folder, so it can’t restore these books; the cleanup’s safety copies stay.'
    ],
    confirmLabel: 'Delete it',
    irreversible: true
  };
}

/** Undo of a books-without-an-EPUB batch. */
export function undoFormatsBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Take back ${books(count)}?`,
    message: [
      'Each EPUB this batch added comes off its book again (only while it is still the one the batch added); the book keeps its original file.',
      'Each folded copy comes back from Calibre’s trash (or the cleanup’s safety folder), and the file it gave its EPUB book comes off that book again.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

/** Undo of a move batch: the books come back to the cleanup's library. */
export function undoMoveBatchCopy(count: number): ConfirmCopy {
  return {
    title: `Move ${books(count)} back?`,
    message: [
      'Each book comes back here: from Calibre’s trash while it is still there, otherwise added again from the cleanup’s safety folder (then with a new Calibre id). Changes made to it in the other library since the move come with it.',
      'Its copy in the other library is saved to the cleanup’s safety folder and removed there. Your reading data stays with the book.'
    ],
    confirmLabel: 'Undo this batch',
    danger: false
  };
}

// ---- Book summaries (session 4): the Summary section on the book page ------------------

/** Replace ▾ › Regenerate with AI, when the book has a summary. */
export function regenerateSummaryCopy(title: string): ConfirmCopy {
  return {
    title: `Make a new summary of ${quoted(title)}?`,
    message: [
      'The AI reads the book again and writes a new summary. It takes about 15–20 minutes and is charged to the AI spending of this month.',
      'The summary you have now is kept under Earlier versions, where you can bring it back.'
    ],
    confirmLabel: 'Regenerate',
    danger: false
  };
}

/** The series page's story so far: Regenerate replaces it (it has no earlier versions). */
export function regenerateRecapCopy(series: string): ConfirmCopy {
  return {
    title: `Make the story so far of ${quoted(series)} again?`,
    message: [
      'The AI writes it again from the volumes’ summaries as they are now. It takes a few minutes and is charged to the AI spending of this month.',
      'The story so far you have now is replaced: it has no earlier versions. Volume summaries are not changed.'
    ],
    confirmLabel: 'Regenerate',
    danger: false
  };
}

/** Replace ▾ › Write my own: saving it over the book's summary. */
export function replaceSummaryWithOwnCopy(title: string): ConfirmCopy {
  return {
    title: `Replace the summary of ${quoted(title)} with yours?`,
    message: [
      'What you wrote becomes the summary.',
      'The summary you have now is kept under Earlier versions, where you can bring it back.'
    ],
    confirmLabel: 'Replace',
    danger: false
  };
}

/** ⋯ › Delete summary. */
export function deleteSummaryCopy(title: string): ConfirmCopy {
  return {
    title: `Delete the summary of ${quoted(title)}?`,
    message: [
      'The book no longer shows a summary, on any device.',
      'It is kept under Earlier versions, where you can bring it back. A summary is not made again on its own: use Add summary.'
    ],
    confirmLabel: 'Delete summary'
  };
}

/** Earlier versions › Restore, over the current summary. */
export function restoreSummaryCopy(date: string): ConfirmCopy {
  return {
    title: `Bring back the summary of ${date}?`,
    message: [
      'It becomes the summary again.',
      'The summary you have now is kept under Earlier versions.'
    ],
    confirmLabel: 'Restore',
    danger: false
  };
}

/** Earlier versions › Delete, one earlier version for good. */
export function deleteSummaryVersionCopy(date: string): ConfirmCopy {
  return {
    title: `Delete the earlier summary of ${date}?`,
    message: ['Only this earlier version goes; the current summary stays.'],
    confirmLabel: 'Delete',
    irreversible: true
  };
}

/** Edit › Delete on one item. */
export function deleteSummaryItemCopy(): ConfirmCopy {
  return {
    title: 'Delete this item?',
    message: ['It goes from the summary on every device, and from its translations.'],
    confirmLabel: 'Delete',
    irreversible: true
  };
}

// ---- Tier lists (2026-11-28, docs/design/tier-lists.md) ------------------------------

/** The tier lists page: delete a list. */
export function deleteTierListCopy(name: string): ConfirmCopy {
  return {
    title: `Delete the tier list ${quoted(name)}?`,
    message: ['It goes from every device. The books themselves stay in your library.'],
    confirmLabel: 'Delete',
    irreversible: true
  };
}

/** A tier list: Start over (every book back to the shelf). */
export function startOverTierListCopy(ranked: number): ConfirmCopy {
  return {
    title: 'Start over?',
    message: [
      `${books(ranked)} ${ranked === 1 ? 'goes' : 'go'} back to the shelf. Your ranks and their names stay.`
    ],
    confirmLabel: 'Start over'
  };
}

/** A tier list: delete a rank that holds books (they go back to the shelf). */
export function deleteTierRankCopy(name: string, count: number): ConfirmCopy {
  return {
    title: `Delete the rank ${quoted(name)}?`,
    message: [`Its ${books(count)} ${count === 1 ? 'goes' : 'go'} back to the shelf.`],
    confirmLabel: 'Delete rank'
  };
}

/** The cleanup's Audiobooks tab: stop the daily run (Books says its own, simpler rule). */
export function stopAudioRunCopy(): ConfirmCopy {
  return {
    title: 'Stop the run?',
    message: [
      'The run stops as soon as it safely can, usually within seconds. If it is adding audiobooks or changing their folders, it finishes and checks those first, which can take up to an hour. Audiobooks it already added stay added; the next run picks up the rest.'
    ],
    confirmLabel: 'Stop the run',
    irreversible: false
  };
}

export function epubFollowOnCopy(books: number): ConfirmCopy {
  return {
    title: `Write Calibre's values into ${books.toLocaleString()} converted ${books === 1 ? 'EPUB' : 'EPUBs'}?`,
    message: [
      "Calibre's title, authors, series, language and cover are written into each listed EPUB. Its pages and text stay as they are.",
      'From then on an EPUB is written again whenever those values change in Calibre.',
      'A device holding a copy fetches the new file and keeps the title it stored.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

export function placeholdersOnCopy(values: number): ConfirmCopy {
  return {
    title: `Write ${values.toLocaleString()} ${values === 1 ? 'value' : 'values'} back to Calibre?`,
    message: [
      "Each title, author, language and cover the cleanup took from a converted book's placeholder is put back as it was before (a cover from the cover archive; a picture book that had none gets its own first page). A value changed in Calibre since stays.",
      '“Details from the stores” then looks each book up again under its own title.',
      'Each batch can be undone under “Changes made”.'
    ],
    confirmLabel: 'Switch it On',
    irreversible: false
  };
}

// ---- The PC (Settings > Audiobooks) ---------------------------------------------------

/** Restart while the PC works on a job. */
export function restartPcCopy(title: string, keepsChapters: boolean): ConfirmCopy {
  return {
    title: 'Restart the program on the PC?',
    message: [
      `It is working on ${title}. ${
        keepsChapters
          ? 'The finished chapters are kept; the current one is read again.'
          : 'That job starts again by itself.'
      }`
    ],
    confirmLabel: 'Restart',
    danger: false
  };
}
