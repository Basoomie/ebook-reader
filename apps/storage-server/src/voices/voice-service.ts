/**
 * WP17: voice presets (decided with the user, 2026-11-12). A preset is a named reference
 * clip the TTS model copies:
 * - 'clip': the user's own recording. Uploading needs the consent confirmation (the model
 *   card forbids cloning a voice without its owner's consent).
 * - 'design': a voice made on the PC from a written description ("Describe a voice") and
 *   kept by the user; its sample is the fixed reference, so a whole book keeps one voice.
 * Each voice has the language spoken in its clip. The voices of other languages than Japanese copy
 * a clip only together with its words (`words`): the PC writes them down when it is idle
 * (`wordless`, `heard`), and the user can correct them.
 * Every clip is converted to 48 kHz mono WAV with ffmpeg and must be voiceClipMinSeconds..
 * voiceClipMaxSeconds long. Files live in DATA_DIR/.uploads/voices (voice-store.ts).
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import type { TtsConfig } from '../config';
import { canDo, languageLabel } from '../audio/book-language';
import { probeFile, runTool } from '../audio/tool-run';
import { VoiceStore } from './voice-store';

export interface Voice {
  id: string;
  name: string;
  kind: 'clip' | 'design';
  description: string | null;
  modelSource: string | null;
  seed: number | null;
  clipSeconds: number;
  size: number;
  sha256: string;
  consentAt: number | null;
  createdAt: number;
  /** The language spoken in the clip. */
  language: string;
  /** What is said in the clip (null: not written down), whether the PC should, why it couldn't. */
  words: string | null;
  wordsWanted: boolean;
  wordsError: string | null;
}

interface VoiceRow {
  id: string;
  user_id: string;
  name: string;
  kind: 'clip' | 'design';
  description: string | null;
  model_source: string | null;
  seed: number | null;
  clip_seconds: number;
  size: number;
  sha256: string;
  consent_at: number | null;
  created_at: number;
  language: string;
  words: string | null;
  words_wanted: number;
  words_error: string | null;
}

const toVoice = (r: VoiceRow): Voice => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  description: r.description,
  modelSource: r.model_source,
  seed: r.seed,
  clipSeconds: r.clip_seconds,
  size: r.size,
  sha256: r.sha256,
  consentAt: r.consent_at,
  createdAt: r.created_at,
  language: r.language,
  words: r.words,
  wordsWanted: r.words_wanted === 1,
  wordsError: r.words_error,
});

/** Most characters of a clip's words (two minutes of fast speech). */
const MAX_WORDS = 4000;

export class VoiceRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface VoiceServiceOptions {
  db: Database.Database;
  store: VoiceStore;
  config: TtsConfig;
  ffmpegPath: string;
  ffprobePath: string;
  now?: () => number;
  log?: (message: string) => void;
}

export function parseVoiceName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (name === '' || name.length > 60) {
    throw new VoiceRequestError(
      400,
      'invalid_name',
      'Give the voice a name (at most 60 characters)',
    );
  }
  return name;
}

export function parseVoiceLanguage(raw: unknown): string {
  if (typeof raw !== 'string' || !canDo(raw, 'tts')) {
    throw new VoiceRequestError(400, 'invalid_language', 'Choose the language spoken in the clip');
  }
  return raw;
}

function parseWords(raw: unknown): string {
  const words = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!words || words.length > MAX_WORDS) {
    throw new VoiceRequestError(
      400,
      'invalid_words',
      `Type what is said in the clip (at most ${MAX_WORDS.toLocaleString('en-US')} characters)`,
    );
  }
  return words;
}

export class VoiceService {
  readonly store: VoiceStore;
  readonly config: TtsConfig;
  private readonly db: Database.Database;
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(opts: VoiceServiceOptions) {
    this.db = opts.db;
    this.store = opts.store;
    this.config = opts.config;
    this.ffmpegPath = opts.ffmpegPath;
    this.ffprobePath = opts.ffprobePath;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? console.log;
  }

  list(userId: string): Voice[] {
    return (
      this.db
        .prepare('SELECT * FROM tts_voices WHERE user_id = ? ORDER BY created_at, id')
        .all(userId) as VoiceRow[]
    ).map(toVoice);
  }

  get(userId: string, id: string): Voice | null {
    const row = this.db
      .prepare('SELECT * FROM tts_voices WHERE id = ? AND user_id = ?')
      .get(id, userId) as VoiceRow | undefined;
    return row ? toVoice(row) : null;
  }

  /** Any user's voice by id (the worker reads the clip of its job's voice). */
  byId(id: string): Voice | null {
    const row = this.db.prepare('SELECT * FROM tts_voices WHERE id = ?').get(id) as
      | VoiceRow
      | undefined;
    return row ? toVoice(row) : null;
  }

