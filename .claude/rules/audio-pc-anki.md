---
paths:
  - 'apps/storage-server/src/audio/**'
  - 'apps/storage-server/src/voices/**'
  - 'apps/gpu-worker/**'
  - 'apps/web/src/lib/anki/**'
  - 'apps/web/src/lib/whispersync/**'
  - 'apps/web/src/lib/audio/**'
  - 'apps/web/src/lib/components/audio/**'
  - 'apps/web/src/routes/open/**'
  - 'apps/web/src/lib/server/epub/**'
---

# Phase 5: audiobooks from the server, whispersync links, the PC's subtitles and audiobooks, Anki enrich

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

Phase 5 (done): WP15, WP15f, WP14, WP16 and WP17 are merged and deployed; the PC's TTS program is set up. Later fixes (search width folding, count/thumbnail file identity) took ttsu.db to schema v17. WP20a adds no ttsu.db migration (its data is in cleanup.db).

WP17 "Make an audiobook on the PC": the book's text comes from the reader's own import (`apps/web/src/lib/server/epub/book-script.ts` in the counter bundle; rebuild with `pnpm build:server-counter`), jobs share the WP16 queue (`apps/storage-server/src/audio/tts-jobs.ts`, `tts-routes.ts`, `tts-models.ts`, `src/voices/`), the PC runs the TTS program (`apps/gpu-worker/tts/`: Irodori-TTS in Docker, image `ttsu-irodori:<n>` built by `main.js build-tts`; models in the shared `C:\Data\LLM\Models\ttsu-reader-tts`). The model is chosen per book (list in Settings > Audiobooks), with a Preview. Results go through `audio-write.ts` into a new folder `japanese-generated/<Author>/<Title>[ (vN)]/` and are linked automatically.

WP16 "Make subtitles on the PC": the server's job queue (`apps/storage-server/src/audio/subtitle-jobs.ts`, `worker-routes.ts`; worker tokens `cli token worker` reach only `/api/v1/worker/*`), the PC worker `apps/gpu-worker` (Node, no dependencies; runs the pinned SubPlz image with Docker Desktop on the WSL 2 engine, cache folder mounted at `/config`; works in either of the user's two Windows accounts, one worker at a time), and the book page panel and Settings > Audiobooks section in the web app. Results go through `audio-write.ts` into `japanese-srt/_generated/` and are linked automatically.

Each book's own language (2026-12-23, `src/audio/book-language.ts`; a new language: follow `docs/design/adding-an-audiobook-language.md`): every audiobook feature asks `audioLanguage` (the mark, the tag unless the text proves another, the text, the setting; never the Calibre library). `AUDIO_LANGUAGES` says what each language can do; what it can't is refused by name with a link to set the language (`whyNot`, `assertReadable`: audiobook, Preview, sentence audio, read aloud, speakers), never run as Japanese. Recordings come from the folders of the libraries in that language (`suggestions`; other folders only for the very same title or volume, unless the text or the mark proves the language, `languageProven`); manga gets none, picture-only books only their own title. A library with no subtitle folder set uses `<audio folder>-srt`, made with its first file (`subtitleDir`).

