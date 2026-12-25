/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Paragraphs of a book shown with another language's settings than Japanese's (reading in
 * several languages, step 4). The reader's own rules were made for Japanese novels: they
 * indent every `<p>`, titles included, a book's own `text-align: justify` beats the setting,
 * and a book that has no `<p>` gets nothing. These rules are added beside them, under a class
 * only such a book has, so Japanese is laid out by exactly the rules it always was.
 */

import type { CssTree, Rule } from '$lib/functions/css-parser/types';
import parseCss from '$lib/functions/css-parser/css-parser';
import stringifyCss from '$lib/functions/css-parser/css-stringify';

/** On `.book-content` while the book is shown with another language's settings. */
export const OWN_PARAGRAPHS_CLASS = 'ttu-own-paragraphs';
/** A `div` that is a paragraph, in a book that has (almost) no `<p>`. */
export const DIV_PARAGRAPH_CLASS = 'ttu-div-paragraph';

const INDENT = '--ttu-own-indent';
const ALIGN = '--ttu-own-align';

const rule = (selectors: string[], declarations: Record<string, string>): Rule => ({
  type: 'rule',
  selectors,
  declarations: Object.entries(declarations).map(([property, value]) => ({
    type: 'declaration',
    property,
    value
  }))
});

const lastValue = (r: Rule, property: RegExp) =>
  r.declarations
    .filter((d) => property.test(d.property))
    .pop()
    ?.value.replace(/!\s*important/i, '')
    .trim();

/**
 * The rules for the book's style sheet, to add after the ones Japanese uses. `cssTree` is that
 * style sheet already read; it is left as it is.
 */
export function ownParagraphRules(
  styleSheet: string,
  parentSelector: string,
  cssTree: CssTree = parseCss(styleSheet)
): string {
  // Repeated to come before the reader's own rules for `p`, which are longer.
  const root = `${parentSelector}${`.${OWN_PARAGRAPHS_CLASS}`.repeat(4)}`;
  const inside = (selectors: string[]) => selectors.map((s) => `${root} ${s}`);
  const body = { 'text-align': `var(${ALIGN})`, [INDENT]: `var(${ALIGN}-indent)` };
  const set = (align: string) => ({ 'text-align': align, [INDENT]: '0rem' });

  const rules: Rule[] = [
    rule([root], {
      [ALIGN]: 'start',
      [`${ALIGN}-indent`]: 'var(--book-content-text-intendation, 0rem)',
      ...body
    }),
    rule([`${root}.ttu-apply-justification`], { [ALIGN]: 'justify' }),
    rule(inside(['p', `.${DIV_PARAGRAPH_CLASS}`]), {
      'text-align': 'inherit',
      'text-indent': `var(${INDENT})`
    }),
    rule(inside([`.${DIV_PARAGRAPH_CLASS}`]), {
      'margin-top': 'var(--book-content-text-margin, 0rem)',
      'margin-bottom': 'var(--book-content-text-margin, 0rem)'
    })
  ];

  for (const r of cssTree.stylesheet.rules) {
    if (r.type !== 'rule') continue;
    const selectors = r.selectors.filter((s) => !/(^|[\s>+~])(html|body)(?![\w-])/i.test(s));
    if (!selectors.length) continue;

    // The reader doesn't load a book's own fonts: a rule that names nothing else would show the
    // browser's font instead of the language's.
    const font = lastValue(r, /^font-family$/i);
    if (font && !/serif|monospace|inherit/i.test(font)) {
      rules.push(rule(inside(selectors), { 'font-family': 'inherit' }));
    }

    const align = lastValue(r, /^text-align$/i)?.toLowerCase();
    if (!align) continue;
    if (/^(justify|left|start)$/.test(align)) rules.push(rule(inside(selectors), body));
    else if (/^(center|right|end)$/.test(align)) {
      // Titles, pictures' captions, signatures: as the book has them, with its own spacing.
      const margins = r.declarations.filter((d) => /^margin(-(top|bottom))?$/i.test(d.property));
      const own = rule(inside(selectors), set(align));
      own.declarations.push(...margins);
      rules.push(own);
    }
  }
  rules.push(
    rule(
      inside([
        'center',
        '[align="center" i]',
        '[style*="text-align:center" i]',
        '[style*="text-align: center" i]'
      ]),
      set('center')
    ),
    rule(
      inside([
        '[align="right" i]',
        '[style*="text-align:right" i]',
        '[style*="text-align: right" i]'
      ]),
      set('right')
    )
  );
  return stringifyCss({ type: 'stylesheet', stylesheet: { rules } });
}

const BLOCKS =
  'p,div,section,article,aside,header,footer,nav,h1,h2,h3,h4,h5,h6,ul,ol,li,dl,dt,dd,table,blockquote,figure,pre,hr';

/** Marks the `div`s that are paragraphs, in a book with more of its text in them than in `<p>`. */
export function markDivParagraphs(element: HTMLElement): void {
  const letters = (els: Iterable<Element>) =>
    [...els].reduce((sum, el) => sum + (el.textContent?.trim().length ?? 0), 0);
  const divs = [...element.getElementsByTagName('div')].filter(
    (div) => div.textContent?.trim() && !div.querySelector(BLOCKS)
  );
  if (!divs.length || letters(divs) <= letters(element.getElementsByTagName('p'))) return;
  for (const div of divs) div.classList.add(DIV_PARAGRAPH_CLASS);
}
