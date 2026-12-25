import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"

import { latexmkPreset } from "./latexmk.ts"
import { typstPreset } from "./typst.ts"

/**
 * The compilers that work without a manifest from the user. Tectonic is not one
 * of them.
 */
export const presets: readonly ToolchainManifest[] = [
  latexmkPreset,
  typstPreset,
]

export { latexmkPreset, typstPreset }
