/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildBookTextIndex, parseBookHtml } from '$lib/components/book-reader/book-search';
import { installNodeDom } from '$lib/server/epub/node-dom';
import { AnkiConnect, type NoteInfo } from './anki-connect';
import { cuesById, findCues, normalizeForMatch, similarity, type Cue } from './cue-match';
import {
  ANDROID_NO_TAG,
  describeResult,
  EnrichError,
  enrichLastCard,
  enrichNote,
  heldMediaName,
  holdsMedia,
  WaitError,
  type EnrichInput
} from './enrich';
import { isEmptyField, mergeField } from './field-merge';
import { hasMapping, parseMapping, withTarget } from './mapping';
import { parseReaderLink, readerLinkPath, titleTag } from './reader-link';
import { sentenceAt, sentenceFromText } from './sentence';
import { chooseSentence } from './sentence-choice';
import { cuesFromFile, cuesFromSaved, parseVtt } from './subtitle-cues';
import { coverFileName } from './cover';

beforeAll(() => {
  installNodeDom();
});

// ---------------------------------------------------------------- fields

describe('field merge', () => {
  it('counts fields with only markup, spaces or zero-width characters as empty', () => {
    expect(isEmptyField('')).toBe(true);
    expect(isEmptyField('<br>')).toBe(true);
    expect(isEmptyField('&nbsp; <div></div>')).toBe(true);
    expect(isEmptyField('&#8203;')).toBe(true);
    expect(isEmptyField('<img src="a.jpg">')).toBe(false);
    expect(isEmptyField('[sound:a.mp3]')).toBe(false);
    expect(isEmptyField('猫')).toBe(false);
  });

  it('fills an empty field and never overwrites a filled one', () => {
    expect(mergeField('', 'new', 'fill-if-empty')).toBe('new');
    expect(mergeField('<br>', 'new', 'fill-if-empty')).toBe('new');
    expect(mergeField('old', 'new', 'fill-if-empty')).toBeNull();
    expect(mergeField('old', '', 'append')).toBeNull();
  });

  it('appends after a line break, and never twice', () => {
    expect(mergeField('old', 'new', 'append')).toBe('old<br>new');
    expect(mergeField('', 'new', 'append')).toBe('new');
    expect(mergeField('old<br>new', 'new', 'append')).toBeNull();
  });

  it('overwrites a filled field, and changes nothing when it already equals the value', () => {
    expect(mergeField('', 'new', 'overwrite')).toBe('new');
    expect(mergeField('Yomitan の文', 'new', 'overwrite')).toBe('new');
    expect(mergeField('old<br>new', 'new', 'overwrite')).toBe('new');
    expect(mergeField('new', 'new', 'overwrite')).toBeNull();
    expect(mergeField('old', '', 'overwrite')).toBeNull();
  });

  it('finds the name a field holds a media file under', () => {
    const clip = 'ttsu-b1-2000-6000.mp3';
    expect(heldMediaName('[sound:ttsu-b1-2000-6000.mp3]', 'sound', clip)).toBe(clip);
    expect(heldMediaName('x [sound:ttsu-b1-2000-6000_123.mp3]', 'sound', clip)).toBe(
      'ttsu-b1-2000-6000_123.mp3'
    );
    expect(heldMediaName('<img src="ttsu-cover-b1_9.jpg">', 'image', 'ttsu-cover-b1.jpg')).toBe(
      'ttsu-cover-b1_9.jpg'
    );
    expect(heldMediaName('[sound:other.mp3]', 'sound', clip)).toBeNull();
  });

  it('knows a media file under its own name or the name AnkiConnect Android gave it', () => {
    const cover = 'ttsu-cover-b1.jpg';
    expect(holdsMedia('<img src="ttsu-cover-b1.jpg">', 'image', cover)).toBe(true);
    expect(holdsMedia('x<br><img src="ttsu-cover-b1_123.jpg">', 'image', cover)).toBe(true);
    expect(holdsMedia('<img src="ttsu-cover-b10.jpg">', 'image', cover)).toBe(false);
    expect(holdsMedia('<img src="ttsu-cover-b1_123.mp3">', 'image', cover)).toBe(false);
    expect(holdsMedia('<img src="ttsu-cover-b1_x.jpg">', 'image', cover)).toBe(false);
    expect(holdsMedia('<img src="old-ttsu-cover-b1.jpg">', 'image', cover)).toBe(false);
    expect(holdsMedia('[sound:ttsu-cover-b1.jpg]', 'image', cover)).toBe(false);
    const clip = 'ttsu-b1-2000-6000.mp3';
    expect(holdsMedia('[sound:ttsu-b1-2000-6000.mp3]', 'sound', clip)).toBe(true);
    expect(holdsMedia('[sound:ttsu-b1-2000-6000_2485843857102392333.mp3]', 'sound', clip)).toBe(
      true
    );
    expect(holdsMedia('[sound:ttsu-b1-2000-60000.mp3]', 'sound', clip)).toBe(false);
    expect(holdsMedia('[sound:ttsu-b1-2000-6000.mp3.bak]', 'sound', clip)).toBe(false);
  });
});

// ---------------------------------------------------------------- mapping, link, tag