  private checkNameFree(userId: string, name: string, except = ''): void {
    const taken = this.db
      .prepare('SELECT 1 FROM tts_voices WHERE user_id = ? AND lower(name) = lower(?) AND id <> ?')
      .get(userId, name, except);
    if (taken)
      throw new VoiceRequestError(409, 'name_taken', 'A voice with this name exists already');
  }

  /**
   * Converts any audio file to the preset's WAV (in the store's temp area) and checks its
   * length. Returns the temp WAV and its length; the caller commits or discards it.
   */
  private async convert(input: string): Promise<{ wav: string; seconds: number }> {
    const wav = this.store.tempPath('wav');
    try {
      await runTool(
        this.ffmpegPath,
        [
          '-hide_banner',
          '-nostdin',
          '-v',
          'error',
          '-i',
          input,
          '-map',
          '0:a:0',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '48000',
          '-c:a',
          'pcm_s16le',
          '-f',
          'wav',
          wav,
        ],
        { timeoutMs: 120_000 },
      );
    } catch {
      await this.store.discard(wav);
      throw new VoiceRequestError(400, 'not_audio', "This file couldn't be read as audio");
    }
    let seconds: number;
    try {
      seconds = (await probeFile(this.ffprobePath, wav)).duration;
    } catch {
      seconds = NaN;
    }
    const { voiceClipMinSeconds: min, voiceClipMaxSeconds: max } = this.config;
    if (!Number.isFinite(seconds) || seconds < min || seconds > max) {
      await this.store.discard(wav);
      throw new VoiceRequestError(
        400,
        'bad_length',
        Number.isFinite(seconds)
          ? `The clip is ${Math.round(seconds)} s long; use ${min}–${max} s (about 30 s works well)`
          : "This file couldn't be read as audio",
      );
    }
    return { wav, seconds };
  }

