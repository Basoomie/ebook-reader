// One part of the push gate's lint or formatting (tools/push-checks.mjs), on a thread of its own:
// the same checks, file by file, as push-checks did on one thread, for the files it is given
// with their text from the pushed commit.
import { createRequire } from 'node:module';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

const { kind, root, files } = workerData;
const need = createRequire(path.join(root, 'package.json'));

if (kind === 'lint') {
  const { ESLint } = need('eslint');
  const eslint = new ESLint({ cwd: root });
  const results = [];
  for (const [f, text] of files) {
    const abs = path.join(root, f);
    if (await eslint.isPathIgnored(abs)) continue;
    results.push(...(await eslint.lintText(text, { filePath: abs })));
  }
  // Plain data across the thread boundary.
  parentPort.postMessage({ results: JSON.parse(JSON.stringify(results)) });
} else {
  const prettier = need('prettier');
  const ignorePath = ['.gitignore', '.prettierignore'].map((p) => path.join(root, p));
  const bad = [];
  for (const [f, text] of files) {
    const abs = path.join(root, f);
    const info = await prettier.getFileInfo(abs, { ignorePath });
    if (info.ignored || !info.inferredParser) continue;
    const options = (await prettier.resolveConfig(abs)) || {};
    if (!(await prettier.check(text, { ...options, filepath: abs }))) bad.push(f);
  }
  parentPort.postMessage({ bad });
}
