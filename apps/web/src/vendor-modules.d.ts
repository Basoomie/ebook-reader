// Types for imports TypeScript's "node" module resolution can't find through a package's
// `exports` map (Vite resolves them through it at build time). Types only; nothing runs.

declare module 'wavesurfer.js/dist/plugins/regions.esm.js' {
  export * from 'wavesurfer.js/dist/plugins/regions';
  export { default } from 'wavesurfer.js/dist/plugins/regions';
}

// The `use:swipe` action (svelte-gestures) dispatches `swipe` on the element.
declare namespace svelteHTML {
  // The type parameter must match svelte's own declaration for the interfaces to merge.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface HTMLAttributes<T> {
    'on:swipe'?: (event: CustomEvent) => unknown;
  }
}
