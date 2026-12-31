/**
 * WP21d: audiobook stage 5 (metadata decisions). The rules on the live cases of the labeled
 * books; the stage through the service and the routes with the AI stand-in (setup E: both
 * models, record choice for review units, never invent, a blocked answer); restarts asking
 * nothing again; a rules change decided again without asking; a user value kept; the spending
 * limit pausing the stage on the page; labeled-only; On refused; EXPLAIN of every polled query.
 */
import type Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AnthropicProvider, OpenAiProvider } from '../src/ai/providers';
import { setUserValue, valuesOf } from '../src/cleanup/ai-decide/values';
import { onAudioStagePaused, getAudioStage } from '../src/cleanup/audio/audio-stages';
import { EvidenceBuilder } from '../src/cleanup/audio/meta-evidence';
import { cleanStoreTitle, metaRules, recordAuthors } from '../src/cleanup/audio/meta-rules';
import { sameBookSeries } from '../src/cleanup/audio/meta-decide';
import { saveChoice } from '../src/cleanup/audio/saved-choices';
import { META_PROMPT_VERSION, META_SYSTEM, metaUserText } from '../src/cleanup/audio/meta-prompt';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { startAiStandin } from './helpers/ai-standin';
import { liveCases, liveLabels, seedStage4, type SeedUnit } from './helpers/audio-meta-seed';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';
import { measureInThisFile } from './helpers/measuring';

