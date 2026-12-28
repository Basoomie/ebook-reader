/**
 * Rules 16: a volume whose own text is silent is the novel of an anime when every other volume of
 * its series in the library says it is (魔法少女まどか☆マギカ 下, ストライクウィッチーズ 乙女ノ巻3). One that
 * doesn't is enough to leave the series alone: 天地無用！GXP 1 is the anime's novel, 2-17 don't say so.
 */
import { isNovelOfAnime } from './decide';
import { adaptationText, type Stage5Item } from './evidence';

const says = (e: Stage5Item): boolean => isNovelOfAnime(e.title, adaptationText(e));

export class NovelSeries {
  private seriesOf: Map<string, string[]> | null = null;
  private readonly volumes = new Map<string, boolean>();

  constructor(
    /** Every book of the library: its uuid and Calibre series. */
    private readonly books: () => Iterable<{ uuid: string; series: string | null }>,
    private readonly itemOf: (uuid: string) => Stage5Item | null,
  ) {}

  isNovel(uuid: string, item: Stage5Item): boolean {
    if (says(item)) return true;
    const others = (this.volumesBeside().get(uuid) ?? []).filter((u) => u !== uuid);
    return others.length > 0 && others.every((u) => this.volumeSays(u));
  }

  /** Each book's series (one shared list per series). */
  private volumesBeside(): Map<string, string[]> {
    if (this.seriesOf) return this.seriesOf;
    const bySeries = new Map<string, string[]>();
    const out = new Map<string, string[]>();
    for (const b of this.books()) {
      if (!b.series) continue;
      const l = bySeries.get(b.series) ?? [];
      l.push(b.uuid);
      bySeries.set(b.series, l);
      out.set(b.uuid, l);
    }
    return (this.seriesOf = out);
  }

  private volumeSays(uuid: string): boolean {
    let v = this.volumes.get(uuid);
    if (v === undefined) {
      const e = this.itemOf(uuid);
      v = !!e && says(e);
      this.volumes.set(uuid, v);
    }
    return v;
  }
}
