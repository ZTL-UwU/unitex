/**
 * For whoever serves the app. It imports nothing, and is ours and MIT.
 *
 * The worker runs documents of other people. So its script is sent with this
 * policy: it can load no other script, and read only what is in `readable`, which
 * are the addresses of the app's assets, of the TeX Live files and of the format.
 * `blob:` is how the page tells a busy worker to stop: see stop-signal.ts.
 */
export const texWorkerPolicy = (readable: readonly string[]): string =>
  [
    "default-src 'none'",
    "script-src 'wasm-unsafe-eval'",
    `connect-src ${["blob:", ...readable].join(" ")}`,
    "base-uri 'none'",
  ].join("; ")

/** Whether a URL path is the script, as Vite names it in a build. */
export const isTexWorker = (path: string): boolean =>
  /(^|\/)tex-worker-[\w-]+\.js$/.test(path)
