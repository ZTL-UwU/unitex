import { toolchainManifestSchema } from "@unitex/compiler-api/toolchain"

/**
 * Preset for `latexmk` with TeX Live or MiKTeX.
 *
 * `-norc` comes before `-r {latexmkrc}` so project and user config files are
 * ignored and our wrapper runs tools without a shell. The year of a TeX Live
 * that is not released yet is left out, since its packages still change.
 */
export const latexmkPreset = toolchainManifestSchema.parse({
  id: "latexmk",
  name: "latexmk",
  language: "latex",
  probe: ["pdflatex", "--version"],
  version: "((?<=TeX Live )\\d{4}(?!/dev)|MiKTeX \\d+(?:\\.\\d+)*)",
  build: [
    "latexmk",
    "-norc",
    "-r",
    "{latexmkrc}",
    "{engineArgs}",
    "{shellEscape}",
    "-synctex=1",
    "-file-line-error",
    "-interaction=nonstopmode",
    "-outdir={out}",
    "{main}",
  ],
  engineArgs: {
    pdflatex: ["-pdf"],
    xelatex: ["-pdfxe"],
    lualatex: ["-pdflua"],
  },
  shellEscape: {
    off: ["-no-shell-escape"],
    on: ["-shell-escape"],
  },
  output: "{out}/{jobname}.pdf",
  synctex: "{out}/{jobname}.synctex.gz",
  diagnostics: "latex-log",
})
