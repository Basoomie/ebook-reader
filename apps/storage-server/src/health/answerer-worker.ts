/**
 * The health answerer's thread (answerer.ts): a tiny HTTP server that answers from the shared
 * state, whatever the main thread is doing. It also writes the "busy" lines itself, straight to
 * the process's output: a line sent through the main thread would wait for it.
 */
import fs from 'fs';
import http from 'http';
import { parentPort, workerData } from 'worker_threads';
import {
  healthAnswer,
  I_DB_FAILED,
  I_RUNNING,
  I_STEP,
  monotonicMs,
  START_STEPS,
  viewsOf,
} from './state';

export interface AnswererData {
  buffer: SharedArrayBuffer;
  port: number;
  host: string;
  stallMs: number;
  busyLogMs: number;
  /** False in tests: no lines written. */
  log: boolean;
}

/** How often a stretch that is still going is logged again. */
const STILL_BUSY_EVERY_MS = 60_000;

const data = (workerData as { answerer?: AnswererData } | null)?.answerer;
if (parentPort && data) {
  const port = parentPort;
  const { life, flags } = viewsOf(data.buffer);
  const read = () => ({
    nowMs: Number(monotonicMs()),
    lifeMs: Number(Atomics.load(life, 0)),
    running: Atomics.load(flags, I_RUNNING) === 1,
    step: Atomics.load(flags, I_STEP),
    dbFailed: Atomics.load(flags, I_DB_FAILED) === 1,
    stallMs: data.stallMs,
  });

  const server = http.createServer((req, res) => {
    const answer = healthAnswer(read());
    const body = JSON.stringify(answer.body);
    res.writeHead(answer.status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
      connection: 'close',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.on('error', (err) => port.postMessage({ kind: 'error', message: err.message }));
  server.listen(data.port, data.host, () => {
    const address = server.address();
    port.postMessage({ kind: 'listening', port: typeof address === 'object' ? address?.port : 0 });
  });

  if (data.log) {
    let lastLogged = 0;
    const timer = setInterval(
      () => {
        const s = read();
        const busyMs = s.nowMs - s.lifeMs;
        if (busyMs < data.busyLogMs) {
          lastLogged = 0;
          return;
        }
        if (lastLogged && busyMs - lastLogged < STILL_BUSY_EVERY_MS) return;
        lastLogged = busyMs;
        const where = s.running ? '' : ` (start-up: ${START_STEPS[s.step] ?? START_STEPS[0]})`;
        try {
          fs.writeSync(
            1,
            `Health: the main thread has been busy for ${Math.round(busyMs / 1000)} s${where}\n`,
          );
        } catch {
          // Output that can't be written never affects the answers.
        }
      },
      Math.min(1000, data.busyLogMs),
    );
    timer.unref();
  }
}
