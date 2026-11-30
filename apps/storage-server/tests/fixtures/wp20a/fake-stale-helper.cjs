#!/usr/bin/env node
// A stand-in calibredb helper whose connection goes bad (2026-11-29, the NAS): the helper's line
// protocol, answering every call itself. Each call is logged as "<pid> <cmd>" to FAKE_HELPER_LOG.
//
// FAKE_REFUSE_FLAG=<file>: while the file exists when a helper starts, that helper answers every
//   call with calibredb's answer to HTTP 401 (and deletes the file, so the next helper works).
// FAKE_REFUSE_ALWAYS=1: every helper refuses (a wrong password).
// FAKE_LOST_FLAG=<file>: the first call of a helper started while the file exists answers with a
//   timed-out connection (the file is deleted).
'use strict';
const fs = require('fs');

const take = (file) => {
  if (!file || !fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
};
const refuses = process.env.FAKE_REFUSE_ALWAYS === '1' || take(process.env.FAKE_REFUSE_FLAG);
let loses = take(process.env.FAKE_LOST_FLAG);
const send = (o) => process.stdout.write(`@@ttsu ${JSON.stringify(o)}\n`);
send({ ready: true, version: '9.18.0' });

let buf = '';
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    const cmd = req.args[0];
    fs.appendFileSync(process.env.FAKE_HELPER_LOG, `${process.pid} ${cmd}\n`);
    if (refuses) {
      send({
        id: req.id,
        code: 1,
        stdout: '',
        stderr: 'The username/password combination is incorrect',
      });
    } else if (loses) {
      loses = false;
      send({
        id: req.id,
        code: 1,
        stdout: '',
        stderr: `${cmd} failed: urllib.error.URLError: <urlopen error timed out>`,
      });
    } else {
      send({ id: req.id, code: 0, stdout: '[]', stderr: '' });
    }
  }
});
