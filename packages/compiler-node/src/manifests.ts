import { readdir, readFile, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

import {
  toolchainManifestSchema,
  type ToolchainManifest,
} from "@unitex/compiler-api/toolchain"

/** A real one has less than 2 KB. */
const maxBytes = 64 * 1024

export interface ManifestProblem {
  /** Its name in the folder, or an empty text for the folder itself. */
  file: string
  /** What is wrong, for the person who wrote it. */
  reason: string
}

/**
 * Reads every `*.json` in a folder. A manifest names commands to run, so
 * `folder` must be the app's own configuration folder and never a project's.
 */
export async function readManifests(folder: string): Promise<{
  manifests: ToolchainManifest[]
  problems: ManifestProblem[]
}> {
  if (!isAbsolute(folder)) throw new Error("The folder must be absolute")
  const manifests: ToolchainManifest[] = []
  const problems: ManifestProblem[] = []
  let names: string[] = []
  try {
    names = await readdir(folder)
  } catch (error) {
    // There is none until someone describes a compiler.
    if (!isMissing(error)) problems.push({ file: "", reason: String(error) })
  }
  for (const file of names.filter((name) => name.endsWith(".json")).sort()) {
    try {
      const manifest = await readManifest(join(folder, file))
      if (manifests.some(({ id }) => id === manifest.id)) {
        throw new Error(`Another file has the id "${manifest.id}"`)
      }
      manifests.push(manifest)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      problems.push({ file, reason })
    }
  }
  return { manifests, problems }
}

async function readManifest(path: string): Promise<ToolchainManifest> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error("Not a file")
  if (info.size > maxBytes) throw new Error("Too large")
  const text = await readFile(path, "utf8")
  const result = toolchainManifestSchema.safeParse(JSON.parse(text))
  if (result.success) return result.data
  throw new Error(
    result.error.issues
      .map(({ path, message }) =>
        path.length > 0 ? `${path.join(".")}: ${message}` : message
      )
      .join("\n")
  )
}

const isMissing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT"
