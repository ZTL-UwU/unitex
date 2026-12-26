/**
 * For whoever serves the app, as in `@unitex/compiler-texyon/policy`. It imports
 * nothing, and is ours and MIT.
 *
 * The worker runs documents of other people. So its script is sent with this
 * policy: it can load no other script, and read only what is in `readable`, which
 * are the addresses of the app's assets and of the TeX Live files.
 */
export const rtexWorkerPolicy = (readable: readonly string[]): string =>
  [
    "default-src 'none'",
    "script-src 'wasm-unsafe-eval'",
    `connect-src ${readable.join(" ") || "'none'"}`,
    "base-uri 'none'",
  ].join("; ")

/** Whether a URL path is the script, as Vite names it in a build. */
export const isRtexWorker = (path: string): boolean =>
  /(^|\/)rtex-worker-[\w-]+\.js$/.test(path)
