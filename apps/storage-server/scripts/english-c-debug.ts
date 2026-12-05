/** English books part C: what the pages credit each of a labeled book's creators with (rule writing only). */
import fs from 'fs';
import { creditsOf, personName, printedName, splitPeople } from '../src/cleanup/en/names';
import { cipRecords } from '../src/cleanup/en/cip';

const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-b';
for (const id of process.argv.slice(2)) {
  const ev = JSON.parse(fs.readFileSync(`${root}/evidence/${id}.json`, 'utf8'));
  const docs = new Map<string, string>();
  for (const d of [...ev.front.slice(0, 8), ...(ev.copyright_pages ?? [])]) {
    const text = d.text.slice(0, 3000);
    if ((docs.get(d.doc) ?? '').length < text.length) docs.set(d.doc, text);
  }
  const pages = [...docs.values()];
  console.log('=====', id, JSON.stringify(cipRecords(pages)));
  for (const m of ev.opf_meta) {
    if (m.tag !== 'creator') continue;
    for (const p of splitPeople(m.text)) {
      const n = personName(p);
      console.log(
        '  ',
        n,
        '| printed:',
        JSON.stringify(printedName(pages, n)),
        '| credits:',
        [...creditsOf(pages, n)].join(','),
      );
      for (const page of pages)
        for (const line of page.split('\n'))
          if (creditsOf([line], n).size > 0)
            console.log(
              '        ',
              [...creditsOf([line], n)].join(','),
              '<=',
              line.trim().slice(0, 150),
            );
    }
  }
}
