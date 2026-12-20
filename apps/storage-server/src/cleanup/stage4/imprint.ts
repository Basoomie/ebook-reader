/**
 * The imprint a store title names, and whether two store titles name two imprints (stage 4's
 * identifiers: a BOOK☆WALKER page of another imprint than the book's own Amazon record is another
 * edition's page; rules 38). Kept out of pick.ts, whose text the 読書メーター two-proof rule pins.
 */
import { nfkc } from './ref-text';

/**
 * The imprint a store title ends with: 「雪国 (角川文庫)」 → 角川文庫, 「雪国（新潮文庫）」 → 新潮文庫
 * (a shelf mark after it, 「(新潮文庫 か 1-1)」, set aside); null when the title names none.
 */
export function imprintLabel(title: string | null | undefined): string | null {
  const m =
    /[([]([^()[\]]*(?:文庫|新書|ノベルス|ノベルズ|ブックス|BOOKS|選書|叢書|ライブラリー)[^()[\]]*)[)\]]\s*$/iu.exec(
      nfkc(title ?? ''),
    );
  if (!m) return null;
  const l = m[1]
    .replace(/\s+/gu, '')
    .replace(/[ぁ-んァ-ヶ]{1,2}[-‐ー]?\d+(?:[-‐]\d+)*$/u, '')
    .replace(/版$/u, '');
  return l || null;
}

/**
 * Two store titles naming two imprints: two editions of a work (角川文庫's 雪国, 新潮文庫's). One
 * name ending with the other is one imprint written two ways (スニーカー文庫, 角川スニーカー文庫);
 * a title naming none says nothing.
 */
export function otherImprint(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = imprintLabel(a);
  const y = imprintLabel(b);
  if (!x || !y || x === y) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return !(long.endsWith(short) && !/^(?:文庫|新書)$/u.test(short));
}
