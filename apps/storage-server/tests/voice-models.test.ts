/**
 * Settings > Audiobooks, voices and voice models of any language (the user, 2026-12-25): a model
 * joins the list only after the PC read a sentence with it, voices are described per language,
 * and a voice can be edited without breaking a default.
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ggufTexts, type Hub, ModelAdding } from '../src/audio/model-adding';
import { VOICE_CATALOG } from '../src/audio/voice-catalog';
import { TEST_SENTENCES, VOICE_SAMPLE_TEXTS } from '../src/audio/voice-sentences';
import { flac, HAS_FFMPEG, ttsEnv, wav } from './helpers/tts-env';
import type { Track } from './helpers/worker-env';

const track: Track = { envs: [], services: [] };
afterEach(async () => {
  for (const s of track.services.splice(0)) await s.stop();
  for (const e of track.envs.splice(0)) e.close();
});

const REPO = 'audio-cpp/audio.cpp-gguf';
const QWEN = `${REPO}/Qwen3-TTS-12Hz-1.7B-Base-GGUF`;
const CHATTERBOX = `${REPO}/Chatterbox-GGUF`;
const DESIGN = `${REPO}/Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF`;

/** The start of a GGUF file with these text values, after a number and a list. */
function gguf(texts: Record<string, string>): Buffer {
  const u32 = (n: number) => Buffer.from(new Uint32Array([n]).buffer);
  const u64 = (n: number) => Buffer.from(new BigUint64Array([BigInt(n)]).buffer);
  const str = (s: string) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);
  return Buffer.concat([
    Buffer.from('GGUF'),
    u32(3),
    u64(0),
    u64(Object.keys(texts).length + 2),
    ...[str('a.number'), u32(4), u32(7)],
    ...[str('a.list'), u32(9), u32(8), u64(2), str('x'), str('yy')],
    ...Object.entries(texts).flatMap(([k, v]) => [str(k), u32(8), str(v)]),
  ]);
}

async function setup() {
  const t = await ttsEnv(track);
  const heads: Record<string, Buffer> = {
    'someone/voice': gguf({ 'audiocpp.model_spec.family': 'chatterbox' }),
    'someone/chat': gguf({ 'general.architecture': 'llama' }),
  };
  const hub: Hub = {
    repo: async (repo) => ({
      revision: 'f'.repeat(40),
      licence: 'mit',
      files:
        repo === 'Aratako/Irodori-New'
          ? [{ path: 'model.safetensors', size: 5 }]
          : repo in heads
            ? [
                { path: 'big-f16.gguf', size: 90 },
                { path: 'small-q8_0.gguf', size: 40 },
              ]
            : [{ path: 'model.safetensors', size: 5 }],
    }),
    head: async (repo) => heads[repo],
  };
  t.audio.adding = new ModelAdding(t.models, t.tts, hub);
  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
    request(t.app)[method](`/api/v1${url}`).set(t.auth).send(body);
  const pc = (method: 'get' | 'post', url: string, body?: object) =>
    request(t.app)[method](`/api/v1/worker${url}`).set(t.worker).send(body);
  const voice = async (name: string, language: string, words?: string) => {
    const made = await request(t.app)
      .post(`/api/v1/voices?name=${name}&consent=1&language=${language}`)
      .set(t.auth)
      .set('Content-Type', 'application/octet-stream')
      .send(wav(`voice-${name.length}`, 3 + name.length));
    const { id } = made.body.voice as { id: string };
    if (words) await send('patch', `/voices/${id}`, { words });
    return id;
  };
  const alive = (version = '1.10.0') =>
    pc('post', '/heartbeat', {
      version,
      currentJobId: null,
      voiceEngines: ['irodori', 'audiocpp'],
    });
  const claim = async () => (await pc('post', '/claim', { kinds: ['voice_sample'] })).body.job;
  const finish = async (id: number) => {
    await t.uploadChapter(id, 0, flac('ch0', 3));
    await t.doneChapter(id, 0, { durationMs: 3000, cues: [[0, 2800]] });
  };
  const list = async () => (await send('get', '/tts/models')).body;
  const model = async (source: string) =>
    (await list()).models.find((m: { source: string }) => m.source === source);
  return { ...t, send, pc, voice, alive, claim, finish, list, model };
}

