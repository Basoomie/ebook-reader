#!/usr/bin/env node
// A stand-in for apps/cleanup-apply/helper/calibredb-helper.py (WP20b): the same line
// protocol, running the stand-in calibredb (fake-calibredb.cjs) for each call, so the tests
// see the same Calibre whichever way a call goes. Like the real helper (one long-lived calibre
// running each call's command code), it runs each call inside itself, on a thread of its own,
// not as a new program: a new Node program per call cost about 0.3 s of start-up, most of the
// time of the tests that use it (2026-12-15).
//
// FAKE_HELPER_FAIL_START=1: exits before it is ready (the sidecar falls back to calibredb).
// FAKE_HELPER_LOG=<file>: one line per call ("<cmd> <book id or ->").
// FAKE_HELPER_DIE_AFTER_WRITES=<n>: the n-th set_metadata is done, then the helper dies
//   without answering (the sidecar must not send it again).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const FAKE = path.join(__dirname, 'fake-calibredb.cjs');
if (process.env.FAKE_HELPER_FAIL_START === '1') {
  process.stderr.write('ImportError: no calibre here\n');
  process.exit(1);
}
const send = (o) => process.stdout.write(`@@ttsu ${JSON.stringify(o)}\n`);
process.stdout.write('some start-up noise\n');
send({ ready: true, version: process.env.FAKE_VERSION || '9.18.0' });

// A thread waits with SQLite already loaded (about 0.1 s a thread), then runs one call: its
// arguments and password arrive as a message, and the stand-in runs as it would as a program.
// Everything it writes (process.stdout/stderr, fs.writeSync to 1 or 2) is kept in memory and
// written, with its exit code, to a result file as the thread exits: a thread's own output
// streams can lose what is written just before process.exit, and fs.writeSync(2) would go to
// the helper's stderr, not the call's.
const BOOT = `
const fs = require('fs');
const { parentPort, workerData } = require('worker_threads');
require(require.resolve('better-sqlite3', { paths: [workerData.dir] }));
parentPort.once('message', (m) => {
  const out = { 1: '', 2: '' };
  const keep = (fd, d) => { out[fd] += typeof d === 'string' ? d : Buffer.from(d).toString('utf8'); return true; };
  process.stdout.write = (d) => keep(1, d);
  process.stderr.write = (d) => keep(2, d);
  const writeSync = fs.writeSync;
  fs.writeSync = (fd, d, ...rest) => (fd === 1 || fd === 2 ? (keep(fd, d), Buffer.byteLength(d)) : writeSync(fd, d, ...rest));
  process.on('exit', (code) => fs.writeFileSync(m.result, JSON.stringify({ code, stdout: out[1], stderr: out[2] })));
  process.argv = [process.argv[0], workerData.fake, ...m.args];
  process.env.FAKE_STDIN = m.stdin;
  require(workerData.fake);
});`;

let calls = 0;
function startThread() {
  const w = new Worker(BOOT, {
    eval: true,
    workerData: { fake: FAKE, dir: __dirname },
    env: { ...process.env },
  });
  const t = { w, error: '', code: null, exited: false, resolve: null };
  w.on('error', (e) => (t.error += String((e && e.stack) || e)));
  w.on('exit', (c) => {
    t.code = c;
    t.exited = true;
    if (t.resolve) t.resolve();
  });
  // A waiting thread never keeps the helper running on its own.
  w.unref();
  return t;
}
let next = startThread();

/** One stand-in calibredb call on a fresh thread: its own module state, exit code and output. */
function runFake(args, password) {
  const t = next;
  next = startThread();
  t.w.ref();
  const result = path.join(os.tmpdir(), `fake-calibredb-${process.pid}-${++calls}.json`);
  return new Promise((resolve) => {
    t.resolve = () => {
      let r = { code: t.code ?? 1, stdout: '', stderr: t.error };
      if (fs.existsSync(result)) {
        r = JSON.parse(fs.readFileSync(result, 'utf8'));
        r.stderr += t.error;
        fs.rmSync(result, { force: true });
      }
      resolve(r);
    };
    if (t.exited) t.resolve();
    else t.w.postMessage({ args, stdin: `${password}\n`, result });
  });
}

let writes = 0;
let buf = '';
let queue = Promise.resolve();
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    queue = queue.then(() => handle(JSON.parse(line)));
  }
});

async function handle(req) {
  {
    const cmd = req.args[0];
    if (!['list', 'set_metadata', 'remove', 'export', 'add'].includes(cmd)) {
      send({ id: req.id, code: 1, stdout: '', stderr: `${cmd} is not allowed` });
      return;
    }
    if (process.env.FAKE_HELPER_LOG) {
      const id = cmd === 'set_metadata' ? req.args.find((a) => /^\d+$/.test(a)) : '-';
      fs.appendFileSync(process.env.FAKE_HELPER_LOG, `${cmd} ${id}\n`);
    }
    const r = await runFake(req.args, req.password);
    if (cmd === 'set_metadata') {
      writes += 1;
      if (Number(process.env.FAKE_HELPER_DIE_AFTER_WRITES || 0) === writes) process.exit(3);
    }
    send({ id: req.id, code: r.code, stdout: r.stdout, stderr: r.stderr });
  }
}
