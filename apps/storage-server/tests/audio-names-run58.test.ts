/**
 * Daily run 58 (2026-12-24): five audio dramas with a garbled, missing or wrong author. The tags
 * are the ones on the files, as ffprobe gave them.
 */
import { describe, expect, it } from 'vitest';
import { TORRENT_CORRECTIONS, type TorrentCorrection } from '../src/cleanup/audio/meta-corrections';
import { decideUnit, seriesAuthors, type SameBookUnit } from '../src/cleanup/audio/meta-decide';
import type { MetaEvidence, RecordBrief } from '../src/cleanup/audio/meta-evidence';
import { metaEvidenceText } from '../src/cleanup/audio/meta-prompt';
import { isNotPerson, metaRules, nameRole, recordAuthors } from '../src/cleanup/audio/meta-rules';
import {
  decodeLatin1ShiftJis,
  decodeMojibake,
  isUnreadable,
  readableTags,
} from '../src/cleanup/audio/mojibake';

const ARTIST = '\x8br\x96{\x81F\x93n \x8dq';
const TITLE =
  '\x82\xbd\x82\xc6\x82\xa6\x82\xce\x82\xb1\x82\xf1\x82\xc8\x83o\x81[\x83X\x83f\x81[\x83\\\x83\x93\x83O \x82\xbb\x82\xcc1';

function ev(over: Partial<MetaEvidence> = {}): MetaEvidence {
  return {
    kind: 'no_record',
    name: 'name',
    minutes: 60,
    files: 1,
    copies: 1,
    stage4: { class: 'unknown', reason: null, detail: null },
    title: 'Title',
    otherTitles: [],
    seriesTitles: [],
    volume: null,
    drama: true,
    dramaNumber: null,
    nameAuthors: [],
    tagNarrators: [],
    paths: ['x/Title.mp3'],
    tags: null,
    record: null,
    candidates: [],
    ...over,
  };
}

describe('Shift-JIS tags read as Latin-1', () => {
  it('are decoded, also when cut in the middle of a character', () => {
    expect(decodeLatin1ShiftJis(ARTIST)).toBe('脚本：渡 航');
    expect(decodeLatin1ShiftJis(TITLE)).toBe('たとえばこんなバースデーソング その1');
    expect(decodeLatin1ShiftJis('\x93n \x8dq\x8d')).toBe('渡 航');
  });

  it('leave real text and the CP437 names alone', () => {
    for (const s of ['17: Galápagos Encounter', 'Pokémon', '渡航', 'plain', '渡\x8d'])
      expect(decodeLatin1ShiftJis(s), s).toBeNull();
    expect(decodeMojibake(ARTIST)).toBeNull();
  });

  it('a tag that stays unreadable is left out', () => {
    expect(readableTags({ artist: ARTIST, title: 'a\x81', album: 'アルバム' })).toEqual({
      artist: '脚本：渡 航',
      album: 'アルバム',
    });
    expect(isUnreadable('行1\n行2\t')).toBe(false);
  });
});

describe('the author from the tags', () => {
  const authors = (artist: string) =>
    metaRules(ev({ tags: { artist } }), null, false).authors.value;

  it('without the role written before it; a script writer only when no other writer is listed', () => {
    expect(authors(ARTIST)).toEqual(['渡航']);
    expect(authors('脚本：渡 航')).toEqual(['渡航']);
    expect(authors('原作：渡 航, 脚本：別 人')).toEqual(['渡航']);
    expect(authors('朗読：別 人')).toBeNull();
    expect(authors('辻村深月')).toEqual(['辻村深月']);
  });

  it('never a channel', () => {
    expect(isNotPerson('KADOKAWAオフィシャルチャンネル', null)).toBe(true);
    expect(authors('KADOKAWAオフィシャルチャンネル')).toBeNull();
  });

  it('roles written together: 原案・監修/山田悠介 is an author, 監修・訳 is not', () => {
    expect(nameRole('原案・監修/山田悠介')).toEqual({ name: '山田悠介', role: '原案・監修' });
    const r = (list: string[]) =>
      recordAuthors({
        authors: list,
        publisher: '小学館',
        description: '',
      } as unknown as RecordBrief).value;
    expect(r(['江坂純', '原案・監修/山田悠介'])).toEqual(['江坂純', '山田悠介']);
    expect(r(['江坂純', '監修・訳/山田悠介'])).toEqual(['江坂純']);
  });

  it('the category before a title goes', () => {
    const title = '(一般小説) やはり俺の青春ラブコメはまちがっている。 第07巻 ドラマCD';
    expect(metaRules(ev({ title }), null, false).title.value).toBe(
      'やはり俺の青春ラブコメはまちがっている。 第07巻 ドラマCD',
    );
  });
});

it("garbled text is never a value: not the rules', not a model's", () => {
  const e = ev({ nameAuthors: ['a\x81\x93b'], tagNarrators: ['a\x81\x93b'] });
  const a = { title: 'a\x81\x93b', authors: ['a\x81\x93b'], narrators: null, series: null };
  const answer = { record: null, drama: null, confidence: {}, ...a };
  const f = decideUnit(
    e,
    { primary: answer, secondary: answer },
    metaEvidenceText(e) + 'a\x81\x93b',
    {
      multiNarratorMin: 2,
    },
  ).fields;
  expect(f.authors!.decision.value).toBeNull();
  expect(f.narrators!.decision.value).toBeNull();
  expect(f.title!.decision.value).toBe('Title');
});

describe("a recording no store lists takes its series' author", () => {
  const S = 'やはり俺の青春ラブコメはまちがっている。';
  const unit = (
    key: string,
    authors: string[],
    over: Partial<SameBookUnit> = {},
  ): SameBookUnit => ({
    key,
    name: key,
    audibleSeries: true,
    audibleRecord: true,
    title: key,
    authors,
    series: [{ name: S, position: 1 }],
    sureAuthors: true,
    ...over,
  });
  const cd = (over: Partial<SameBookUnit> = {}) =>
    unit('cd', [], {
      sureAuthors: false,
      noRecord: true,
      series: [{ name: `${S} ドラマCD`, position: null }],
      ...over,
    });

  it('when every confirmed recording has them, at least two', () => {
    const v = [unit('1', ['渡航']), unit('2', ['渡航', '白鳥士郎'])];
    expect(seriesAuthors([...v, cd()])).toEqual(new Map([['cd', ['渡航']]]));
    expect(seriesAuthors([v[0], cd()]).size).toBe(0);
    expect(seriesAuthors([...v, unit('3', ['別人']), cd()]).size).toBe(0);
    expect(seriesAuthors([v[0], unit('g', ['渡航'], { sureAuthors: false }), cd()]).size).toBe(0);
  });

  it("never over an author it has, the user's value, an AI book, or another series", () => {
    const v = [unit('1', ['渡航']), unit('2', ['渡航'])];
    for (const over of [
      { authors: ['別人'] },
      { userAuthors: true },
      { noRecord: false },
      { series: [{ name: `${S}アンソロジー`, position: 1 }] },
      { series: null },
    ])
      expect(seriesAuthors([...v, cd(over)]).size, JSON.stringify(over)).toBe(0);
  });
});

it('the corrections are readable and give each field once per recording', () => {
  const keys = TORRENT_CORRECTIONS.map((c: TorrentCorrection) => `${c.torrent}|${c.field}`);
  expect(new Set(keys).size).toBe(keys.length);
  expect(TORRENT_CORRECTIONS.some((c) => isUnreadable(JSON.stringify(c)))).toBe(false);
});
