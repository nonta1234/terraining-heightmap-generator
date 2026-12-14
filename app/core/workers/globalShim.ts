// Node's `global` for code bundled into a worker: the node polyfills (nuxt.config.ts) are added to the main bundle only.
// canvg's dependency raf reads `global` when there is no `window`, as in a worker, and throws without it. Import this
// module first, before any module that needs it
const scope = globalThis as typeof globalThis & { global?: typeof globalThis }
scope.global ??= globalThis

export {}
