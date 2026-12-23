import http from 'http';
import type { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getWhole } from '../src/fonts/get-whole';

describe('getWhole', () => {
  const text = 'ぁあ '.repeat(50_000);
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/gzip') {
        res.setHeader('content-encoding', 'gzip');
        res.end(gzipSync(text));
      } else if (req.url === '/broken') {
        res.setHeader('content-encoding', 'gzip');
        res.end('not gzip');
      } else if (req.url === '/moved') {
        res.writeHead(302, { location: '/gzip' }).end();
      } else if (req.url === '/plain') res.end(text);
      // Anything else is never answered.
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('gives the text of a compressed and of a plain answer', async () => {
    expect(await getWhole(`${base}/gzip`, 60)).toEqual({ status: 200, text });
    expect(await getWhole(`${base}/plain`, 60)).toEqual({ status: 200, text });
  });

  it('follows no redirect', async () => {
    expect((await getWhole(`${base}/moved`, 60)).status).toBe(302);
  });

  it('fails on an answer it can’t unpack and on one that never comes', async () => {
    await expect(getWhole(`${base}/broken`, 60)).rejects.toThrow();
    await expect(getWhole(`${base}/never`, 0.05)).rejects.toMatchObject({
      cause: { name: 'TimeoutError' },
    });
  });
});