  private async insert(
    userId: string,
    fields: Omit<
      Voice,
      | 'id'
      | 'clipSeconds'
      | 'size'
      | 'sha256'
      | 'createdAt'
      | 'words'
      | 'wordsWanted'
      | 'wordsError'
    >,
    wav: string,
    seconds: number,
  ): Promise<Voice> {
    const id = randomUUID();
    let committed: { relative: string; size: number; sha256: string };
    try {
      committed = await this.store.commit(wav, id);
    } catch (err) {
      await this.store.discard(wav);
      throw err;
    }
    try {
      this.db
        .prepare(
          `INSERT INTO tts_voices (id, user_id, name, kind, description, model_source, seed,
             clip_seconds, size, sha256, consent_at, created_at, language, words_wanted)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          userId,
          fields.name,
          fields.kind,
          fields.description,
          fields.modelSource,
          fields.seed,
          seconds,
          committed.size,
          committed.sha256,
          fields.consentAt,
          this.now(),
          fields.language,
          fields.language === 'ja' ? 0 : 1,
        );
    } catch (err) {
      await this.store.remove(id).catch(() => undefined);
      throw err;
    }
    this.log(`Voices: added "${fields.name}" (${fields.kind}, ${seconds.toFixed(1)} s)`);
    return this.get(userId, id)!;
  }

  /** The user's own clip (`upload` is a temp file of the store, removed here). */
  async addClip(
    userId: string,
    upload: string,
    input: { name?: unknown; consent?: unknown; language?: unknown },
  ): Promise<Voice> {
    try {
      const name = parseVoiceName(input.name);
      if (input.consent !== true) {
        throw new VoiceRequestError(
          400,
          'consent_required',
          'Confirm that this is your own voice or that its owner agreed',
        );
      }
      const language = input.language === undefined ? 'ja' : parseVoiceLanguage(input.language);
      this.checkNameFree(userId, name);
      const { wav, seconds } = await this.convert(upload);
      return await this.insert(
        userId,
        {
          name,
          kind: 'clip',
          description: null,
          modelSource: null,
          seed: null,
          consentAt: this.now(),
          language,
        },
        wav,
        seconds,
      );
    } finally {
      await this.store.discard(upload);
    }
  }

  /** A described voice the user kept: `sample` is the PC's sample file (not removed here). */
  async addDesign(
    userId: string,
    sample: string,
    input: {
      name: string;
      description: string;
      modelSource: string;
      seed: number;
      language: string;
      words: string | null;
    },
  ): Promise<Voice> {
    const name = parseVoiceName(input.name);
    this.checkNameFree(userId, name);
    const { wav, seconds } = await this.convert(sample);
    const voice = await this.insert(
      userId,
      {
        name,
        kind: 'design',
        description: input.description,
        modelSource: input.modelSource,
        seed: input.seed,
        consentAt: null,
        language: input.language,
      },
      wav,
      seconds,
    );
    return input.language !== 'ja' && input.words
      ? this.setWords(userId, voice.id, input.words)!
      : voice;
  }

  /**
   * Edits a voice: its name, its language and its clip's words, all or none. A new language
   * without new words has them written down again (the PC listened for another language).
   * A default voice keeps its language: another default is chosen first.
   */
  edit(
    userId: string,
    id: string,
    input: { name?: unknown; language?: unknown; words?: unknown },
  ): Voice | null {
    const voice = this.get(userId, id);
    if (!voice) return null;
    const name = input.name === undefined ? voice.name : parseVoiceName(input.name);
    const language =
      input.language === undefined ? voice.language : parseVoiceLanguage(input.language);
    if (name !== voice.name) this.checkNameFree(userId, name, id);
    const moved = language !== voice.language;
    if (moved && this.isDefault(userId, id, voice.language)) {
      const was = languageLabel(voice.language);
      throw new VoiceRequestError(
        409,
        'default_voice',
        `"${voice.name}" is a default voice for ${was}: choose another one under Default voice per language first`,
      );
    }
    return this.db.transaction(() => {
      this.db
        .prepare('UPDATE tts_voices SET name = ?, language = ? WHERE id = ?')
        .run(name, language, id);
      if (input.words !== undefined) return this.setWords(userId, id, input.words);
      if (moved)
        this.db
          .prepare(
            'UPDATE tts_voices SET words = NULL, words_error = NULL, words_wanted = ? WHERE id = ?',
          )
          .run(language === 'ja' ? 0 : 1, id);
      return this.get(userId, id);
    })();
  }

  private isDefault(userId: string, id: string, language: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM tts_voice_choices WHERE user_id = ? AND book_id IS NULL AND language = ?
           AND ? IN (voice_id, dialogue_voice_id)`,
      )
      .get(userId, language, id);
  }

  /** Corrects a clip's words, or (null) asks the PC to write them down again. */
  setWords(userId: string, id: string, raw: unknown): Voice | null {
    if (!this.get(userId, id)) return null;
    const words = raw === null ? null : parseWords(raw);
    this.db
      .prepare(
        'UPDATE tts_voices SET words = ?, words_wanted = ?, words_error = NULL WHERE id = ? AND user_id = ?',
      )
      .run(words, words === null ? 1 : 0, id, userId);
    return this.get(userId, id);
  }

  /**
   * Why a voice can't be copied by a model that needs the clip's words, or null. A voice whose
   * words were never needed (a Japanese one) is put on the PC's list now.
   */
  wordsProblem(voice: Pick<Voice, 'id'>): { waiting: boolean; message: string } | null {
    const v = this.byId(voice.id);
    if (!v || v.words) return null;
    if (v.wordsError)
      return {
        waiting: false,
        message: `The PC couldn't write down what is said in the voice "${v.name}": type it in Settings > Audiobooks > Voices`,
      };
    if (!v.wordsWanted)
      this.db.prepare('UPDATE tts_voices SET words_wanted = 1 WHERE id = ?').run(v.id);
    return {
      waiting: true,
      message: `The PC first writes down what is said in the voice "${v.name}" (about a minute)`,
    };
  }

  /** The clips whose words the PC should write down, oldest first. */
  wordless(): Voice[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM tts_voices WHERE words_wanted = 1 AND words IS NULL AND words_error IS NULL
           ORDER BY created_at, id`,
        )
        .all() as VoiceRow[]
    ).map(toVoice);
  }

  /** What the PC heard in a clip, or why it couldn't. The user's own words are never replaced. */
  heard(id: string, input: { words?: unknown; error?: unknown }): boolean {
    let words: string | null = null;
    let error: string | null = null;
    try {
      if (input.words === undefined) throw new Error(String(input.error ?? 'no words'));
      words = parseWords(input.words);
    } catch (err) {
      error = (err as Error).message.slice(0, 300);
    }
    const saved = this.db
      .prepare(
        `UPDATE tts_voices SET words = ?, words_error = ?, words_wanted = 0
         WHERE id = ? AND words IS NULL AND words_wanted = 1`,
      )
      .run(words, error, id).changes;
    if (saved) this.log(`Voices: words of a clip ${words ? 'written down' : `failed: ${error}`}`);
    return saved > 0;
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const voice = this.get(userId, id);
    if (!voice) return false;
    this.db.prepare('DELETE FROM tts_voices WHERE id = ? AND user_id = ?').run(id, userId);
    await this.store.remove(id).catch((err) => this.log(`Voices: could not remove a clip: ${err}`));
    this.log(`Voices: removed "${voice.name}"`);
    return true;
  }

  clipRelative(id: string): string {
    return VoiceStore.clipPath(id);
  }

  /** At start: the store's temp files go; a clip whose row is gone is removed. */
  async start(): Promise<void> {
    this.store.init();
    let names: string[] = [];
    try {
      names = await fs.readdir(this.store.root);
    } catch {
      return;
    }
    const known = new Set(
      (this.db.prepare('SELECT id FROM tts_voices').all() as { id: string }[]).map((r) => r.id),
    );
    for (const name of names) {
      if (/^[0-9a-f-]{36}$/.test(name) && !known.has(name)) {
        await this.store.remove(name).catch(() => undefined);
      }
    }
  }
}
