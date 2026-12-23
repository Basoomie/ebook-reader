/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  buildServerSubtitles,
  sameSubtitlesCode,
  serverSubtitlesOutput
} from '../../scripts/server-subtitles/build';
import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

it('the server subtitle reader is up to date (run `pnpm build:server-subtitles`)', async () => {
  const { code } = await buildServerSubtitles();

  expect(
    sameSubtitlesCode(readFileSync(serverSubtitlesOutput, 'utf8'), code),
    'apps/storage-server/vendor/epub-subtitles.cjs is stale: run `pnpm build:server-subtitles` in apps/web'
  ).toBe(true);
});
