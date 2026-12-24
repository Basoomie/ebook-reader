/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Writes apps/storage-server/vendor/epub-subtitles.cjs (see server-subtitles/build.ts).
 *
 *   pnpm build:server-subtitles [--list-inputs]
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildServerSubtitles, serverSubtitlesOutput, webRoot } from './server-subtitles/build';

const { code, buildId, inputs } = await buildServerSubtitles();

await mkdir(path.dirname(serverSubtitlesOutput), { recursive: true });
await writeFile(serverSubtitlesOutput, code, 'utf8');

console.log(
  `Wrote ${path.relative(webRoot, serverSubtitlesOutput)} (build ${buildId}, ${Math.round(code.length / 1024)} KB, ${inputs.length} inputs)`
);

if (process.argv.includes('--list-inputs')) {
  for (const input of inputs) {
    console.log(`  ${input}`);
  }
}
