/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Builds the storage server's word reader from the web app's own EPUB import and word rule
 * (English books part C): a single CommonJS file committed at
 * apps/storage-server/vendor/epub-words.cjs, jsdom external, as the character counter is built
 * (server-counter/build.ts). It is a file of its own so the counter's bundle, whose build id
 * keys the cleanup's stored text facts, never changes with it. A test fails when the committed
 * file is not what this build produces.
 */

import { build, type Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WORD_COUNT_VERSION } from '../../src/lib/functions/get-word-count';

export const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const serverWordsOutput = path.resolve(
  webRoot,
  '..',
  'storage-server',
  'vendor',
  'epub-words.cjs'
);

const entry = 'src/lib/server/epub/server-words.ts';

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

export interface ServerWordsBuild {
  /** The complete file content, header included. */
  code: string;
  /** First 16 hex digits of the SHA-256 of the bundle body. */
  buildId: string;
  /** Source files bundled into the reader, relative to apps/web (for review). */
  inputs: string[];
}

export async function buildServerWords(): Promise<ServerWordsBuild> {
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
    ' * GENERATED FILE, DO NOT EDIT. The storage server word reader, bundled from the web app\n' +
    ' * EPUB import and word rule (apps/web/' +
    entry +
    ').\n' +
    ' * Rebuild with `pnpm build:server-words` in apps/web after changing that code.\n' +
    ` * word-count-version: ${WORD_COUNT_VERSION}\n` +
    ` * build: ${buildId}\n` +
    ' */\n';

  return {
    code: header + body,
    buildId,
    inputs: Object.keys(result.metafile.inputs).sort()
  };
}

/** Line-ending-insensitive comparison (the working copy may use CRLF on Windows). */
export function sameWordsCode(a: string, b: string) {
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}
