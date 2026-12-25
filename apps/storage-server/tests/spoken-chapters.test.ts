/**
 * English audiobooks leave out the index at the back (docs/design/audiobook-languages.md 7f);
 * nothing else is left out, and every other language keeps every chapter.
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScriptChapter } from '../src/audio/book-script';
import { spokenChapters } from '../src/audio/spoken-chapters';
import { flac, HAS_FFMPEG, ttsEnv, wav } from './helpers/tts-env';
import { HITSUJI, type Track } from './helpers/worker-env';

const chapter = (index: number, title: string, texts: string[]): ScriptChapter => ({
  index,
  title,
  startCharacter: index * 100,
  characters: 100,
  sentences: texts.map((text, i) => ({
    text,
    reading: text,
    position: index * 100 + i,
    paragraphEnd: true,
  })),
});
const STORY = ['He left.', '“Now?” she said.'];
const ENTRIES = ['Index', 'Page numbers are those of the book.', 'dopamine, 12–14, 88', 'love, 3'];

describe('the chapters an audiobook reads', () => {
  const left = (language: string, ...chapters: ScriptChapter[]) =>
    spokenChapters(chapters, language).leftOut.map((c) => c.title);

  it('leaves out an English index, by its name and its text', () => {
    const story = chapter(0, 'One', STORY);
    for (const title of ['Index', 'INDEX', 'Subject Index', 'Index of Names', '12. General Index'])
      expect(left('en', story, chapter(1, title, ENTRIES))).toEqual([title]);
    // A story's chapter with that name, and a list that isn't an index, are read.
    expect(left('en', story, chapter(1, 'Index', STORY))).toEqual([]);
    expect(left('en', story, chapter(1, 'The Index Finger', ENTRIES))).toEqual([]);
    expect(left('en', story, chapter(1, 'Contents', ENTRIES))).toEqual([]);
    expect(left('en', chapter(0, 'Index', ENTRIES))).toEqual([]);
    expect(left('ja', story, chapter(1, 'Index', ENTRIES))).toEqual([]);
  });
});

describe.skipIf(!HAS_FFMPEG)('an English audiobook with an index', () => {
  const track: Track = { envs: [], services: [] };
  afterEach(async () => {
    for (const s of track.services.splice(0)) await s.stop();
    for (const e of track.envs.splice(0)) e.close();
  });

  it('is made without it, also when chapters follow it', async () => {
    const t = await ttsEnv(track, {
      script: {
        version: 3,
        characters: 300,
        chapters: [
          chapter(0, 'One', STORY),
          chapter(1, 'Index', ENTRIES),
          chapter(2, 'About', ['She writes.']),
        ],
      },
    });
    const book = t.bookId(HITSUJI);
    t.e.db.prepare(`UPDATE books SET languages = '["eng"]' WHERE id = ?`).run(book);
    t.e.db.prepare(`UPDATE libraries SET language = 'en'`).run();
    const voice = (
      await request(t.app)
        .post('/api/v1/voices?name=Eng&consent=1&language=en')
        .set(t.auth)
        .set('Content-Type', 'application/octet-stream')
        .send(wav('voice-index', 5))
    ).body.voice as { id: string };
    await request(t.app).patch(`/api/v1/voices/${voice.id}`).set(t.auth).send({ words: 'Hello.' });

    const shown = (await request(t.app).get(`/api/v1/books/${book}/audiobook-chapters`).set(t.auth))
      .body;
    expect(shown).toMatchObject({ characters: 200, leftOut: ['Index'] });
    expect(shown.chapters.map((c: { title: string }) => c.title)).toEqual(['One', 'About']);

    const started = await t.startBook(HITSUJI, { voiceId: voice.id });
    expect(started.body.job).toMatchObject({ chaptersTotal: 2 });
    const id = started.body.job.id as number;
    await request(t.app)
      .post('/api/v1/worker/heartbeat')
      .set(t.worker)
      .send({ version: '1.8.0', currentJobId: null, voiceEngines: ['audiocpp'] });
    expect(await t.claim()).toMatchObject({ id });
    const script = (await request(t.app).get(`/api/v1/worker/jobs/${id}/script`).set(t.worker))
      .body;
    expect(script.chapters.map((c: { index: number }) => c.index)).toEqual([0, 1]);
    expect((await t.uploadChapter(id, 0, flac('ch0', 3))).status).toBe(200);
    const first = await t.doneChapter(id, 0, {
      durationMs: 3000,
      cues: [
        [0, 1200],
        [1500, 2600],
      ],
    });
    expect((await t.uploadChapter(id, 1, flac('ch1', 2))).status).toBe(200);
    expect(first.body).toEqual({ state: 'running', chaptersDone: 1 });
    const last = await t.doneChapter(id, 1, { durationMs: 2000, cues: [[0, 1500]] });
    expect(last.body).toMatchObject({ chaptersDone: 2 });
    await t.tts.idle();
    expect(await t.latestBook(HITSUJI)).toMatchObject({ state: 'done', linked: true });
  });
});