English books, word by word (2026-12-23, `docs/design/audiobook-languages.md` 4e-4g): SubPlz's own pairing and whispersync's Match lose their place in English, so a book in English goes another way; Japanese books keep the exact command and Match it had (compared byte for byte on 11 books). On the server `subtitle-jobs.ts` reads the book in a child process before the job is handed out (`subtitle-text.ts`, one book at a time, `audio.tts.scriptTimeoutSeconds`; a book that can't be read fails its job with the reason, it never runs as Japanese), the worker runs `subplz gen --language en` (recognition only, container limit `recognitionMemoryGB`, 6), and the server puts the book's words into the file it saves (as heard when that fails). In the reader `matchBook` (`lib/word-pairing/match-book.ts`) picks `matchByWords` or whispersync's `matchSubtitles` by the book's language as the reader opened it (`openBookLanguage`); the stored spans, stamps, Reset and Match again are whispersync's. The pairing (`pair-words.ts`) never guesses: a line it can't find by its words, or by letters between two placed lines, stays unplaced. The server uses a bundle of it (`apps/storage-server/vendor/epub-subtitles.cjs`): after changing `lib/word-pairing/` or the EPUB import run `pnpm build:server-subtitles` in `apps/web` (a test fails otherwise). The reader's Match tab shows such a book two settings, "Words found %" (`ttu-whispersync-match-words-found`, 60) and "Warn below %" (`ttu-whispersync-match-warn-below`, 60, 0 = never), both per device, instead of whispersync's three; the server always puts words in at 60, so raising it hardly changes files the app made. Under 60 % of lines found ("Warn below %", always judged at 60 on the whole book; right pairs measured 82 % and up, wrong ones 35 % and less) `poorFit` is set and both Match screens warn before Save.

The sentence around a lookup (`anki/sentence.ts`) in a paragraph without any Japanese also ends at a full stop (not after an abbreviation or an initial) and may be 500 characters a side, not 200; any paragraph with Japanese is cut as before. Match by words never leaves a text of only spaces between two lines: `buildBookTextIndex` skips such text, so words would run together in search, notes and Enrich (2026-12-23, found with a real card).

TTS in other languages (2026-12-24, `docs/design/audiobook-languages.md` 7b; ttsu.db migration 49): models, voices, default voices and pronunciation fixes have a language (`tts_models` also an engine); everything from before is Japanese, and Japanese jobs, claims and scripts are byte for byte what they were (no `engine`, `language` or `words` field; 40 real books' scripts compared). English goes to the worker's second program (`apps/gpu-worker/voices/ttsu_voices.py`, audio.cpp, image `ttsu-voices:<n>`, worker 1.7.0 or later). It checks each sentence's length and reads it again when the length can't be right: a clip whose words are incomplete makes a model speak on without end or skip text (measured). A new clip's words are written down by the worker (SubPlz's recognition) and can be corrected. Sentences follow the one rule in `anki/sentence.ts` (`lib/audio/spaced-script.ts`, longest `TTS_MAX_SPACED_SENTENCE`, 400), dialogue is “ ”; `say-english.ts` puts capitals, brackets, web addresses and money into plain words for the voice only, never on screen or in subtitles. The default voice is per language in Settings > Audiobooks (`audio-default-voices`; Settings > Anki only links there), "Text-to-speech" in Settings > Setup says what is missing. Not for English: voices per character, described voices.

WP14 "Enrich last Anki card" lives in `apps/web/src/lib/anki/` (its own AnkiConnect client; whispersync's `anki.ts` and its Ctrl+E / Alt+E are unchanged), `routes/open` (card links `/open?book=<library id>&pos=<char>`) and the server's read-only `src/audio/clip-service.ts` (sentence audio, ffmpeg to stdout).

1. **WP15a** `wp15a-audio-index`: server only. Read-only audiobooks mount, folder and subtitle index, matcher, search, streaming.

2. **WP15b** `wp15b-audio-picker`: audio links, the confirmation picker on book details (never auto-link; separate subtitle step; "No audiobook"), Settings > Audiobooks (`/audiobooks` forwards there).

3. **WP15c** `wp15c-whispersync-links`: whispersync plays linked audio (single-file audiobooks only); its position, saved subtitles and saved match move off the old sync. Reset match applies on every device (decided with the user); otherwise match, re-match and reset are unchanged.

4. **WP15d dropped** (decided with the user 2026-11-11): the 3 old-sync books are finished, so their whispersync data is not moved and they are not linked. Their 3 `audio_*` copies (~1.3 GB) stay in the old-sync folder for the later cleanup with the rest of it.

5. **WP15e** `wp15e-remove-old-sync`: remove the old sync code and `/manage` (`/manage` redirects to `/library`); "Remove from this device" and a built-in "On this device" collection replace the Manager. The old sync's files on the NAS stay for a later cleanup. Also remove the empty "From the old sync" section of Settings > Audiobooks.

6. **WP15f** `wp15f-multi-file-audio`: links to one file of a folder, the per-file picker with a copies hint, "Merge into one file" (server ffmpeg job, one chapter per file, saved next to the originals, auto-linked; the subtitle step still asks), guarded write access.

Since WP15f the audiobooks mount is writable with guardrails (see "Multi-file audiobooks: WP15f decisions" and its implementation section): every write goes through `apps/storage-server/src/audio/audio-write.ts` (a test enforces this), create-new-files only, never overwrite/rename/delete existing files, limited to merged files in a book's folder, `japanese-srt/_generated/` and `japanese-generated/`. New destructive actions use `confirmDestructive` / `inline-confirm.svelte` with their text in `lib/confirm/confirm-copy.ts`.
