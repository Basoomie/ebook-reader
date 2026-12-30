# ッツ Reader GPU worker (WP16, WP17)

A small program for the PC with the GPU. It asks the reader's server for jobs and runs them in Docker Desktop with the GPU:

- **Make subtitles on the PC** (WP16): downloads the book's EPUB and its linked audio file into a temporary folder, runs SubPlz, uploads the `.srt`, and deletes the temporary folder. The server saves the subtitles in `japanese-srt/_generated/` and links them to the book.
- **Make an audiobook on the PC** (WP17), its **Preview**, and **Describe a voice**: runs the TTS program (Irodori-TTS, see [TTS program](#tts-program-wp17)) on the book's text, which the server sends chapter by chapter. Each finished chapter is uploaded at once; the server puts the book together (an `.m4b` with one chapter per book chapter and an `.srt` with the exact timings) in `japanese-generated/<Author>/<Title>/` and links both to the book.
- **Sentence audio for Anki** (Season 2 Phase 12, worker 1.1.2): for a book without an audiobook, Enrich's sentence is read by the same TTS program; the sentences waiting for one book are read in one run (each is one "chapter"), so the model is loaded once for all of them. The server takes them before other waiting jobs, and a running audiobook stops after its current chapter to let them in, then continues. An older worker never asks for them, so it needs `install-local` again (no `build-tts`: the TTS image is unchanged).
- **Read aloud** (Season 2 Phase 12 session 3, worker 1.2.0, TTS image 2): the reader's read-aloud is read by the voice kept loaded (see [TTS program](#tts-program-wp17)), a few sentences at a time, as the reader asks for them. Updating to 1.2.0 needs `install-local` and `build-tts` (step 8) in each Windows account.
- **Narration and dialogue voices** (Season 2 Phase 12 session 4, worker 1.3.0, TTS image 3): when a book's PC voice has a dialogue voice, the server sends a sentence with dialogue in runs, each naming its voice; the TTS program reads each run with that voice's clip and seed (both voices in the same batches, the model loaded once) and joins a sentence's runs with a short pause, keeping one timing per sentence. The server gives two-voice work only to 1.3.0 or later; an older worker keeps reading one-voice work. Updating needs `install-local` and `build-tts` (step 8) in each Windows account.
- **Per-character voices** (Season 2 Phase 12 session 5, worker 1.4.0): "Find who speaks each quote" on a book's page runs a speaker model (a GGUF file from the reader's list in **Settings > Audiobooks**; Gemma 4 26B A4B to start) in llama.cpp's server, listening on 127.0.0.1 only. Since 1.11.0 it runs directly on Windows, not in Docker: below normal priority, leaving graphics memory other programs really need, and it waits or steps aside while the PC is full (the book page says so) and continues by itself. The server sends the requests one at a time and keeps each answer, so a job that makes way (Pause, read-aloud, sentence audio) continues later where it was. Updating needs `install-local`, and `pull-speakers` (step 10) once per PC; an older worker never asks for speaker jobs.

- **Voices for other languages** (worker 1.8.0): books in English are read by a second program (audio.cpp, image `ttsu-voices:2`; see [Voices for other languages](#voices-for-other-languages-180)); Japanese books keep the program above, unchanged. The server gives a book in another language only to 1.8.0 or later. It also writes down what is said in a new voice clip in such a language (SubPlz's recognition).

The worker only asks for the kinds of job whose program is on this PC: without the TTS program it still makes subtitles, and the other way round.

SubPlz runs like a manual run:

```
docker run --rm --gpus all --name ttsu-subplz-<job> -v C:\ttsu-worker\work\job-<job>:/sync -v C:\Data\Japanese\Books\SyncCache:/config kanjieater/subplz@sha256:58cddc13… sync -d /sync/book
```

The job folder uses plain names (`book\book.epub`, `book\audio-<key>.m4b`), because the real book and audio names have spaces and Japanese characters. `--name` lets "Stop" kill that one container. The cache folder is mounted at `/config`, not `/SyncCache` as in older SubPlz instructions: current SubPlz images keep their models, logs and job files under `/config` and stop at once when it isn't writable. SubPlz creates `cache`, `logs` and `jobs` folders inside the cache folder.

SubPlz also keeps every chapter's transcript in `cache` as `<audio file name>.<chapter>.<model>.subs` and reuses it whenever a file of that name comes again. So `<key>` is made from the real audio file's name and size: each audiobook gets its own name, and a retry of the same audiobook reuses its own transcripts. Worker 1.1.0 and older named every audio `audio.m4b`, so a book got the transcripts of the book before it. The `audio.m4b.*.subs` files they left in `cache` are never read again and can be deleted.

For books that are not Japanese the container may use `recognitionMemoryGB` (6). SubPlz prepares a chapter in one piece, so since 1.12.0 a chapter too long for that is cut in the worker's copy of the audio, in a pause (the file name gets `-<n>parts`), and when SubPlz is stopped for memory after saving chapters it is started again and goes on after them. Japanese books run as before.

The SubPlz image is pinned by digest: `kanjieater/subplz@sha256:58cddc13c51789d65edb2b81ef47b2dd76613e54f9c4726cc96d94f2aff7b310`. That digest is `kanjieater/subplz:latest` as published on 2025-10-24. It changes only on purpose (`image` in `config.json`).

## Set up on the PC

The worker works in whichever Windows account you are signed in to. Docker Desktop and the start at sign-in are per account, so steps 1–3 and 7 are done **in each account** that should run it. Steps 4–6 are done once: `C:\ttsu-worker` is shared by all accounts. If two accounts are signed in at the same time, only the first one's worker runs; the other takes over within half a minute when that account signs out.

1. **Docker Desktop.** Open Settings > General. Turn on **Start Docker Desktop when you sign in**, and turn on **Use the WSL 2 based engine** (the Hyper-V engine can't use the GPU and is limited to its own small memory setting). The NVIDIA driver that is already installed gives WSL2 the GPU, so nothing else is needed: no CUDA toolkit and no Python on Windows.
2. **Pull the SubPlz image** (several GB):
   ```
   docker pull kanjieater/subplz@sha256:58cddc13c51789d65edb2b81ef47b2dd76613e54f9c4726cc96d94f2aff7b310
   ```
3. **Check the GPU.** This should print `True`:
   ```
   docker run --rm --gpus all --entrypoint python kanjieater/subplz@sha256:58cddc13c51789d65edb2b81ef47b2dd76613e54f9c4726cc96d94f2aff7b310 -c "import torch; print(torch.cuda.is_available())"
   ```
4. **Make a worker token on the NAS** (Unraid terminal) and copy the `ttsu_…` line it prints:
   ```
   docker exec ttsu-storage node dist/cli.js token worker "PC GPU worker"
   ```
   This token works only for the worker's own routes, not as a device.
5. **Install the worker.** From the repository folder on the PC:
   ```
   npx -y pnpm@9.15.9 --filter ttsu-gpu-worker run install-local
   ```
   This creates `C:\ttsu-worker\` (`app\`, `config.json`, `config.example.json`, `start-hidden.vbs`). Open `C:\ttsu-worker\config.json` and put in the server address (`http://192.168.1.5:3081`) and the token. Running it again later updates `app\` and keeps your `config.json`; a running worker finishes its job and starts again as the new version by itself (1.13.0). Never stop or start it for an update.
6. **Test it:**
   ```
   node C:\ttsu-worker\app\main.js check
   ```
   Every line should say `OK`.
7. **Start it at sign-in** (in each account; PowerShell, no admin needed). This puts a shortcut in that account's Startup folder:

   ```
   $s = (New-Object -ComObject WScript.Shell).CreateShortcut("$([Environment]::GetFolderPath('Startup'))\ttsu GPU worker.lnk"); $s.TargetPath = 'wscript.exe'; $s.Arguments = '"C:\ttsu-worker\start-hidden.vbs"'; $s.Save()
   ```

   It runs from the next sign-in on. To stop starting it, delete `ttsu GPU worker` from the Startup folder (Win+R, `shell:startup`).

   The shortcut starts the **launcher** (`app\launcher.js`, 1.13.0), a small program that stays on while you are signed in and keeps the worker running: it starts it again after a crash (after 5, 30, 180 and 600 seconds; after `maxCrashes` in a row it leaves it off and the reader says why), after an update, and on **Settings > Audiobooks > Restart** in the reader, also when the worker hangs. It refuses to start inside the Claude app, because everything started there ends when that app updates (2026-12-28: Anki's sentence audio waited two days).

If the worker can't reach the NAS while NordVPN is connected, turn on NordVPN's setting that allows the local network (LAN discovery).

## TTS program (WP17)

Audiobooks are read by the TTS program, an image built on this PC from `app\tts\` (Irodori-TTS pinned to commit `3822056`, PyTorch 2.10 with CUDA 12.8, SudachiPy for kanji readings). It runs like this:

```
docker run --rm --gpus all --name ttsu-tts-<job> -v C:\ttsu-worker\work\job-<job>:/work -v C:\Data\LLM\Models\ttsu-reader-tts:/models -e HF_HOME=/models/.shared -e HF_HUB_DISABLE_SYMLINKS=1 ttsu-irodori:3 run --job /work/job.json
```

**The voice kept loaded (1.2.0, Season 2 Phase 12 session 3).** Read-aloud in the reader and Enrich's sentence clips use one long-lived container of the same program instead, which loads the model once (1–2 minutes) and then reads a few sentences in seconds:

```
docker run --rm -i --gpus all --name ttsu-tts-live -v C:\ttsu-worker\work\live:/work -v C:\Data\LLM\Models\ttsu-reader-tts:/models -e HF_HOME=/models/.shared -e HF_HUB_DISABLE_SYMLINKS=1 ttsu-irodori:3 serve
```

It stays loaded for **Settings > Audiobooks > Keep the voice loaded** (default 10 minutes) after read-aloud's or a clip's last use, also when an audiobook or subtitle job waits; those start when the time is up. The worker lets it go then, on Pause, and before any other job. While read-aloud plays, a running audiobook, preview or voice sample is stopped at once and goes back to the queue (no try used); a running subtitle job finishes first.

Set up, after the steps above:

8. **Build the TTS program** (in **each** Windows account, because Docker Desktop keeps images per account; about 10 minutes and 9.4 GB the first time):
   ```
   node C:\ttsu-worker\app\main.js build-tts
   ```
   Then `node C:\ttsu-worker\app\main.js check` should also say `OK  TTS program on the PC`, `OK  GPU visible to the TTS program` and `OK  Models folder`.
9. **Nothing else.** The models folder `C:\Data\LLM\Models\ttsu-reader-tts` is made by the worker and shared by every Windows account (it inherits the "Authenticated Users: Modify" permission of `C:\Data\LLM\Models`). Each model is downloaded once, the first time a book, preview or described voice uses it: `<owner>--<name>/<version>/` per model (Irodori v4.1 Small about 2.9 GB), plus `.shared` (about 0.5 GB of parts every model uses). A model removed in **Settings > Audiobooks > Models on the PC** has its folder deleted by the worker.
10. **Download the speaker program** (once per PC, shared by its Windows accounts; about 630 MB, into `C:\Data\LLM\Models\ttsu-reader-speakers\_program`):

```
node C:\ttsu-worker\app\main.js pull-speakers
```

Then `check` should also say `OK  Speaker program on the PC`, `OK  GPU visible to the speaker program` and `OK  Speaker models folder`. A speaker model is downloaded the first time a book uses it, into `C:\Data\LLM\Models\ttsu-reader-speakers\<owner>--<repo>\<version>\` (Gemma 4 26B A4B: 13.6 GB), and its sha256 is checked once. It leaves 3 GB of the graphics memory that is really free when it starts to other programs (`speakerGpuMarginMiB` in `config.json`), and takes turns with the voice: read-aloud and sentence audio go first.

The program's own files (`ttsu_tts.py`, `kana.py`) run from `C:\ttsu-worker\app\tts` since 1.13.1 (`-v C:\ttsu-worker\app\tts:/opt/ttsu:ro` in both commands above), so a change to them needs only the worker's update. When the graphics card has no room for the voice sample, it is converted on the processor (about 15 seconds for a 50-second sample, once per loading) and `logs\worker.log` says so.

After a worker update that changes `tts\Dockerfile` (the image tag in `TTS_IMAGE` changes, e.g. `ttsu-irodori:3`), run step 8 again in each account; until then `check` and Settings say the TTS program is missing, and subtitle jobs keep working.

Speed on the RTX 4070 (measured): Irodori v4.1 Small reads about 7 times faster than real time, so a 10-hour audiobook takes about an hour and a half; the first chapter of a job waits 1–2 minutes while the model loads. The desktop's other programs share the GPU's memory; a model call that runs out of memory is retried in smaller batches (`ttsBatchSize`).

## Voices for other languages (1.8.0)

Qwen3 TTS 1.7B, OmniVoice and Higgs Audio v3 read English. They run in an image built on this PC from `app\voices\` (audio.cpp 0.9.9, pinned by digest), in **each** Windows account (an 8 GB download the first time):

```
node C:\ttsu-worker\app\main.js build-voices
```

Then `check` should also say `OK  Other languages' voices on the PC`. It takes the same commands and files as the Japanese program (`run`, `serve`, `check`), so everything about jobs, the voice kept loaded, Pause and Stop is the same. What differs:

- A model is one file, downloaded into `ttsModelsDir` the first time it is used and copied into the Docker volume `ttsu-voice-models`: from a Windows folder it loaded in 70 to 306 s, from the volume in seconds.
- A voice is always a clip with its words (**Settings > Audiobooks > Voices**). With a part of the words missing a model speaks on without end or skips text.
- So every sentence's length is checked: too long or too short for its letters is read again with another seed, and after 3 tries the job stops and names the sentence.
- After an update that changes `voices\` (the tag in `VOICES_IMAGE`), run `build-voices` again in each account.

## Using it

- Use **Settings > Audiobooks > Subtitles made on the PC** in the reader to see whether the worker is online, any problem it reports (for example "Docker Desktop is not running"), and the waiting and running jobs. The **Pause** switch is also there. A paused worker takes no new job; a running subtitle job finishes unless you stop it, and an audiobook stops after its current chapter and continues later with the next one.
- Jobs wait on the server while the PC is off. If the PC goes off in the middle of a job, the job goes back to the queue after two minutes and is tried again (up to 3 times); an audiobook keeps the chapters it finished, and going back to the queue after a new chapter doesn't count as a try.
- **Voices** (Settings > Audiobooks > Voices) and **Models on the PC** are stored on the server. Your own recording needs the confirmation that it is your voice or its owner agreed (the models' terms forbid copying a voice without consent).
- The log is `C:\ttsu-worker\logs\worker.log`.
- The first job downloads SubPlz's model into the cache folder, so it takes longer.

## Page reading program (manga part E)

The text of picture books (manga and pages of text) is read by two images built on this PC from `app\ocr\` (`node C:\ttsu-worker\app\main.js build-ocr`, in each Windows account): `ttsu-ocr:4` (mokuro, Qwen3-VL-8B, PaddleOCR-VL; the graphics card) and `ttsu-ocr-ndlocr:4` (NDLOCR-Lite; the processor only). The models are in `C:\Data\LLM\Models\ttsu-reader-ocr` (shared by every account) and, because they load in a minute or more from a Windows folder and in seconds from Docker's own disk, copied into the Docker volume `ttsu-ocr-models` (per account):

```
node C:\ttsu-worker\app\main.js ocr-models
```

It copies Qwen3-VL-8B (only when the volume has none), PaddleOCR-VL, manga-ocr and the text detector, checks every file byte for byte, and leaves a copy already there alone. `check` then says `OK  Page reading models in the fast volume`. Without a copy a model loads from the folder (slower, the same text).

1.5.4 (measured on 6 real manga, every page's text the same): each manga's pages are read by two manga-ocr readers at once (`ocrMokuroReaders`), and while a manga is read the server may hand out a book of text pages to read beside it on the processor (the reader's OCR settings, `scansBesideManga`).

1.10.2: "Text from the pages" also reads a book whose page pictures are backgrounds (it asks the server for the pictures of the reader's own page list and reads the ones its own listing missed). Needs the server of the same day; with an older server it reads as before. Install and restart only, no `build-ocr`.

1.10.1: a manga whose pages one script draws (Open Manga Format: its second package lists the pictures) can be read by "Text from the pages". The job now runs the page listing installed beside the program (`app\ocr\pages.py`), so this update needs only the install and a restart, no `build-ocr`.

1.10.0: voices described in words for other languages than Japanese, and voice models added in Settings > Audiobooks (each
is downloaded and tested with one sentence first). Needs the image `ttsu-voices:2`: run `build-voices` once.

1.9.0: the Discord status can show the book's cover (**Show the book's cover** there, off until switched on).

1.7.0: the worker also hands the Discord status to Discord's app on this PC (the reader's **Settings > Notifications > Discord status**, off until switched on there). Nothing to set here; it runs beside the jobs and never holds one.

## Settings (`config.json`)

| Key                      | Default                                   | Meaning                                                          |
| ------------------------ | ----------------------------------------- | ---------------------------------------------------------------- |
| serverUrl                | (required)                                | The storage server, e.g. `http://192.168.1.5:3081`               |
| token                    | (required)                                | The worker token from step 4                                     |
| cacheDir                 | `C:\Data\Japanese\Books\SyncCache`        | SubPlz's model cache, mounted at `/config`                       |
| workDir                  | `C:\ttsu-worker\work`                     | Temporary job folders; plain ASCII, no spaces                    |
| logDir                   | `C:\ttsu-worker\logs`                     | `worker.log`, rotated to `worker.log.1`                          |
| image                    | the pinned digest above                   | The SubPlz image                                                 |
| maxCrashes               | 5                                         | The launcher gives up after this many crashes in a row           |
| maxRunHours              | 8                                         | SubPlz is stopped after this long                                |
| minFreeGB                | 5                                         | Free space kept on the work folder's drive besides the job       |
| logMaxMB                 | 5                                         | Log size before it is rotated                                    |
| reportSeconds            | 10                                        | How often a running job reports to the server                    |
| ttsImage                 | `ttsu-irodori:3`                          | The TTS program's image (built by `build-tts`)                   |
| ttsModelsDir             | `C:\Data\LLM\Models\ttsu-reader-tts`      | TTS models, shared by every Windows account                      |
| ttsBatchSize             | 8                                         | Sentences per model call (more is faster, needs more GPU memory) |
| voicesImage              | `ttsu-voices:2`                           | The program for other languages' voices (`build-voices`)         |
| voicesFastVolume         | `ttsu-voice-models`                       | Docker volume with those models' copies                          |
| ocrModelsDir             | `C:\Data\LLM\Models\ttsu-reader-ocr`      | Page reading models, shared by every Windows account             |
| ocrFastVolume            | `ttsu-ocr-models`                         | Docker volume with the models' copies (`ocr-models`)             |
| ocrStepMaxMinutes        | 60                                        | A page reading step that shows no progress for this long stops   |
| ndlocrCpus               | 8                                         | Processor cores NDLOCR-Lite may use                              |
| ocrMokuroReaders         | 2                                         | manga-ocr readers on one book's pages at once (~0.9 GB GPU each) |
| ttsChapterMaxMinutes     | 120                                       | A TTS run that shows no progress for this long is stopped        |
| ttsPrecision             | `bf16`                                    | Model precision on the GPU (`bf16` or `fp32`)                    |
| idleWaitSeconds          | 25                                        | An idle check-in waits this long on the server for work (1.2.0)  |
| liveReadMaxSeconds       | 120                                       | A read-aloud batch not read in this long stops the voice process |
| speakerModelsDir         | `C:\Data\LLM\Models\ttsu-reader-speakers` | Speaker models (GGUF files), shared by every Windows account     |
| speakerPort              | 8791                                      | The local port of the speaker program (127.0.0.1 only)           |
| speakerLoadMaxMinutes    | 30                                        | Loading the speaker model may take this long                     |
| speakerRequestMaxMinutes | 10                                        | One request to the speaker model may take this long              |
| speakerGpuMarginMiB      | 3072                                      | Graphics memory the speaker model leaves free for other programs |
| speakerThreads           | 8                                         | Processor threads of the speaker model (below normal priority)   |
| speakerMemoryMaxPercent  | 89                                        | Above this share of the PC's memory it waits or steps aside      |
| speakerMemoryFreeMiB     | 8192                                      | Real memory it leaves free for other programs, or steps aside    |

## Development

- `npx -y pnpm@9.15.9 --filter ttsu-gpu-worker build` compiles `src/` to `dist/` (Node 22 built-ins only, no dependencies).
- The tests are in the storage server, because they run the worker against a real server: `apps/storage-server/tests/wp16-worker.test.ts` and `wp17-worker.test.ts`. They use a fake `docker` (`tests/fixtures/wp16/fake-docker.cjs`, `tests/fixtures/wp17/fake-tts-docker.cjs`).
- `tts/`: the TTS program (`Dockerfile`, `ttsu_tts.py`, `kana.py`). `ttsu_tts.py sample --spec` made the model-choice samples (step A); `run --job` is what the worker runs for a job; `serve` is the voice kept loaded (requests on stdin, see `cmd_serve`). `voices/`: the same for other languages (`ttsu_voices.py`).
