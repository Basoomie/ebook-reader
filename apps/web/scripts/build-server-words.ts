/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Writes apps/storage-server/vendor/epub-words.cjs (see server-words/build.ts).
 *
 *   pnpm build:server-words [--list-inputs]
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildServerWords, serverWordsOutput, webRoot } from './server-words/build';

const { code, buildId, inputs } = await buildServerWords();

await mkdir(path.dirname(serverWordsOutput), { recursive: true });
await writeFile(serverWordsOutput, code, 'utf8');

console.log(
  `Wrote ${path.relative(webRoot, serverWordsOutput)} (build ${buildId}, ${Math.round(code.length / 1024)} KB, ${inputs.length} inputs)`
);

if (process.argv.includes('--list-inputs')) {
  for (const input of inputs) {
    console.log(`  ${input}`);
  }
}
