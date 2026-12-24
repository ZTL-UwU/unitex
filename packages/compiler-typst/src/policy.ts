/**
 * For whoever serves the app: B1's server and the desktop app's `app://`
 * handler. It imports nothing, so both can use it.
 *
 * typst.ts calls `new Function`, which a page's policy must never allow. A
 * worker takes its policy from the response its script comes in, and not from
 * the page. So this one script is sent with the policy below, and everything
 * else with the page's own.
 *
 * The worker runs documents of other people. It gets everything from the page
 * as messages, so it needs no connection at all, and may load no other script.
 */
export const typstWorkerPolicy =
  "default-src 'none'; script-src 'unsafe-eval'; base-uri 'none'"

/** Whether a URL path is the worker's script, as Vite names it in a build. */
export const isTypstWorker = (path: string): boolean =>
  /(^|\/)typst-worker-[\w-]+\.js$/.test(path)