describe('mapping', () => {
  it('keeps only well-formed entries and defaults the mode', () => {
    expect(
      parseMapping({
        'JP Mining Note': {
          sentence: { field: 'Sentence' },
          sentenceAudio: { field: 'SentenceAudio', mode: 'append' },
          cover: { field: '' },
          bogus: { field: 'X' },
          link: { field: 'ReaderLink', mode: 'replace-all' }
        },
        broken: 'x',
        list: []
      })
    ).toEqual({
      'JP Mining Note': {
        sentence: { field: 'Sentence', mode: 'fill-if-empty' },
        sentenceAudio: { field: 'SentenceAudio', mode: 'append' },
        link: { field: 'ReaderLink', mode: 'fill-if-empty' }
      }
    });
    expect(parseMapping(null)).toEqual({});
    expect(parseMapping([1])).toEqual({});
  });

  it('keeps every stored mode as it is, Overwrite included', () => {
    const stored = {
      'JP Mining Note': {
        sentence: { field: 'Sentence', mode: 'overwrite' },
        sentenceAudio: { field: 'SentenceAudio', mode: 'append' },
        cover: { field: 'Picture', mode: 'fill-if-empty' },
        link: { field: 'ReaderLink', mode: 'overwrite' }
      }
    };
    expect(parseMapping(stored)).toEqual(stored);
    expect(parseMapping(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    // A mapping saved before Overwrite existed parses exactly as before.
    const before = {
      A: { sentence: { field: 'S', mode: 'append' }, link: { field: 'L', mode: 'fill-if-empty' } }
    };
    expect(parseMapping(before)).toEqual(before);
  });

  it('sets and removes one role without touching the others', () => {
    let m = withTarget({}, 'A', 'cover', { field: 'Picture', mode: 'fill-if-empty' });
    m = withTarget(m, 'B', 'link', { field: 'L', mode: 'append' });
    expect(hasMapping(m, 'A')).toBe(true);
    m = withTarget(m, 'A', 'cover', null);
    expect(m).toEqual({ A: {}, B: { link: { field: 'L', mode: 'append' } } });
    expect(hasMapping(m, 'A')).toBe(false);
  });
});

describe('link and tag', () => {
  it('stores only the book and position, and reads them back', () => {
    const path = readerLinkPath('a1b2-c3', 1234.6);
    expect(path).toBe('/open?book=a1b2-c3&pos=1235');
    expect(parseReaderLink(path.slice(path.indexOf('?')))).toEqual({
      bookId: 'a1b2-c3',
      position: 1235
    });
    expect(parseReaderLink('?pos=4')).toBeNull();
    expect(parseReaderLink('?book=x&pos=-3')).toEqual({ bookId: 'x', position: 0 });
    expect(parseReaderLink('?book=x&pos=abc')).toEqual({ bookId: 'x', position: 0 });
    expect(readerLinkPath('id with space', NaN)).toBe('/open?book=id%20with%20space&pos=0');
  });

  it('makes the title tag without spaces or quotes, with an optional prefix', () => {
    expect(titleTag('かくりよの宿飯 あやかしお宿に嫁入りします。')).toBe(
      'かくりよの宿飯_あやかしお宿に嫁入りします。'
    );
    expect(titleTag('Say "hi"  there ')).toBe('Say_hi_there');
    expect(titleTag('本　全角スペース')).toBe('本_全角スペース');
    expect(titleTag('本', 'book::')).toBe('book::本');
    expect(titleTag('   ')).toBeNull();
  });

  it('names a cover file per book', () => {
    expect(coverFileName('6efee4ba-c851-4f7b')).toBe('ttsu-cover-6efee4ba-c851-4f7b.jpg');
    expect(coverFileName('../x')).toBe('ttsu-cover-x.jpg');
  });
});

// ---------------------------------------------------------------- sentence

function indexOf(html: string) {
  return buildBookTextIndex(parseBookHtml(html));
}

function at(index: ReturnType<typeof indexOf>, text: string) {
  const i = index.display.join('').indexOf(text);
  if (i < 0) throw new Error(`not found: ${text}`);
  return [i, i + text.length] as const;
}

describe('sentence around a lookup', () => {
  it('cuts at sentence ends and paragraphs, leaving ruby readings out', () => {
    const index = indexOf(
      '<p>前の文。<ruby>猫<rt>ねこ</rt></ruby>が好きだ。次の文。</p><p>別の段落。</p>'
    );
    const [s, e] = at(index, '好き');
    const sentence = sentenceAt(index, s, e)!;
    expect(sentence.text).toBe('猫が好きだ。');
    expect(sentence.html).toBe('猫が好きだ。');
    expect(sentence.position).toBe(index.countBefore[at(index, '猫')[0]]);
    expect(sentenceAt(index, ...at(index, '別'))!.text).toBe('別の段落。');
  });

  it('bolds the looked-up word when its length is known, and escapes HTML', () => {
    const index = indexOf('<p>a&lt;b は猫だ。</p>');
    const [s, e] = at(index, '猫');
    expect(sentenceAt(index, s, e, { boldWord: true })!.html).toBe('a&lt;b は<b>猫</b>だ。');
    expect(sentenceAt(index, s, e, { base: 100 })!.position).toBe(100);
  });

  it('keeps closing brackets with their sentence and balances quotes', () => {
    const index = indexOf('<p>「行くよ。」と彼は言った。「待って！」</p>');
    expect(sentenceAt(index, ...at(index, '行く'))!.text).toBe('「行くよ。」');
    expect(sentenceAt(index, ...at(index, '彼'))!.text).toBe('と彼は言った。');
    expect(sentenceAt(index, ...at(index, '待'))!.text).toBe('「待って！」');

    const inner = indexOf('<p>「一つ目。二つ目だ。」</p>');
    expect(sentenceAt(inner, ...at(inner, '二つ'))!.text).toBe('二つ目だ。');
    expect(sentenceAt(inner, ...at(inner, '一つ'))!.text).toBe('一つ目。');
  });

  it('cuts English at full stops, not at abbreviations, and leaves Japanese as it was', () => {
    const index = indexOf(
      '<p>It rained. “Mr. Hale paid 3.5 dollars, i.e. too much.” J. R. Reed left. He ran!</p>' +
        '<p>彼はMr. Smithだ。</p>'
    );
    const of = (word: string) => sentenceAt(index, ...at(index, word))!.text;
    expect(of('rained')).toBe('It rained.');
    expect(of('dollars')).toBe('“Mr. Hale paid 3.5 dollars, i.e. too much.”');
    expect(of('left')).toBe('J. R. Reed left.');
    expect(of('ran!')).toBe('He ran!');
    expect(of('Smith')).toBe('彼はMr. Smithだ。');
  });

  it('caps very long sentences', () => {
    const index = indexOf(`<p>${'あ'.repeat(500)}猫${'い'.repeat(500)}。</p>`);
    const sentence = sentenceAt(index, ...at(index, '猫'))!;
    expect(sentence.text.length).toBeLessThanOrEqual(401);
    expect(sentence.text).toContain('猫');
  });

  it('takes a selection as it is', () => {
    expect(sentenceFromText('  猫が\n好き  ', 7)).toEqual({
      text: '猫が\n好き',
      html: '猫が<br>好き',
      position: 7
    });
    expect(sentenceFromText('  ', 0)).toBeNull();
  });
});

// ---------------------------------------------------------------- cues

const CUES: Cue[] = [
  { id: '1', start: 0, end: 2, text: '前の文。' },
  { id: '2', start: 2, end: 4, text: '猫が' },
  { id: '3', start: 4, end: 6, text: '好きだ。' },
  { id: '4', start: 6, end: 8, text: '関係ない話。' },
  { id: '5', start: 100, end: 102, text: '猫が好きだ。' }
];

describe('subtitle lines for a sentence', () => {
  it('normalizes width, spaces and punctuation', () => {
    expect(normalizeForMatch('「ＡＢＣ」　猫、だ！')).toBe('abc猫だ');
    expect(similarity('猫が好き', '猫が好き')).toBe(1);
    expect(similarity('猫が好き', '犬が嫌い')).toBeLessThan(0.3);
  });

  it('uses the lines of a matched book exactly', () => {
    expect(cuesById(CUES, ['3', '2', 'x'])).toMatchObject({
      start: 2,
      end: 6,
      how: 'matched-book'
    });
    expect(cuesById(CUES, ['x'])).toBeNull();
  });

  it('finds the sentence across lines, nearest the expected time when repeated', () => {
    expect(findCues(CUES, '猫が好きだ。', { threshold: 0.6 })).toMatchObject({
      start: 2,
      end: 6,
      how: 'exact'
    });
    expect(findCues(CUES, '猫が好きだ', { threshold: 0.6, expectedSeconds: 95 })).toMatchObject({
      start: 100,
      end: 102
    });
    expect(findCues(CUES, '猫が好きだ', { threshold: 0.6, expectedSeconds: 3 })).toMatchObject({
      start: 2,
      end: 6
    });
  });

  it('falls back to similar lines above the threshold, else nothing', () => {
    const lines: Cue[] = [
      { id: '1', start: 10, end: 12, text: 'その日、私は駅で彼女に会った。' },
      { id: '2', start: 12, end: 14, text: '全然違う内容です。' }
    ];
    expect(findCues(lines, 'その日、わたしは駅で彼女に会った。', { threshold: 0.6 })).toMatchObject(
      { start: 10, end: 12, how: 'similar' }
    );
    expect(findCues(lines, '宇宙の果てまで行こう。', { threshold: 0.6 })).toBeNull();
    expect(findCues(lines, '猫', { threshold: 0.1 })).toBeNull();
    expect(findCues([], '猫が好き', { threshold: 0.1 })).toBeNull();
  });

  it('gives a long English sentence all its lines, also with a footnote number in it', () => {
    const lines = [
      'It was late.',
      'The goals of these skills are to',
      'free us from purely reactive behavior,',
      'equip us with greater capacity to',
      'accommodate barriers that may not',
      'be surmountable, and set us on a path',
      'of action.',
      'Then the rain began.'
    ].map((text, i) => ({ id: String(i), start: i * 3, end: i * 3 + 3, text }));
    const said =
      'The goals of these skills are to free us from purely reactive behavior,26 equip us with greater capacity to accommodate barriers that may not be surmountable, and set us on a path of action.';
    expect(findCues(lines, said, { threshold: 0.6 })).toMatchObject({ start: 3, end: 21 });
    // Four lines or more that are only roughly alike are nobody's sound.
    const unread =
      'The goals of the skipped chapter were to free nobody from habits, to give readers greater trust in barriers, and to act on a rough path of reason.';
    expect(findCues(lines, unread, { threshold: 0.6 })?.cues.length ?? 0).toBeLessThan(4);
  });

  it('reads saved lines, srt and vtt with whispersync padding', () => {
    expect(
      cuesFromSaved(
        [
          { id: '1', originalStartSeconds: 1, originalEndSeconds: 2, text: 'a' },
          {
            id: '2',
            originalStartSeconds: 3,
            originalEndSeconds: 4,
            adjustedStartSeconds: 2.5,
            text: 'b'
          }
        ],
        { startMs: -2000, endMs: 500 }
      )
    ).toEqual([
      { id: '1', start: 0, end: 2.5, text: 'a' },
      { id: '2', start: 2.5, end: 4.5, text: 'b' }
    ]);
    expect(
      cuesFromFile(
        'x.srt',
        '1\n00:00:01,000 --> 00:00:02,500\n猫が\n\n2\n00:00:03,000 --> 00:00:04,000\n好き\n',
        {
          startMs: 0,
          endMs: 0
        }
      )
    ).toEqual([
      { id: '1', start: 1, end: 2.5, text: '猫が' },
      { id: '2', start: 3, end: 4, text: '好き' }
    ]);
    expect(
      parseVtt(
        'WEBVTT\n\n00:01.000 --> 00:02.000 align:start\n<v A>猫</v>\n\n1:00:00.000 --> 1:00:01.500\n犬\n'
      )
    ).toEqual([
      { id: '1', originalStartSeconds: 1, originalEndSeconds: 2, text: '猫' },
      { id: '2', originalStartSeconds: 3600, originalEndSeconds: 3601.5, text: '犬' }
    ]);
  });
});

// ---------------------------------------------------------------- AnkiConnect + enrich

interface Call {
  action: string;
  params?: Record<string, unknown>;
}

function fakeAnki({
  notes = [] as NoteInfo[],
  android = false,
  failOn = new Set<string>(),
  browsing = null as number | null
}: {
  notes?: NoteInfo[];
  android?: boolean;
  failOn?: Set<string>;
  /** A note shown in Anki's Browse window: its editor loses changes made meanwhile. */
  browsing?: number | null;
} = {}) {
  const calls: Call[] = [];
  let shown = browsing;
  const media: Record<string, string> = {};
  let stores = 0;
  // AnkiConnect Android cuts the name at its first dot; AnkiDroid stores it as
  // `<name>_<random 19 digits>.<ext>` (File.createTempFile) and returns that.
  const androidName = (name: string) => {
    stores += 1;
    const dot = name.indexOf('.');
    return `${name.slice(0, dot)}_59127405328845025${10 + stores}${name.slice(dot)}`;
  };
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Call;
    calls.push(body);
    const ok = (result: unknown) => new Response(JSON.stringify({ result, error: null }));
    const err = (error: string) => new Response(JSON.stringify({ result: null, error }));

    if (failOn.has(body.action)) return err(`${body.action} failed`);

    switch (body.action) {
      case 'requestPermission':
        return android
          ? err('com.google.gson.stream.MalformedJsonException: bad')
          : ok({ permission: 'granted' });
      case 'findNotes':
        return ok(notes.map((n) => n.noteId));
      case 'notesInfo':
        return ok(notes.filter((n) => (body.params!.notes as number[]).includes(n.noteId)));
      case 'storeMediaFile': {
        const asked = body.params!.filename as string;
        const stored = android ? androidName(asked) : asked;
        media[stored] = body.params!.data as string;
        return ok(stored);
      }
      case 'updateNoteFields': {
        const note = body.params!.note as { id: number; fields: Record<string, string> };
        const n = notes.find((x) => x.noteId === note.id)!;
        if (shown === n.noteId) return ok(null); // the editor saves its own copy back
        for (const [k, v] of Object.entries(note.fields)) n.fields[k].value = v;
        return ok(null);
      }
      case 'addTags': {
        // AnkiConnect Android has no addTags: its fallback answer isn't JSON.
        if (android) return err('com.google.gson.stream.MalformedJsonException: x');
        const n = notes.find((x) => (body.params!.notes as number[]).includes(x.noteId))!;
        if (shown === n.noteId) return ok(null); // the editor saves its own copy back
        n.tags.push(body.params!.tags as string);
        return ok(null);
      }
      case 'guiSelectedNotes':
        return ok(shown === null ? [] : [shown]);
      case 'guiSelectNote':
        shown = body.params!.note as number;
        return ok(true);
      default:
        return err(`unknown action ${body.action}`);
    }
  };
  const anki = new AnkiConnect({ url: 'http://anki.test:8765/', timeoutSeconds: 3600, fetchImpl });
  return { anki, calls, media };
}

function note(id: number, fields: Record<string, string>, modelName = 'JP Mining Note'): NoteInfo {
  return {
    noteId: id,
    modelName,
    tags: [],
    fields: Object.fromEntries(
      Object.entries(fields).map(([k, v], order) => [k, { value: v, order }])
    )
  };
}

const MAPPING = {
  'JP Mining Note': {
    sentence: { field: 'Sentence', mode: 'fill-if-empty' as const },
    sentenceAudio: { field: 'SentenceAudio', mode: 'fill-if-empty' as const },
    cover: { field: 'Picture', mode: 'fill-if-empty' as const },
    link: { field: 'ReaderLink', mode: 'fill-if-empty' as const }
  }
};

function input(over: Partial<EnrichInput> = {}): EnrichInput {
  return {
    title: '猫の本',
    tagPrefix: '',
    sentence: { text: '猫が好きだ。', html: '<b>猫</b>が好きだ。', position: 42 },
    link: '/open?book=b1&pos=42',
    cover: async () => ({ fileName: 'ttsu-cover-b1.jpg', load: async () => 'Q09WRVI=' }),
    audio: async () => ({ fileName: 'ttsu-b1-2000-6000.mp3', load: async () => 'QVVESU8=' }),
    days: 1,
    mapping: MAPPING,
    titleTag,
    ...over
  };
}

describe('enrich last card', () => {
  it('fills the newest note: tag, sentence, audio, cover, link', async () => {
    const older = note(100, {
      Key: '犬',
      Sentence: '',
      SentenceAudio: '',
      Picture: '',
      ReaderLink: ''
    });
    const newest = note(200, {
      Key: '猫',
      Sentence: '',
      SentenceAudio: '',
      Picture: '',
      ReaderLink: ''
    });
    const { anki, calls, media } = fakeAnki({ notes: [newest, older] });
    const result = await enrichLastCard(anki, input());

    expect(calls.find((c) => c.action === 'findNotes')!.params).toEqual({ query: 'added:1' });
    expect(result).toMatchObject({ noteId: 200, word: '猫', unmapped: false, android: false });
    expect(result.added).toEqual([
      'tag',
      'sentence',
      'sentence audio',
      'cover',
      'link to the passage'
    ]);
    expect(newest.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
    expect(newest.fields.SentenceAudio.value).toBe('[sound:ttsu-b1-2000-6000.mp3]');
    expect(newest.fields.Picture.value).toBe('<img src="ttsu-cover-b1.jpg">');
    expect(newest.fields.ReaderLink.value).toBe('/open?book=b1&pos=42');
    expect(newest.tags).toEqual(['猫の本']);
    expect(Object.keys(media).sort()).toEqual(['ttsu-b1-2000-6000.mp3', 'ttsu-cover-b1.jpg']);
    expect(older.fields.Sentence.value).toBe('');
    expect(describeResult(result)).toContain('「猫」');
  });

  it('desktop: the same AnkiConnect calls, names and values as before the Android fix', async () => {
    const n = note(5, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' });
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input());
    expect(calls.map((c) => c.action)).toEqual([
      'requestPermission',
      'findNotes',
      'notesInfo',
      'storeMediaFile',
      'storeMediaFile',
      'guiSelectedNotes',
      'updateNoteFields',
      'addTags'
    ]);
    expect(calls.filter((c) => c.action === 'storeMediaFile').map((c) => c.params)).toEqual([
      { filename: 'ttsu-b1-2000-6000.mp3', data: 'QVVESU8=' },
      { filename: 'ttsu-cover-b1.jpg', data: 'Q09WRVI=' }
    ]);
    expect(calls.find((c) => c.action === 'updateNoteFields')!.params).toEqual({
      note: {
        id: 5,
        fields: {
          Sentence: '<b>猫</b>が好きだ。',
          SentenceAudio: '[sound:ttsu-b1-2000-6000.mp3]',
          Picture: '<img src="ttsu-cover-b1.jpg">',
          ReaderLink: '/open?book=b1&pos=42'
        }
      }
    });
    expect(calls.find((c) => c.action === 'addTags')!.params).toEqual({
      notes: [5],
      tags: '猫の本'
    });
    expect(describeResult(result)).toBe(
      'Added tag, sentence, sentence audio, cover, link to the passage to 「猫」.'
    );
  });

  it('never overwrites, appends once, and fetches no media for unchanged fields', async () => {
    const n = note(1, {
      Key: '猫',
      Sentence: 'Yomitan の文',
      SentenceAudio: '[sound:old.mp3]',
      Picture: '',
      ReaderLink: ''
    });
    let audioLoads = 0;
    const { anki, media } = fakeAnki({ notes: [n] });
    const mapping = {
      'JP Mining Note': {
        ...MAPPING['JP Mining Note'],
        sentenceAudio: { field: 'SentenceAudio', mode: 'fill-if-empty' as const },
        link: { field: 'ReaderLink', mode: 'append' as const }
      }
    };
    const run = () =>
      enrichLastCard(
        anki,
        input({
          mapping,
          audio: async () => ({
            fileName: 'new.mp3',
            load: async () => {
              audioLoads += 1;
              return 'eA==';
            }
          })
        })
      );

    const first = await run();
    expect(n.fields.Sentence.value).toBe('Yomitan の文');
    expect(n.fields.SentenceAudio.value).toBe('[sound:old.mp3]');
    expect(audioLoads).toBe(0);
    expect(media['new.mp3']).toBeUndefined();
    expect(first.kept).toEqual(expect.arrayContaining(['sentence', 'sentence audio']));

    const second = await run();
    expect(n.fields.ReaderLink.value).toBe('/open?book=b1&pos=42');
    expect(second.added).toEqual([]);
    expect(second.kept).toEqual(expect.arrayContaining(['tag', 'link to the passage', 'cover']));
    expect(n.tags).toEqual(['猫の本']);
  });

  it('moves an open Browse window off the note for the fields and the tag, then back', async () => {
    const n = note(7, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' });
    const { anki, calls } = fakeAnki({ notes: [n], browsing: 7 });
    const result = await enrichLastCard(anki, input());
    expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
    expect(n.tags).toEqual(['猫の本']);
    expect(result.added[0]).toBe('tag');
    const order = calls
      .filter((c) => ['guiSelectNote', 'updateNoteFields', 'addTags'].includes(c.action))
      .map((c) => (c.action === 'guiSelectNote' ? `select ${c.params!.note}` : c.action));
    expect(order).toEqual(['select 1', 'updateNoteFields', 'addTags', 'select 7']);
  });

  it('adds only the tag for a note type without fields set up', async () => {
    const n = note(1, { Front: 'x', Back: '' }, 'Basic');
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input());
    expect(result).toMatchObject({ unmapped: true, added: ['tag'] });
    expect(calls.some((c) => c.action === 'updateNoteFields')).toBe(false);
    expect(describeResult(result)).toContain('No fields are set up for the note type "Basic"');
  });

  it('reports what it could not add', async () => {
    const n = note(1, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '' });
    const { anki } = fakeAnki({ notes: [n], failOn: new Set(['storeMediaFile']) });
    const result = await enrichLastCard(
      anki,
      input({
        sentence: null,
        noSentenceReason: 'look up a word first',
        link: { skip: 'the book is not in the library' }
      })
    );
    expect(n.fields.Picture.value).toBe('');
    expect(result.added).toEqual(['tag']);
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        { what: 'sentence', reason: 'look up a word first' },
        { what: 'sentence audio', reason: 'look up a word first' },
        { what: 'link to the passage', reason: 'the book is not in the library' },
        { what: 'cover', reason: 'storeMediaFile failed' }
      ])
    );
    expect(result.skipped.find((s) => s.what === 'link to the passage')).toBeTruthy();
  });

  it('says the field is missing from the note type', async () => {
    const n = note(1, { Key: '猫', Sentence: '' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input());
    expect(result.skipped).toContainEqual({
      what: 'link to the passage',
      reason: 'the note type has no field "ReaderLink"'
    });
    expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
  });

  it('AnkiConnect Android: the fields name the media as stored; the tag is left out', async () => {
    const n = note(1, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' });
    const { anki, calls, media } = fakeAnki({ notes: [n], android: true });
    const result = await enrichLastCard(anki, input());
    expect(result.android).toBe(true);
    expect(Object.keys(media).sort()).toEqual([
      'ttsu-b1-2000-6000_5912740532884502511.mp3',
      'ttsu-cover-b1_5912740532884502512.jpg'
    ]);
    expect(n.fields.SentenceAudio.value).toBe('[sound:ttsu-b1-2000-6000_5912740532884502511.mp3]');
    expect(n.fields.Picture.value).toBe('<img src="ttsu-cover-b1_5912740532884502512.jpg">');
    expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
    expect(n.fields.ReaderLink.value).toBe('/open?book=b1&pos=42');
    expect(calls.some((c) => c.action.startsWith('gui'))).toBe(false);
    expect(calls.some((c) => c.action === 'addTags')).toBe(false);
    expect(n.tags).toEqual([]);
    expect(result.added).toEqual(['sentence', 'sentence audio', 'cover', 'link to the passage']);
    expect(result.skipped).toEqual([{ what: 'tag', reason: ANDROID_NO_TAG }]);
    expect(describeResult(result)).toBe(
      'Added sentence, sentence audio, cover, link to the passage to 「猫」. ' +
        "No tag: AnkiConnect Android can't add tags to a card that already exists."
    );
  });

  it('AnkiConnect Android: a second tap in append mode stores and adds nothing again', async () => {
    const n = note(1, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' });
    const { anki, calls, media } = fakeAnki({ notes: [n], android: true });
    const append = {
      'JP Mining Note': {
        sentence: { field: 'Sentence', mode: 'append' as const },
        sentenceAudio: { field: 'SentenceAudio', mode: 'append' as const },
        cover: { field: 'Picture', mode: 'append' as const },
        link: { field: 'ReaderLink', mode: 'append' as const }
      }
    };
    await enrichLastCard(anki, input({ mapping: append }));
    const fields = Object.fromEntries(Object.entries(n.fields).map(([k, v]) => [k, v.value]));
    const mark = calls.length;
    let loads = 0;
    const second = await enrichLastCard(
      anki,
      input({
        mapping: append,
        cover: async () => ({ fileName: 'ttsu-cover-b1.jpg', load: async () => `${++loads}` }),
        audio: async () => ({ fileName: 'ttsu-b1-2000-6000.mp3', load: async () => `${++loads}` })
      })
    );
    expect(loads).toBe(0);
    expect(calls.slice(mark).some((c) => c.action === 'storeMediaFile')).toBe(false);
    expect(calls.slice(mark).some((c) => c.action === 'updateNoteFields')).toBe(false);
    expect(Object.keys(media)).toHaveLength(2);
    expect(Object.fromEntries(Object.entries(n.fields).map(([k, v]) => [k, v.value]))).toEqual(
      fields
    );
    expect(second.added).toEqual([]);
    expect(second.kept).toEqual(['sentence', 'sentence audio', 'cover', 'link to the passage']);
  });

  it('desktop: a copy AnkiConnect Android stored counts as already there', async () => {
    const n = note(1, {
      Key: '猫',
      Sentence: '',
      SentenceAudio: '[sound:ttsu-b1-2000-6000_2485843857102392333.mp3]',
      Picture: '<img src="ttsu-cover-b1_5644114712933410607.jpg">',
      ReaderLink: ''
    });
    const { anki, calls } = fakeAnki({ notes: [n] });
    const mapping = {
      'JP Mining Note': {
        ...MAPPING['JP Mining Note'],
        sentenceAudio: { field: 'SentenceAudio', mode: 'append' as const },
        cover: { field: 'Picture', mode: 'append' as const }
      }
    };
    const result = await enrichLastCard(anki, input({ mapping }));
    expect(calls.some((c) => c.action === 'storeMediaFile')).toBe(false);
    expect(n.fields.Picture.value).toBe('<img src="ttsu-cover-b1_5644114712933410607.jpg">');
    expect(result.kept).toEqual(expect.arrayContaining(['sentence audio', 'cover']));
    expect(result.added).toEqual(['tag', 'sentence', 'link to the passage']);
  });

  it('desktop: a field takes the name AnkiConnect returns', async () => {
    const n = note(1, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' });
    const { anki } = fakeAnki({ notes: [n] });
    const store = vi.spyOn(anki, 'storeMedia').mockImplementation(async (name) => `x-${name}`);
    await enrichLastCard(anki, input());
    expect(store).toHaveBeenCalledTimes(2);
    expect(n.fields.Picture.value).toBe('<img src="x-ttsu-cover-b1.jpg">');
    expect(n.fields.SentenceAudio.value).toBe('[sound:x-ttsu-b1-2000-6000.mp3]');
  });

  describe('overwrite', () => {
    const OVERWRITE = {
      'JP Mining Note': {
        sentence: { field: 'Sentence', mode: 'overwrite' as const },
        sentenceAudio: { field: 'SentenceAudio', mode: 'overwrite' as const },
        cover: { field: 'Picture', mode: 'overwrite' as const },
        link: { field: 'ReaderLink', mode: 'overwrite' as const }
      }
    };
    const filled = () =>
      note(1, {
        Key: '猫',
        Sentence: 'Yomitan の文',
        SentenceAudio: '[sound:ttsu-b1-1000-1500.mp3]',
        Picture: '<img src="old.jpg">',
        ReaderLink: '/open?book=b1&pos=7'
      });
    const values = (n: NoteInfo) =>
      Object.fromEntries(Object.entries(n.fields).map(([k, v]) => [k, v.value]));

    it('replaces what the fields have, stores the new media and deletes nothing', async () => {
      const n = filled();
      const { anki, calls, media } = fakeAnki({ notes: [n] });
      const result = await enrichLastCard(anki, input({ mapping: OVERWRITE }));
      expect(values(n)).toEqual({
        Key: '猫',
        Sentence: '<b>猫</b>が好きだ。',
        SentenceAudio: '[sound:ttsu-b1-2000-6000.mp3]',
        Picture: '<img src="ttsu-cover-b1.jpg">',
        ReaderLink: '/open?book=b1&pos=42'
      });
      expect(Object.keys(media).sort()).toEqual(['ttsu-b1-2000-6000.mp3', 'ttsu-cover-b1.jpg']);
      expect(calls.map((c) => c.action)).not.toContain('deleteMediaFile');
      expect(result.added).toEqual(['tag']);
      expect(result.replaced).toEqual([
        'sentence',
        'sentence audio',
        'cover',
        'link to the passage'
      ]);
      expect(describeResult(result)).toBe(
        'Added tag to 「猫」. Replaced sentence, sentence audio, cover, link to the passage in 「猫」.'
      );
    });

    it('counts an empty field as added, not replaced', async () => {
      const n = note(1, { Key: '猫', Sentence: '<br>', SentenceAudio: '', Picture: '' });
      const { anki } = fakeAnki({ notes: [n] });
      const result = await enrichLastCard(
        anki,
        input({ mapping: OVERWRITE, link: { skip: 'the book is not in the library' } })
      );
      expect(result.added).toEqual(['tag', 'sentence', 'sentence audio', 'cover']);
      expect(result.replaced).toEqual([]);
      expect(describeResult(result)).toBe(
        'Added tag, sentence, sentence audio, cover to 「猫」. ' +
          'No link to the passage: the book is not in the library.'
      );
    });

    it('a second tap loads, stores and writes nothing', async () => {
      const n = filled();
      const { anki, calls } = fakeAnki({ notes: [n] });
      let loads = 0;
      const run = () =>
        enrichLastCard(
          anki,
          input({
            mapping: OVERWRITE,
            cover: async () => ({ fileName: 'ttsu-cover-b1.jpg', load: async () => `${++loads}` }),
            audio: async () => ({
              fileName: 'ttsu-b1-2000-6000.mp3',
              load: async () => `${++loads}`
            })
          })
        );
      await run();
      const after = values(n);
      const mark = calls.length;
      loads = 0;
      const second = await run();
      expect(loads).toBe(0);
      expect(calls.slice(mark).map((c) => c.action)).toEqual(['findNotes', 'notesInfo']);
      expect(values(n)).toEqual(after);
      expect(second.added).toEqual([]);
      expect(second.replaced).toEqual([]);
      expect(describeResult(second)).toBe(
        'Nothing new to add to 「猫」. Already there: sentence, sentence audio, cover, link to the passage, tag.'
      );
    });

    it('AnkiConnect Android: replaces with the renamed copy, and a second tap stores nothing', async () => {
      const n = filled();
      const { anki, calls, media } = fakeAnki({ notes: [n], android: true });
      await enrichLastCard(anki, input({ mapping: OVERWRITE }));
      expect(n.fields.SentenceAudio.value).toBe(
        '[sound:ttsu-b1-2000-6000_5912740532884502511.mp3]'
      );
      expect(n.fields.Picture.value).toBe('<img src="ttsu-cover-b1_5912740532884502512.jpg">');
      const after = values(n);
      const mark = calls.length;
      const second = await enrichLastCard(anki, input({ mapping: OVERWRITE }));
      expect(calls.slice(mark).some((c) => c.action === 'storeMediaFile')).toBe(false);
      expect(calls.slice(mark).some((c) => c.action === 'updateNoteFields')).toBe(false);
      expect(Object.keys(media)).toHaveLength(2);
      expect(values(n)).toEqual(after);
      expect(second.kept).toEqual(['sentence', 'sentence audio', 'cover', 'link to the passage']);
    });

    it('reuses a copy the field already shows and drops the rest of the field', async () => {
      const n = note(1, {
        Key: '猫',
        Sentence: '<b>猫</b>が好きだ。',
        SentenceAudio: '[sound:yomitan.mp3]<br>[sound:ttsu-b1-2000-6000_2485843857102392333.mp3]',
        Picture: '<img src="ttsu-cover-b1.jpg">',
        ReaderLink: '/open?book=b1&pos=42'
      });
      const { anki, calls } = fakeAnki({ notes: [n] });
      const result = await enrichLastCard(anki, input({ mapping: OVERWRITE }));
      expect(calls.some((c) => c.action === 'storeMediaFile')).toBe(false);
      expect(n.fields.SentenceAudio.value).toBe(
        '[sound:ttsu-b1-2000-6000_2485843857102392333.mp3]'
      );
      expect(result.replaced).toEqual(['sentence audio']);
      expect(result.kept).toEqual(['sentence', 'cover', 'link to the passage']);
    });

    it('leaves a field as it is when there is nothing new for it, and says why', async () => {
      const n = filled();
      const before = values(n);
      const { anki, calls } = fakeAnki({ notes: [n] });
      const result = await enrichLastCard(
        anki,
        input({
          mapping: OVERWRITE,
          sentence: null,
          noSentenceReason: 'look up a word or select a sentence first',
          cover: async () => ({ skip: 'the book has no cover' }),
          link: { skip: 'the book is not in the library' }
        })
      );
      expect(values(n)).toEqual(before);
      expect(calls.some((c) => c.action === 'updateNoteFields')).toBe(false);
      expect(result.skipped).toEqual([
        { what: 'sentence', reason: 'look up a word or select a sentence first' },
        { what: 'sentence audio', reason: 'look up a word or select a sentence first' },
        { what: 'cover', reason: 'the book has no cover' },
        { what: 'link to the passage', reason: 'the book is not in the library' }
      ]);

      // A new sentence without its audio: the sentence is replaced, the audio field kept.
      const audioMissing = await enrichLastCard(
        anki,
        input({
          mapping: OVERWRITE,
          audio: async () => ({ skip: "the sentence wasn't found in the subtitles" })
        })
      );
      expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
      expect(n.fields.SentenceAudio.value).toBe(before.SentenceAudio);
      expect(audioMissing.skipped).toContainEqual({
        what: 'sentence audio',
        reason: "the sentence wasn't found in the subtitles"
      });
    });

    it('a stored file that fails to store leaves its field as it is', async () => {
      const n = filled();
      const { anki } = fakeAnki({ notes: [n], failOn: new Set(['storeMediaFile']) });
      const result = await enrichLastCard(anki, input({ mapping: OVERWRITE }));
      expect(n.fields.Picture.value).toBe('<img src="old.jpg">');
      expect(n.fields.SentenceAudio.value).toBe('[sound:ttsu-b1-1000-1500.mp3]');
      expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
      expect(result.skipped).toContainEqual({ what: 'cover', reason: 'storeMediaFile failed' });
    });

    it('two roles in one field: the field gets exactly this tap’s values, once', async () => {
      const n = note(1, { Key: '猫', Sentence: 'Yomitan の文' });
      const { anki, calls } = fakeAnki({ notes: [n] });
      const shared = {
        'JP Mining Note': {
          sentence: { field: 'Sentence', mode: 'overwrite' as const },
          link: { field: 'Sentence', mode: 'append' as const }
        }
      };
      const first = await enrichLastCard(anki, input({ mapping: shared }));
      expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。<br>/open?book=b1&pos=42');
      expect(first.replaced).toEqual(['sentence', 'link to the passage']);
      const mark = calls.length;
      const second = await enrichLastCard(anki, input({ mapping: shared }));
      expect(calls.slice(mark).some((c) => c.action === 'updateNoteFields')).toBe(false);
      expect(second.kept).toEqual(['sentence', 'link to the passage', 'tag']);
    });
  });

  it('fails clearly without a note or without Anki', async () => {
    await expect(enrichLastCard(fakeAnki().anki, input({ days: 3 }))).rejects.toThrow(
      'No note was added to Anki in the last 3 days.'
    );
    const down = new AnkiConnect({
      url: 'http://127.0.0.1:8765',
      timeoutSeconds: 3600,
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      }
    });
    const error = await enrichLastCard(down, input()).catch((e) => e);
    expect(error).toBeInstanceOf(EnrichError);
    expect(error.message).toBe(
      "Anki didn't answer at http://127.0.0.1:8765. Is Anki open with AnkiConnect?"
    );
  });

  it('times out a request that hangs', async () => {
    const hung = new AnkiConnect({
      url: 'http://127.0.0.1:8765',
      // eslint-disable-next-line no-restricted-syntax -- the limit this test expects to run out
      timeoutSeconds: 1,
      fetchImpl: (_u, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        )
    });
    await expect(hung.invoke('version')).rejects.toThrow("Anki didn't answer in time");
  });
});

// ---------------------------------------------------------------- Enrich while offline

describe('enrich a given note (automatic enrichment, Phase 8)', () => {
  it('enriches exactly that note, not the newest, without asking for the newest', async () => {
    const made = note(100, {
      Key: '猫',
      Sentence: '',
      SentenceAudio: '',
      Picture: '',
      ReaderLink: ''
    });
    const newer = note(200, {
      Key: '犬',
      Sentence: '',
      SentenceAudio: '',
      Picture: '',
      ReaderLink: ''
    });
    const { anki, calls } = fakeAnki({ notes: [made, newer] });
    const result = await enrichNote(anki, made, input());

    expect(calls.some((c) => c.action === 'findNotes')).toBe(false);
    expect(result).toMatchObject({ noteId: 100, word: '猫' });
    expect(made.fields.Sentence.value).toBe('<b>猫</b>が好きだ。');
    expect(made.fields.SentenceAudio.value).toBe('[sound:ttsu-b1-2000-6000.mp3]');
    expect(made.tags).toEqual(['猫の本']);
    expect(newer.fields.Sentence.value).toBe('');
    expect(newer.tags).toEqual([]);
  });

  it('the same calls and values as Enrich on the newest note', async () => {
    const fields = { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '' };
    const a = note(7, { ...fields });
    const b = note(7, { ...fields });
    const last = fakeAnki({ notes: [a] });
    const given = fakeAnki({ notes: [b] });
    await enrichLastCard(last.anki, input());
    await enrichNote(given.anki, b, input());
    const withoutFind = last.calls.filter(
      (c) => c.action !== 'findNotes' && !(c.action === 'notesInfo')
    );
    expect(given.calls).toEqual(withoutFind);
    expect(b.fields).toEqual(a.fields);
    expect(b.tags).toEqual(a.tags);
  });

  it('AnkiConnect Android on a fresh client: media named as stored, no addTags (found by the e2e)', async () => {
    const made = note(100, {
      Key: '猫',
      Sentence: '',
      SentenceAudio: '',
      Picture: '',
      ReaderLink: ''
    });
    const { anki, calls } = fakeAnki({ notes: [made], android: true });
    const result = await enrichNote(anki, made, input());

    expect(calls[0].action).toBe('requestPermission');
    expect(calls.some((c) => c.action === 'addTags')).toBe(false);
    expect(result.android).toBe(true);
    expect(made.fields.SentenceAudio.value).toMatch(/^\[sound:ttsu-b1-2000-6000_\d+\.mp3\]$/);
    expect(describeResult(result)).toContain(`No tag: ${ANDROID_NO_TAG}.`);
  });

  it('recent note ids and several notes in one request', async () => {
    const one = note(10, { Key: 'a' });
    const two = note(20, { Key: 'b' });
    const { anki, calls } = fakeAnki({ notes: [one, two] });
    expect(await anki.recentNoteIds(2)).toEqual([10, 20]);
    expect(calls.find((c) => c.action === 'findNotes')!.params).toEqual({ query: 'added:2' });
    expect((await anki.notesInfo([20, 10, 99])).map((n) => n.noteId)).toEqual([10, 20]);
    expect(calls.filter((c) => c.action === 'notesInfo')).toHaveLength(1);
    expect(await anki.notesInfo([])).toEqual([]);
  });
});

describe('enrich with sentence audio that waits (Season 2 §3)', () => {
  const WAIT = 'when the library server can be reached';
  const card = (over: Record<string, string> = {}) =>
    note(300, { Key: '猫', Sentence: '', SentenceAudio: '', Picture: '', ReaderLink: '', ...over });
  const withModes = (
    modes: Partial<Record<'sentence' | 'sentenceAudio' | 'cover' | 'link', string>>,
    fields: Partial<Record<'sentence' | 'sentenceAudio' | 'cover' | 'link', string>> = {}
  ) => ({
    'JP Mining Note': Object.fromEntries(
      (['sentence', 'sentenceAudio', 'cover', 'link'] as const).map((role) => [
        role,
        {
          field: fields[role] ?? MAPPING['JP Mining Note'][role].field,
          mode: (modes[role] ?? 'fill-if-empty') as 'fill-if-empty' | 'append' | 'overwrite'
        }
      ])
    )
  });
  const stores = (calls: Call[]) =>
    calls.filter((c) => c.action === 'storeMediaFile').map((c) => c.params!.filename);
  const updates = (calls: Call[]) =>
    calls
      .filter((c) => c.action === 'updateNoteFields')
      .map((c) => (c.params!.note as { fields: Record<string, string> }).fields);

  it('adds everything else and says the sentence audio will be added later', async () => {
    const n = card();
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input({ audio: async () => ({ wait: WAIT }) }));

    expect(updates(calls)).toEqual([
      {
        Sentence: '<b>猫</b>が好きだ。',
        Picture: '<img src="ttsu-cover-b1.jpg">',
        ReaderLink: '/open?book=b1&pos=42'
      }
    ]);
    expect(stores(calls)).toEqual(['ttsu-cover-b1.jpg']);
    expect(result.waiting).toEqual({
      field: 'SentenceAudio',
      mode: 'fill-if-empty',
      fieldAtTap: '',
      wait: WAIT
    });
    expect(result.added).toEqual(['tag', 'sentence', 'cover', 'link to the passage']);
    expect(result.skipped).toEqual([]);
    expect(describeResult(result)).toBe(
      'Added tag, sentence, cover, link to the passage to 「猫」. Sentence audio will be added when the library server can be reached.'
    );
  });

  it('a book without an audiobook: the sentence audio waits for the PC (Season 2 Phase 12)', async () => {
    const n = card();
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({ audio: async () => ({ wait: 'once the PC has read it' }) })
    );

    expect(stores(calls)).toEqual(['ttsu-cover-b1.jpg']);
    expect(result.waiting).toMatchObject({
      field: 'SentenceAudio',
      wait: 'once the PC has read it'
    });
    expect(describeResult(result)).toBe(
      'Added tag, sentence, cover, link to the passage to 「猫」. Sentence audio will be added once the PC has read it.'
    );
  });

  it('waits when the clip itself can’t be fetched (WaitError from load)', async () => {
    const n = card();
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        audio: async () => ({
          fileName: 'ttsu-b1-2000-6000.mp3',
          load: async () => {
            throw new WaitError(WAIT);
          }
        })
      })
    );

    expect(stores(calls)).toEqual(['ttsu-cover-b1.jpg']);
    expect(updates(calls)[0]).not.toHaveProperty('SentenceAudio');
    expect(result.waiting?.field).toBe('SentenceAudio');
    expect(result.skipped).toEqual([]);
  });

  it('nothing waits when fill if empty finds the audio field filled', async () => {
    const n = card({ SentenceAudio: '[sound:yomitan.mp3]' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input({ audio: async () => ({ wait: WAIT }) }));

    expect(result.waiting).toBeUndefined();
    expect(result.kept).toContain('sentence audio');
    expect(describeResult(result)).not.toContain('will be added');
  });

  it('add to the end waits with the field as it is', async () => {
    const n = card({ SentenceAudio: '[sound:old.mp3]' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        mapping: withModes({ sentenceAudio: 'append' }),
        audio: async () => ({ wait: WAIT })
      })
    );

    expect(result.waiting).toEqual({
      field: 'SentenceAudio',
      mode: 'append',
      fieldAtTap: '[sound:old.mp3]',
      wait: WAIT
    });
    expect(n.fields.SentenceAudio.value).toBe('[sound:old.mp3]');
  });

  it('overwrite keeps the field until the clip comes, and remembers what it held', async () => {
    const n = card({ SentenceAudio: '[sound:yomitan.mp3]' });
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        mapping: withModes({ sentenceAudio: 'overwrite' }),
        audio: async () => ({ wait: WAIT })
      })
    );

    expect(n.fields.SentenceAudio.value).toBe('[sound:yomitan.mp3]');
    expect(updates(calls)[0]).not.toHaveProperty('SentenceAudio');
    expect(result.waiting).toEqual({
      field: 'SentenceAudio',
      mode: 'overwrite',
      fieldAtTap: '[sound:yomitan.mp3]',
      wait: WAIT
    });
  });

  it('overwrite of a field other roles fill too: they are written, their values kept around the clip', async () => {
    const n = card({ Sentence: 'Yomitan の文' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        mapping: withModes(
          { sentence: 'overwrite', sentenceAudio: 'overwrite', link: 'overwrite' },
          { sentenceAudio: 'Sentence', link: 'Sentence' }
        ),
        audio: async () => ({ wait: WAIT })
      })
    );

    expect(n.fields.Sentence.value).toBe('<b>猫</b>が好きだ。<br>/open?book=b1&pos=42');
    expect(result.waiting).toEqual({
      field: 'Sentence',
      mode: 'overwrite',
      fieldAtTap: '<b>猫</b>が好きだ。<br>/open?book=b1&pos=42',
      shared: { before: ['<b>猫</b>が好きだ。'], after: ['/open?book=b1&pos=42'] },
      wait: WAIT
    });
  });

  it('only the waiting audio: no "Nothing new to add"', async () => {
    const n = card({
      Sentence: '<b>猫</b>が好きだ。',
      Picture: '<img src="ttsu-cover-b1.jpg">',
      ReaderLink: '/open?book=b1&pos=42'
    });
    n.tags.push('猫の本');
    const { anki, calls } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input({ audio: async () => ({ wait: WAIT }) }));

    expect(updates(calls)).toEqual([]);
    expect(describeResult(result)).toBe(
      'Sentence audio will be added when the library server can be reached. Already there: sentence, cover, link to the passage, tag.'
    );
  });

  it('a note type without the audio field: left out with the reason, nothing waits', async () => {
    const n = note(300, { Key: '猫', Sentence: '', Picture: '', ReaderLink: '' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(anki, input({ audio: async () => ({ wait: WAIT }) }));

    expect(result.waiting).toBeUndefined();
    expect(result.skipped).toContainEqual({
      what: 'sentence audio',
      reason: 'the note type has no field "SentenceAudio"'
    });
  });
});

