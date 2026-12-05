/** English books part C: where the file's title has a subtitle and its title page prints another (rule writing only). */
import fs from 'fs';
import path from 'path';
import {
  cleanTitleEn,
  splitSubtitle,
  titlePageSubtitle,
  printedMain,
} from '../src/cleanup/en/title-rules';
import { titleKeyEn } from '../src/cleanup/en/text';

const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-b';
const half = process.argv[2] ?? 'build';
const labels = fs
  .readdirSync(`${root}/labels`)
  .filter((f) => f.startsWith(half) && f.endsWith('.json'))
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(root, 'labels', f), 'utf8')));
let both = 0,
  same = 0;
for (const l of labels) {
  const ev = JSON.parse(fs.readFileSync(`${root}/evidence/${l.id}.json`, 'utf8'));
  const raw = ev.opf_meta.find((m: any) => m.tag === 'title')?.text ?? '';
  const docs = new Map<string, string>();
  for (const d of [...ev.front.slice(0, 8), ...(ev.copyright_pages ?? [])])
    if ((docs.get(d.doc) ?? '').length < d.text.length) docs.set(d.doc, d.text.slice(0, 3000));
  const pages = [...docs.values()];
  const s = splitSubtitle(cleanTitleEn(raw).title);
  if (!s.sub) continue;
  const main = printedMain(pages, s.main) ?? s.main;
  const ps = titlePageSubtitle(pages, main, l.authors);
  if (!ps) continue;
  both++;
  if (titleKeyEn(ps) === titleKeyEn(s.sub)) {
    same++;
    continue;
  }
  console.log(
    `${l.id}\n   file : ${s.main}: ${s.sub}\n   page : ${main}: ${ps}\n   label: ${l.title}`,
  );
}
console.log(
  `file's title has a subtitle and the title page prints one: ${both}; the same: ${same}`,
);
