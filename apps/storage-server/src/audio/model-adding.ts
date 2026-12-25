/**
 * "Add a model" (Settings > Audiobooks > Voice models; the user, 2026-12-25): any language, a model
 * of the list (voice-catalog.ts) or one by its Hugging Face name. Nothing is added on trust: the PC
 * first reads a sentence with it (TtsModelService's tests), and only then it joins the list.
 *
 * Japanese is read by the Irodori models only; every other language by audio.cpp, which reads
 * models converted for it (one .gguf file that names its kind, read here from its first bytes).
 */
import { languageLabel } from './book-language';
import type { TtsJobService } from './tts-jobs';
import {
  ModelRequestError,
  type ModelSpec,
  parseSource,
  repoOf,
  type TtsModelService,
  type VoiceEngine,
} from './tts-models';
import { CATALOG_REVISION, VOICE_CATALOG, VOICE_FAMILIES } from './voice-catalog';
import { TEST_SENTENCES } from './voice-sentences';

export interface ModelOffer {
  source: string;
  label: string;
  /** The languages it reads; null: its makers don't say, the user does. */
  languages: string[] | null;
  licence: string | null;
  size: number | null;
  /** In the list already. */
  present?: true;
}

interface Found extends ModelOffer {
  revision: string;
  engine: VoiceEngine;
  spec: ModelSpec | null;
}

export interface HubRepo {
  revision: string;
  licence: string | null;
  files: { path: string; size: number }[];
}

/** What is asked of Hugging Face (a stand-in in tests). */
export interface Hub {
  repo(repo: string): Promise<HubRepo>;
  /** The first bytes of a file. */
  head(repo: string, revision: string, file: string): Promise<Buffer>;
}

const HUB = 'https://huggingface.co';
const HEAD_BYTES = 256 * 1024;

async function ask(url: string, repo: string, headers: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new ModelRequestError(502, 'lookup_failed', "Hugging Face can't be reached: try again");
  }
  if (res.status === 404 || res.status === 401)
    throw new ModelRequestError(404, 'model_not_found', `Hugging Face has no model ${repo}`);
  if (!res.ok)
    throw new ModelRequestError(502, 'lookup_failed', `Hugging Face answered ${res.status}`);
  return res;
}

export const huggingFace: Hub = {
  async repo(repo) {
    const info = (await (await ask(`${HUB}/api/models/${repo}?blobs=true`, repo)).json()) as {
      sha?: unknown;
      gated?: unknown;
      cardData?: { license?: unknown };
      siblings?: { rfilename: string; size?: number }[];
    };
    if (info.gated)
      throw new ModelRequestError(
        409,
        'gated',
        `${repo} needs a Hugging Face account to download; it can't be added`,
      );
    if (typeof info.sha !== 'string' || !/^[0-9a-f]{40}$/.test(info.sha))
      throw new ModelRequestError(502, 'lookup_failed', 'Hugging Face gave no revision');
    const licence = info.cardData?.license;
    return {
      revision: info.sha,
      licence: typeof licence === 'string' ? licence.slice(0, 80) : null,
      files: (info.siblings ?? []).map((f) => ({ path: f.rfilename, size: f.size ?? 0 })),
    };
  },
  async head(repo, revision, file) {
    const path = file.split('/').map(encodeURIComponent).join('/');
    const res = await ask(`${HUB}/${repo}/resolve/${revision}/${path}`, repo, {
      Range: `bytes=0-${HEAD_BYTES - 1}`,
    });
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new ModelRequestError(502, 'lookup_failed', "Hugging Face didn't show the model file");
    }
    return Buffer.from(await res.arrayBuffer());
  },
};

/** The text values at the start of a GGUF file (its lists of tokens are never reached). */
export function ggufTexts(head: Buffer): Map<string, string> {
  const found = new Map<string, string>();
  if (head.subarray(0, 4).toString('latin1') !== 'GGUF') return found;
  const sizes = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
  let at = 24;
  const text = () => {
    const length = Number(head.readBigUInt64LE(at));
    at += 8 + length;
    if (at > head.length) throw new RangeError('past the bytes read');
    return head.toString('utf8', at - length, at);
  };
  try {
    for (let left = Number(head.readBigUInt64LE(16)); left > 0; left--) {
      const key = text();
      const type = head.readUInt32LE(at);
      at += 4;
      if (type === 8) found.set(key, text());
      else if (type === 9) {
        const of = head.readUInt32LE(at);
        const count = Number(head.readBigUInt64LE(at + 4));
        at += 12;
        if (of === 8) for (let i = 0; i < count; i++) text();
        else if (sizes[of]) at += count * sizes[of];
        else break;
      } else if (sizes[type]) at += sizes[type];
      else break;
    }
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
  }
  return found;
}

const offerOf = (o: ModelOffer): ModelOffer => ({
  source: o.source,
  label: o.label,
  languages: o.languages,
  licence: o.licence,
  size: o.size,
});

export class ModelAdding {
  constructor(
    private readonly models: TtsModelService,
    private readonly tts: TtsJobService,
    private readonly hub: Hub = huggingFace,
  ) {}

