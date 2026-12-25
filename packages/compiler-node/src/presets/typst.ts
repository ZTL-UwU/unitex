import { toolchainManifestSchema } from "@unitex/compiler-api/toolchain"

/**
 * Preset for the Typst CLI.
 *
 * `--root .` keeps file reads inside the project folder, and `--font-path .`
 * lets documents use fonts stored in the project alongside system fonts.
 */
export const typstPreset = toolchainManifestSchema.parse({
  id: "typst",
  name: "Typst CLI",
  language: "typst",
  probe: ["typst", "--version"],
  version: "typst (\\S+)",
  build: [
    "typst",
    "compile",
    "--diagnostic-format",
    "short",
    "--root",
    ".",
    "--font-path",
    ".",
    "{main}",
    "{out}/{jobname}.pdf",
  ],
  output: "{out}/{jobname}.pdf",
  diagnostics: "typst-short",
})
