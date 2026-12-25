/**
 * Writes src/audio/voice-catalog.ts: the voice models Settings > Audiobooks > "Add a model" offers,
 * from the voice program's own list (audio.cpp model_specs at the version of the PC's image) and
 * the files and licences of its Hugging Face repo at a pinned revision. Only models that copy a
 * voice, are one file and fit a 12 GB card. Run by hand after the image's version changes:
 *   npx ts-node scripts/voice-catalog.ts v0.9.9 11e3c47bb075d56ca5ecce2a71efd10a912188a9
 */
import fs from 'node:fs';
import path from 'node:path';

interface Package {
  format: string;
  files: string[];
  precision: string;
  display_name: string;
}
interface Spec {
  family: string;
  tasks: string[];
  languages: string[];
  options: { request: { name: string }[] };
  packages?: Package[];
}

const [tag, revision] = process.argv.slice(2);
if (!tag || !/^[0-9a-f]{40}$/.test(revision ?? '')) throw new Error('usage: <tag> <revision>');
const CODE = 'https://raw.githubusercontent.com/0xShug0/audio.cpp';
const REPO = 'audio-cpp/audio.cpp-gguf';
const MAX_BYTES = 11e9;
const get = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
};

const NAMES: Record<string, string> = {
  Chinese: 'zh',
  English: 'en',
  Cantonese: 'yue',
  Japanese: 'ja',
  Korean: 'ko',
  Spanish: 'es',
  French: 'fr',
  Russian: 'ru',
  Arabic: 'ar',
  Turkish: 'tr',
  Indonesian: 'id',
  Portuguese: 'pt',
  Italian: 'it',
  Dutch: 'nl',
  Vietnamese: 'vi',
  German: 'de',
  Ukrainian: 'uk',
  Thai: 'th',
  Polish: 'pl',
  Romanian: 'ro',
  Greek: 'el',
  Czech: 'cs',
  Finnish: 'fi',
  Hindi: 'hi',
};
/** Its languages as codes, without Japanese (Irodori reads it); null: its makers list none. */
const languages = (list: string[]) => {
  const codes = list.map((l) => NAMES[l] ?? l).filter((l) => /^[a-z]{2,3}$/.test(l));
  return codes.length ? [...new Set(codes)].filter((l) => l !== 'ja') : null;
};
const FOLDER_LANGUAGE: Record<string, string> = {
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  spanish: 'es',
};

async function main(): Promise<void> {
  const tree = (await (
    await get(`https://api.github.com/repos/0xShug0/audio.cpp/git/trees/${tag}?recursive=1`)
  ).json()) as { tree: { path: string }[] };
  const paths = tree.tree.map((t) => t.path).filter((p) => /^model_specs\/[^/]+\.json$/.test(p));
  const specs = await Promise.all(
    paths.map(async (p) => (await (await get(`${CODE}/${tag}/${p}`)).json()) as Spec),
  );

  const files = new Map<string, number>();
  let url: string | undefined =
    `https://huggingface.co/api/models/${REPO}/tree/${revision}?recursive=true&limit=1000`;
  while (url) {
    const res: Response = await get(url);
    for (const f of (await res.json()) as { path: string; size: number }[])
      files.set(f.path, f.size);
    url = /<([^>]+)>; rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
  }
  const licences = new Map<string, string>();
  const readme = await (
    await get(`https://huggingface.co/${REPO}/raw/${revision}/README.md`)
  ).text();
  for (const line of readme.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    const dir = /^`([\w.-]+)`$/.exec(cells[1] ?? '')?.[1];
    if (dir && cells[4]) licences.set(dir, cells[4].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
  }

  const offers: (Record<string, unknown> & { label: string })[] = [];
  const families: Record<string, boolean> = {};
  for (const s of specs.sort((a, b) => a.family.localeCompare(b.family))) {
    if (!s.tasks.includes('clone') || s.family.startsWith('irodori')) continue;
    const takesLanguage = s.options.request.some((o) => o.name === 'language');
    families[s.family] = takesLanguage;
    const byDir = new Map<string, Package>();
    for (const p of s.packages ?? []) {
      if (p.format !== 'gguf' || p.files.length !== 1) continue;
      const file = p.files[0];
      if (!files.has(file) || !file.includes('/') || files.get(file)! > MAX_BYTES) continue;
      // Other things than copying a voice: fixed voices, described ones, editing a recording.
      if (/customvoice|voicedesign|-edit|finetune/i.test(file)) continue;
      const dir = file.slice(0, file.lastIndexOf('/'));
      const had = byDir.get(dir);
      if (!had || (p.precision === 'q8_0' && had.precision !== 'q8_0')) byDir.set(dir, p);
    }
    for (const [dir, p] of byDir) {
      const file = p.files[0];
      const own = FOLDER_LANGUAGE[dir.split('/')[1]];
      offers.push({
        source: `${REPO}/${dir}`,
        file: file.slice(dir.length + 1),
        family: s.family,
        label: p.display_name
          .replace(
            / (Q8_0|Q8|BF16|F16|F32|Original-Dtype|GGUF|12Hz|Base|VoiceClone|20\d\d-\d\d-\d\d)\b/g,
            '',
          )
          .trim(),
        languages: own ? [own] : languages(s.languages),
        licence: licences.get(dir.split('/')[0]) ?? null,
        size: files.get(file),
      });
    }
  }
  offers.sort((a, b) => a.label.localeCompare(b.label));
  const shown = offers.map((o) => `  ${JSON.stringify(o)},`).join('\n');
  fs.writeFileSync(
    path.join(__dirname, '../src/audio/voice-catalog.ts'),
    `/**
 * The voice models "Add a model" offers for languages other than Japanese. Written by
 * scripts/voice-catalog.ts from audio.cpp ${tag}: change that, not this file.
 */
export interface VoiceOffer {
  source: string;
  file: string;
  family: string;
  label: string;
  /** The languages its makers list (Japanese aside); null: they list none. */
  languages: string[] | null;
  licence: string | null;
  /** The download, in bytes. */
  size: number;
}

export const CATALOG_REVISION = '${revision}';

/** The kinds of model the PC's program can copy a voice with, and whether each is told the language. */
export const VOICE_FAMILIES: Readonly<Record<string, boolean>> = ${JSON.stringify(families)};

export const VOICE_CATALOG: readonly VoiceOffer[] = [
${shown}
];
`,
  );
  console.log(`${offers.length} models, ${Object.keys(families).length} families`);
}

void main();
