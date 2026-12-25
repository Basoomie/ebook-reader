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
  - 'apps/web/src/lib/functions/css-parser/**'
  - 'apps/web/src/lib/library/count-unit.ts'
  - 'apps/web/src/lib/library/word-books.ts'
  - 'apps/storage-server/src/counts/book-languages.ts'
  - 'apps/storage-server/src/counts/word-units.ts'
  - 'apps/web/src/lib/functions/file-loaders/epub/epub-language.ts'
---

# Reading in several languages

Built in steps (all 7 done: Japanese, English and any language the user adds have settings of their own; the user marks a book's language; words or characters follow it).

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
- **Size is the size of a book's main text**, in every language (the user, 2026-12-24; `functions/book-data-loader/book-text-size.ts`): a book's fixed sizes (`small`, px, pt, rem) are rewritten to follow `--ttu-text-size`, and the whole book is scaled by the size most of its letters have, measured when it opens (under 500 letters: no scaling). Before this 18 of 165 English books sampled ignored Size.
- The bundled "Source Serif" is Source Serif 4: a font name ending in a lone number isn't valid unquoted in CSS.
- **A language in use always has settings** (the user, 2026-12-23: a removed language in use broke books). `listedLanguages` always holds the one of "Books with no known language": that setting is shared, the list is per device. Remove goes only through `remove-language-dialog.svelte` (asks, says what uses it, another language picked for unknown books) and `removeLanguage`. "Show with" a language this device lacks gives the book its own language's settings (`usableShowWith`, `lookOfBook`).
- Only Japanese and English are built in; nothing else about a language is written in code. Google fonts are matched to a language by its writing system, and the sample is the language's name and a date, both from the browser (`lib/fonts/font-languages.ts`). `/fonts/google` answers Japanese fonts only without `?languages=all`, for readers from before 2026-12-23.
- A font name goes into a style through `cssFontName`: one with a word starting with a digit ("M PLUS 1p") needs quotes.
- **Settings › Reader › Languages is the only place in Settings for what is set per language** (the user, 2026-12-23: option A, after 11 settings stood twice and the Edit windows explained nothing). Pick a language (`language-section.ts`), its rows are below (`language-look-rows.svelte`), then what every language shares. Every row once, each with an explanation: `language-section.test.ts` fails otherwise. A row only some languages have is named in `hasLanguageRow`, so Search settings can turn to one that has it.
- **A theme's window has one button per language and the same three fields, always in the same place** (the user, 2026-12-23, after rows that opened, closed and vanished: "The UI jumps around… I have no idea if the save/remove went through"). Nothing there may appear, go or change size when a language is picked or a value changes: messages have reserved room. Only Save theme saves; the footer says "Not saved yet" / "Theme saved" and the window stays open.
- **A button that opens a delete or remove question is red (`c-btn-danger-line`) and stands at the top**, by what it removes: Remove under a language's 16 settings was not found (the user, 2026-12-23). A built-in language says why it can't be removed.
- **Copying from another device is by group** (`lib/sync/copy-groups.ts`, one component `copy-groups.svelte` in the Appearance panel and Settings › Data; the user, 2026-12-22: "copy only the english to my ereader and phone without resetting my other settings or japanese settings"): each language, the theme, and in Data all other settings. A new per-device setting lands in "All other settings" by itself; one that changes a language's look goes in `BOOK_LOOK_KEYS`, one that fits a screen also in `SCREEN_KEYS`. Size, page margin, text limit and columns are copied only with their own tick. A language only this device has is never touched. A device that never synced `languageLooks` (undefined, not null) offers Japanese only and the panel says why.
- A page margin that leaves the text less than a third of this device's page is left out and named: 420 px from the PC left a phone's page blank, without a way to reach the settings (2026-12-23).

## Words or characters (step 7, `docs/design/reader-languages.md` section 18)

- **A book counts in words when its own language is in "Languages counted in words", never by its library.** The server keeps the language in `books.language` (`counts/book-languages.ts`, ttsu.db 47), decided by the reader's rule; the reader uses the language the book was opened with (`readerWordsOf`), so a mark switches the open book at once.
- The text's answer (`char_counts.text_language`) comes with every count. Until a book whose tag isn't Japanese, or that counts in words, has been read for it, its language and unit stay: by the tag alone 13 English books of english-library would have fallen to characters (2026-12-23). `EPUB_COUNT_VERSION` and `WORD_COUNT_VERSION` stay: no count changes.
- `books.word_count` is set only for a word book (the length sort and the stats messages tell the units apart by it). A picture book stays in characters: its length was read off its pages, or it has fewer than 20 characters (`MIN_WORD_BOOK_CHARS`, the same number in the web app's `count-unit.ts`). 131 Japanese comics tagged English hold 0 to 2 characters and would have said "1 word"; the next book has 131 (2026-12-23).
- `BookLanguages.refresh` looks at every book in slices of 100 and at none when no figure, mark or setting changed.
- A pass that writes tens of thousands of books pauses the server for the database's own checkpoints (75 ms on the PC) however small the slice: migration 47 fills in the books tagged Japanese itself, and the first pass then writes 165 books (longest pause 4 ms).
- A counted book read again only for its language or words keeps its count when that read fails (`keepCount`; tried again after a restart). Without it _Designing Data-Intensive Applications_ lost its length to a slow disk (2026-12-23).
- Every figure of a book on the reader's screen is in the book's own unit, the chapter's too (`chapterPlace`: footer and table of contents; the chapter one stayed in characters until the user saw "33351 / 61552 C" beside words, 2026-12-24).
- In a series' length, books without one never add a unit of their own (`formatGroupLength`).
- The English store links still follow the library (`englishLibrary` in the answers), on purpose: they were left as they were.
- **A book's broken CSS never stops it opening** (2026-12-25; `functions/css-parser/css-parser.ts`). The parser used to throw, and the book stayed blank. It now leaves out what a browser leaves out (a bad declaration alone; after an extra `}` the next rule too) and keeps the rest; the messages are in `stylesheet.errors`. A book's CSS files are stored joined, so an extra `}` right before `@charset` ended the file before it and costs no rule. The recovery runs only where it used to throw: a style sheet that was read before is read to exactly the same tree (compared on every English book and a random sample of the Japanese ones). Keep it that way.
- **A book's CSS is read once per opening, and the parser adds to its lists, never copies them** (2026-12-25; `load-book-data.ts` hands one tree to `formatStyleSheet` and `ownParagraphRules`, which both leave it as it is). Some Japanese books have 4 to 5 MB of CSS, up to 60,000 rules: copying the list after every rule made them take 4 to 8 s to open in the built app on the PC, now about 1 s.
