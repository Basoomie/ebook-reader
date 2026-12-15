/**
 * The keys the shared AI settings are stored under. Their own module so that code needing only
 * the keys (cleanup/ai-move.ts, run by every open of cleanup.db) doesn't load the providers' SDKs
 * through core.ts.
 */
export const SETTINGS_FEATURE = 'ai-settings';
export const SETTINGS_SOURCE = 'ai';
