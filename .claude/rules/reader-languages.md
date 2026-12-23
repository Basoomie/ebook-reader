---
paths:
  - 'apps/web/src/lib/reader-language/**'
  - 'apps/web/src/lib/components/book-reader/appearance-*'
  - 'apps/web/src/lib/components/settings/settings-custom-theme.svelte'
  - 'apps/web/src/lib/components/settings/theme-set-note.svelte'
  - 'apps/web/src/lib/data/theme-option.ts'
  - 'apps/web/src/lib/data/appearance-effects.ts'
  - 'apps/web/src/lib/components/settings/language-*.svelte'
  - 'apps/web/src/lib/components/settings/font-choice.svelte'
  - 'apps/web/src/lib/components/settings/copy-groups.svelte'
  - 'apps/web/src/lib/sync/copy-*'
  - 'apps/web/src/lib/components/book-reader/book-language-dialog.svelte'
  - 'apps/web/src/lib/components/book-reader/language-picker.svelte'
  - 'apps/storage-server/src/reader-language/**'
  - 'apps/web/src/lib/functions/book-data-loader/**'
  - 'apps/web/src/lib/functions/file-loaders/epub/epub-language.ts'
---

# Reading in several languages

Built in steps (steps 1-6 of 7: Japanese, English and any language the user adds have settings of their own; the user marks a book's language).

- **The reader takes its look settings from `lib/reader-language/book-look.ts`, never from the store** (a test fails otherwise). Each one follows the open book's language. The Settings pages and copying between devices use the store: the device's own values.
- **A theme's font, second font and size are laid over the own values while it is the active theme, and never written into them** (`theme-look.ts`; the user, 2026-12-22: "Colours, plus an optional font and size per language, used only while the theme is on"). They are changed only in the theme: the Appearance panel and Settings lock exactly those and show "Set by theme X" with Edit theme. E-ink mode sets the theme aside, font and size too.
- Stored: Japanese's values are the theme's own fields, as before languages; other languages' are in `languages.<code>`. The theme editor lists only the languages the theme sets something for, this device's or not; empty means the device's own (the user, 2026-12-23).
- Code that reads a look setting by its storage key (whispersync's copied subtitle font) uses `storedLook(key)`, which includes the theme.
- A deleted server font is taken out of the themes that name it (`withoutFont`) and of the other languages' settings (`looksWithoutFonts`), as out of the device's own setting.
- A book's language never comes from its Calibre library, and is never guessed (`text-language.ts`: what the text proves).
- **The language is decided once, when the book opens** (`book-language.ts` `decideLanguage`): the user's mark, never overruled; Calibre's languages, else the file's tag, unless the text clearly proves the other of Japanese and English; without a tag the text alone; else the setting "Books with no known language" (`unknownBookLanguage`, all devices, starts Japanese). `openedLanguage` never rejects: a failure falls back to the stored tag and the book still opens. The text's answer is kept per copy (IndexedDB `ttsu-book-languages`).
- **The user's mark is one synced record per book, `book-language`** (`language-mark.ts`; server `src/reader-language/book-marks.ts`; the user, 2026-12-23: saved in the reader at once and in Calibre by itself, "I dont see the point of having an extra button that I may forget to click"). The server saves it through `EditService.save` (first language replaced, the others kept) and turns a language the user sets elsewhere (Edit details, History's Undo, Calibre's own program: `user_fields`) into the same record; the newest wins, by the server's own clock (`received_at` against `since`: a device's clock may run ahead). Nothing is stored about what was handed over: the edit's row says it, and `settle()` runs on every round, so a restart or the cleanup being off loses nothing. A write Calibre didn't take is tried 3 times, an hour apart; the mark stays. The window never says "Saved in Calibre" before the server has that very mark.
- **A language the user set is protected in the cleanup** (the user, 2026-12-23: "Yes, with both"): Move books by language never moves a book marked with another language than English (`LangReason` 'yours', also at write time in `move-batches.ts`), and stage 2 doesn't take it as a sign of another language's edition (`languageYours`).
- The picker is a list, not a `<select>`: arrow keys in a closed select would pick, and save to Calibre, every language on the way.
- **Japanese keeps the old settings keys. Every other language lives in the one device setting `languageLooks`** (`{ en: { own: { fontSize: 22 } }, de: { same: 'en' } }`), which holds only what was changed; the rest is `startingLook()`. Opening a book never writes a setting.
- "Show with" (`show-with.ts`, synced record `book-show-with`, or the device's own note for a book the server doesn't know) changes only the look: never the book's language, never Calibre.
- **`own-paragraphs.ts`: a book shown with another language's settings has paragraph rules of its own**, under `.ttu-own-paragraphs` on `.book-content`. The reader's old rules were made for Japanese novels: they drop a book's indents, indent centred titles, let a book's `justify` win and see only `<p>` (3 of 60 random English books have none, 2026-12-22). Never change the old rules for another language's sake: Japanese is laid out by them. Known: a scene break made only by a paragraph's own margin is not shown.
- The bundled "Source Serif" is Source Serif 4: a font name ending in a lone number isn't valid unquoted in CSS.
- **A language in use always has settings** (the user, 2026-12-23: a removed language in use broke books). `listedLanguages` always holds the one of "Books with no known language": that setting is shared, the list is per device. Remove goes only through `remove-language-dialog.svelte` (asks, says what uses it, another language picked for unknown books) and `removeLanguage`. "Show with" a language this device lacks gives the book its own language's settings (`usableShowWith`, `lookOfBook`).
- Only Japanese and English are built in; nothing else about a language is written in code. Google fonts are matched to a language by its writing system, and the sample is the language's name and a date, both from the browser (`lib/fonts/font-languages.ts`). `/fonts/google` answers Japanese fonts only without `?languages=all`, for readers from before 2026-12-23.
- A font name goes into a style through `cssFontName`: one with a word starting with a digit ("M PLUS 1p") needs quotes.
- **Settings › Reader › Languages is the only place in Settings for what is set per language** (the user, 2026-12-23: option A, after 11 settings stood twice and the Edit windows explained nothing). Pick a language (`language-section.ts`), its rows are below (`language-look-rows.svelte`), then what every language shares. Every row once, each with an explanation: `language-section.test.ts` fails otherwise. A row only some languages have is named in `hasLanguageRow`, so Search settings can turn to one that has it.
- **Copying from another device is by group** (`lib/sync/copy-groups.ts`, one component `copy-groups.svelte` in the Appearance panel and Settings › Data; the user, 2026-12-22: "copy only the english to my ereader and phone without resetting my other settings or japanese settings"): each language, the theme, and in Data all other settings. A new per-device setting lands in "All other settings" by itself; one that changes a language's look goes in `BOOK_LOOK_KEYS`, one that fits a screen also in `SCREEN_KEYS`. Size, page margin, text limit and columns are copied only with their own tick. A language only this device has is never touched. A device that never synced `languageLooks` (undefined, not null) offers Japanese only and the panel says why.
- A page margin that leaves the text less than a third of this device's page is left out and named: 420 px from the PC left a phone's page blank, without a way to reach the settings (2026-12-23).