// ------------------------------------------------- the sentence, picked once the card is known

describe('the sentence is picked once the card is known (fix of 2026-11-15)', () => {
  const OVERWRITE = {
    'JP Mining Note': {
      sentence: { field: 'Sentence', mode: 'overwrite' as const },
      sentenceAudio: { field: 'SentenceAudio', mode: 'overwrite' as const },
      cover: { field: 'Picture', mode: 'fill-if-empty' as const },
      link: { field: 'ReaderLink', mode: 'overwrite' as const }
    }
  };
  const YOMITAN = '<b>猫</b>が好きだ。';
  const card = () =>
    note(5_000, { Key: '猫', Sentence: YOMITAN, SentenceAudio: '', Picture: '', ReaderLink: '' });
  /** As reader-enrich.ts does: the card's own sentence is placed in the book at 42. */
  const placed = (text: string) => ({ text, html: text, position: 42 });
  const chooser = (selection: Parameters<typeof chooseSentence>[0]['selection']) =>
    ((n: NoteInfo, cardText: string | null) =>
      chooseSentence({ selection, lookup: null }, n.noteId, () =>
        cardText ? placed(cardText) : null
      )) as EnrichInput['chooseSentence'];
  const linkAt = (s: { position: number } | null) => `/open?book=b1&pos=${s?.position ?? 0}`;

  it("no selection: the card's own sentence gives the audio and link, and stays as Yomitan wrote it (Overwrite too)", async () => {
    const n = card();
    const { anki } = fakeAnki({ notes: [n] });
    const asked: string[] = [];
    const result = await enrichLastCard(
      anki,
      input({
        mapping: OVERWRITE,
        sentence: null,
        chooseSentence: chooser(null),
        link: linkAt,
        audio: async (s) => {
          asked.push(s.text);
          return { fileName: 'ttsu-b1-2000-6000.mp3', load: async () => 'QVVESU8=' };
        }
      })
    );
    expect(asked).toEqual(['猫が好きだ。']);
    expect(n.fields.Sentence.value).toBe(YOMITAN);
    expect(n.fields.SentenceAudio.value).toBe('[sound:ttsu-b1-2000-6000.mp3]');
    expect(n.fields.ReaderLink.value).toBe('/open?book=b1&pos=42');
    expect(result.sentenceSource).toBe('card');
    expect(result.sentence?.text).toBe('猫が好きだ。');
    expect(result.kept).toContain('sentence');
    expect(result.added).not.toContain('sentence');
    expect(describeResult(result)).toContain('Already there: sentence');
  });

  it("ignores Yomitan's selection of the word (set by a script)", async () => {
    const n = card();
    const { anki } = fakeAnki({ notes: [n] });
    await enrichLastCard(
      anki,
      input({
        mapping: OVERWRITE,
        sentence: null,
        chooseSentence: chooser({
          at: 9_000,
          byUser: false,
          sentence: () => ({ text: '猫', html: '猫', position: 42 })
        }),
        link: linkAt
      })
    );
    expect(n.fields.Sentence.value).toBe(YOMITAN);
  });

  it("the user's own selection made after the card replaces the sentence under Overwrite", async () => {
    const n = card();
    const { anki } = fakeAnki({ notes: [n] });
    const asked: string[] = [];
    const result = await enrichLastCard(
      anki,
      input({
        mapping: OVERWRITE,
        sentence: null,
        chooseSentence: chooser({
          at: 9_000,
          byUser: true,
          sentence: () => ({
            text: '前の文。猫が好きだ。',
            html: '前の文。猫が好きだ。',
            position: 38
          })
        }),
        link: linkAt,
        audio: async (s) => {
          asked.push(s.text);
          return { fileName: 'ttsu-b1-1000-6000.mp3', load: async () => 'QVVESU8=' };
        }
      })
    );
    expect(n.fields.Sentence.value).toBe('前の文。猫が好きだ。');
    expect(asked).toEqual(['前の文。猫が好きだ。']);
    expect(n.fields.ReaderLink.value).toBe('/open?book=b1&pos=38');
    expect(result.sentenceSource).toBe('selection');
    expect(result.replaced).toContain('sentence');
  });

  it('a note type without a Sentence field and no lookup: no sentence, with the reason', async () => {
    const n = note(5_000, { Key: '猫', SentenceAudio: '' });
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        mapping: {
          'JP Mining Note': { sentenceAudio: { field: 'SentenceAudio', mode: 'overwrite' } }
        },
        sentence: null,
        chooseSentence: chooser(null),
        noSentenceReason: 'select the sentence',
        link: linkAt
      })
    );
    expect(result.skipped).toContainEqual({
      what: 'sentence audio',
      reason: 'select the sentence'
    });
    expect(result.sentence).toBeNull();
  });

  it("waiting sentence audio keeps the card's sentence for later", async () => {
    const n = card();
    const { anki } = fakeAnki({ notes: [n] });
    const result = await enrichLastCard(
      anki,
      input({
        mapping: OVERWRITE,
        sentence: null,
        chooseSentence: chooser(null),
        link: linkAt,
        audio: async () => ({ wait: 'later' })
      })
    );
    expect(result.waiting).toBeTruthy();
    expect(result.sentence).toEqual({ text: '猫が好きだ。', html: '猫が好きだ。', position: 42 });
    expect(n.fields.Sentence.value).toBe(YOMITAN);
  });
});
