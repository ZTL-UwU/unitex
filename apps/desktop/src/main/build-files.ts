import { mkdir, rm } from "node:fs/promises"
import { dirname } from "node:path"

import type { ProjectFolder as BuildFolder } from "@unitex/compiler-node"
import {
  openProjectFolder,
  type Conflict,
  type ProjectFolder,
  type WriteResult,
} from "@unitex/project-folder"
import type { SnapshotFile } from "@unitex/project-model"

type Skipped = Extract<WriteResult, { ok: true }>["skipped"]

export interface BuildFiles extends BuildFolder {
  /** Files that compilers do not get, because of their names. */
  readonly skipped: Skipped
  /** Stops using the folder. It can be deleted then. */
  close(): Promise<void>
}

/**
 * The files of one project where its builds read them. The folder is in the
 * app's data and nobody else writes there. Only a build itself can: a document
 * may write into its own project. So whatever differs is replaced.
 *
 * It starts empty each time the app does, so there is nothing to remember.
 */
export function buildFiles(root: string): BuildFiles {
  let folder: ProjectFolder | null = null
  let skipped: Skipped = []

  async function open(): Promise<ProjectFolder> {
    await folder?.close()
    folder = null
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
    await mkdir(dirname(root), { recursive: true })
    const opened = await openProjectFolder({
      folder: root,
      project: "build",
      records: null,
      create: true,
    })
    if (!opened.ok) throw new Error(`The build folder is ${opened.problem}`)
    return (folder = opened.folder)
  }

  async function writeInto(folder: ProjectFolder, files: SnapshotFile[]) {
    // `write` alone does not look at files that the project did not change.
    const found = await folder.check()
    if (found.ok) await settle(folder, found.conflicts)
    const result = await folder.write(files)
    // New files that a build made first.
    if (!result.ok || result.conflicts.length === 0) return result
    await settle(folder, result.conflicts)
    return folder.write(files)
  }

  return {
    root,
    get skipped() {
      return skipped
    },
    async write(content) {
      const files = Array.from(content, ([path, content]) => ({
        path,
        content,
      }))
      let result = await writeInto(folder ?? (await open()), files)
      // Such as a folder that a document put in place of a file.
      if (!isComplete(result)) result = await writeInto(await open(), files)
      if (!isComplete(result)) {
        throw new Error(`Could not write the files: ${JSON.stringify(result)}`)
      }
      ;({ skipped } = result)
    },
    async close() {
      await folder?.close()
      folder = null
    },
  }
}

async function settle(folder: ProjectFolder, conflicts: Conflict[]) {
  for (const { path, found } of conflicts) await folder.settle(path, found)
}

const isComplete = (
  result: WriteResult
): result is Extract<WriteResult, { ok: true }> =>
  result.ok && result.conflicts.length === 0 && result.failed.length === 0
