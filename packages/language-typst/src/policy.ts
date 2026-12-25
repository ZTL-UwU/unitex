/**
 * For whoever serves the app, like `@unitex/compiler-typst/policy`. It imports
 * nothing.
 *
 * Tinymist analyses documents of other people. The page sends it everything as
 * messages, so it needs no connection and may load no other script.
 */
export const tinymistWorkerPolicy =
  "default-src 'none'; script-src 'wasm-unsafe-eval'; base-uri 'none'"

/** Whether a URL path is the worker's script, as Vite names it in a build. */
export const isTinymistWorker = (path: string): boolean =>
  /(^|\/)tinymist-worker-[\w-]+\.js$/.test(path)
