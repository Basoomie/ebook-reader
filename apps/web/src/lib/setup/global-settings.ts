/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The settings shared by every device (synced "global" settings,
 * lib/sync/settings-registry.ts) that start off or empty, with how they start and why. The
 * server's own settings are listed by the server (GET /readiness). A test fails when a shared
 * setting starts off or empty and isn't listed here, or an entry names one that no longer exists.
 * Per-device preferences aren't listed: each device keeps its own, and none of them is needed
 * for a feature to work. Settings › Setup no longer shows this list (its "Every setting" view was
 * removed with the user's yes, 2026-12-13); it stays as the record a final report copies from.
 */

export interface GlobalSetupEntry {
  key: string;
  label: string;
  startsAs: string;
  why: string;
  /** Where it is set (a Settings row or section); none: nothing reads it any more. */
  href?: string;
}

const row = (tab: string, id: string) => `/settings?tab=${tab}#setting-${id}`;
/** A whole section: for a setting whose row shows only once something answers (Anki). */
const section = (tab: string, id: string) => `/settings?tab=${tab}#s-${id}`;

export const GLOBAL_SETUP: GlobalSetupEntry[] = [
  {
    key: 'customThemes',
    label: 'Your own reader themes',
    startsAs: 'None',
    why: 'The built-in themes are there from the start; a theme of your own is made when you want one.',
    href: row('reader', 'theme')
  },
  {
    key: 'libraryThemes',
    label: 'Your own library themes',
    startsAs: 'None',
    why: 'The built-in Light and Dark looks are there from the start.',
    href: row('library', 'library-light-theme')
  },
  {
    key: 'addCharactersOnCompletion',
    label: 'Count the rest of the book when finished',
    startsAs: 'Off',
    why: 'Statistics count only what you read; on, finishing a book adds the characters you skipped.',
    href: row('statistics', 'add-on-done')
  },
  {
    key: 'overwriteBookCompletion',
    label: 'Overwrite book completion (old sync)',
    startsAs: 'Off',
    why: 'Left from the old sync, which was removed (WP15e); nothing reads it any more, so it has no place in Settings.'
  },
  {
    key: 'ankiFieldMapping',
    label: 'Anki card fields (per note type)',
    startsAs: 'None',
    why: 'Which field of your note type holds the sentence, the audio and the picture depends on your own Anki note type, so you pick them. Enrich and Enrich new cards automatically need the Sentence field set.',
    href: section('anki', 'anki-fields')
  },
  {
    key: 'ankiTagPrefix',
    label: 'Before the title tag',
    startsAs: 'Empty (the tag is the book’s title alone)',
    why: 'A prefix such as "book::" only matters if you sort your Anki tags into groups.',
    href: row('anki', 'anki-tag-prefix')
  },
  {
    key: 'ankiAutoEnrich',
    label: 'Enrich new cards automatically',
    startsAs: 'Off',
    why: 'It changes cards in your Anki collection by itself, so it waits for you to switch it on (once, for every device). It needs AnkiConnect on this device and the Sentence field set.',
    href: row('anki', 'anki-auto-enrich')
  },
  {
    key: 'audiobookHideFor',
    label: 'Hide the Audiobook section for these libraries or tags',
    startsAs: 'None (every book page shows it)',
    why: 'You choose the libraries or tags whose books have no audiobooks.',
    href: row('library', 'audiobook-hide')
  },
  {
    key: 'editionMissingLine',
    label: 'Editions not in the library',
    startsAs: 'Off',
    why: 'A line naming translations no library holds is extra information, shown only when you want it.',
    href: row('library', 'edition-missing-line')
  },
  {
    key: 'nextInSeriesBonus',
    label: 'Count bonus books as next volumes',
    startsAs: 'Off',
    why: 'Bonus books (3.1) are usually short extras, so Next in your series passes over them unless you want them.',
    href: row('library', 'next-in-series-bonus')
  },
  {
    key: 'pictureBooksAutomatic',
    label: 'Open picture books in the picture reader',
    startsAs: 'Off',
    why: 'Until it is on, a book left on "Automatic" opens in the text reader, as every book did before, so no book changes reader until you say so. A book set to "Picture reader" itself opens there either way.',
    href: row('reader', 'picture-automatic')
  }
];
