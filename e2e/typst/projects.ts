import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

import manifest from "../../samples/manifest.json" with { type: "json" }

const samplesDir = resolve(import.meta.dirname, "../../samples")

export const typstSamples = manifest.samples.filter(
  ({ requirement }) => requirement.language === "typst"
)

/** The files of a sample, as the app would import them. */
export function sampleFiles(folder: string) {
  const root = join(samplesDir, folder)
  const files: Record<string, string | { base64: string }> = {}
  for (const name of readdirSync(root, { recursive: true }).map(String)) {
    const file = join(root, name)
    if (!statSync(file).isFile()) continue
    const bytes = readFileSync(file)
    files[relative(root, file)] = /\.(typ|bib)$/.test(file)
      ? bytes.toString("utf8")
      : { base64: bytes.toString("base64") }
  }
  return files
}
