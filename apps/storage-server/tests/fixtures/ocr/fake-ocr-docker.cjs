/**
 * Manga part E tests: stands in for `docker` with the page reading program. Calls go to
 * $FAKE_DOCKER_STATE/calls.jsonl; the mode is the file "mode" there ("fail-vote": the bubble
 * step exits 1). `run … -v <dir>:/work … <image> <args>` writes what each step writes:
 *   python /opt/ttsu/pages.py   /work/book/pages/0001.jpg, 0002.jpg and /work/book/manifest.json
 *   mokuro <pages> <out>        a .mokuro with one block per page
 *   vote <pages> <in> <out> …   the same text in out
 *   --sourcedir … --output X    NDLOCR's folder
 *   python /opt/ttsu/book.py ndl …   result.mokuro and ndlocr.json
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const state = process.env.FAKE_DOCKER_STATE;
const mode = fs.existsSync(path.join(state, 'mode'))
  ? fs.readFileSync(path.join(state, 'mode'), 'utf8').trim()
  : 'ok';
const args = process.argv.slice(2);
fs.appendFileSync(path.join(state, 'calls.jsonl'), JSON.stringify(args) + '\n');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

if (args[0] === 'info' || args[0] === 'kill') process.exit(0);
if (args[0] === 'image') {
  process.stdout.write('sha256:fake\n');
  process.exit(0);
}
if (args[0] !== 'run') process.exit(0);
const vol = args.find((a, i) => args[i - 1] === '-v' && a.endsWith(':/work'));
const work = vol.slice(0, -':/work'.length);
const host = (p) => path.join(work, p.replace(/^\/work\/?/, ''));
const progress = (step, n) => {
  for (let i = 1; i <= n; i += 1)
    process.stdout.write(`@@ ${JSON.stringify({ step, done: i, total: n })}\n`);
};
const doc = (text) => ({
  version: '0.2.5',
  pages: ['0001.jpg', '0002.jpg'].map((img_path, i) => ({
    img_path,
    img_width: 800,
    img_height: 1200,
    blocks: [{ box: [0, 0, 10, 10], vertical: true, lines: [`${text}${i + 1}ページ`] }],
  })),
});
const write = (p, data) =>
  fs.writeFileSync(host(p), typeof data === 'string' ? data : JSON.stringify(data), { flag: 'wx' });

if (args.includes('/opt/ttsu/pages.py')) {
  if (!fs.existsSync(host('/work/book.epub'))) process.exit(3);
  fs.mkdirSync(host('/work/book/pages'), { recursive: true });
  const pages = [];
  for (const f of ['0001.jpg', '0002.jpg']) {
    const data = Buffer.from(`picture ${f}`);
    fs.writeFileSync(host(`/work/book/pages/${f}`), data);
    pages.push({
      page: pages.length + 1,
      file: f,
      sha256: sha(data),
      path: `OEBPS/${f}`,
      doc: `OEBPS/p${f}.xhtml`,
    });
  }
  write('/work/book/manifest.json', {
    epub_sha256: sha(fs.readFileSync(host('/work/book.epub'))),
    manifest_sha256: sha('m'),
    pages,
  });
} else if (args.includes('mokuro')) {
  progress('mokuro', 2);
  write(args[args.length - 1], doc('漫画'));
} else if (args.includes('vote')) {
  if (mode === 'fail-vote') {
    process.stderr.write('CUDA out of memory\n');
    process.exit(1);
  }
  progress('qwen', 2);
  progress('paddle', 1);
  write(args[args.indexOf('vote') + 3], doc('台詞'));
} else if (args.includes('--sourcedir')) {
  fs.mkdirSync(host(args[args.indexOf('--output') + 1]), { recursive: true });
  progress('ndlocr', 2);
} else if (args.includes('ndl')) {
  const i = args.indexOf('ndl');
  progress('convert', 2);
  write(args[i + 4], doc(args[i + 1] === 'art' ? '挿絵' : '本文'));
  write(args[i + 5], { pages: [] });
}
