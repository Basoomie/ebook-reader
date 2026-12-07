import { describe, expect, it } from 'vitest';
import { BY_ID } from '../src/cleanup/stage5/vocab';
import { EN_LABEL_IDS, enFormatLabel, enLabel } from '../src/cleanup/stage5/en/labels';

describe('English books part F: the English labels', () => {
  it('every English label is one Calibre tag (no comma) and unique', () => {
    const labels = [...BY_ID.values()].map((t) => t.en);
    for (const l of labels) expect(l.includes(','), l).toBe(false);
    expect(new Set(labels.map((l) => l.toLowerCase())).size).toBe(labels.length);
  });

  it('names each term in English, the same ids underneath', () => {
    expect(enLabel('nf_living')).toBe('Health & lifestyle');
    expect(enLabel('fantasy')).toBe('Fantasy');
    expect(enFormatLabel('nonfiction')).toBe('Nonfiction');
    expect(EN_LABEL_IDS.get('self-help')).toBe('nf_selfhelp');
    expect(enLabel('no_such_term')).toBeNull();
  });
});