describe.skipIf(!HAS_FFMPEG)('adding a voice model', () => {
  it('adds it only once the PC has read a sentence with it, for all its languages', async () => {
    const t = await setup();
    await t.alive('1.9.0');
    const add = () => t.send('post', '/tts/models', { source: CHATTERBOX, language: 'fr' });
    expect((await add()).body.error).toMatchObject({ code: 'no_voice' });
    expect((await t.list()).tests).toEqual([]);

    await t.voice('Eng', 'en', 'Hello there.');
    expect((await add()).status).toBe(202);
    expect((await add()).body.error.code).toBe('busy');
    expect(await t.model(CHATTERBOX)).toBeUndefined();
    // An older program doesn't know how to run it.
    expect(await t.claim()).toBeNull();
    expect((await t.list()).tests[0].job.message).toContain('needs version 1.10.0');
    await t.alive();
    const job = await t.claim();
    expect(job.tts).toMatchObject({
      model: {
        source: CHATTERBOX,
        engine: 'audiocpp',
        spec: { family: 'chatterbox', file: 'chatterbox-q8_0.gguf', language: false },
      },
      language: 'fr',
      voice: { words: 'Hello there.' },
      caption: null,
    });
    const script = (await t.pc('get', `/jobs/${job.id}/script`)).body.chapters[0].sentences;
    expect(script[0].text).toBe(TEST_SENTENCES.fr);
    await t.finish(job.id);

    const { models, tests } = await t.list();
    expect(tests).toEqual([]);
    const added = models.find((m: { source: string }) => m.source === CHATTERBOX);
    expect(added).toMatchObject({ licence: 'MIT', tested: ['fr'], supportsClip: true });
    expect(added.languages).toContain('sv');
    expect(added.languages).not.toContain('ja');
    // The default only where there was none.
    expect(added.defaultFor).toContain('sv');
    expect(added.defaultFor).not.toContain('fr');
    // The test is no described voice.
    expect((await t.send('get', '/voices/samples/latest')).body.job).toBeNull();
    expect((await t.send('post', `/voices/samples/${job.id}/keep`, {})).status).toBe(409);
  });

  it('keeps the reason of a failed test until it is seen off, and has the PC delete it', async () => {
    const t = await setup();
    await t.alive();
    await t.voice('Eng', 'en', 'Hello there.');
    await t.send('post', '/tts/models', { source: CHATTERBOX, language: 'en' });
    const job = await t.claim();
    const removed = async () =>
      (await t.pc('get', '/models')).body.removed.map((m: { source: string }) => m.source);
    expect(await removed()).toEqual([]);
    await t.pc('post', `/jobs/${job.id}/fail`, { error: 'Not enough memory on the card' });
    const [test] = (await t.list()).tests;
    expect(test).toMatchObject({ failed: true, error: 'Not enough memory on the card' });
    expect(await t.model(CHATTERBOX)).toBeUndefined();
    expect(await removed()).toEqual([CHATTERBOX]);
    expect((await t.send('delete', `/tts/models/tests/${test.id}`)).status).toBe(204);
    expect((await t.list()).tests).toEqual([]);

    // Stopping one that waits takes it away too.
    await t.send('post', '/tts/models', { source: CHATTERBOX, language: 'en' });
    await t.send('delete', `/tts/models/tests/${(await t.list()).tests[0].id}`);
    expect((await t.list()).tests).toEqual([]);
    expect(await t.claim()).toBeNull();
  });

  it('tries a language of a model on the PC without adding it twice', async () => {
    const t = await setup();
    await t.alive();
    await t.voice('Eng', 'en', 'Hello there.');
    expect(await t.model(QWEN)).toMatchObject({ tested: ['en'] });
    expect((await t.model(QWEN)).languages).toContain('es');
    const add = (language: string) => t.send('post', '/tts/models', { source: QWEN, language });
    expect((await add('en')).body.error.code).toBe('exists');
    expect((await add('ja')).body.error.code).toBe('wrong_language');
    await add('es');
    await t.finish((await t.claim()).id);
    expect(await t.model(QWEN)).toMatchObject({ tested: ['en', 'es'] });
    expect(
      (await t.list()).models.filter((m: { source: string }) => m.source === QWEN),
    ).toHaveLength(1);
  });

  it('looks up a model by its name and refuses what the PC can’t run', async () => {
    const t = await setup();
    await t.alive();
    const check = async (source: string, language: string) =>
      (await t.send('post', '/tts/models/check', { source, language })).body;
    expect((await check('someone/voice', 'nl')).offer).toMatchObject({
      size: 40,
      licence: 'mit',
      languages: null,
    });
    expect((await check('someone/chat', 'nl')).error.code).toBe('cannot_run');
    expect((await check('someone/other', 'nl')).error.message).toContain('.gguf');
    expect((await check('someone/voice', 'ja')).error.code).toBe('cannot_run');
    expect((await check('Aratako/Irodori-New', 'ja')).offer.languages).toEqual(['ja']);
    expect((await check(DESIGN, 'en')).error).toBeDefined();

    // The user says which languages it reads.
    await t.voice('Eng', 'en', 'Hello there.');
    await t.send('post', '/tts/models', {
      source: 'someone/voice',
      language: 'nl',
      languages: ['de', 'ja', 'nonsense'],
    });
    const job = await t.claim();
    expect(job.tts.model.spec).toMatchObject({ family: 'chatterbox', file: 'small-q8_0.gguf' });
    await t.finish(job.id);
    expect((await t.model('someone/voice')).languages).toEqual(['nl', 'de']);
  });

  it('offers every language with a sentence to try, and no model that is in the list', async () => {
    const t = await setup();
    const { languages, offers } = (await t.send('get', '/tts/models/offers')).body;
    expect(languages).toContainEqual({ code: 'nl', name: 'Dutch' });
    const sources = offers.map((o: { source: string }) => o.source);
    expect(sources).toContain(CHATTERBOX);
    expect(offers[0]).toMatchObject({ source: QWEN, present: true });
    expect(sources.filter((s: string) => s === QWEN)).toHaveLength(1);
    for (const o of VOICE_CATALOG)
      for (const l of o.languages ?? []) expect(TEST_SENTENCES).toHaveProperty(l);
    const mf = (await t.list()).models.find((m: { source: string }) => m.source.endsWith('-MF'));
    await t.send('delete', `/tts/models/${mf.id}`);
    const again = (await t.send('get', '/tts/models/offers')).body.offers;
    expect(again.find((o: { source: string }) => o.source === mf.source).languages).toEqual(['ja']);
    // One that worked before comes back at once.
    await t.send('post', '/tts/models', { source: mf.source, language: 'ja' });
    expect(await t.model(mf.source)).toBeDefined();
  });

  it('reads the texts at the start of a model file, also of one cut short', () => {
    const file = gguf({ one: 'first', two: 'second' });
    expect(Object.fromEntries(ggufTexts(file))).toEqual({ one: 'first', two: 'second' });
    expect(Object.fromEntries(ggufTexts(file.subarray(0, -3)))).toEqual({ one: 'first' });
    expect(ggufTexts(Buffer.from('<!doctype html>')).size).toBe(0);
  });
});

