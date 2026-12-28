/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { AUDIENCE_TERMS } from '../audience';
import { termOfLabel } from '../tag-terms';
import {
  clearPanel,
  panelPicks,
  pickedCount,
  setPanelMode,
  togglePanelTag,
  withoutPanel
} from './filter-panel';
import { parseQuery } from './parse';

const term = (label: string) => termOfLabel(label)!.term;
const toggle = (text: string, label: string) => {
  const found = termOfLabel(label)!;
  return togglePanelTag(text, found.term, found.lang);
};
const picksOf = (text: string) => {
  const parsed = parseQuery(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return panelPicks(parsed.query);
};
const shown = (text: string) =>
  [...picksOf(text)].map(([kind, p]) => ({
    kind,
    include: p.include.map((v) => v.term[v.lang]),
    exclude: p.exclude.map((v) => v.term[v.lang]),
    all: p.all
  }));

describe('ticking a tag edits the search', () => {
  it('goes from included to left out to not picked', () => {
    expect(toggle('', '恋愛')).toBe('tag:=恋愛');
    expect(toggle('tag:=恋愛', '恋愛')).toBe('-tag:=恋愛');
    expect(toggle('-tag:=恋愛', '恋愛')).toBe('');
  });

  it('adds to its own kind and keeps the rest as typed', () => {
    const one = toggle('  猫  rating:>4', 'ファンタジー')!;
    expect(one).toBe('猫  rating:>4 tag:=ファンタジー');
    const two = toggle(`${one} author:森`, '恋愛')!;
    expect(two).toBe('猫  rating:>4 tag:=ファンタジー,恋愛 author:森');
    expect(toggle(two, 'マンガ')).toBe(`${two} tag:=マンガ`);
    expect(toggle(two, '恋愛')).toBe('猫  rating:>4 tag:=ファンタジー -tag:=恋愛 author:森');
  });

  it('quotes labels with spaces and keeps the language a tag was written in', () => {
    const text = toggle('', 'Light novel')!;
    expect(text).toBe('tag:="Light novel"');
    expect(togglePanelTag(text, term('Light novel'), 'ja')).toBe('-tag:="Light novel"');
  });

  it('writes any and all, and keeps all while ticking', () => {
    const all = setPanelMode('tag:=恋愛,ファンタジー 猫', 'genre', true)!;
    expect(all).toBe('tag:=恋愛 tag:=ファンタジー 猫');
    expect(shown(all)[0].all).toBe(true);
    expect(toggle(all, 'ミステリー・サスペンス')).toBe(
      'tag:=恋愛 tag:=ファンタジー tag:=ミステリー・サスペンス 猫'
    );
    expect(setPanelMode(all, 'genre', false)).toBe('tag:=恋愛,ファンタジー 猫');
  });

  it('edits audience: the same way, beside the tags', () => {
    const tick = (text: string, word: string) =>
      togglePanelTag(text, AUDIENCE_TERMS.find((t) => t.word === word)!, 'ja')!;
    const women = tick('tag:=マンガ', 'female');
    expect(women).toBe('tag:=マンガ audience:female');
    expect(tick(tick(women, 'bl'), 'bl')).toBe('tag:=マンガ audience:female -audience:bl');
    expect(tick(women, 'unknown')).toBe('tag:=マンガ audience:female,unknown');
    // Typed by its Japanese name it is the same row.
    expect(tick('audience:女性向け', 'female')).toBe('-audience:female');
    expect(clearPanel('猫 audience:female -audience:bl')).toBe('猫');
  });

  it('clears only its own filters', () => {
    expect(clearPanel('猫 tag:=恋愛 tag:学 -tag:=マンガ status:reading')).toBe(
      '猫 tag:学 status:reading'
    );
    expect(clearPanel('猫')).toBe('猫');
  });

  it('leaves a search that does not parse alone', () => {
    expect(toggle('rating:abc', '恋愛')).toBeNull();
  });
});

describe('what the panel shows of a typed search', () => {
  it('ticks typed exact tags in any width or case', () => {
    expect(shown('tag:=ROMANCE')).toEqual([
      { kind: 'genre', include: ['Romance'], exclude: [], all: false }
    ]);
  });

  it('does not take partial tags, other tags or a mix of kinds', () => {
    expect(shown('tag:恋愛 tag:=恋愛,マンガ tag:=nosuchtag')).toEqual([]);
  });

  it('shows the last term only when any and all are mixed, and edits only that', () => {
    const text = 'tag:=恋愛,ファンタジー tag:=ミステリー・サスペンス';
    expect(shown(text)).toEqual([
      { kind: 'genre', include: ['ミステリー・サスペンス'], exclude: [], all: false }
    ]);
    expect(toggle(text, 'ミステリー・サスペンス')).toBe(
      'tag:=恋愛,ファンタジー -tag:=ミステリー・サスペンス'
    );
  });

  it('counts the picks and gives the search without them', () => {
    const parsed = parseQuery('猫 tag:=恋愛,ファンタジー -tag:=マンガ');
    if (!parsed.ok) throw new Error();
    expect(pickedCount(panelPicks(parsed.query))).toBe(3);
    expect(withoutPanel(parsed.query).terms).toHaveLength(1);
  });
});
