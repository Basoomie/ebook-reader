/** English part C: the English edition kinds scored on part B's labels (title + file name). */
import fs from 'fs';
import path from 'path';
import { editionKindEn } from '../src/cleanup/en/kinds';

const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-b';
for (const half of ['build', 'held']) {
  const labels = fs
    .readdirSync(path.join(root, 'labels'))
    .filter((f) => f.startsWith(half) && f.endsWith('.json'))
    .flatMap(
      (f) =>
        JSON.parse(fs.readFileSync(path.join(root, 'labels', f), 'utf8')) as {
          id: string;
          edition: string;
        }[],
    );
  let right = 0;
  const lines: string[] = [];
  for (const l of labels) {
    const ev = JSON.parse(fs.readFileSync(path.join(root, 'evidence', `${l.id}.json`), 'utf8')) as {
      path: string;
      opf_meta: { tag: string; text: string }[];
    };
    const titles = ev.opf_meta.filter((m) => m.tag === 'title').map((m) => m.text);
    const k = editionKindEn([...titles, path.basename(ev.path, '.epub')]);
    const want = l.edition === 'special edition' ? 'special' : l.edition;
    if (k.kind === want) right++;
    else
      lines.push(
        `  ${l.id} ours ${k.kind} (${k.marker ?? '-'})  label ${want}  | ${titles[0]?.slice(0, 70)} | ${path.basename(ev.path).slice(0, 70)}`,
      );
  }
  console.log(`${half}: ${right}/${labels.length} kinds as labeled`);
  console.log(lines.join('\n'));
}
