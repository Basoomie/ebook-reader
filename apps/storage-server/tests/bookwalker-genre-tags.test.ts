import { describe, expect, it } from 'vitest';
import { parseBwDetail } from '../src/cleanup/stage4/parse';

/**
 * The tags of a BOOK☆WALKER book page. The markup is a saved page's of 2026-11 (fetch request
 * 345667, スニーカー文庫), cut to its two lists of tag links: the ジャンル list has an icon inside
 * each link and was read as empty; the category line at the top has none.
 */
const icon =
  '<svg aria-hidden="true" width="11" height="11" viewBox="0 0 11 11" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.8 1.375H1.146l.022 3.878Z" style="fill:var(--svg-color)"/></svg>';
const genre = (id: number, name: string) => `<li class="t-o-tag-label">
    <a
        href="https://bookwalker.jp/tag/${id}/"
        
        data-ga-category="genre"
        data-action-label="genre_tag"
            >${icon}
${name}</a>
</li>`;
const PAGE = `<ul class="t-c-detail-about-genre__tag-list">
${[genre(2, '男性向け'), genre(73, 'アニメ'), genre(166, 'スニーカー大賞')].join('\n')}
</ul>
<li> <a href="https://bookwalker.jp/tag/160/" class="t-c-detail-categories__link"
 data-ga-category="search_others" data-action-label="search_4" >新人賞</a> </li>
<li> <a href="https://bookwalker.jp/tag/2/" class="t-c-detail-categories__link">男性向け</a> </li>
<li> <a href="https://bookwalker.jp/tag/9/" class="t-c-detail-categories__link">                    </a> </li>`;

describe("BOOK☆WALKER's tags", () => {
  it('reads the ジャンル list into its own field', () => {
    expect(parseBwDetail(PAGE).genreTags).toEqual(['男性向け', 'アニメ', 'スニーカー大賞']);
  });

  it('leaves the ジャンル list out of `tags`, which the models of stage 5 are shown', () => {
    expect(parseBwDetail(PAGE).tags.filter((t) => t.trim())).toEqual(['新人賞', '男性向け']);
  });
});