  /**
   * What "Add a model" offers: the languages, the models not in the list, and those of the list
   * that may read another language (`present`: nothing to download).
   */
  offers(): { languages: { code: string; name: string }[]; offers: ModelOffer[] } {
    const list = this.models.list().filter((m) => m.engine === 'audiocpp' && m.supportsClip);
    const present = new Set(this.models.list().map((m) => m.source));
    const languages = Object.keys(TEST_SENTENCES)
      .map((code) => ({ code, name: languageLabel(code) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const unlisted = new Set(VOICE_CATALOG.filter((o) => !o.languages).map((o) => o.source));
    const others = [...this.models.formerly(), ...VOICE_CATALOG]
      .filter((o, i, all) => all.findIndex((x) => x.source === o.source) === i)
      .filter((o) => !present.has(o.source));
    return {
      languages,
      offers: [
        ...list.map((m) => ({
          ...offerOf(m),
          languages: unlisted.has(m.source) ? null : m.languages,
          present: true as const,
        })),
        ...others.map(offerOf),
      ],
    };
  }

  /** Looks a model up by its name: whether the PC can run it, its size and licence. */
  async check(input: { source?: unknown; language?: unknown }): Promise<ModelOffer> {
    const { source, language } = this.asked(input);
    return offerOf(await this.find(source, language));
  }

  /** Queues the PC's test of a model for a language; it joins the list when that worked. */
  async add(
    userId: string,
    input: { source?: unknown; language?: unknown; languages?: unknown },
  ): Promise<void> {
    const { source, language } = this.asked(input);
    const there = this.models.bySource(source);
    if (there?.supportsClip === false)
      throw new ModelRequestError(409, 'exists', `${there.label} only describes voices`);
    if (there?.tested.includes(language))
      throw new ModelRequestError(
        409,
        'exists',
        `${there.label} is in the list for ${languageLabel(language)} already`,
      );
    if (there && (there.engine === 'irodori') !== (language === 'ja'))
      throw new ModelRequestError(
        409,
        'wrong_language',
        `${there.label} can't be used for ${languageLabel(language)}`,
      );
    if (!there && this.models.restore(source, language)) return;
    if (this.models.tests().some((t) => t.source === source && t.state === 'testing'))
      throw new ModelRequestError(409, 'busy', 'This model is being tested already');
    const found: Found = there ?? (await this.find(source, language));
    const told = Array.isArray(input.languages)
      ? input.languages.filter((l): l is string => typeof l === 'string' && l in TEST_SENTENCES)
      : [];
    const languages =
      language === 'ja'
        ? ['ja']
        : [...new Set([language, ...(found.languages ?? told)])].filter((l) => l !== 'ja');
    const id = this.models.startTest({
      source,
      revision: found.revision,
      label: found.label,
      engine: found.engine,
      languages,
      language,
      spec: found.spec,
      licence: found.licence,
      size: found.size,
    });
    try {
      const test = this.models.tests().find((t) => t.id === id)!;
      this.models.setTestJob(id, await this.tts.startModelTest(userId, test));
    } catch (err) {
      this.models.dropTest(id);
      throw err;
    }
  }

  private asked(input: { source?: unknown; language?: unknown }) {
    const language = String(input.language ?? '');
    if (!(language in TEST_SENTENCES))
      throw new ModelRequestError(400, 'invalid_language', 'Choose the language');
    return { source: parseSource(input.source), language };
  }

  private async find(source: string, language: string): Promise<Found> {
    const offer = VOICE_CATALOG.find((o) => o.source === source);
    if (offer) {
      if (language === 'ja' || (offer.languages && !offer.languages.includes(language)))
        throw new ModelRequestError(
          409,
          'wrong_language',
          `${offer.label} can't be used for ${languageLabel(language)}`,
        );
      return {
        ...offerOf(offer),
        revision: CATALOG_REVISION,
        engine: 'audiocpp',
        spec: { family: offer.family, file: offer.file, language: VOICE_FAMILIES[offer.family] },
      };
    }
    const repo = await this.hub.repo(repoOf(source));
    const folder = source.split('/').slice(2).join('/');
    const files = repo.files.filter(
      (f) => f.path.split('/').slice(0, -1).join('/') === folder && f.size > 0,
    );
    const about = {
      source,
      label: source.split('/').slice(1).join(' '),
      licence: repo.licence,
      revision: repo.revision,
    };
    if (language === 'ja') {
      const weights = files.find((f) => f.path.endsWith('model.safetensors'));
      if (!weights || !/irodori/i.test(source))
        throw new ModelRequestError(
          409,
          'cannot_run',
          `Your PC can't run ${source} for Japanese: it reads Japanese with the Irodori models only`,
        );
      return { ...about, languages: ['ja'], size: weights.size, engine: 'irodori', spec: null };
    }
    const cannot = (why: string) =>
      new ModelRequestError(409, 'cannot_run', `Your PC can't run ${source}: ${why}`);
    const gguf = files
      .filter((f) => f.path.endsWith('.gguf'))
      .sort((a, b) => Number(/q8_0/i.test(b.path)) - Number(/q8_0/i.test(a.path)));
    if (gguf.length === 0)
      throw cannot('it needs a model converted for audio.cpp (a file ending in .gguf)');
    const file = gguf[0];
    const texts = ggufTexts(await this.hub.head(repoOf(source), repo.revision, file.path));
    const family = texts.get('audiocpp.model_spec.family') ?? '';
    if (!Object.hasOwn(VOICE_FAMILIES, family))
      throw cannot("it isn't one of the kinds of voice model its program can copy a voice with");
    const name = file.path.split('/').at(-1)!;
    if (!/^[\w. ()+-]+\.gguf$/.test(name)) throw cannot("its file's name can't be used");
    return {
      ...about,
      languages: null,
      size: file.size,
      engine: 'audiocpp',
      spec: { family, file: name, language: VOICE_FAMILIES[family] },
    };
  }
}
