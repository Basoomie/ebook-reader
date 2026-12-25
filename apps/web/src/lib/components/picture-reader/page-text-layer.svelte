<script lang="ts">
  /**
   * The text over one page (docs/design/picture-reader.md 6, package 2): each bubble's lines on
   * their printed lines, hidden until the pointer is over the bubble or it is tapped (or always
   * shown), so a dictionary's pointer finds the words where they are printed.
   *
   * It stands right after the page's <img> and lays itself over the picture as that element
   * draws it (`drawnRect`: the reader fits pictures with object-fit), whatever the view, the
   * fit or the zoom; a wide page shown half by half shows only that half's bubbles.
   */
  import { onMount } from 'svelte';
  import { drawnRect, layBlock, type PageText, type Rect } from '$lib/picture-reader/page-text';

  export let text: PageText;
  /** Shown without the pointer. */
  export let always = false;
  /** The smallest size of a letter, in screen pixels (0: as large as the print). */
  export let minSize = 0;

  let root: HTMLDivElement | undefined;
  let outer: Rect | null = null;
  let inner: Rect | null = null;
  /** The bubble kept open by a tap or click. */
  let pinned = -1;

  $: laid = text.blocks.map(layBlock);
  $: scale = inner && text.w > 0 ? inner.width / text.w : 0;
  $: if (text) pinned = -1;

  function picture(): HTMLImageElement | null {
    const before = root?.previousElementSibling;
    return before instanceof HTMLImageElement ? before : null;
  }

  function place() {
    const img = picture();
    if (!img || !root) return;
    const element = { width: img.offsetWidth, height: img.offsetHeight };
    if (!element.width || !element.height || !img.naturalWidth) {
      outer = null;
      inner = null;
      return;
    }
    const style = getComputedStyle(img);
    const next = drawnRect(
      element,
      { width: img.naturalWidth, height: img.naturalHeight },
      style.objectFit,
      style.objectPosition
    );
    const nextOuter = { left: img.offsetLeft, top: img.offsetTop, ...element };
    const same = (a: Rect | null, b: Rect) =>
      !!a &&
      Math.abs(a.left - b.left) < 0.01 &&
      Math.abs(a.top - b.top) < 0.01 &&
      Math.abs(a.width - b.width) < 0.01 &&
      Math.abs(a.height - b.height) < 0.01;
    if (!same(outer, nextOuter)) outer = nextOuter;
    if (!same(inner, next)) inner = next;
  }

  function unpin(event: Event) {
    if (pinned < 0) return;
    const target = event.target;
    if (target instanceof Element && root?.contains(target) && target.closest('.pt-block')) return;
    pinned = -1;
  }

  onMount(() => {
    const img = picture();
    place();
    const watch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    if (img) {
      watch?.observe(img);
      if (img.parentElement) watch?.observe(img.parentElement);
      img.addEventListener('load', place);
    }
    window.addEventListener('resize', place);
    // The picture's place inside its row can change without its size changing.
    const again = setInterval(place, 500);
    document.addEventListener('click', unpin, true);
    return () => {
      watch?.disconnect();
      img?.removeEventListener('load', place);
      window.removeEventListener('resize', place);
      clearInterval(again);
      document.removeEventListener('click', unpin, true);
    };
  });
</script>

<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
<div
  class="pt-layer"
  class:pt-always={always}
  bind:this={root}
  lang="ja"
  data-testid="page-text-layer"
  data-n={text.n}
  style={outer
    ? `left:${outer.left}px;top:${outer.top}px;width:${outer.width}px;height:${outer.height}px;`
    : 'display:none;'}
>
  {#if inner && scale > 0}
    <div
      class="pt-sheet"
      style="left:{inner.left}px;top:{inner.top}px;width:{inner.width}px;height:{inner.height}px;"
    >
      {#each laid as block, index (index)}
        <div
          class="pt-block"
          class:pt-vertical={block.vertical}
          class:pt-open={pinned === index}
          data-testid="page-text-block"
          data-block={index}
          style="left:{block.left * scale}px;top:{block.top * scale}px;width:{block.width *
            scale}px;height:{block.height * scale}px;"
          on:click|stopPropagation={() => (pinned = pinned === index ? -1 : index)}
        >
          {#each block.lines as line}
            <span
              class="pt-line"
              style="left:{line.left * scale}px;top:{line.top * scale}px;{block.vertical
                ? 'width'
                : 'height'}:{(block.vertical ? line.width : line.height) *
                scale}px;font-size:{Math.max(line.size * scale, minSize)}px;">{line.text}</span
            >
          {/each}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .pt-layer {
    position: absolute;
    overflow: hidden;
    pointer-events: none;
    z-index: 1;
  }

  .pt-sheet {
    position: absolute;
  }

  .pt-block {
    position: absolute;
    pointer-events: auto;
    -webkit-user-select: text;
    user-select: text;
    cursor: text;
  }

  .pt-line {
    position: absolute;
    display: flex;
    align-items: center;
    white-space: nowrap;
    line-height: 1;
    letter-spacing: 0;
    font-weight: 500;
    color: #000;
    opacity: 0;
  }

  .pt-vertical .pt-line {
    writing-mode: vertical-rl;
    -webkit-writing-mode: vertical-rl;
  }

  .pt-block:hover,
  .pt-open {
    z-index: 2;
  }

  /* Shown, a bubble's box is white under its lines, so the print does not show through. */
  .pt-block:hover,
  .pt-open,
  .pt-always .pt-block {
    background: #fff;
  }

  .pt-block:hover .pt-line,
  .pt-open .pt-line,
  .pt-always .pt-line {
    opacity: 1;
  }
</style>
