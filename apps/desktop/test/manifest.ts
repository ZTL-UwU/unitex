import { fileURLToPath } from "node:url"

/**
 * Describes the compiler in `compiler.mjs`. Not with `process.execPath`: in
 * the app, that is Electron.
 */
export const standIn = (node: string, id = "stand-in") => ({
  id,
  name: "Stand-in",
  language: "latex",
  probe: [node, "--version"],
  build: [
    node,
    fileURLToPath(new URL("./compiler.mjs", import.meta.url)),
    ...["{engineArgs}", "{shellEscape}", "{out}/{jobname}.pdf", "{main}"],
  ],
  engineArgs: { pdflatex: [], xelatex: [], lualatex: [] },
  shellEscape: { off: ["--no-shell"], on: ["--shell"] },
  output: "{out}/{jobname}.pdf",
  diagnostics: "latex-log",
})
