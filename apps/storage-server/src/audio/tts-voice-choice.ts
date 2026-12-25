/**
 * Season 2 Phase 12: the voice and model the PC reads with (decided with the user,
 * 2026-11-14/15). One choice for every book (Settings > Audiobooks, "Default voice per language";
 * none = off) and an optional one per book (the book page's Audiobook section). Enrich's
 * sentence audio for a book without an audiobook uses the book's choice, else the global
 * one; "Make an audiobook on the PC" starts from the same choice.
 *
 * The choice for every book is one per language (migration 49): a book uses its language's.
 *
 * Stored in ttsu.db (tts_voice_choices) like the pronunciation fixes: every device sees the
 * same choice, and changing it needs the server, which the PC voices need anyway.
 *
 * Session 4 (decided with the user, 2026-11-16): a choice can name a second voice for the
 * dialogue (`dialogueVoiceId`; null = the same voice reads everything). Audiobooks (as where
 * the panel starts), read-aloud and Enrich's clips all use it.
 */
import { audioLanguage, languageLabel, voiceLanguages, whyNot } from './book-language';
import type Database from 'better-sqlite3';
import type { VoiceService, Voice } from '../voices/voice-service';
import { JobRequestError } from './subtitle-jobs';
import type { TtsModel, TtsModelService } from './tts-models';

export interface VoiceChoice {
  voiceId: string;
  /** The voice for dialogue, or null (the same voice reads everything). */
  dialogueVoiceId: string | null;
  modelId: number;
  updatedAt: number;
}

/** A choice with what it names now (null when the voice or the model is gone). */
export interface ChoiceView extends VoiceChoice {
  voiceName: string | null;
  dialogueVoiceName: string | null;
  modelLabel: string | null;
  /** Why it can't be used now (the voice deleted, the model removed or can't copy a voice). */
  problem: string | null;
}

export interface BookChoices {
  book: ChoiceView | null;
  global: ChoiceView | null;
  /** The one the PC uses for this book (the book's, else the global one), or null = off. */
  effective: (ChoiceView & { from: 'book' | 'global' }) | null;
  /** The book's language, and why the PC can't make subtitles or read it (null: it can). */
  language: {
    code: string;
    name: string;
    noSubtitles: string | null;
    noTts: string | null;
    noSpeakers: string | null;
    /** The PC can read the language, but no model in the list does. */
    noModel?: true;
  };
}

export class VoiceChoiceService {
  constructor(
    private readonly db: Database.Database,
    private readonly voices: VoiceService | null,
    private readonly models: TtsModelService,
    private readonly now: () => number = Date.now,
  ) {}

  private row(userId: string, bookId: string | null, language: string): VoiceChoice | null {
    const r = (
      bookId === null
        ? this.db
            .prepare(
              'SELECT * FROM tts_voice_choices WHERE user_id = ? AND book_id IS NULL AND language = ?',
            )
            .get(userId, language)
        : this.db
            .prepare('SELECT * FROM tts_voice_choices WHERE user_id = ? AND book_id = ?')
            .get(userId, bookId)
    ) as
      | { voice_id: string; dialogue_voice_id: string | null; model_id: number; updated_at: number }
      | undefined;
    return r
      ? {
          voiceId: r.voice_id,
          dialogueVoiceId: r.dialogue_voice_id,
          modelId: r.model_id,
          updatedAt: r.updated_at,
        }
      : null;
  }

  private view(userId: string, c: VoiceChoice | null, language: string): ChoiceView | null {
    if (!c) return null;
    const voice = this.voices?.get(userId, c.voiceId) ?? null;
    const dialogue = c.dialogueVoiceId
      ? (this.voices?.get(userId, c.dialogueVoiceId) ?? null)
      : null;
    const model = this.models.get(c.modelId);
    const present = model && model.removedAt === null ? model : null;
    let problem: string | null = null;
    if (!voice) problem = 'the chosen voice was deleted';
    else if (c.dialogueVoiceId && !dialogue) problem = 'the chosen dialogue voice was deleted';
    else if (!present) problem = 'the chosen model was removed';
    else if (!present.languages.includes(language))
      problem = `${present.label} can't read ${languageLabel(language)}`;
    else if (present.supportsClip === false) problem = `${present.label} can't copy a voice preset`;
    return {
      ...c,
      voiceName: voice?.name ?? null,
      dialogueVoiceName: dialogue?.name ?? null,
      modelLabel: present?.label ?? null,
      problem,
    };
  }

  global(userId: string, language = 'ja'): ChoiceView | null {
    return this.view(userId, this.row(userId, null, language), language);
  }

  /** The choice for every book, for each language the voices read. */
  globals(userId: string): { language: string; name: string; choice: ChoiceView | null }[] {
    return voiceLanguages().map((language) => ({
      language,
      name: languageLabel(language),
      choice: this.global(userId, language),
    }));
  }

