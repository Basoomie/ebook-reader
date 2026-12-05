/**
 * English books part C: stage 3's word comparison on part B's labeled books, with stage 3's own
 * code: the words bundle through stage3-work's requests (text, compare), the candidate index
 * (stage3-index), the pair rules (stage3-rules) with the English kinds and limits.
 *
 *   npx tsx scripts/english-c-dups.ts [--files <dir>] [--index <labeled-index.json>]
 *     [--cache <text.json>] [--spread-keep 0.05 --spread-ignore 0.01] [--write-pairs <pairs.json>]
 *
 * Prints, per half: every labeled pair with its measure and class against its label, and every
 * pair the index proposes that no label relates.
 */
import fs from 'fs';
import path from 'path';
import { WORDS_BUNDLE } from '../src/counts/words-bundle';
import { readFileMetadata } from '../src/cleanup/file-metadata';
import { candidatePairs } from '../src/cleanup/stage3-index';
import { EN_STAGE3 } from '../src/cleanup/stage3-lang';
import {
  DEFAULT_DUPLICATE_SETTINGS,
  classifyPair,
  type DuplicateSettings,
} from '../src/cleanup/stage3-rules';
import type { ComparedPair } from '../src/cleanup/stage3-work';
import { Stage3Worker } from '../src/counts/book-text-worker';
import {
  asLabeled,
  outcomeOf,
  type EnPairLabel,
  type EnPairRelation,
} from '../src/cleanup/en/stage3-gate';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? '') : null;
};
const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e';
const filesDir = arg('files') ?? `${root}/english-c/files/english`;
const indexFile = arg('index') ?? `${root}/english-c/labeled-index.json`;
const cacheFile = arg('cache') ?? `${root}/english-c/dups-text.json`;
const labelsDir = arg('labels') ?? `${root}/english-b/labels`;
/** Edition pairs expected to stay unless named here (--edition-remove "H016 H017,…"). */
const editionRemove = new Set((arg('edition-remove') ?? '').split(',').filter(Boolean));

interface PairSpec {
  a: string;
  b: string;
  relation: EnPairRelation;
  expected: 'remove' | 'stay';
}

