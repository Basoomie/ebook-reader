/**
 * Names that are Shift-JIS shown as CP437 (WP21a; found in Discord/ and a few library folders:
 * an archive extracted with the DOS code page). The text is mapped back to its CP437 bytes and
 * decoded as Shift-JIS (CP932). Accepted only when every character is ASCII or a CP437
 * character, the bytes decode without error, and the result contains kana or kanji; anything
 * else is left as it is. Names on disk are never changed: the decoded form is stored beside.
 */

/** CP437 bytes 0x80-0xFF in order. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■' +
  String.fromCharCode(0xa0);

const TO_BYTE = new Map<string, number>([...CP437_HIGH].map((c, i) => [c, 0x80 + i]));
const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

let decoder: { decode(b: Uint8Array): string } | null = null;
function sjis(): { decode(b: Uint8Array): string } {
  decoder ??= new TextDecoder('shift_jis', { fatal: true });
  return decoder;
}

/** The decoded form of one name (one path segment), or null when it is not this kind of mojibake. */
export function decodeMojibake(name: string): string | null {
  let high = false;
  const bytes: number[] = [];
  for (const c of name) {
    const cp = c.codePointAt(0)!;
    if (cp < 0x80) {
      bytes.push(cp);
      continue;
    }
    const b = TO_BYTE.get(c);
    if (b === undefined) return null;
    high = true;
    bytes.push(b);
  }
  if (!high) return null;
  let text: string;
  try {
    text = sjis().decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
  return JAPANESE.test(text) ? text : null;
}

/** Control characters (C0 but tab and line ends, DEL, C1) and U+FFFD: never in a real name. */
// eslint-disable-next-line no-control-regex
const UNREADABLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/;

/** True for text that can't be a name or a title: it is never written (daily run 58, 2026-12-24). */
export function isUnreadable(text: string): boolean {
  return UNREADABLE.test(text);
}

/**
 * A file tag whose Shift-JIS bytes were read as Latin-1: an ID3 tag that says Latin-1 and holds
 * CP932, which ffprobe shows byte for byte ("\x8br\x96{\x81F\x93n \x8dq" = 脚本：渡 航; run 58).
 * Accepted only when every character is one byte, one of them is a C1 control (Shift-JIS lead
 * bytes; real Latin-1 text has none, so "Galápagos" is left alone), and the bytes decode to
 * Japanese. A tag cut in the middle of a character (ID3v1's 30 bytes) loses that character.
 */
export function decodeLatin1ShiftJis(text: string): string | null {
  if (!/[\u0080-\u009f]/.test(text)) return null;
  const bytes = [...text].map((c) => c.codePointAt(0)!);
  if (bytes.some((b) => b > 0xff)) return null;
  for (const cut of [bytes, bytes.slice(0, -1)]) {
    try {
      const out = sjis().decode(Uint8Array.from(cut));
      if (JAPANESE.test(out) && !isUnreadable(out)) return out;
    } catch {
      // Not whole Shift-JIS characters.
    }
  }
  return null;
}

/** File tags with the garbled ones decoded; one that stays unreadable is left out. */
export function readableTags(tags: Record<string, string> | null): Record<string, string> | null {
  if (!tags) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) {
    const text = decodeLatin1ShiftJis(v) ?? v;
    if (!isUnreadable(text)) out[k] = text;
  }
  return Object.keys(out).length ? out : null;
}

/** A root-relative path with every mojibake segment decoded, or null when none is. */
export function decodePath(rel: string): string | null {
  let changed = false;
  const out = rel.split('/').map((seg) => {
    const d = decodeMojibake(seg);
    if (d === null) return seg;
    changed = true;
    return d;
  });
  return changed ? out.join('/') : null;
}
