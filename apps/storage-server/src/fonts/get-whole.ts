import http from 'http';
import https from 'https';
import { gunzipSync } from 'zlib';

/**
 * A text file from the web, unpacked in one go. `fetch` unpacks a compressed answer piece by
 * piece, each piece waiting for the main thread: while the server does its background work in
 * slices of 40 ms, Google's font list (150 KB, 2.7 MB unpacked) took 46 s with it and under half
 * a second with this (2026-12-23). No redirects are followed.
 */
export function getWhole(
  url: string,
  timeoutSeconds: number,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith('http:') ? http : https).get(
      url,
      {
        headers: { 'accept-encoding': 'gzip' },
        signal: AbortSignal.timeout(timeoutSeconds * 1000),
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('error', reject);
        res.on('end', () => {
          try {
            const body = Buffer.concat(parts);
            const text = res.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body;
            resolve({ status: res.statusCode ?? 0, text: text.toString('utf8') });
          } catch (err) {
            reject(err as Error);
          }
        });
      },
    );
    req.on('error', reject);
  });
}
