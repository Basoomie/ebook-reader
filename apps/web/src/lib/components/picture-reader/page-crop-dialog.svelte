<script lang="ts">
  /**
   * "Frame the picture" (docs/design/picture-reader.md 8): the page a card's picture shows,
   * with a box the user draws over the part the card should keep. Answers the part as
   * fractions of the page, `null` for the whole page, or nothing when closed.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { cropOf, type Crop } from '$lib/picture-reader/page-anki';

  export let title = '';
  export let blob: Blob;
  export let pageLabel = '';
  export let resolver: (arg0: { crop: Crop | null } | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const url = URL.createObjectURL(blob);
  onDestroy(() => URL.revokeObjectURL(url));

  let frame: HTMLDivElement | undefined;
  let box: Crop | null = null;
  let from: { x: number; y: number } | null = null;

  function at(event: PointerEvent) {
    const r = frame!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (event.clientY - r.top) / r.height))
    };
  }

  function down(event: PointerEvent) {
    if (!frame) return;
    event.preventDefault();
    frame.setPointerCapture?.(event.pointerId);
    from = at(event);
    box = { ...from, w: 0, h: 0 };
  }

  function move(event: PointerEvent) {
    if (!from) return;
    const to = at(event);
    box = {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      w: Math.abs(to.x - from.x),
      h: Math.abs(to.y - from.y)
    };
  }

  function up() {
    from = null;
    box = cropOf(box);
  }

  $: framed = !from && !!cropOf(box);

  function answer(crop: Crop | null) {
    resolver({ crop });
    dispatch('close');
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }
</script>

<Modal
  title="Frame the picture"
  subtitle={[title, pageLabel].filter(Boolean).join(' · ')}
  size="md"
  testid="page-crop-dialog"
  on:close={close}
>
  <div class="p-4">
    <p class="mb-3 text-sm opacity-80">
      Drag over the part of the page the card should show. The card’s picture is replaced.
    </p>
    <div class="pc-wrap">
      <!-- svelte-ignore a11y-no-static-element-interactions -->
      <div
        class="pc-frame"
        bind:this={frame}
        data-testid="page-crop-frame"
        on:pointerdown={down}
        on:pointermove={move}
        on:pointerup={up}
        on:pointercancel={up}
      >
        <img src={url} alt="" draggable="false" />
        {#if box}
          <div
            class="pc-box"
            data-testid="page-crop-box"
            style="left:{box.x * 100}%;top:{box.y * 100}%;width:{box.w * 100}%;height:{box.h *
              100}%;"
          />
        {/if}
      </div>
    </div>
  </div>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-ghost"
      data-testid="page-crop-whole"
      on:click={() => answer(null)}
    >
      Whole page
    </button>
    <button
      type="button"
      class="c-btn c-btn-primary"
      data-testid="page-crop-use"
      disabled={!framed}
      on:click={() => answer(cropOf(box))}
    >
      Use this part
    </button>
  </svelte:fragment>
</Modal>

<style>
  .pc-wrap {
    display: flex;
    justify-content: center;
  }

  .pc-frame {
    position: relative;
    display: inline-block;
    max-width: 100%;
    touch-action: none;
    cursor: crosshair;
    -webkit-user-select: none;
    user-select: none;
  }

  .pc-frame img {
    display: block;
    max-width: 100%;
    max-height: 60vh;
    pointer-events: none;
  }

  .pc-box {
    position: absolute;
    border: 2px solid #e11d48;
    box-shadow: 0 0 0 100vmax rgb(0 0 0 / 45%);
    pointer-events: none;
  }

  .pc-frame {
    overflow: hidden;
  }
</style>
