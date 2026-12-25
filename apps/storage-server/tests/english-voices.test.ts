/**
 * Text-to-speech for English books (docs/design/audiobook-languages.md 7b): their own models,
 * default, choice and fixes beside the Japanese ones, which stay exactly as they were; what the
 * PC is told (program, language, the clips' words); and a PC without the program for them.
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { BookScript } from '../src/audio/book-script';
import { HAS_FFMPEG, ttsEnv, wav } from './helpers/tts-env';
import { HITSUJI, SPY, type Track } from './helpers/worker-env';

const track: Track = { envs: [], services: [] };
afterEach(async () => {
  for (const s of track.services.splice(0)) await s.stop();
  for (const e of track.envs.splice(0)) e.close();
});

const SAID = '“STOP!” he said (loudly). ';
const SCRIPT: BookScript = {
  version: 3,
  characters: 40,
  chapters: [
    {
      index: 0,
      title: 'One',
      startCharacter: 0,
      characters: 40,
      sentences: [
        {
          text: SAID,
          reading: SAID,
          position: 0,
          paragraphEnd: false,
          parts: [{ start: 0, end: 7, role: 'dialogue', quote: 0 }],
        },
        {
          text: 'Take the Lead, not misleading.',
          reading: 'Take the Lead, not misleading.',
          position: 20,
          paragraphEnd: true,
        },
      ],
    },
  ],
};
const QWEN_LANGUAGES = ['en', 'zh', 'ko', 'de', 'fr', 'ru', 'pt', 'es', 'it'];
const QWEN = 'audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-Base-GGUF';

async function setup() {
  const t = await ttsEnv(track, { script: SCRIPT });
  // HITSUJI is English here, SPY stays Japanese.
  t.e.db.prepare(`UPDATE books SET languages = '["eng"]' WHERE id = ?`).run(t.bookId(HITSUJI));
  t.e.db.prepare(`UPDATE libraries SET language = 'en'`).run();
  const get = async (url: string) => (await request(t.app).get(`/api/v1${url}`).set(t.auth)).body;
  const send = (method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
    request(t.app)[method](`/api/v1${url}`).set(t.auth).send(body);
  const pc = (method: 'get' | 'post', url: string, body?: object) =>
    request(t.app)[method](`/api/v1/worker${url}`).set(t.worker).send(body);
  const addVoice = async (name: string, language?: string) =>
    (
      await request(t.app)
        .post(`/api/v1/voices?name=${name}&consent=1${language ? `&language=${language}` : ''}`)
        .set(t.auth)
        .set('Content-Type', 'application/octet-stream')
        .send(wav(`voice-${name.length}`, 3 + name.length))
    ).body.voice as { id: string };
  const models = (await get('/tts/models')).models as {
    id: number;
    source: string;
    languages: string[];
    defaultFor: string[];
  }[];
  const qwen = models.find((m) => m.source === QWEN)!.id;
  const alive = (voiceEngines?: string[], version = '1.8.0') =>
    pc('post', '/heartbeat', { version, currentJobId: null, voiceEngines });
  return { ...t, get, send, pc, addVoice, models, qwen, alive };
}

describe.skipIf(!HAS_FFMPEG)('voices for English books', () => {
  it('gives each language its own models and default; a removed one comes back as it was', async () => {
    const t = await setup();
    const defaults = async () =>
      ((await t.get('/tts/models')).models as typeof t.models)
        .filter((m) => m.defaultFor.length)
        .map((m) => [m.source.split('/')[1], m.defaultFor]);
    expect(await defaults()).toEqual([
      ['Irodori-TTS-v4.1-Small', ['ja']],
      ['audio.cpp-gguf', QWEN_LANGUAGES],
    ]);
    const mf = t.models.find((m) => m.source.endsWith('Small-MF'))!;
    await t.send('put', `/tts/models/${mf.id}/default`);
    expect(await defaults()).toEqual([
      ['Irodori-TTS-v4.1-Small-MF', ['ja']],
      ['audio.cpp-gguf', QWEN_LANGUAGES],
    ]);
    // Removing English's default passes it to another English model, never to a Japanese one.
    await t.send('delete', `/tts/models/${t.qwen}`);
    const after = (await t.get('/tts/models')).models as typeof t.models;
    expect(after.find((m) => m.defaultFor.includes('en'))!.source).toContain('OmniVoice');
    expect((await t.send('post', '/tts/models', { source: QWEN, language: 'en' })).status).toBe(
      202,
    );
    const back = ((await t.get('/tts/models')).models as typeof t.models).find(
      (m) => m.source === QWEN,
    );
    expect(back).toMatchObject({
      id: t.qwen,
      languages: QWEN_LANGUAGES,
      tested: ['en'],
      defaultFor: QWEN_LANGUAGES.slice(1),
    });
    // Without any English model the book's page says so; Japanese books are told nothing new.
    const languageOf = async (title: string) =>
      (await t.get(`/books/${t.bookId(title)}/tts-voice-choice`)).language;
    expect((await languageOf(HITSUJI)).noModel).toBeUndefined();
    // Qwen3 VoiceDesign stays: it describes voices, no book is read with it.
    for (const m of (await t.get('/tts/models')).models as typeof t.models) {
      if (!m.source.includes('VoiceDesign') && m.languages.includes('en'))
        await t.send('delete', `/tts/models/${m.id}`);
    }
    expect((await languageOf(HITSUJI)).noModel).toBe(true);
    expect(await languageOf(SPY)).not.toHaveProperty('noModel');
  });

  it('keeps one choice per language, and refuses a model of another language', async () => {
    const t = await setup();
    const ja = await t.addVoice('Ja');
    const en = await t.addVoice('Eng', 'en');
    await t.send('put', '/tts/voice-choice', { voiceId: ja.id, modelId: 1 });
    const wrong = await t.send('put', '/tts/voice-choice', {
      voiceId: en.id,
      modelId: 1,
      language: 'en',
    });
    expect(wrong.body.error).toMatchObject({
      code: 'model_language',
      message: "Irodori v4.1 Small can't read English: choose another model",
    });
    // Off for English while Japanese is on: an English book is never read by the Japanese voice.
    const english = `/books/${t.bookId(HITSUJI)}`;
    expect((await t.get(`${english}/tts-voice-choice`)).effective).toBeNull();
    await t.send('put', '/tts/voice-choice', { voiceId: en.id, modelId: t.qwen, language: 'en' });
    expect((await t.get(`${english}/tts-voice-choice`)).effective.voiceName).toBe('Eng');
    expect((await t.get(`/books/${t.bookId(SPY)}/tts-voice-choice`)).effective.voiceName).toBe(
      'Ja',
    );
    await t.send('delete', '/tts/voice-choice?language=en');
    const all = await t.get('/tts/voice-choice');
    expect(all.choice.voiceName).toBe('Ja');
    expect(all.languages.map((l: { choice: unknown }) => l.choice !== null)).toEqual([true, false]);
  });

  it('waits for the clip’s words, then tells the PC the program, language and words', async () => {
    const t = await setup();
    const en = await t.addVoice('Eng', 'en');
    await t.send('post', '/pronunciation-fixes', {
      kind: 'word',
      match: 'lead',
      reading: 'leed',
      language: 'en',
    });
    expect((await t.get('/pronunciation-fixes')).entries).toEqual([]);
    const url = `/books/${t.bookId(HITSUJI)}/audiobook-preview`;
    const started = await t.send('post', url, { voiceId: en.id });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    const claim = async () =>
      (await t.pc('post', '/claim', { kinds: ['preview_audiobook'] })).body.job;
    const message = async () => (await t.get(`${url}s`)).jobs[0].message as string;

    await t.alive(undefined, '1.6.0');
    expect(await claim()).toBeNull();
    expect(await message()).toContain('English voices need version 1.8.0');
    await t.alive(['irodori']);
    expect(await claim()).toBeNull();
    expect(await message()).toContain('build-voices');
    await t.alive(['irodori', 'audiocpp']);
    expect(await claim()).toBeNull();
    expect(await message()).toContain('writes down what is said in the voice "Eng"');

    const wordless = (await t.pc('get', '/voices/wordless')).body.voices;
    expect(wordless).toMatchObject([{ id: en.id, language: 'en' }]);
    expect((await t.pc('get', `/voices/${en.id}/clip`)).status).toBe(200);
    await t.pc('post', `/voices/${en.id}/words`, { words: ' Good\n evening. ' });
    expect((await t.pc('get', '/voices/wordless')).body.voices).toEqual([]);
    const job = await claim();
    expect(job.tts).toMatchObject({
      model: { source: QWEN, engine: 'audiocpp' },
      language: 'en',
      voice: { words: 'Good evening.' },
      voices: { narration: { words: 'Good evening.' } },
    });
    const script = (await t.pc('get', `/jobs/${job.id}/script`)).body.chapters[0].sentences;
    // Shown as in the book; said in plain words, the fix on the whole word only.
    expect(script[0]).toMatchObject({ text: SAID, reading: '“Stop!” he said, loudly. ' });
    expect(script[1].reading).toBe('Take the leed, not misleading.');
  });

  it('says so when the words can’t be heard, and takes the ones the user types', async () => {
    const t = await setup();
    const en = await t.addVoice('Eng', 'en');
    await t.pc('post', `/voices/${en.id}/words`, { error: 'no words were heard in it' });
    const url = `/books/${t.bookId(HITSUJI)}/audiobook-preview`;
    expect((await t.send('post', url, { voiceId: en.id })).body.error).toMatchObject({
      code: 'voice_words',
    });
    const typed = await t.send('patch', `/voices/${en.id}`, { words: 'Hello there.' });
    expect(typed.body.voice).toMatchObject({ words: 'Hello there.', wordsError: null });
    expect((await t.send('post', url, { voiceId: en.id })).status).toBe(202);
    // A late answer of the PC never replaces them.
    await t.pc('post', `/voices/${en.id}/words`, { words: 'Something else.' });
    expect((await t.get('/voices')).voices[0].words).toBe('Hello there.');
  });

  it('asks for a Japanese clip’s words only once an English book uses it', async () => {
    const t = await setup();
    const ja = await t.addVoice('Ja');
    expect((await t.pc('get', '/voices/wordless')).body.voices).toEqual([]);
    await t.send('put', '/tts/voice-choice', { voiceId: ja.id, modelId: t.qwen, language: 'en' });
    expect((await t.pc('get', '/voices/wordless')).body.voices).toMatchObject([{ language: 'ja' }]);
    const live = await t.send('post', '/read-aloud/sessions', { bookId: t.bookId(HITSUJI) });
    expect(live.body.error).toMatchObject({ code: 'voice_words_waiting' });
  });

  it('says in Setup what a language still misses', async () => {
    const t = await setup();
    const voices = async () => {
      const r = await t.get('/readiness');
      const f = r.features.find((x: { id: string }) => x.id === 'voices');
      const ids = (list: { id: string }[]) => list.map((m) => m.id);
      return { ready: f.ready, inUse: f.inUse, needed: ids(f.needed), optional: ids(f.optional) };
    };
    expect(await voices()).toEqual({
      ready: true,
      inUse: false,
      needed: [],
      optional: ['voices-none-ja', 'voices-none-en'],
    });
    const en = await t.addVoice('Eng', 'en');
    await t.alive(['irodori']);
    expect(await voices()).toEqual({
      ready: false,
      inUse: true,
      needed: ['voices-program-en'],
      optional: ['voices-none-ja', 'voices-default-en'],
    });
    await t.alive(['irodori', 'audiocpp']);
    await t.pc('post', `/voices/${en.id}/words`, { error: 'no words were heard in it' });
    await t.send('put', '/tts/voice-choice', { voiceId: en.id, modelId: t.qwen, language: 'en' });
    expect((await voices()).needed).toEqual([`voices-words-${en.id}`]);
    await t.send('patch', `/voices/${en.id}`, { words: 'Hello there.' });
    expect(await voices()).toMatchObject({ ready: true, needed: [], optional: ['voices-none-ja'] });
  });

  it('reads aloud with the words, and tells the PC nothing new about a Japanese book', async () => {
    const t = await setup();
    const en = await t.addVoice('Eng', 'en');
    const ja = await t.addVoice('Ja');
    await t.send('patch', `/voices/${en.id}`, { words: 'Hello there.' });
    await t.send('put', '/tts/voice-choice', { voiceId: en.id, modelId: t.qwen, language: 'en' });
    await t.send('put', '/tts/voice-choice', { voiceId: ja.id, modelId: 1 });
    await t.alive(['irodori', 'audiocpp']);
    const next = async (bookId: string) => {
      const opened = await t.send('post', '/read-aloud/sessions', { bookId });
      expect(opened.status, JSON.stringify(opened.body)).toBeLessThan(300);
      const { id } = opened.body.session ?? opened.body;
      await t.send('post', `/read-aloud/sessions/${id}/batches`, {
        sentences: [{ text: 'THE END', reading: 'THE END', position: 0, paragraphEnd: true }],
      });
      return (await t.pc('post', '/live/next', { engine: null, take: true, wait: 0 })).body;
    };
    const english = await next(t.bookId(HITSUJI));
    expect(english.session).toMatchObject({
      model: { engine: 'audiocpp' },
      language: 'en',
      voice: { words: 'Hello there.' },
    });
    expect(english.batch.sentences[0]).toMatchObject({ text: 'THE END', reading: 'The end' });
    const japanese = await next(t.bookId(SPY));
    expect(Object.keys(japanese.session.model).sort()).toEqual(['revision', 'source']);
    expect(Object.keys(japanese.session.voice)).toEqual(['sha256']);
    expect(Object.keys(japanese.session.voices.narration).sort()).toEqual(['seed', 'sha256']);
    expect(japanese.session).not.toHaveProperty('language');
    expect(japanese.batch.sentences[0].reading).toBe('THE END');
  });
});
