---
paths:
  - 'apps/web/src/lib/reader-language/**'
  - 'apps/web/src/lib/components/book-reader/appearance-*'
  - 'apps/web/src/lib/components/settings/settings-custom-theme.svelte'
  - 'apps/web/src/lib/components/settings/theme-set-note.svelte'
  - 'apps/web/src/lib/data/theme-option.ts'
  - 'apps/web/src/lib/data/appearance-effects.ts'
---

# Reading in several languages

Built in steps; only Japanese has settings of its own so far, so every book gets today's settings.

- **The reader takes its look settings from `lib/reader-language/book-look.ts`, never from the store** (a test fails otherwise). Each one follows the open book's language. The Settings pages and copying between devices use the store: the device's own values.
- **A theme's font, second font and size are laid over the own values while it is the active theme, and never written into them** (`theme-look.ts`; the user, 2026-12-22: "Colours, plus an optional font and size per language, used only while the theme is on"). They are changed only in the theme: the Appearance panel and Settings lock exactly those and show "Set by theme X" with Edit theme. E-ink mode sets the theme aside, font and size too.
- Stored: Japanese's values are the theme's own fields, as before languages; other languages' are in `languages.<code>`. The theme editor shows one set per entry of `LOOK_LANGUAGES` and keeps what it doesn't show.
- Code that reads a look setting by its storage key (whispersync's copied subtitle font) uses `storedLook(key)`, which includes the theme.
- A deleted server font is taken out of the themes that name it (`withoutFont`), as out of the device's own setting.
- A book's language never comes from its Calibre library, and is never guessed (`text-language.ts`: what the text proves).
