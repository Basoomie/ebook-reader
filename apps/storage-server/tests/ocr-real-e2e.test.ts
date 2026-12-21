/**
 * Manga part E: the real end-to-end check (OCR_E2E=<folder with 1373.epub, 1251.epub, 1117.epub>):
 * the server's OCR routes and store, the PC program 1.5.0 with real Docker, the real images
 * (ttsu-ocr:1, ttsu-ocr-ndlocr:3) and models. Only the EPUB download is served from the copies.
 * Skipped unless OCR_E2E is set (it needs the PC's GPU and takes a while).
 * OCR_E2E_BESIDE=<manga>,<scan> (EPUB names in the folder; PC program 1.5.4): the manga queued as
 * usual and the scan in the second lane, so the PC reads the scan beside the manga.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { ServerApi } from '../../gpu-worker/src/api';
import { DEFAULTS, type WorkerSettings } from '../../gpu-worker/src/config';
import { Worker } from '../../gpu-worker/src/worker';
import { OcrJobService } from '../src/ocr/ocr-jobs';
import { OcrSettingsStore } from '../src/ocr/ocr-settings';
import { OcrStore } from '../src/ocr/ocr-store';
import type { AddressInfo } from 'net';
import { GUIN, HITSUJI, SPY, jobEnv, type Track } from './helpers/worker-env';

const DIR = process.env.OCR_E2E;
const track: Track = { envs: [], services: [] };

describe.skipIf(!DIR)('real OCR run', () => {
  it(
    'reads a manga, a text-page scan and an art book',
    async () => {
      const t = await jobEnv(track);
      const data = path.join(DIR!, '..', 'data');
      fs.rmSync(data, { recursive: true, force: true });
      const ocr = new OcrJobService(
        t.e.db,
        t.jobs,
        new OcrStore(t.e.db, data),
        new OcrSettingsStore(t.e.db),
      );
      t.audio.ocr = ocr;
      const server = t.app.listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      const work = path.join(DIR!, '..', 'work');
      fs.rmSync(work, { recursive: true, force: true });
      const s: WorkerSettings = {
        ...DEFAULTS,
        serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        token: t.worker.Authorization.slice('Bearer '.length),
        workDir: work,
        logDir: path.join(DIR!, '..', 'logs'),
        idleWaitSeconds: 0,
        reportSeconds: 10,
      };
      const api = new ServerApi(s);
      const books: [string, string, 'manga' | 'scan' | 'art'][] = [
        [HITSUJI, '1373', 'manga'],
        [SPY, '1251', 'scan'],
        [GUIN, '1117', 'art'],
      ];
      const epubOf = new Map<number, string>();
      const real = api.download.bind(api);
      api.download = (async (id, which, dest, onBytes, signal) => {
        if (which !== 'ocr/epub') return real(id, which, dest, onBytes, signal);
        fs.copyFileSync(epubOf.get(id)!, dest, fs.constants.COPYFILE_EXCL);
        return fs.statSync(dest).size;
      }) as typeof api.download;
      const log = (m: string) => console.log(new Date().toISOString(), m);
      const worker = new Worker({
        settings: s,
        api,
        log: { info: log, error: log } as never,
        freeBytes: async () => null,
      });
      const owner = (t.e.db.prepare('SELECT id FROM users').get() as { id: string }).id;
      const results: Record<string, unknown>[] = [];
      const beside = process.env.OCR_E2E_BESIDE?.split(',');
      if (beside) {
        const m = ocr.enqueue(owner, t.bookId(HITSUJI), 'manga', true);
        const sc = ocr.enqueue(owner, t.bookId(SPY), 'scan', true, 'cpu');
        epubOf.set(m.id, path.join(DIR!, `${beside[0]}.epub`));
        epubOf.set(sc.id, path.join(DIR!, `${beside[1]}.epub`));
        const t0 = Date.now();
        await worker.tick();
        // The scan beside may still be running when the manga's text is sent.
        while (['queued', 'running'].includes(t.jobs.get(sc.id)!.state)) {
          await new Promise((r) => setTimeout(r, 5000));
        }
        for (const [job, book, src, kind] of [
          [m, HITSUJI, beside[0], 'manga'],
          [sc, SPY, beside[1], 'scan'],
        ] as const) {
          const j = t.jobs.get(job.id)!;
          const cur = ocr.store.current(t.bookId(book));
          const r = {
            src,
            kind,
            state: j.state,
            error: j.error,
            startedAt: j.startedAt,
            finishedAt: j.finishedAt,
            // eslint-disable-next-line no-restricted-syntax -- a figure written to the report, not checked
            minutes: (Date.now() - t0) / 60000,
            pages: cur?.pages,
            chars: cur?.charCount,
            dir: cur?.dir,
            record: JSON.parse(
              (
                t.e.db.prepare('SELECT record FROM ocr_files WHERE job_id = ?').get(job.id) as
                  | { record: string }
                  | undefined
              )?.record ?? 'null',
            ),
          };
          log(JSON.stringify(r));
          results.push(r);
        }
      }
      for (const [book, src, kind] of books.filter(
        (b) => !beside && (!process.env.OCR_E2E_ONLY || b[1] === process.env.OCR_E2E_ONLY),
      )) {
        const job = ocr.enqueue(owner, t.bookId(book), kind);
        epubOf.set(job.id, path.join(DIR!, `${src}.epub`));
        const t0 = Date.now();
        await worker.tick();
        const j = t.jobs.get(job.id)!;
        const cur = ocr.store.current(t.bookId(book));
        const r = {
          src,
          kind,
          state: j.state,
          error: j.error,
          tail: (j as { logTail?: string | null }).logTail ?? null,
          // eslint-disable-next-line no-restricted-syntax -- a figure written to the report, not checked
          minutes: (Date.now() - t0) / 60000,
          pages: cur?.pages,
          chars: cur?.charCount,
          dir: cur?.dir,
        };
        log(JSON.stringify(r));
        results.push(r);
      }
      fs.writeFileSync(path.join(DIR!, '..', 'results.json'), JSON.stringify(results, null, 1));
      server.close();
      for (const e of track.envs.splice(0)) e.close();
      expect(results.every((r) => r.state === 'done')).toBe(true);
    },
    6 * 3600_000,
  );
});

const PAGES = process.env.OCR_E2E_PAGES;
describe.skipIf(!PAGES)('real page reading (12b)', () => {
  it(
    'reads the copied pages of a held book and finds its ISBN',
    async () => {
      const { pageIsbns } = await import('../src/cleanup/arrivals/identify-isbn');
      const t = await jobEnv(track);
      const data = path.join(PAGES!, '..', '..', 'pages-data');
      fs.rmSync(data, { recursive: true, force: true });
      const ocr = new OcrJobService(
        t.e.db,
        t.jobs,
        new OcrStore(t.e.db, data),
        new OcrSettingsStore(t.e.db),
      );
      t.audio.ocr = ocr;
      const server = t.app.listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      const work = path.join(PAGES!, '..', '..', 'pages-work');
      fs.rmSync(work, { recursive: true, force: true });
      const s: WorkerSettings = {
        ...DEFAULTS,
        serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        token: t.worker.Authorization.slice('Bearer '.length),
        workDir: work,
        logDir: path.join(work, '..', 'pages-logs'),
        idleWaitSeconds: 0,
      };
      const log = (m: string) => console.log(new Date().toISOString(), m);
      const worker = new Worker({
        settings: s,
        api: new ServerApi(s),
        log: { info: log, error: log } as never,
        freeBytes: async () => null,
      });
      const pages = fs
        .readdirSync(PAGES!)
        .filter((n) => /^\d{4}\.(jpg|png|webp)$/i.test(n))
        .map((name) => ({
          name: name.toLowerCase(),
          data: fs.readFileSync(path.join(PAGES!, name)),
        }));
      await ocr.requestPages('unit-test', pages);
      await worker.tick();
      const st = ocr.pagesState('unit-test');
      log(JSON.stringify(st));
      expect(st.state).toBe('read');
      const isbns = pageIsbns(ocr.store.pagesResult((st as { dir: string }).dir)!);
      log(`ISBNs: ${isbns.join(', ')}`);
      fs.writeFileSync(path.join(PAGES!, '..', '..', 'pages-isbns.txt'), isbns.join('\n'));
      server.close();
      for (const e of track.envs.splice(0)) e.close();
      expect(isbns.length).toBeGreaterThan(0);
    },
    2 * 3_600_000,
  );
});
