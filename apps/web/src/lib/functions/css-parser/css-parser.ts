/* eslint-disable */
// @ts-nocheck
/**
 * Based on css parser/compiler by NxChg
 * https://github.com/NxtChg/pieces/tree/master/js/css_parser
 *
 * Changed here: broken CSS never throws. What can't be read is left out the way a browser
 * leaves it out, the rest is kept, and the messages are in `stylesheet.errors`.
 */

// Dependencies
// =============================================================================
import balanced from 'balanced-match';
import type { CssTree } from './types';

// Functions
// =============================================================================
/**
 * Parses CSS string and generates AST object
 *
 * @param {string}  css The CSS stringt to be converted to an AST
 * @param {object}  [options] Options object
 * @param {boolean} [options.preserveStatic=true] Determines if CSS
 *                  declarations that do not reference a custom property will
 *                  be preserved in the transformed CSS
 * @param {boolean} [options.removeComments=false] Remove comments from returned
 *                  object
 * @returns {object}
 */
function parseCss(css: string, options = {}): CssTree {
  const defaults = {
    preserveStatic: true,
    removeComments: false
  };
  const settings = Object.assign({}, defaults, options);
  const errors = [];

  // Errors
  // -------------------------------------------------------------------------
  function error(msg) {
    throw new Error(`CSS parse error: ${msg}`);
  }

  // RegEx
  // -------------------------------------------------------------------------
  // Match regexp and return captures
  function match(re) {
    const m = re.exec(css);

    if (m) {
      css = css.slice(m[0].length);

      return m;
    }
  }

  function open() {
    return match(/^{\s*/);
  }

  function close() {
    return match(/^}/);
  }

  function whitespace() {
    match(/^\s*/);
  }

  // Recovery
  // -------------------------------------------------------------------------
  /**
   * Goes over `css` as a browser does over a part it can't read: brackets in pairs, strings and
   * comments whole. Returns where that part ends, and whether everything opened in it was closed.
   *
   * @param {string}  css
   * @param {object}  stop What ends the part at its own level, besides the end of the file:
   *                  `block` a `{…}`, `semicolon` a `;` (both belong to it), `close` a `}` (doesn't)
   */
  function scan(css, stop) {
    const closers = { '(': ')', '[': ']', '{': '}' };
    const open = [];
    let whole = true;

    for (let i = 0; i < css.length; i++) {
      const c = css[i];

      if (c === '\\') {
        i++;
      } else if (c === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);

        if (end < 0) {
          return { end: css.length, whole: false };
        }

        i = end + 1;
      } else if (c === '"' || c === "'") {
        // A string ends at its quote, or broken at the end of the line
        for (i++; i < css.length && css[i] !== c; i++) {
          if (css[i] === '\n') {
            break;
          }
          if (css[i] === '\\') {
            i++;
          }
        }

        if (css[i] !== c) {
          whole = false;
        }
      } else if (closers[c]) {
        open.push(closers[c]);
      } else if (open.length) {
        if (c === open[open.length - 1]) {
          open.pop();

          if (!open.length && c === '}' && stop.block) {
            return { end: i + 1, whole };
          }
        }
      } else if (c === ';' && stop.semicolon) {
        return { end: i + 1, whole };
      } else if (c === '}' && stop.close) {
        return { end: i, whole };
      }
    }

    return { end: css.length, whole: whole && !open.length };
  }

  function skip(stop) {
    css = css.slice(scan(css, stop).end);
  }

  // Comments
  // -------------------------------------------------------------------------
  function comment() {
    whitespace();

    if (css[0] !== '/' || css[1] !== '*') {
      return;
    }

    let i = 2;

    while (css[i] && (css[i] !== '*' || css[i + 1] !== '/')) {
      i++;
    }

    if (!css[i]) {
      // The rest of the file is in the comment
      errors.push('end of comment is missing');
      css = '';

      return;
    }

    const str = css.slice(2, i);

    css = css.slice(i + 2);

    return {
      type: 'comment',
      comment: str
    };
  }

  function comments() {
    const cmnts = [];
    let c;

    while ((c = comment())) {
      cmnts.push(c);
    }

    return settings.removeComments ? [] : cmnts;
  }

  // Selector
  // -------------------------------------------------------------------------
  function selector() {
    whitespace();

    while (css[0] === '}') {
      error('extra closing bracket');
    }

    const m = match(/^(("(?:\\"|[^"])*"|'(?:\\'|[^'])*'|[^{])+)/);

    if (m) {
      return m[0]
        .trim() // remove all comments from selectors
        .replace(/\/\*([^*]|\*+[^*/])*\*\/+/g, '')
        .replace(/"(?:\\"|[^"])*"|'(?:\\'|[^'])*'/g, function (m) {
          return m.replace(/,/g, '\u200C');
        })
        .split(/\s*(?![^(]*\)),\s*/)
        .map(function (s) {
          return s.replace(/\u200C/g, ',');
        });
    }
  }

  // Declarations
  // -------------------------------------------------------------------------
  function declaration() {
    // Nested @ rule(s)
    if (css[0] === '@') {
      return at_rule();
    }

    match(/^([;\s]*)+/); // ignore empty declarations + whitespace

    const comment_regexp = /\/\*[^*]*\*+([^/*][^*]*\*+)*\//g;
    let prop = match(/^(\*?[-#/*\\\w]+(\[[0-9a-z_-]+\])?)\s*/);

    if (!prop) {
      return;
    }

    prop = prop[0].trim();

    if (!match(/^:\s*/)) {
      return error("property missing ':'");
    }

    // Quotes regex repeats verbatim inside and outside parentheses
    const val = match(
      /^((?:\/\*.*?\*\/|'(?:\\'|.)*?'|"(?:\\"|.)*?"|\((\s*'(?:\\'|.)*?'|"(?:\\"|.)*?"|[^)]*?)\s*\)|[^};])+)/
    );
    const ret = {
      type: 'declaration',
      property: prop.replace(comment_regexp, ''),
      value: val ? val[0].replace(comment_regexp, '').trim() : ''
    };

    match(/^[;\s]*/);

    return ret;
  }

  function declarations() {
    if (!open()) {
      return error("missing '{'");
    }

    const decls = comments();

    while (css.length && css[0] !== '}') {
      const start = css;
      let d;
      let message;

      try {
        d = declaration();
      } catch (e) {
        message = e.message;
      }

      if (d) {
        decls.push(d);
      } else if (message || (css.length && css[0] !== '}')) {
        errors.push(message || 'unreadable declaration');
        css = start.replace(/^[;\s]+/, '');

        if (!css.startsWith('/*')) {
          skip({ block: true, semicolon: true, close: true });
        }
      }

      decls.push(...comments());
    }

    if (!close()) {
      // The end of the file closes what is open
      errors.push("missing '}'");
    }

    return decls;
  }

  // Keyframes
  // -------------------------------------------------------------------------
  function keyframe() {
    whitespace();

    const vals = [];
    let m;

    while ((m = match(/^((\d+\.\d+|\.\d+|\d+)%?|[a-z]+)\s*/))) {
      vals.push(m[1]);
      match(/^,\s*/);
    }

    if (vals.length) {
      return {
        type: 'keyframe',
        values: vals,
        declarations: declarations()
      };
    }
  }

  function at_keyframes() {
    let m = match(/^@([-\w]+)?keyframes\s*/);

    if (!m) {
      return;
    }

    const vendor = m[1];

    m = match(/^([-\w]+)\s*/);

    if (!m) {
      return error('@keyframes missing name');
    }

    const name = m[1];

    if (!open()) {
      return error("@keyframes missing '{'");
    }

    let frame;
    const frames = comments();

    while ((frame = keyframe())) {
      frames.push(frame);
      frames.push(...comments());
    }

    if (!close()) {
      return error("@keyframes missing '}'");
    }

    return {
      type: 'keyframes',
      name: name,
      vendor: vendor,
      keyframes: frames
    };
  }

  // @ Rules
  // -------------------------------------------------------------------------
  function at_page() {
    const m = match(/^@page */);
    if (m) {
      const sel = selector() || [];
      return { type: 'page', selectors: sel, declarations: declarations() };
    }
  }
  function at_page_margin_box() {
    const m = match(/@(top|bottom|left|right)-(left|center|right|top|middle|bottom)-?(corner)?\s*/);
    if (m) {
      const name = `${m[1]}-${m[2]}` + (m[3] ? `-${m[3]}` : '');
      return { type: 'page-margin-box', name, declarations: declarations() };
    }
  }
  function at_fontface() {
    const m = match(/^@font-face\s*/);
    if (m) {
      return { type: 'font-face', declarations: declarations() };
    }
  }
  function at_supports() {
    const m = match(/^@supports *([^{]+)/);
    if (m) {
      return { type: 'supports', supports: m[1].trim(), rules: rules() };
    }
  }
  function at_host() {
    const m = match(/^@host\s*/);
    if (m) {
      return { type: 'host', rules: rules() };
    }
  }
  function at_media() {
    const m = match(/^@media([^{]+)*/);
    if (m) {
      return { type: 'media', media: (m[1] || '').trim(), rules: rules() };
    }
  }
  function at_custom_m() {
    const m = match(/^@custom-media\s+(--[^\s]+)\s*([^{;]+);/);
    if (m) {
      return { type: 'custom-media', name: m[1].trim(), media: m[2].trim() };
    }
  }
  function at_document() {
    const m = match(/^@([-\w]+)?document *([^{]+)/);
    if (m) {
      return {
        type: 'document',
        document: m[2].trim(),
        vendor: m[1] ? m[1].trim() : null,
        rules: rules()
      };
    }
  }
  function at_x() {
    const m = match(/^@(import|charset|namespace)\s*([^;]+);/);
    if (m) {
      return { type: m[1], name: m[2].trim() };
    }
  }
  function at_rule() {
    whitespace();

    if (css[0] === '@') {
      const ret =
        at_x() ||
        at_fontface() ||
        at_media() ||
        at_keyframes() ||
        at_supports() ||
        at_document() ||
        at_custom_m() ||
        at_host() ||
        at_page() ||
        at_page_margin_box(); // Must be last

      if (ret && !settings.preserveStatic) {
        let hasVarFunc = false;

        // @page, @font-face
        if (ret.declarations) {
          hasVarFunc = ret.declarations.some((decl) => /var\(/.test(decl.value));
        }
        // @keyframes, @media, @supports, etc.
        else {
          const arr = ret.keyframes || ret.rules || [];

          hasVarFunc = arr.some((obj) =>
            (obj.declarations || []).some((decl) => /var\(/.test(decl.value))
          );
        }

        return hasVarFunc ? ret : {};
      }

      return ret;
    }
  }

  // Rules
  // -------------------------------------------------------------------------
  function rule() {
    if (!settings.preserveStatic) {
      const balancedMatch = balanced('{', '}', css);

      // Skip rulset if it does not contain a root/host variable
      // declaration or a variable function value
      if (balancedMatch) {
        const hasVarDecl =
          /:(?:root|host)(?![.:#(])/.test(balancedMatch.pre) &&
          /--\S*\s*:/.test(balancedMatch.body);
        const hasVarFunc = /var\(/.test(balancedMatch.body);

        if (!hasVarDecl && !hasVarFunc) {
          css = css.slice(balancedMatch.end + 1);

          return {};
        }
      }
    }

    const sel = selector() || [];
    const decls = settings.preserveStatic
      ? declarations()
      : declarations().filter((decl) => {
          const hasVarDecl =
            sel.some((s) => /:(?:root|host)(?![.:#(])/.test(s)) && /^--\S/.test(decl.property);
          const hasVarFunc = /var\(/.test(decl.value);

          return hasVarDecl || hasVarFunc;
        });

    if (!sel.length) {
      error('selector missing');
    }

    return {
      type: 'rule',
      selectors: sel,
      declarations: decls
    };
  }

  function rules(core) {
    if (!core && !open()) {
      return error("missing '{'");
    }

    const rules = comments();

    while (css.length && (core || css[0] !== '}')) {
      const start = css;

      try {
        const node = at_rule() || rule();

        if (node.type) {
          rules.push(node);
        }
      } catch (e) {
        errors.push(e.message);
        // A book's style files are joined into one: '@charset' starts the next file, so an extra
        // '}' before it ended the last one
        css = start.replace(/^[}\s]+(?=@charset)/, '');

        if (css === start) {
          // An extra '}' belongs to the rule after it, which a browser leaves out too
          skip({ block: true, semicolon: css[0] === '@', close: !core });
        }
      }

      // Added to the list, never a copy of it: some books have 60,000 rules
      rules.push(...comments());
    }

    if (!core && !close()) {
      // The end of the file closes what is open
      errors.push("missing '}'");
    }

    return rules;
  }

  // In a broken style sheet, a value or selector with an open quote or bracket is left out: written
  // out again it would take the rules after it with it.
  function wholeOnly(nodes) {
    const whole = (text) => scan(text, {}).whole;

    return nodes
      .filter(
        (n) => (n.type !== 'declaration' || whole(n.value)) && (n.selectors || []).every(whole)
      )
      .map((n) => {
        const kept = { ...n };

        for (const key of ['rules', 'declarations', 'keyframes']) {
          if (n[key]) {
            kept[key] = wholeOnly(n[key]);
          }
        }

        return kept;
      });
  }

  const allRules = rules(true);

  return {
    type: 'stylesheet',
    stylesheet: {
      rules: errors.length ? wholeOnly(allRules) : allRules,
      errors: errors
    }
  };
}

// Exports
// =============================================================================
export default parseCss;
