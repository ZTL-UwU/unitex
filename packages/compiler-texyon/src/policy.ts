/**
 * For whoever serves the app: B1's server and the desktop app's `app://`
 * handler. It imports nothing, so both can use it. It is ours and MIT, unlike
 * the engine.
 *
 * The page's own policy is enough for Texyon to run. But a worker takes its
 * policy from the response its script comes in, and these two run documents of
 * other people. So their scripts are sent with this one, which lets them do
 * less: load no other script, and read only the folders in `readable`.
 *
 * `readable` are the addresses of the app's assets and of the package bundle.
 * With a `/` at the end, one stands for a whole folder, such as
 * `https://unitex.example/assets/`.
 */
export const texyonWorkerPolicy = (readable: readonly string[]): string =>
  [
    "default-src 'none'",
    "script-src 'wasm-unsafe-eval'",
    "worker-src 'self'",
    `connect-src ${readable.join(" ") || "'none'"}`,
    "base-uri 'none'",
  ].join("; ")

/** Texyon's own site, with all of TeX Live 2026 in one file of 1.9 GB. */
export const texyonBundleUrl = "https://bundles.texyon.org/texlive2026.ttb"

/**
 * Whether a URL path is one of the scripts, as Vite names them in a build. Their
 * names contain `worker-`, so that browsers ask again for them and their policy.
 */
export const isTexyonWorker = (path: string): boolean =>
  /(^|\/)texyon-(?:engine-)?worker-[\w-]+\.js$/.test(path)
