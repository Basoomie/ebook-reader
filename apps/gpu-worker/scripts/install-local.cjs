/**
 * Copies the built worker to C:\ttsu-worker (or the folder given as the first argument):
 *   app\*.js              the worker (replaced on every install)
 *   config.example.json   the settings with their defaults (replaced)
 *   start-hidden.vbs      starts the worker without a window (for the sign-in task)
 *   app\tts\              the TTS program's build folder (WP17; `main.js build-tts`), replaced
 *   config.json           only created when missing (from the example); never overwritten
 *   app\installed.txt     written last: a running worker sees it and stops between jobs
 * For C:\ttsu-worker it also makes the Windows task that starts the worker whenever none
 * runs (main.js keep-running), so nobody stops or starts it by hand after an install.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const target = path.resolve(process.argv[2] || 'C:\\ttsu-worker');
const here = path.join(__dirname, '..');
const dist = path.join(here, 'dist');
if (!fs.existsSync(path.join(dist, 'main.js'))) {
  console.error('Build first: pnpm --filter ttsu-gpu-worker build');
  process.exit(1);
}
const app = path.join(target, 'app');
fs.mkdirSync(app, { recursive: true });
for (const name of fs.readdirSync(app)) {
  if (name.endsWith('.js')) fs.rmSync(path.join(app, name));
}
for (const name of fs.readdirSync(dist)) {
  if (name.endsWith('.js')) fs.copyFileSync(path.join(dist, name), path.join(app, name));
}
fs.writeFileSync(path.join(app, 'package.json'), '{ "type": "commonjs" }\n');
// WP17: the TTS program's build folder (Dockerfile, runner, kana conversion), for build-tts.
const ttsTarget = path.join(app, 'tts');
fs.rmSync(ttsTarget, { recursive: true, force: true });
fs.mkdirSync(ttsTarget);
for (const name of ['Dockerfile', 'ttsu_tts.py', 'kana.py']) {
  fs.copyFileSync(path.join(here, 'tts', name), path.join(ttsTarget, name));
}
// 1.7.0: the program for other languages' voices, for build-voices.
const voicesTarget = path.join(app, 'voices');
fs.rmSync(voicesTarget, { recursive: true, force: true });
fs.mkdirSync(voicesTarget);
for (const name of ['Dockerfile', 'ttsu_voices.py']) {
  fs.copyFileSync(path.join(here, 'voices', name), path.join(voicesTarget, name));
}
// Manga part E: the page reading program's build folder, for build-ocr.
const ocrTarget = path.join(app, 'ocr');
fs.rmSync(ocrTarget, { recursive: true, force: true });
for (const rel of [
  'book.py',
  'pages.py',
  'fetch_models.py',
  'fast_models.py',
  'mokuro/Dockerfile',
  'mokuro/constraints.txt',
  'vlm/Dockerfile',
  'ndlocr/Dockerfile',
]) {
  fs.mkdirSync(path.dirname(path.join(ocrTarget, rel)), { recursive: true });
  fs.copyFileSync(path.join(here, 'ocr', rel), path.join(ocrTarget, rel));
}
fs.copyFileSync(path.join(here, 'config.example.json'), path.join(target, 'config.example.json'));
fs.copyFileSync(path.join(here, 'start-hidden.vbs'), path.join(target, 'start-hidden.vbs'));
const config = path.join(target, 'config.json');
if (!fs.existsSync(config)) {
  fs.copyFileSync(path.join(here, 'config.example.json'), config);
  console.log(`Created ${config}: put the server address and the worker token in it.`);
} else {
  console.log(`Kept your ${config}.`);
}
fs.writeFileSync(path.join(app, 'installed.txt'), `${new Date().toISOString()}\n`);
console.log(`Installed the GPU worker in ${target}.`);
if (process.platform === 'win32' && target.toLowerCase() === 'c:\\ttsu-worker') {
  const r = spawnSync(process.execPath, [path.join(app, 'main.js'), 'keep-running'], {
    stdio: 'inherit',
  });
  if (r.status !== 0) process.exitCode = 1;
}
console.log(`Test it with: node "${path.join(app, 'main.js')}" check`);