/** The pairs part B's labels name (dup, dup_edition, dup_collection and their cross-half forms). */
function labeledPairs(): PairSpec[] {
  const labels = fs
    .readdirSync(labelsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap(
      (f) =>
        JSON.parse(fs.readFileSync(path.join(labelsDir, f), 'utf8')) as Record<string, unknown>[],
    );
  const out = new Map<string, PairSpec>();
  const fields: [string, EnPairRelation][] = [
    ['dup', 'copy'],
    ['dup_edition', 'edition'],
    ['dup_edition_cross_half', 'edition'],
    ['dup_collection', 'collection'],
    ['dup_collection_cross_half', 'collection'],
  ];
  for (const l of labels) {
    for (const [field, relation] of fields) {
      const v = l[field];
      const others = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
      for (const o of others as string[]) {
        const [a, b] = [l.id as string, o].sort();
        const k = `${a} ${b}`;
        if (out.has(k)) continue;
        out.set(k, {
          a,
          b,
          relation,
          expected:
            relation === 'copy' || (relation === 'edition' && editionRemove.has(k))
              ? 'remove'
              : 'stay',
        });
      }
    }
  }
  return [...out.values()];
}

type Index = Record<string, { path: string; sha256: string; half: 'build' | 'held' }>;
interface Cached {
  words: number;
  sketch: number[];
  title: string | null;
  error: string | null;
}

async function main() {
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as Index;
  const ids = Object.keys(index).sort();
  const num = new Map(ids.map((id, i) => [id, i + 1]));
  const idOf = new Map(ids.map((id, i) => [i + 1, id]));
  // Stage 3's own reader processes, started with the words bundle, with its time limit a book.
  const timeoutSeconds = Number(arg('timeout') ?? DEFAULT_DUPLICATE_SETTINGS.textTimeoutSeconds);
  const workers = Number(arg('workers') ?? 4);
  const reader = new Stage3Worker(
    { bundle: WORDS_BUNDLE, importOptions: undefined, timeoutMs: () => timeoutSeconds * 1000 },
    workers,
  );

  const cache: Record<string, Cached> = fs.existsSync(cacheFile)
    ? (JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Record<string, Cached>)
    : {};
  const todo = ids.filter((id) => !cache[id]);
  const readOne = async (id: string) => {
    const file = path.join(filesDir, index[id].path);
    let title: string | null = null;
    try {
      title = (await readFileMetadata(file)).title;
    } catch {
      // The reader's own import may still open it.
    }
    const started = Date.now();
    const r = await reader.text(file);
    cache[id] = r.ok
      ? { words: r.data.characters, sketch: r.data.sketch, title, error: null }
      : { words: 0, sketch: [], title, error: `${r.code}: ${r.message}` };
    process.stderr.write(
      `${id} ${cache[id].error ?? cache[id].words} (${((Date.now() - started) / 1000).toFixed(1)} s)\n`,
    );
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < todo.length) {
        await readOne(todo[next++]);
        if (next % 20 === 0) fs.writeFileSync(cacheFile, JSON.stringify(cache));
      }
    }),
  );
  fs.writeFileSync(cacheFile, JSON.stringify(cache));

  const s: DuplicateSettings = {
    ...DEFAULT_DUPLICATE_SETTINGS,
    spreadKeepBoth: arg('spread-keep') === null ? null : Number(arg('spread-keep')),
    spreadIgnore: arg('spread-ignore') === null ? null : Number(arg('spread-ignore')),
    ...(arg('review-floor') === null ? {} : { reviewFloor: Number(arg('review-floor')) }),
    ...(arg('both-ways') === null ? {} : { bothWaysWords: Number(arg('both-ways')) }),
  };
  const en = EN_STAGE3.pairSettings(s);
  const kindOf = (id: string) =>
    EN_STAGE3.kind([cache[id].title, path.basename(index[id].path, '.epub')]);
  const imageOnly = (id: string) => cache[id].words < EN_STAGE3.imageOnlyMax(s);

  const unreadable = ids.filter((id) => cache[id].error);
  console.log(`Books: ${ids.length}; unreadable ${unreadable.length} ${unreadable.join(' ')}`);
  console.log(
    `Fewer than ${EN_STAGE3.imageOnlyMax(s)} words (never compared by text): ${ids
      .filter((id) => !cache[id].error && imageOnly(id))
      .map((id) => `${id} (${cache[id].words})`)
      .join(', ')}`,
  );

  // The candidate index, as stage 3's candidates step asks for it.
  const present = ids.filter((id) => !cache[id].error && !imageOnly(id) && cache[id].sketch.length);
  const cands = candidatePairs(
    present.map((id) => ({ calibreId: num.get(id)!, sketch: Uint32Array.from(cache[id].sketch) })),
    { commonBooks: s.commonWindowBooks, minShared: 2, minEstimate: 0.05 },
  );
  const key = (a: string, b: string) => (a < b ? `${a} ${b}` : `${b} ${a}`);
  const found = new Map(cands.pairs.map((c) => [key(idOf.get(c.a)!, idOf.get(c.b)!), c] as const));
  console.log(
    `Index: ${present.length} books, ${cands.pairs.length} candidate pairs, ${cands.stats.commonSamples} common samples dropped`,
  );

  const EN_LABELED_PAIRS = labeledPairs();
  const labeled = new Map(EN_LABELED_PAIRS.map((l) => [key(l.a, l.b), l] as const));
  const all = new Set([...labeled.keys(), ...found.keys()]);
  const measurable = [...all].filter((k) => {
    const [a, b] = k.split(' ');
    return index[a] && index[b] && !cache[a].error && !cache[b].error;
  });
  // A pair a request (stage 3's compare phase sends small groups of books).
  const measuredFile = cacheFile.replace(/\.json$/, '') + '-pairs.json';
  const measured = new Map<string, ComparedPair>(
    fs.existsSync(measuredFile)
      ? (JSON.parse(fs.readFileSync(measuredFile, 'utf8')) as [string, ComparedPair][])
      : [],
  );
  const toMeasure = measurable.filter((k) => !measured.has(k));
  let at = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (at < toMeasure.length) {
        const k = toMeasure[at++];
        const [a, b] = k.split(' ');
        const out = await reader.compare(
          [a, b].map((id) => ({ key: num.get(id)!, file: path.join(filesDir, index[id].path) })),
          [[num.get(a)!, num.get(b)!]],
          { minRun: EN_STAGE3.minRun, minContext: EN_STAGE3.minContext },
        );
        if (out.ok && out.data.pairs[0]) measured.set(k, out.data.pairs[0]);
        else
          process.stderr.write(
            `compare ${k}: ${out.ok ? JSON.stringify(out.data.failed) : out.message}\n`,
          );
      }
    }),
  );
  reader.close();
  fs.writeFileSync(measuredFile, JSON.stringify([...measured]));

  const pct = (x: number) => x.toFixed(3);
  const line = (k: string) => {
    const [a, b] = k.split(' ');
    const m = measured.get(k);
    const ka = kindOf(a);
    const kb = kindOf(b);
    if (imageOnly(a) || imageOnly(b))
      return {
        got: 'none',
        text: `${k}  not compared by text (${cache[a].words} / ${cache[b].words} words)`,
      };
    if (!m) return { got: 'none', text: `${k}  not measured` };
    const [x, y] = num.get(a)! === m.a ? [a, b] : [b, a];
    const v = classifyPair(
      { calibreId: m.a, kind: kindOf(x).kind, chars: cache[x].words },
      { calibreId: m.b, kind: kindOf(y).kind, chars: cache[y].words },
      { aInB: m.aInB, bInA: m.bInA, extraA: m.extraA, extraB: m.extraB },
      en,
      EN_STAGE3.pairOptions,
    );
    const spread = Math.max(m.extraA.interleavedShare, m.extraB.interleavedShare);
    const runs = Math.max(m.extraA.interleavedRuns, m.extraB.interleavedRuns);
    return {
      got: outcomeOf(v.cls),
      text: `${x} ${y}  ${pct(m.aInB)} / ${pct(m.bInA)}  ${v.cls} (${v.rule})  inside the chapters ${(100 * spread).toFixed(2)} % in ${runs}  kinds ${ka.kind}/${kb.kind}  words ${cache[x].words}/${cache[y].words}  index ${found.has(k) ? 'found' : 'no'}`,
    };
  };

  for (const half of ['build', 'held', 'across'] as const) {
    const mine = EN_LABELED_PAIRS.filter((l) => {
      const h = index[l.a]?.half === index[l.b]?.half ? index[l.a]?.half : 'across';
      return h === half;
    });
    let right = 0;
    let wrongRemoval = 0;
    console.log(`\n== ${half}: ${mine.length} labeled pairs`);
    for (const l of mine) {
      const r = line(key(l.a, l.b));
      const ok = asLabeled(l, r.got as never);
      if (ok) right++;
      if (r.got === 'remove' && l.expected === 'stay') wrongRemoval++;
      console.log(
        `${ok ? 'ok ' : 'NO '} ${l.relation.padEnd(10)} want ${l.expected.padEnd(6)} ${r.text}`,
      );
    }
    console.log(`   as labeled ${right}/${mine.length}; wrong removals ${wrongRemoval}`);
  }

  console.log('\n== pairs the index proposes that no label relates');
  for (const k of [...found.keys()].filter((k) => !labeled.has(k)).sort()) {
    const r = line(k);
    console.log(`${r.got.padEnd(7)} ${r.text}`);
  }

  const write = arg('write-pairs');
  if (write) {
    fs.mkdirSync(path.dirname(write), { recursive: true });
    fs.writeFileSync(
      write,
      JSON.stringify(
        {
          pairs: EN_LABELED_PAIRS.filter((l) => index[l.a] && index[l.b]).map(
            (l): EnPairLabel => ({
              key: `${l.a} ${l.b}`,
              relation: l.relation,
              expected: l.expected,
              aSha256: index[l.a].sha256,
              bSha256: index[l.b].sha256,
              half: index[l.a].half === index[l.b].half ? index[l.a].half : 'across',
            }),
          ),
        },
        null,
        1,
      ),
    );
    console.log(`\nWrote ${write}`);
  }
}

void main();
