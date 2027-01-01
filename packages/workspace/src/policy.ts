/**
 * The content security policy of the page, for whoever serves the app. It
 * imports nothing. Add what else the app needs, such as WebSockets. "Editor
 * setup" in docs/ARCHITECTURE.md explains it. The worker that runs Typst has
 * one of its own: see `@unitex/compiler-typst/policy`.
 */
export const pagePolicy = [
  "default-src 'none'",
  // Shiki matches with a WebAssembly build of Oniguruma.
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  // Monaco places every line with a style attribute, and adds style elements.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  // The lines under errors and the project's pictures are data: images.
  "img-src 'self' data:",
  // The viewer loads the renderer of typst.ts, and PDF.js its fonts.
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

/** The same for a page that also gets files from other sites. */
export const pagePolicyWith = (sites: readonly string[]): string =>
  pagePolicy.replace("connect-src 'self'", (self) => [self, ...sites].join(" "))
