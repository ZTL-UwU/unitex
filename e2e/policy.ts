/**
 * The strictest content security policy that the editor works under. The
 * server and the desktop app send it too, plus what the rest of the app needs,
 * such as WebSockets. "Editor setup" in docs/ARCHITECTURE.md explains it.
 */
export const policy = [
  "default-src 'none'",
  // Shiki matches with a WebAssembly build of Oniguruma.
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  // Monaco places every line with a style attribute, and adds style elements.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  // The lines under errors are data: images.
  "img-src 'self' data:",
  // The viewer loads the renderer of typst.ts, and PDF.js its fonts.
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")
