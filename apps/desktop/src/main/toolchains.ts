import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import { readManifests, type ManifestProblem } from "@unitex/compiler-node"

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
