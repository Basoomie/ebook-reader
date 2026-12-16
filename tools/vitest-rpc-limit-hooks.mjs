// The load hook of tools/vitest-rpc-limit.mjs: in vitest's own chunks, birpc's fixed 60 s call
// limit becomes an hour, and the worker records the limit it now has (globalThis.__vitestRpcLimitMs).
const FROM = 'const DEFAULT_TIMEOUT = 6e4;';
const TO = 'const DEFAULT_TIMEOUT = 36e5; globalThis.__vitestRpcLimitMs = DEFAULT_TIMEOUT;';

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!/\/vitest\/dist\/.+\.js$/.test(url) || result.source == null) return result;
  const source = String(result.source);
  if (!source.includes(FROM)) return result;
  return { ...result, source: source.replace(FROM, () => TO) };
}
