/**
 * Replays the measured automatic lookups (.tmp-e2e/mft/srcm/auto.json, 218 labeled units of both
 * blind samples) through the built rules (catalogs/rules.ts) and scores them on the frozen labels:
 * the TS port must give what the measurement gave (154 units get a term, 94.4 % right).
 *   npx ts-node --transpile-only scripts/manga-catalogs-replay.ts [-v]
 */
import fs from 'fs';
import { catalogTerms } from '../src/cleanup/stage5/catalogs/rules';
import { pickAniList } from '../src/cleanup/stage5/catalogs/match';
import { parseAniList } from '../src/cleanup/stage5/catalogs/parse';

const M = 'C:/Data/Projects/local-ttsu/.tmp-e2e/mft/';
const rd = (f: string) => JSON.parse(fs.readFileSync(M + f, 'utf8'));
const auto = rd('srcm/auto.json') as Record<string, any>;
const S = { mls: rd('mls/sample.json'), mls2: rd('mls2/sample.json') } as Record<string, any[]>;
const L = { mls: rd('mls/labels-settled.json'), mls2: rd('mls2/labels.json') } as Record<
  string,
  any
>;
const AN = { mls: rd('mls/ani2.json'), mls2: rd('mls2/ani.json') } as Record<string, any>;
const per: Record<string, { n: number; ok: number }> = {};
let units = 0,
  tagged = 0,
  N = 0,
  OK = 0;
const wrong: string[] = [];
for (const [id, a] of Object.entries(auto)) {
  const [dir, key] = id.split(':');
  const u = S[dir].find((x) => x.key === key)!;
  const e = u.ev[0] ?? {};
  // AniList's hit: the stored answer's matching entry, through the built picker
  const hits =
    parseAniList(
      JSON.stringify({
        data: {
          Page: {
            media: (AN[dir][key]?.hits ?? []).map((h: any) => ({
              id: h.id,
              idMal: null,
              format: h.format,
              title: h.title,
              synonyms: h.synonyms,
              genres: h.genres,
              tags: h.tags,
              staff: h.staff,
            })),
          },
        },
      }),
    ) ?? [];
  const pick = pickAniList(a.name, a.authors, hits);
  const terms = catalogTerms({
    categories: e.cats ?? [],
    description: e.description ?? null,
    wikiGenre: a.wiki?.genre ?? null,
    mal: a.mal ? { genres: a.mal.genres, themes: a.mal.themes } : null,
    ani: pick ? { genres: pick.hit.genres, tags: pick.hit.tags } : null,
  });
  const y = new Set<string>(L[dir][key].y);
  units++;
  if (terms.size) tagged++;
  for (const t of terms.keys()) {
    const o = (per[t] ??= { n: 0, ok: 0 });
    o.n++;
    N++;
    if (y.has(t)) {
      o.ok++;
      OK++;
    } else wrong.push(`${id} ${a.name} ${t} (${terms.get(t)})`);
  }
}
console.log(
  `${units} units, ${tagged} get a term; right ${OK}/${N} = ${((100 * OK) / N).toFixed(1)} %`,
);
if (process.argv.includes('-v')) console.log(wrong.join('\n'));