  forBook(userId: string, bookId: string): BookChoices {
    const code = audioLanguage(this.db, userId, bookId);
    const book = this.view(userId, this.row(userId, bookId, code), code);
    const global = this.global(userId, code);
    const effective = book
      ? { ...book, from: 'book' as const }
      : global
        ? { ...global, from: 'global' as const }
        : null;
    const language = {
      code,
      name: languageLabel(code),
      noSubtitles: whyNot(code, 'subtitles'),
      noTts: whyNot(code, 'tts'),
      noSpeakers: whyNot(code, 'speakers'),
      ...(code !== 'ja' && !this.models.list(code).some((m) => m.supportsClip !== false)
        ? { noModel: true as const }
        : {}),
    };
    return { book, global, effective, language };
  }

  /** The chosen voices as presets (the dialogue one null when it is the same voice). */
  private voicesOf(userId: string, c: VoiceChoice): { voice: Voice; dialogue: Voice | null } {
    const voice = this.voices!.get(userId, c.voiceId)!;
    const dialogue = c.dialogueVoiceId ? this.voices!.get(userId, c.dialogueVoiceId) : null;
    return { voice, dialogue: dialogue && dialogue.sha256 !== voice.sha256 ? dialogue : null };
  }

  /** The voices and model to read with, or why not (409); null = off for this book. */
  resolve(
    userId: string,
    bookId: string,
  ): { voice: Voice; dialogue: Voice | null; model: TtsModel } | null {
    const { effective } = this.forBook(userId, bookId);
    if (!effective) return null;
    const where = effective.from === 'book' ? "on the book's page" : 'in Settings > Audiobooks';
    if (effective.problem) {
      throw new JobRequestError(
        409,
        'bad_choice',
        `${capital(effective.problem)}: choose again ${where}`,
      );
    }
    return { ...this.voicesOf(userId, effective), model: this.models.get(effective.modelId)! };
  }

  /**
   * Read-aloud (Season 2 Phase 12 session 3) for a book outside the library: the choice for
   * every book, or why not (409); null = off.
   */
  resolveGlobal(
    userId: string,
    language = 'ja',
  ): { voice: Voice; dialogue: Voice | null; model: TtsModel } | null {
    const global = this.global(userId, language);
    if (!global) return null;
    if (global.problem) {
      throw new JobRequestError(
        409,
        'bad_choice',
        `${capital(global.problem)}: choose again in Settings > Audiobooks`,
      );
    }
    return { ...this.voicesOf(userId, global), model: this.models.get(global.modelId)! };
  }

  /** Saves a choice (null book = every book). Refuses a voice or model that can't be used. */
  set(
    userId: string,
    bookId: string | null,
    input: { voiceId?: unknown; dialogueVoiceId?: unknown; modelId?: unknown },
    language = bookId === null ? 'ja' : audioLanguage(this.db, userId, bookId),
  ) {
    if (!this.voices) {
      throw new JobRequestError(503, 'voices_off', 'Voice presets are off on this server');
    }
    const voice = typeof input.voiceId === 'string' ? this.voices.get(userId, input.voiceId) : null;
    if (!voice) throw new JobRequestError(400, 'no_voice', 'Choose a voice');
    // Session 4: the dialogue voice; none, '' or the same voice = one voice.
    let dialogueId: string | null = null;
    if (
      input.dialogueVoiceId !== undefined &&
      input.dialogueVoiceId !== null &&
      input.dialogueVoiceId !== ''
    ) {
      const dialogue =
        typeof input.dialogueVoiceId === 'string'
          ? this.voices.get(userId, input.dialogueVoiceId)
          : null;
      if (!dialogue)
        throw new JobRequestError(400, 'no_dialogue_voice', 'Choose the dialogue voice again');
      if (dialogue.id !== voice.id) dialogueId = dialogue.id;
    }
    const model = typeof input.modelId === 'number' ? this.models.get(input.modelId) : null;
    if (!model || model.removedAt !== null) {
      throw new JobRequestError(400, 'no_model', 'Choose a model from the list');
    }
    if (!model.languages.includes(language)) {
      throw new JobRequestError(
        400,
        'model_language',
        `${model.label} can't read ${languageLabel(language)}: choose another model`,
      );
    }
    if (model.supportsClip === false) {
      throw new JobRequestError(400, 'model_no_clip', `${model.label} can't copy a voice preset`);
    }
    // A model that needs the clips' words: the PC writes them down ahead of the first use.
    if (model.engine !== 'irodori') {
      this.voices.wordsProblem(voice);
      if (dialogueId) this.voices.wordsProblem({ id: dialogueId });
    }
    const now = this.now();
    this.db.transaction(() => {
      this.clear(userId, bookId, language);
      this.db
        .prepare(
          `INSERT INTO tts_voice_choices (user_id, book_id, voice_id, dialogue_voice_id, model_id,
             updated_at, language) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, bookId, voice.id, dialogueId, model.id, now, language);
    })();
  }

  /** Removes a choice: the global one switches PC sentence audio off; a book's uses Settings. */
  clear(userId: string, bookId: string | null, language = 'ja'): void {
    if (bookId === null) {
      this.db
        .prepare(
          'DELETE FROM tts_voice_choices WHERE user_id = ? AND book_id IS NULL AND language = ?',
        )
        .run(userId, language);
    } else {
      this.db
        .prepare('DELETE FROM tts_voice_choices WHERE user_id = ? AND book_id = ?')
        .run(userId, bookId);
    }
  }
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
