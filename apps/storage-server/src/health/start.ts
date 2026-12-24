/**
 * Imported first by index.ts, before the rest of the program is loaded: the health answerer
 * (answerer.ts) is up while everything else is still being read from disk.
 */
import { startHealthAnswererFromEnv } from './answerer';

export const healthAnswerer = startHealthAnswererFromEnv();
