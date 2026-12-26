/**
 * Stands in for llama.cpp's server program (speaker-program.ts, worker 1.11.0). Its arguments go
 * to $FAKE_DOCKER_STATE/program.jsonl.
 *   --list-devices   the card, with 11,106 MiB free whatever other programs use (as on Windows)
 *   -m <file> … --port P   serves fake-llama-server.cjs on P; ends at once when the model file is
 *                    missing or the mode is "load-fail"
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const state = process.env.FAKE_DOCKER_STATE;
if (args.includes('--list-devices')) {
  process.stdout.write('Available devices:\n  CUDA0: Test card (12281 MiB, 11106 MiB free)\n');
  process.exit(0);
}
fs.appendFileSync(
  path.join(state, 'program.jsonl'),
  JSON.stringify({ pid: process.pid, args }) + '\n',
);
const mode = fs.readFileSync(path.join(state, 'mode'), 'utf8').trim();
if (mode === 'load-fail' || !fs.existsSync(args[args.indexOf('-m') + 1])) process.exit(1);
process.argv[2] = args[args.indexOf('--port') + 1];
require('./fake-llama-server.cjs');
