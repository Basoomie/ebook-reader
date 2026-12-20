import { describe, expect, it } from 'vitest';
import { imprintLabel, otherImprint } from '../src/cleanup/stage4/imprint';

describe("stage 4: a BOOK☆WALKER page of another imprint is not the book's", () => {
  it('reads the imprint a store title ends with', () => {
    expect(imprintLabel('雪国 (角川文庫)')).toBe('角川文庫');
    expect(imprintLabel('雪国（新潮文庫）')).toBe('新潮文庫');
    expect(imprintLabel('のうりん２ (GA文庫)')).toBe('GA文庫');
    expect(imprintLabel('雪国 (新潮文庫 か 1-1)')).toBe('新潮文庫');
    expect(imprintLabel('黒田如水')).toBeNull();
    expect(imprintLabel('文庫の歴史 (上)')).toBeNull();
  });
  it('two imprints are two editions', () => {
    expect(otherImprint('雪国 (角川文庫)', '雪国（新潮文庫）')).toBe(true);
    expect(otherImprint('時をかける少女 (角川文庫)', '時をかける少女（角川つばさ文庫）')).toBe(
      true,
    );
    expect(otherImprint('サマーウォーズ (角川文庫)', 'サマーウォーズ（スニーカー文庫）')).toBe(
      true,
    );
  });
  it('one imprint written two ways, or a title naming none, says nothing', () => {
    expect(otherImprint('A (角川スニーカー文庫)', 'A（スニーカー文庫）')).toBe(false);
    expect(otherImprint('A (富士見ファンタジア文庫版)', 'A（富士見ファンタジア文庫）')).toBe(false);
    expect(otherImprint('ヰタ・セクスアリス', 'ヰタ・セクスアリス（新潮文庫）')).toBe(false);
    expect(otherImprint('A (角川文庫)', 'A (角川文庫)')).toBe(false);
    expect(otherImprint(null, undefined)).toBe(false);
  });
});