describe.skipIf(!HAS_FFMPEG)('voices', () => {
  it('describes an English voice and keeps it with its words', async () => {
    const t = await setup();
    await t.alive('1.9.0');
    const body = { name: 'Calm', description: 'A calm woman', language: 'en' };
    expect((await t.send('post', '/voices/samples', body)).status).toBe(202);
    expect(await t.claim()).toBeNull();
    await t.alive();
    const job = await t.claim();
    expect(job.tts).toMatchObject({
      model: { source: DESIGN, engine: 'audiocpp' },
      language: 'en',
      voice: null,
      caption: 'A calm woman',
      whole: true,
    });
    await t.finish(job.id);
    const latest = async () => (await t.send('get', '/voices/samples/latest')).body.job;
    expect(await latest()).toMatchObject({ id: job.id });
    const kept = (await t.send('post', `/voices/samples/${job.id}/keep`, {})).body.voice;
    expect(await latest()).toBeNull();
    expect(kept).toMatchObject({
      language: 'en',
      words: VOICE_SAMPLE_TEXTS.en,
      wordsWaiting: false,
    });
    expect(
      (await t.send('post', '/voices/samples', { ...body, language: 'fr' })).body.error.code,
    ).toBe('invalid_language');
    // It only describes voices: never the model books are read with.
    const design = await t.model(DESIGN);
    expect((await t.send('put', `/tts/models/${design.id}/default`, {})).status).toBe(404);
  });

  it('edits a voice, but not the language of a default one', async () => {
    const t = await setup();
    const id = await t.voice('Eng', 'en', 'Hello there.');
    await t.voice('Other', 'ja');
    const edit = async (body: object) => (await t.send('patch', `/voices/${id}`, body)).body;
    expect((await edit({ name: 'OTHER' })).error.code).toBe('name_taken');
    expect((await edit({ name: 'ENG' })).voice.name).toBe('ENG');
    const qwen = (await t.model(QWEN)).id;
    await t.send('put', '/tts/voice-choice', { voiceId: id, modelId: qwen, language: 'en' });
    // All or nothing: the new name isn't kept either.
    expect((await edit({ name: 'New', language: 'ja' })).error).toMatchObject({
      code: 'default_voice',
    });
    expect(
      (await t.send('get', '/voices')).body.voices.map((v: { name: string }) => v.name),
    ).toContain('ENG');
    await t.send('delete', '/tts/voice-choice?language=en');
    expect((await edit({ language: 'ja' })).voice).toMatchObject({
      language: 'ja',
      words: null,
      wordsWaiting: false,
    });
    expect((await edit({ language: 'en' })).voice.wordsWaiting).toBe(true);
    expect((await edit({ language: 'ja', words: 'やあ。' })).voice.words).toBe('やあ。');
  });
});
