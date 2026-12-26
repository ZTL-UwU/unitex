import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import {
  findProgram,
  programFolders,
  realPath,
} from "@unitex/compiler-node/language-server"
import {
  latexmkPreset,
  readManifests,
  type ManifestProblem,
} from "@unitex/compiler-node"

import type { Compilers } from "../messages.ts"

export interface Toolchains {
  manifests: ToolchainManifest[]
  problems: ManifestProblem[]
}

/**
 * The compilers that the app knows, and those that the person described in
 * `folder`. One of theirs with the ID of ours takes its place.
 */
export async function findToolchains(
  folder: string,
  presets: readonly ToolchainManifest[]
): Promise<Toolchains> {
  const { manifests: own, problems } = await readManifests(folder)
  const isReplaced = ({ id }: ToolchainManifest) =>
    own.some((manifest) => manifest.id === id)
  return {
    manifests: [...presets.filter((it) => !isReplaced(it)), ...own],
    problems,
  }
}

/** What the page may know of them. */
export const listCompilers = ({
  manifests,
  problems,
}: Toolchains): Compilers => ({
  system:
    process.platform === "darwin"
      ? "macos"
      : process.platform === "win32"
        ? "windows"
        : "linux",
  compilers: manifests.map(({ id, name, language, synctex }) => ({
    id,
    name: name ?? id,
    language,
    hasSynctex: synctex !== undefined,
  })),
  problems,
})

/** latexmk can only offer the engines installed beside it or on the path. */
export async function installedLatexmk(forbiddenFolders: string[]) {
  const forbidden = await Promise.all(forbiddenFolders.map(realPath))
  const folders = await programFolders([], forbidden)
  const installed = await Promise.all(
    Object.entries(latexmkPreset.engineArgs!).map(async ([name, args]) =>
      (await findProgram(name, folders, forbidden))
        ? ([name, args] as const)
        : null
    )
  )
  const engines = installed.filter((entry) => entry !== null)
  // With none installed the normal probe explains what is missing.
  if (!engines.length) return latexmkPreset
  return {
    ...latexmkPreset,
    probe: [engines[0]![0], "--version"],
    engineArgs: Object.fromEntries(engines),
  }
}