function freshDb(): Database.Database {
  const s = initCleanupDatabase(makeTempDir('wp21d-meta'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
}

function evidence(db: Database.Database, key: string) {
  const u = EvidenceBuilder.units(db, 's4-test').find((x) => x.unit_key === key)!;
  return new EvidenceBuilder(db).build(u);
}

measureInThisFile();

describe("the same book's series in Audible's name (2026-11-20)", () => {
  const audible = (
    key: string,
    title: string,
    authors: string[],
    name: string,
    position: number,
    confirmed = true,
  ) => ({
    key,
    name: key,
    audibleRecord: true,
    audibleSeries: confirmed,
    title,
    authors,
    series: [{ name, position, label: String(position) }],
  });
  const other = (
    key: string,
    title: string,
    authors: string[],
    series: { name: string; position: number | null }[] | null,
  ) => ({
    key,
    name: key,
    audibleRecord: false,
    audibleSeries: false,
    title,
    authors,
    series,
  });
  it("takes the Audible edition's series for the same book only", () => {
    const found = sameBookSeries([
      audible('a1', '魔眼の匣の殺人', ['今村昌弘'], '「屍人荘の殺人」シリーズ', 2),
      audible('a2', '教場', ['長岡弘樹'], '教場', 3, false),
      other('j1', '魔眼の匣の殺人', ['今村 昌弘'], [{ name: '屍人荘の殺人', position: 2 }]),
      // Another author's book of the same title: not the same book.
      other('j2', '魔眼の匣の殺人', ['別人'], null),
      // The Audible edition's own series is unconfirmed: nothing is copied.
      other('j3', '教場', ['長岡弘樹'], [{ name: '教場', position: 1 }]),
      // Only the series name is the same (another book): not done (measured wrong).
      other('j4', '兇人邸の殺人', ['今村昌弘'], [{ name: '屍人荘の殺人', position: 3 }]),
      // Already the same: nothing to change.
      other(
        'j5',
        '魔眼の匣の殺人',
        ['今村昌弘'],
        [{ name: '「屍人荘の殺人」シリーズ', position: 2 }],
      ),
    ]);
    expect([...found.keys()]).toEqual(['j1']);
    expect(found.get('j1')).toEqual({
      series: [{ name: '「屍人荘の殺人」シリーズ', position: 2, label: '2' }],
      from: 'a1',
    });
  });
});

describe('stage 5 rules on the live cases', () => {
  const db = freshDb();
  seedStage4(db, liveCases());
  const rules = (key: string) => {
    const ev = evidence(db, key);
    return metaRules(ev, ev.record, ev.stage4.class === 'auto' && ev.kind === 'record');
  };

  it('titles: Audible prefixes, imprints, a publisher after a colon and ＜collections＞ out; ＜上＞ kept', () => {
    expect(
      cleanStoreTitle('[4巻] やはり俺の青春ラブコメはまちがっている。４（ガガガ文庫）: （小学館）'),
    ).toBe('やはり俺の青春ラブコメはまちがっている。4');
    expect(cleanStoreTitle('精霊幻想記　3.決別の鎮魂歌 HJ文庫(ホビージャパン)')).toBe(
      '精霊幻想記 3.決別の鎮魂歌',
    );
    expect(cleanStoreTitle('夏に溺れる　ガガガ文庫')).toBe('夏に溺れる');
    expect(cleanStoreTitle('鏡　＜田中芳樹短篇小説＞')).toBe('鏡');
    expect(cleanStoreTitle('[5巻・下] ウィザーズ・ブレインV 賢人の庭＜下＞')).toBe(
      'ウィザーズ・ブレインV 賢人の庭＜下＞',
    );
    expect(cleanStoreTitle('掟上今日子の備忘録（文庫版）')).toBe('掟上今日子の備忘録');
    expect(rules('u:cop').title).toMatchObject({ value: 'コップクラフト5', auto: true });
  });

  it('authors: translators out by the description, foreign + Japanese name open, 原作 kept, companies out', () => {
    expect(rules('u:genji').authors).toEqual({ value: ['紫式部'], auto: true, reason: null });
    expect(rules('u:homo').authors).toMatchObject({
      value: ['ユヴァル・ノア・ハラリ', '柴田裕之'],
      auto: false,
    });
    expect(rules('u:holmes').authors).toEqual({
      value: ['アーサー・コナン・ドイル'],
      auto: true,
      reason: null,
    });
    expect(rules('u:melos').authors).toMatchObject({ value: [], auto: false });
    expect(
      recordAuthors({
        ...evidence(db, 'u:genji').record!,
        authors: ['著/藤咲 あゆな', '原作/堀田 敦子'],
        description: '',
      }).value,
    ).toEqual(['藤咲あゆな', '堀田敦子']);
    expect(
      recordAuthors({
        ...evidence(db, 'u:genji').record!,
        authors: ['ヨースタイン・ゴルデル（著）', '須田 朗（監修）', '池田 香代子（訳）'],
        description: '',
      }),
    ).toEqual({ value: ['ヨースタイン・ゴルデル'], auto: true, reason: null });
    // でじじ is Pan Rolling's store, never an author (T037 日本国憲法; アイヌ神話 keeps 中田千畝).
    const panRolling = {
      ...evidence(db, 'u:genji').record!,
      publisher: 'パンローリング株式会社',
      description: '',
    };
    expect(recordAuthors({ ...panRolling, authors: ['でじじ'] })).toMatchObject({
      value: [],
      auto: false,
    });
    expect(recordAuthors({ ...panRolling, authors: ['中田 千畝', 'でじじ'] })).toEqual({
      value: ['中田千畝'],
      auto: true,
      reason: null,
    });
  });

  it('series: Audible position, odd labels and short names open, drama CDs twice, imprints never', () => {
    expect(rules('u:genji').series).toMatchObject({
      value: [{ name: '源氏物語', position: 8 }],
      auto: true,
    });
    // Only the printed label is odd and the torrent's [01] agrees: Audible's series stands.
    expect(rules('u:sawazaki').series).toMatchObject({ auto: true, final: true });
    const sawazaki = evidence(db, 'u:sawazaki');
    const series = (ev: typeof sawazaki, rec = ev.record!) => metaRules(ev, rec, true).series;
    // The torrent's [02] contradicts Audible's 1 (史上最強の哲学入門 東洋の哲人たち): open.
    const second = { ...sawazaki, paths: sawazaki.paths.map((p) => p.replace('[01]', '[02]')) };
    expect(series(second)).toMatchObject({
      auto: false,
      reason: expect.stringMatching(/differs from the torrent/),
    });
    expect(series(second).final).toBeFalsy();
    // No Audible position: open (the models may give one, as on キノの旅).
    const noSort = { ...sawazaki.record!, series: [{ ...sawazaki.record!.series[0], sort: null }] };
    expect(series(sawazaki, noSort as never).final).toBeFalsy();
    // Not from Audible, or the record not confirmed: never final.
    expect(series(sawazaki, { ...sawazaki.record!, source: 'kikubon' }).final).toBeFalsy();
    expect(metaRules(sawazaki, sawazaki.record!, false).series).toMatchObject({
      auto: false,
      final: false,
    });
    expect(rules('u:hoshi').series).toMatchObject({
      auto: false,
      reason: expect.stringMatching(/short series name/),
    });
    expect(rules('u:honzuki6').series).toMatchObject({
      auto: true,
      value: [
        { name: '本好きの下剋上 ドラマCD', position: 6 },
        { name: '本好きの下剋上', position: null, label: 'drama' },
      ],
    });
    expect(rules('u:cop').series).toEqual({ value: [], auto: true });
    expect(rules('u:honzuki6').drama).toEqual({ value: true, auto: true, final: true });
    expect(rules('u:melos').drama.value).toBe(true);
  });

  it('records not confirmed, no record, AI books: open, from the names', () => {
    const r = rules('u:arslan2');
    expect(r.record).toMatchObject({ value: 'kikubon:19', auto: false });
    expect(r.title.auto).toBe(false);
    const ai = rules('u:ai');
    expect(ai.series).toMatchObject({
      value: [{ name: '薬屋のひとりごと', position: 4 }],
      auto: false,
    });
    expect(ai.title).toMatchObject({ value: '薬屋のひとりごと4', auto: false });
    expect(rules('u:naomi').title).toMatchObject({ value: 'ナオミとカナコ', auto: false });
  });

  it('the prompt carries the confirmed rules and the evidence, never a label', () => {
    expect(META_SYSTEM).toContain('ウィリアム・シェークスピア');
    expect(META_SYSTEM).toMatch(/柴田裕之 is the\s+translator/);
    expect(META_SYSTEM).toMatch(/ドラマCD" with its number AND in "X" with\s+position null/);
    expect(META_SYSTEM).not.toMatch(/omnibus|N\.1/);
    const text = metaUserText(evidence(db, 'u:arslan2'));
    expect(text).toContain('## Store records to choose from');
    expect(text).toContain('id: kikubon:19');
    expect(text).toContain('id: kikubon:20');
  });
});

// ---------------------------------------------------------------------------------------------
// the stage through the service and the routes

type Ans = Record<string, unknown> | 'block' | 'bad';
/** Answers per unit name: [Haiku's, Luna's]. */
function answers(): Record<string, [Ans, Ans]> {
  const same = (a: Record<string, unknown>): [Ans, Ans] => [a, a];
  return {
    '源氏物語 第八帖 花宴': same({
      title: '源氏物語 第八帖 花宴',
      authors: ['紫式部'],
      narrators: ['岡崎弥保'],
      series: [{ name: '源氏物語', position: 8, label: '8' }],
      drama: false,
    }),
    'ホモ・デウス 上': same({
      title: 'ホモ・デウス 上',
      authors: ['ユヴァル・ノア・ハラリ'],
      narrators: ['金子由之'],
      series: [],
      drama: false,
    }),
    私が殺した少女: same({
      title: '私が殺した少女',
      authors: ['原りょう'],
      narrators: ['大塚明夫'],
      series: [{ name: '探偵・沢崎シリーズ', position: 2, label: '2' }],
      drama: false,
    }),
    'アルスラーン戦記2 王子二人': same({
      record: 'kikubon:19',
      title: 'アルスラーン戦記2 王子二人',
      authors: ['田中芳樹'],
      narrators: ['下山吉光'],
      series: [{ name: 'アルスラーン戦記', position: 2, label: '2' }],
      drama: false,
    }),
    迷子の録音: [
      { record: 'audible:B0MAYOIA01', title: '迷子の録音 1' },
      { record: 'audible:B0MAYOIA02', title: '迷子の録音 2' },
    ],
    // 奥田英朗 is not in the evidence: never invented.
    ナオミとカナコ: [
      { title: 'ナオミとカナコ', authors: ['奥田英朗'], narrators: ['千衣子', '桜木繭子'] },
      { title: 'ナオミとカナコ', authors: [], narrators: ['千衣子', '桜木繭子'] },
    ],
    薬屋のひとりごと４: same({
      title: '薬屋のひとりごと4',
      authors: ['日向夏'],
      series: [{ name: '薬屋のひとりごと', position: 4, label: '4' }],
    }),
    'ざこラジ 第1回': [{ title: 'ざこラジ 第1回' }, 'block'],
    '走れメロス ドラマCD': same({
      title: '名作文学（笑）シリーズ 走れメロス',
      authors: [],
      drama: true,
    }),
    星を編む: same({
      title: '星を編む',
      authors: ['凪良ゆう'],
      series: [{ name: '星', position: 2, label: '2' }],
    }),
    コップクラフト５: ['bad', { title: 'コップクラフト5', authors: ['賀東招二'] }],
  };
}

let standin: Awaited<ReturnType<typeof startAiStandin>> | null = null;
let env: CleanupEnv | null = null;
afterEach(async () => {
  await env?.close();
  env = null;
  await standin?.close();
  standin = null;
});

async function makeStage(units: SeedUnit[] = liveCases()) {
  const table = answers();
  standin = await startAiStandin({
    answer: ({ provider, user }: { provider: string; user: string }) => {
      const name = /^name: (.*)$/m.exec(user)?.[1] ?? '';
      const pair = table[name];
      const a = pair?.[provider === 'anthropic' ? 0 : 1];
      if (!a) return { kind: 'json', json: {} };
      if (a === 'block') return { kind: provider === 'openai' ? 'content_filter' : 'refusal' };
      if (a === 'bad') return { kind: 'text', text: 'Not sure.' };
      return {
        kind: 'json',
        json: {
          record: null,
          title: null,
          authors: null,
          narrators: null,
          series: null,
          drama: null,
          confidence: {},
          ...a,
        },
      };
    },
  });
  const labels = JSON.stringify(liveLabels(units));
  const made = await makeCleanupEnv({
    service: {
      aiProviders: (p, key) =>
        p === 'anthropic'
          ? new AnthropicProvider(key, standin!.anthropicUrl)
          : new OpenAiProvider(key, standin!.openaiUrl),
    },
    audio: {
      readLabels: () => ({ text: labels, error: null }),
    },
  });
  await made.setup();
  env = made.env;
  const db = env.cleanupDb;
  seedStage4(db, units);
  env.service.aiCore.secrets.put('anthropicApiKey', 'sk-ant-test-0000', Date.now());
  env.service.aiCore.secrets.put('openaiApiKey', 'sk-openai-test-0000', Date.now());
  return { env, db, token: env.userToken() };
}

function untilDone(e: CleanupEnv) {
  return until(
    'stage 5 done',
    async () => {
      await e.audio!.tick();
      const p = e.audio!.stage5.progress();
      return p?.phase === 'done' ? p : null;
    },
    { every: 30 },
  );
}

const value = (db: Database.Database, key: string, field: string) =>
  valuesOf(db, 'audio5', key).find((v) => v.field === field)!;

describe('stage 5 through the service', () => {
  it('runs as Preview from the routes: setup E per field, the record choice, never invent, the gate', async () => {
    const { env: e, db, token } = await makeStage();
    const api = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    // On is refused; nothing is asked before a spending limit is set.
    const on = await api(request(e.app).put('/api/v1/cleanup/audio/stages/5')).send({ mode: 'on' });
    expect(on.status).toBe(409); // only stage 6 (the build, WP21e-1) can be On
    e.service.aiCore.updateSettings({
      modes: {
        'claude-haiku-5-5': 'direct',
        'gpt-6-luna': 'direct',
        'gpt-6.1-sol': 'direct',
        'claude-sonnet-5-5': 'direct',
      },
    });
    expect(
      (await api(request(e.app).put('/api/v1/cleanup/audio/stages/5')).send({ mode: 'analyse' }))
        .status,
    ).toBe(200);
    await until('stage 5 at the models, paused for the spending limit', async () => {
      await e.audio!.tick();
      return (
        e.audio!.stage5.progress()?.phase === 'models' && getAudioStage(db, 5).pauseReason === 'ai'
      );
    });
    const waiting = (await api(request(e.app).get('/api/v1/cleanup/audio/status'))).body.stage5;
    expect(waiting.progress.phase).toBe('models');
    expect(waiting.waiting).toBe('Set a monthly spending limit first (Settings > AI)');
    expect(getAudioStage(db, 5).pauseReason).toBe('ai');
    expect(
      standin!.calls.filter((c: { path: string }) => /messages|completions/.test(c.path)).length,
    ).toBe(0);

    e.service.aiCore.updateSettings({ spendLimitUsd: 1 });
    const p = await untilDone(e);
    expect(p.error).toBeNull();
    expect(getAudioStage(db, 5).pauseReason).toBeNull();
    // Both models read every recording (13 units x 2), each once.
    const asked = standin!.calls.filter(
      (c: { path: string }) => c.path === '/v1/messages' || c.path === '/v1/chat/completions',
    );
    expect(asked.length).toBe(26);
    expect(
      new Set(asked.map((c: { user: string; provider: string }) => c.provider + c.user)).size,
    ).toBe(26);

    // Rules kept where both models agree with them; open fields both agreed on are applied.
    expect(value(db, 'u:genji', 'authors')).toMatchObject({
      value: ['紫式部'],
      source: 'rules',
      flagged: false,
    });
    expect(value(db, 'u:homo', 'authors')).toMatchObject({
      value: ['ユヴァル・ノア・ハラリ'],
      source: 'both_models',
    });
    // Audible's series stands even though both stand-in models say 2 (only its printed label
    // is odd, and the torrent's [01] agrees; decided 2026-11-19 after the random check).
    expect(value(db, 'u:sawazaki', 'series')).toMatchObject({
      value: [{ name: '探偵・沢崎シリーズ', position: 1 }],
      source: 'rules',
      flagged: false,
    });
    expect(value(db, 'u:hoshi', 'series')).toMatchObject({ source: 'both_models' });
    // A review unit: both picked kikubon 19, so the record and its fields are applied.
    expect(value(db, 'u:arslan2', 'record')).toMatchObject({
      value: 'kikubon:19',
      source: 'both_models',
      flagged: false,
    });
    expect(value(db, 'u:arslan2', 'series')).toMatchObject({
      value: [{ name: 'アルスラーン戦記', position: 2 }],
      source: 'rules',
    });
    expect(value(db, 'u:arslan2', 'publisher')).toMatchObject({
      value: 'らいおんbooks',
      source: 'rules',
      flagged: false,
    });
    // The models disagree on the record: Luna's pick, unconfirmed; its fields flagged with it.
    expect(value(db, 'u:unsure', 'record')).toMatchObject({
      value: 'audible:B0MAYOIA02',
      source: 'secondary_guess',
      flagged: true,
    });
    expect(value(db, 'u:unsure', 'store_id')).toMatchObject({
      value: 'audible:B0MAYOIA02',
      source: 'rules_guess',
      flagged: true,
    });
    // Never invent: 奥田英朗 is in no evidence, so only Luna's [] answered.
    expect(value(db, 'u:naomi', 'authors')).toMatchObject({
      source: 'secondary_guess',
      flagged: true,
      value: [],
    });
    expect(value(db, 'u:naomi', 'narrators')).toMatchObject({
      value: ['千衣子', '桜木繭子'],
      source: 'both_models',
    });
    expect(value(db, 'u:naomi', 'multi_narr')).toMatchObject({
      value: true,
      source: 'both_models',
    });
    expect(p.invented).toBeGreaterThanOrEqual(2);
    // AI book: the series both models parsed from the names.
    expect(value(db, 'u:ai', 'series')).toMatchObject({
      value: [{ name: '薬屋のひとりごと', position: 4 }],
      source: 'both_models',
    });
    expect(value(db, 'u:ai', 'store_id')).toMatchObject({
      value: null,
      source: 'unknown',
      flagged: false,
    });
    // A blocked answer is final: the radio clip's title is Luna-less, so the rules' guess.
    expect(value(db, 'u:radio', 'title')).toMatchObject({ source: 'rules_guess', flagged: true });
    const blocked = db
      .prepare(`SELECT state FROM ai_requests WHERE item_key = 'u:radio' AND model = 'gpt-6-luna'`)
      .get() as { state: string };
    expect(blocked.state).toBe('blocked');
    // Haiku's bad answer is invalid; the rules' automatic title stays.
    expect(value(db, 'u:cop', 'title')).toMatchObject({
      value: 'コップクラフト5',
      source: 'rules',
    });

    // The gate: every field on the labeled books, automatic values only.
    expect(p.gate!.passed).toBe(true);
    expect(p.gate!.fields.title.auto).toBeGreaterThan(5);
    // The one miss is 私が殺した少女's series: Audible's position 1 stands (as live, A052).
    expect(p.gate!.misses.map((m) => `${m.id} ${m.field} ${m.source}`)).toEqual([
      'L3 series rules',
    ]);
    expect(p.cost!.costUsd).toBeGreaterThan(0);
    expect(p.cost!.items).toBe(13);
    // The answers in use, whatever run asked them (a run again shows these, not its own 0).
    const inUse = (p as unknown as { inUse: { answered: number; costUsd: number } }).inUse;
    expect(inUse.answered).toBeGreaterThan(20);
    expect(inUse.costUsd).toBeCloseTo(p.cost!.costUsd, 6);

    // The lists and the AI status.
    const flagged = await api(request(e.app).get('/api/v1/cleanup/audio/meta?list=flagged'));
    expect(flagged.status).toBe(200);
    expect(flagged.body.items.map((x: { unitKey: string }) => x.unitKey)).toContain('u:unsure');
    const byField = await api(
      request(e.app).get('/api/v1/cleanup/audio/meta?list=field:authors:both_models'),
    );
    expect(byField.body.items.map((x: { unitKey: string }) => x.unitKey).sort()).toEqual([
      'u:homo',
      'u:melos',
    ]);
    expect((await api(request(e.app).get('/api/v1/cleanup/audio/meta?list=nope'))).status).toBe(
      400,
    );
    const ai = await api(request(e.app).get('/api/v1/cleanup/ai/status'));
    expect(ai.body.keys).toEqual({ anthropic: true, openai: true });
    expect(ai.body.spend.limitUsd).toBe(1);
    expect(JSON.stringify(ai.body)).not.toContain('sk-ant-test');
    // Settings > AI shows only the steps that ask models today, with the tasks they use.
    expect(
      ai.body.steps.map((s: { id: string; models: { task: string }[] }) => [
        s.id,
        s.models.map((m) => m.task),
      ]),
    ).toEqual([
      ['audio5', ['audio5.primary', 'audio5.secondary']],
      // WP21f-1: the new arrivals' second look (setup J).
      ['audio5.upgrade', ['audio5.upgradePrimary', 'audio5.upgradeSecondary']],
      ['calibre4', ['stage4.primary', 'stage4.secondary']],
      // WP20f: Calibre stage 5's genre and tag step.
      ['calibre5', ['stage5.primary', 'stage5.secondary']],
      // WP20g: the new Calibre books' second look (J) and their genres and tags.
      ['calibre4.upgrade', ['stage4.upgradePrimary', 'stage4.upgradeSecondary']],
      ['calibre5.arrivals', ['stage5.upgradePrimary', 'stage5.upgradeSecondary']],
      // 2026-12-28: whom a new light novel is for.
      ['audience', ['audience.primary', 'audience.secondary']],
    ]);
    // Check models is Settings > AI's (the shared layer); the cleanup's tasks show its result.
    const check = await api(request(e.app).post('/api/v1/ai/models/check'));
    expect(check.status).toBe(200);
    expect(
      check.body.models.find((m: { model: string }) => m.model === 'gpt-6-luna'),
    ).toMatchObject({ provider: 'openai', offered: true });
    const after = await api(request(e.app).get('/api/v1/cleanup/ai/status'));
    expect(
      after.body.tasks.find((t: { task: string }) => t.task === 'audio5.secondary'),
    ).toMatchObject({ model: 'gpt-6-luna', checked: true });
    const status = (await api(request(e.app).get('/api/v1/cleanup/audio/status'))).body.stage5;
    expect(status.progress.phase).toBe('done');
    expect(status.secondsLeft).toBe(0);
  });

  it('a restart and a re-analysis ask nothing again; a rules change decides again; a user value stays', async () => {
    const { env: e, db } = await makeStage();
    e.service.aiCore.updateSettings({
      modes: {
        'claude-haiku-5-5': 'direct',
        'gpt-6-luna': 'direct',
        'gpt-6.1-sol': 'direct',
        'claude-sonnet-5-5': 'direct',
      },
      spendLimitUsd: 1,
    });
    e.audio!.setMode(5, 'analyse');
    await untilDone(e);
    const asked = () =>
      standin!.calls.filter(
        (c: { path: string }) => c.path === '/v1/messages' || c.path === '/v1/chat/completions',
      ).length;
    const n = asked();
    setUserValue(db, 'audio5', 'u:cop', 'title', 'コップクラフト 5 (mine)', Date.now());
    e.audio!.reanalyse(5);
    const p = await untilDone(e);
    expect(asked()).toBe(n);
    expect(value(db, 'u:cop', 'title')).toMatchObject({
      value: 'コップクラフト 5 (mine)',
      source: 'user',
    });
    // A rules setting changes: decided again from the stored answers.
    updateSettings(db, { audiobooks: { ...getSettings(db).audiobooks, multiNarratorMin: 3 } });
    await e.audio!.tick();
    const again = await untilDone(e);
    expect(again.analysisId).toBe(p.analysisId);
    expect(asked()).toBe(n);
    // The dropped-answer count is the pass's own, not added to the last one's (it doubled live).
    expect(again.invented).toBe(p.invented);
    expect(value(db, 'u:hoshi', 'multi_narr').value).toBe(false);
    // Changed models ask again (only the new model).
    updateSettings(db, { models: { 'audio5.secondary': 'gpt-6.1-sol' } });
    await e.audio!.tick();
    await untilDone(e);
    const later = standin!.calls
      .filter((c: { path: string }) => c.path === '/v1/chat/completions')
      .slice(-13);
    expect(asked()).toBe(n + 13);
    expect(later.every((c: { model: string }) => c.model === 'gpt-6.1-sol')).toBe(true);
  });

  it('a library book keeps the answers it was built from when another copy of it joins (run 57)', async () => {
    const volume = (key: string, n: string, asin: string): SeedUnit => ({
      key,
      name: `月の影 影の海（${n}）\u3000十二国記 [${asin}]`,
      path: `Discord/moved/月の影 影の海（${n}）\u3000十二国記 [${asin}].m4b`,
      minutes: 450,
      labeled: false,
      cls: 'auto',
      record: {
        ...liveCases().find((u) => u.key === 'u:homo')!.record!,
        id: asin,
        title: `月の影 影の海（${n}）\u3000十二国記`,
        authors: ['小野 不由美'],
        narrators: ['羽飼 まり'],
        series: [{ name: '十二国記', sequence: n === '上' ? '2' : '3', sort: '2', id: 'S9' }],
      } as SeedUnit['record'],
    });
    const { env: e, db } = await makeStage([
      ...liveCases(),
      volume('u:new-jo', '上', 'B0DQ3MNKMR'),
      volume('u:new-ge', '下', 'B0DQ3BM8KW'),
      volume('u:new-j', '別', 'B0DQ3LQXS8'),
    ]);
    // Both were built from answers without the series in the title; the second book's title was
    // changed since.
    const book = db.prepare(
      `INSERT INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
       SELECT 'japanese', ?, ?, 'main', ?, ?, json_array(json_object('fileId', id, 'name', 'a.m4b')), ?, ?, 1
       FROM audio_files WHERE rel_path LIKE ?`,
    );
    const ask = db.prepare(
      `INSERT INTO ai_requests (stage, item_key, role, provider, model, prompt_version, evidence_hash, state, answer_json, created_at, answered_at)
       VALUES ('audio5', ?, ?, ?, ?, ?, 'old', 'answered', ?, 1, 1)`,
    );
    for (const [n, asin, now] of [
      ['上', 'B0DQ3MNKMR', '月の影 影の海（上）'],
      ['下', 'B0DQ3BM8KW', '月の影 影の海（下） 十二国記'],
      ['別', 'B0DQ3LQXS8', '月の影 影の海（別） 十二国記'],
    ]) {
      const decided = JSON.stringify({
        title: now,
        authors: ['小野不由美'],
        narrators: ['羽飼まり'],
      });
      book.run(`japanese/${n}`, `japanese/${n}`, n, `u:old-${n}`, decided, decided, `%${asin}%`);
      const answer = JSON.stringify({
        record: `audible:${asin}`,
        title: `月の影 影の海（${n}）`,
        authors: ['小野不由美'],
        narrators: ['羽飼まり'],
        series: [{ name: '十二国記', position: n === '上' ? 2 : 3, label: null }],
        drama: false,
        confidence: {},
      });
      ask.run(
        `u:old-${n}`,
        'primary',
        'anthropic',
        'claude-haiku-5-5',
        META_PROMPT_VERSION,
        answer,
      );
      ask.run(`u:old-${n}`, 'secondary', 'openai', 'gpt-6-luna', META_PROMPT_VERSION, answer);
      if (n !== '別') continue;
      // This one was a new arrival: the stronger pair (design J) decided its title.
      const strong = answer.replace('（別）', '（別） 十二国記');
      for (const role of ['upgradePrimary', 'upgradeSecondary'])
        ask.run(`u:old-${n}`, role, 'openai', `strong-${role}`, META_PROMPT_VERSION, strong);
      const id = db
        .prepare(
          `INSERT INTO audio_arrival_books (library, run_id, unit_key, copy_key, area, state, folder, base_folder, author, title, notes_json, files, pdfs, metadata, design)
           VALUES ('japanese', 1, 'u:old-別', 'c', 'main', 'built', 'japanese/別', 'japanese/別', '小野不由美', ?, '[]', 1, 0, '{}', 'J')`,
        )
        .run(now).lastInsertRowid;
      db.prepare(`UPDATE audio_library_books SET origin_ref = ? WHERE folder = 'japanese/別'`).run(
        `a:${id}`,
      );
    }
    // A twin of the first book, built from the same answers and taken out of the library since
    // (十二国記, 2026-12-24): it speaks for nothing, so the kept book's answers still stand.
    const file = db.prepare(
      `INSERT INTO audio_files (root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink, first_seen_at, seen_at, gone_at)
       SELECT 'library', ?, ext, kind, size, mtime_ms, dev, COALESCE(?, ino), 2, 1, 1, ?
       FROM audio_files WHERE root = 'torrents' AND rel_path LIKE ?`,
    );
    file.run('上/a.m4b', null, null, '%B0DQ3MNKMR%');
    file.run('下/a.m4b', null, null, '%B0DQ3BM8KW%');
    file.run('別/a.m4b', null, null, '%B0DQ3LQXS8%');
    const jo = db
      .prepare(`SELECT rel_path FROM audio_files WHERE root = 'torrents' AND rel_path LIKE ?`)
      .pluck()
      .get('%B0DQ3MNKMR%') as string;
    const twin = file.run(jo, 987654, 5, '%B0DQ3MNKMR%').lastInsertRowid;
    db.prepare(
      `INSERT INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
       SELECT library, 'japanese/上 (2)', base_folder, area, 'twin', unit_key, json_array(json_object('fileId', ?, 'name', 'a.m4b')), metadata, decided, 1
       FROM audio_library_books WHERE folder = 'japanese/上'`,
    ).run(twin);
    e.service.aiCore.updateSettings({
      modes: { 'claude-haiku-5-5': 'direct', 'gpt-6-luna': 'direct' },
      spendLimitUsd: 1,
    });
    e.audio!.setMode(5, 'analyse');
    await untilDone(e);
    const asked = (key: string) =>
      (
        db.prepare('SELECT COUNT(*) AS n FROM ai_requests WHERE item_key = ?').get(key) as {
          n: number;
        }
      ).n;
    expect(value(db, 'u:new-jo', 'title').value).toBe('月の影 影の海（上）');
    expect(asked('u:new-jo')).toBe(0);
    expect(value(db, 'u:new-ge', 'title').value).toBe('月の影 影の海（下） 十二国記');
    expect(asked('u:new-ge')).toBe(2);
    expect(value(db, 'u:new-j', 'title').value).toBe('月の影 影の海（別） 十二国記');
    expect(asked('u:new-j')).toBe(0);
  });

  it('pauses on the page when the spending limit is reached and goes on when it is raised', async () => {
    const { env: e, db } = await makeStage();
    const paused: string[] = [];
    const off = onAudioStagePaused((stage, reason) => paused.push(`${stage}:${reason}`));
    e.service.aiCore.updateSettings({
      modes: {
        'claude-haiku-5-5': 'direct',
        'gpt-6-luna': 'direct',
        'gpt-6.1-sol': 'direct',
        'claude-sonnet-5-5': 'direct',
      },
      spendLimitUsd: 0.002,
    });
    e.audio!.setMode(5, 'analyse');
    await until('stage 5 paused for the spending limit', async () => {
      await e.audio!.tick();
      return getAudioStage(db, 5).pauseReason === 'ai';
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(getAudioStage(db, 5).pauseDetail).toMatch(/^Monthly spending limit reached/);
    expect(paused).toContain('5:ai');
    const spent = (db.prepare('SELECT SUM(cost_usd) AS c FROM ai_requests').get() as { c: number })
      .c;
    expect(spent).toBeLessThanOrEqual(0.002);
    // While asking, the card has time left: per model, from its measured time per answer.
    const st5 = (
      e.audio as unknown as {
        stage5: { progress(): unknown; secondsLeft(p: unknown): number | null };
      }
    ).stage5;
    expect(st5.secondsLeft(st5.progress())).toBeGreaterThan(0);
    // Off ends the AI pause (it is judged again in Preview); nothing is lost.
    e.audio!.setMode(5, 'off');
    expect(getAudioStage(db, 5).pauseReason).toBeNull();
    e.audio!.setMode(5, 'analyse');
    e.service.aiCore.updateSettings({ spendLimitUsd: 1 });
    const p = await untilDone(e);
    expect(p.error).toBeNull();
    expect(getAudioStage(db, 5).pauseReason).toBeNull();
    // Each address gets the setting's connect wait, not Node's 250 ms (live 2026-11-19).
    expect((await import('node:net')).getDefaultAutoSelectFamilyAttemptTimeout()).toBe(5000);
    off();
  });

  it('asks only about the labeled books when labeledOnly is set (the others decided by the rules)', async () => {
    const { env: e, db } = await makeStage();
    e.service.aiCore.updateSettings({
      modes: {
        'claude-haiku-5-5': 'direct',
        'gpt-6-luna': 'direct',
        'gpt-6.1-sol': 'direct',
        'claude-sonnet-5-5': 'direct',
      },
      spendLimitUsd: 1,
    });
    updateSettings(db, { ai: { ...getSettings(db).ai, labeledOnly: true } });
    e.audio!.setMode(5, 'analyse');
    await untilDone(e);
    const users = standin!.calls
      .filter((c: { path: string }) => c.path === '/v1/messages')
      .map((c: { user: string }) => /^name: (.*)$/m.exec(c.user)?.[1]);
    expect(users).not.toContain('迷子の録音');
    expect(users).toContain('私が殺した少女');
    expect(value(db, 'u:unsure', 'record')).toMatchObject({ source: 'rules_guess', flagged: true });
    expect(value(db, 'u:holmes', 'authors')).toMatchObject({ source: 'rules', flagged: false });
  });
});

describe('stage 5 corrections (WP21d follow-up)', () => {
  it('are written as the user own values once, kept by every later pass, never over a value the user set; a recording with a new key gets them again', async () => {
    const { env: e, db } = await makeStage();
    e.service.aiCore.updateSettings({
      modes: { 'claude-haiku-5-5': 'direct', 'gpt-6-luna': 'direct' },
      spendLimitUsd: 1,
    });
    const hoshi = 'Discord/moved/27/星を編む [B0G299R1XS]/星を編む [B0G299R1XS].m4b';
    saveChoice(db, 'japanese', hoshi, 'narrators', ['柚木尚子']);
    saveChoice(db, 'japanese', hoshi, 'multi_narr', false);
    saveChoice(db, 'japanese', 'no/such file.m4b', 'authors', ['誰']);
    e.audio!.setMode(5, 'analyse');
    await untilDone(e);
    expect(value(db, 'u:hoshi', 'narrators')).toMatchObject({
      value: ['柚木尚子'],
      source: 'user',
      flagged: false,
    });
    expect(value(db, 'u:hoshi', 'multi_narr')).toMatchObject({ value: false, source: 'user' });
    // The user's own value is not replaced by the list.
    setUserValue(db, 'audio5', 'u:cop', 'narrators', ['私の値'], Date.now());
    // A rules change decides again: the corrections and the user's value both stay.
    updateSettings(db, { audiobooks: { ...getSettings(db).audiobooks, multiNarratorMin: 3 } });
    await e.audio!.tick();
    await untilDone(e);
    expect(value(db, 'u:hoshi', 'narrators')).toMatchObject({
      value: ['柚木尚子'],
      source: 'user',
    });
    expect(value(db, 'u:cop', 'narrators')).toMatchObject({ value: ['私の値'], source: 'user' });
    // Its copies grouped anew: the recording's values are gone under its key, and come back.
    db.prepare(`DELETE FROM ai_values WHERE item_key = 'u:hoshi' AND source = 'user'`).run();
    updateSettings(db, { audiobooks: { ...getSettings(db).audiobooks, multiNarratorMin: 4 } });
    await e.audio!.tick();
    await untilDone(e);
    expect(value(db, 'u:hoshi', 'narrators')).toMatchObject({ source: 'user' });
    // Nothing was written for a file the library does not have.
    expect(
      db
        .prepare(`SELECT COUNT(*) AS n FROM ai_values WHERE stage = 'audio5' AND source = 'user'`)
        .get(),
    ).toEqual({ n: 3 });
  });
});

describe('cleanup.db v13', () => {
  it('every polled and paged query uses an index', () => {
    const db = freshDb();
    const plans: [string, string][] = [
      [
        `SELECT model, COUNT(*) AS n FROM ai_requests WHERE run_id = 'r' AND stage = 'audio5' AND state = 'queued' GROUP BY model`,
        'ai_requests_run',
      ],
      [
        `SELECT id FROM ai_requests WHERE run_id = 'r' AND stage = 'audio5' AND state = 'queued' AND model = 'm' ORDER BY labeled DESC, id LIMIT 5`,
        'ai_requests_run',
      ],
      [
        `SELECT state, COUNT(*) AS n FROM ai_requests WHERE run_id = 'r' AND stage = 'audio5' GROUP BY state`,
        'ai_requests_run',
      ],
      [
        `SELECT state, answer_json FROM ai_requests WHERE stage = 'audio5' AND item_key = 'k' AND model = 'm' AND prompt_version = 'p' AND evidence_hash = 'h'`,
        'sqlite_autoindex_ai_requests_1',
      ],
      [`SELECT id FROM ai_requests WHERE batch_id = 'b' AND state = 'sent'`, 'ai_requests_batch'],
      [
        `SELECT input_tokens FROM ai_requests WHERE model = 'm' AND state IN ('answered', 'invalid', 'blocked') AND input_tokens IS NOT NULL ORDER BY id DESC LIMIT 50`,
        'ai_requests_model',
      ],
      [
        `SELECT id FROM ai_batches WHERE state = 'submitted' AND stage = 'audio5' AND COALESCE(checked_at, submitted_at) <= 1`,
        'ai_batches_state',
      ],
      [
        `SELECT unit_key FROM audio_meta_units WHERE analysis_id = 'a' AND state IN ('evidence', 'asking') ORDER BY labeled DESC, unit_key LIMIT 200`,
        'audio_meta_units_state',
      ],
      [
        `SELECT unit_key FROM audio_meta_units m WHERE m.analysis_id = 'a' AND m.flagged > 0 ORDER BY m.flagged DESC, m.unit_key LIMIT 50`,
        'audio_meta_units_flagged',
      ],
      [
        `SELECT unit_key FROM audio_meta_units m WHERE m.analysis_id = 'a' AND m.kind = 'no_record' ORDER BY m.unit_key LIMIT 50`,
        'audio_meta_units_kind',
      ],
      [
        `SELECT unit_key FROM audio_meta_units m WHERE m.analysis_id = 'a' AND m.labeled = 1 ORDER BY m.unit_key LIMIT 50`,
        'audio_meta_units_labeled',
      ],
      [
        `SELECT * FROM ai_values WHERE stage = 'audio5' AND item_key = 'k' ORDER BY field`,
        'sqlite_autoindex_ai_values_1',
      ],
      [
        `SELECT item_key FROM ai_values WHERE stage = 'audio5' AND field = 'title' AND source = 'rules'`,
        'ai_values_field',
      ],
      [
        `SELECT evidence_hash FROM ai_items WHERE stage = 'audio5' AND item_key = 'k'`,
        'sqlite_autoindex_ai_items_1',
      ],
    ];
    for (const [sql] of plans) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((r) => r.detail)
        .join(' | ');
      expect(plan, sql).toMatch(/USING (COVERING )?INDEX|PRIMARY KEY/);
      expect(plan, sql).not.toMatch(/SCAN (ai_|audio_meta|m\b)/);
    }
  });
});
