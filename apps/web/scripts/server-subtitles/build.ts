/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Builds the storage server's subtitle reader (audiobooks in several languages) from the web
 * app's own EPUB import and word pairing: a single CommonJS file committed at
 * apps/storage-server/vendor/epub-subtitles.cjs, jsdom external, as the word reader is built
 * (server-words/build.ts). A test fails when the committed file is not what this build produces.
 */

import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const serverSubtitlesOutput = path.resolve(
  webRoot,
  '..',
  'storage-server',
  'vendor',
  'epub-subtitles.cjs'
);

const entry = 'src/lib/server/epub/server-subtitles.ts';

/** Resolves SvelteKit's `$lib/...` imports to `src/lib/...`. */
const libAlias: Plugin = {
  name: 'lib-alias',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^\$lib(\/|$)/ }, (args) => {
      const rest = args.path.slice('$lib'.length).replace(/^\//, '');

      return pluginBuild.resolve(`./${rest}`, {
        kind: args.kind,
        resolveDir: path.join(webRoot, 'src', 'lib')
      });
    });
  }
};

export interface ServerSubtitlesBuild {
  /** The complete file content, header included. */
  code: string;
  /** First 16 hex digits of the SHA-256 of the bundle body. */
  buildId: string;
  /** Source files bundled into it, relative to apps/web (for review). */
  inputs: string[];
}

export async function buildServerSubtitles(): Promise<ServerSubtitlesBuild> {
  const result = await build({
    absWorkingDir: webRoot,
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['jsdom'],
    charset: 'utf8',
    legalComments: 'eof',
    // Independent of apps/web/tsconfig.json (which extends the generated .svelte-kit config).
    tsconfigRaw: { compilerOptions: {} },
    write: false,
    metafile: true,
    logLevel: 'silent',
    plugins: [libAlias]
  });
  const body = result.outputFiles[0].text;
  const buildId = createHash('sha256').update(body).digest('hex').slice(0, 16);
  const header =
    '/*\n' +
    ' * GENERATED FILE, DO NOT EDIT. The storage server subtitle reader, bundled from the web app\n' +
    ' * EPUB import and word pairing (apps/web/' +
    entry +
    ').\n' +
    ' * Rebuild with `pnpm build:server-subtitles` in apps/web after changing that code.\n' +
    ` * build: ${buildId}\n` +
    ' */\n';

  return {
    code: header + body,
    buildId,
    inputs: Object.keys(result.metafile.inputs).sort()
  };
}

/** Line-ending-insensitive comparison (the working copy may use CRLF on Windows). */
export function sameSubtitlesCode(a: string, b: string) {
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}
