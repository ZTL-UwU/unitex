import type { LeftOutFile } from "@unitex/app-ui"
import {
  importFiles,
  pathClashKey,
  storeImported,
  type BlobStore,
  type FileId,
  type ImportedFile,
  type KeptAsBinary,
  type OperationProblem,
  type Project,
  type ProjectPath,
} from "@unitex/project-model"

import type { DeviceFile } from "./device-files.ts"
import { readFiles } from "./projects.ts"

export type AddedFiles =
  | {
      ok: true
      ids: FileId[]
      skipped: LeftOutFile[]
      keptAsBinary: KeptAsBinary[]
    }
  | {
      ok: false
      problem:
        | "too-many-entries"
        | "too-large"
        /** The person lost the right to add files meanwhile. */
        | "read-only"
        | OperationProblem
    }

/**
 * Puts files from this device into a folder of the project, or "" for the root.
 * Asks before it replaces any, and once more if others added files with these
 * names meanwhile. Those that are new are added either way.
 */
export async function addFilesTo(
  { project, blobs }: { project: Project; blobs: BlobStore },
  folder: string,
  /** In folders of their own if the names have slashes. */
  files: Iterable<DeviceFile> | AsyncIterable<DeviceFile>,
  mayReplace: (paths: ProjectPath[]) => Promise<boolean>,
  isReadOnly = () => false
): Promise<AddedFiles> {
  const unreadable: LeftOutFile[] = []
  const read = await importFiles(
    readFiles(
      files,
      ({ name }) => (folder ? `${folder}/${name}` : name),
      (path) => unreadable.push({ path, reason: "unreadable" })
    )
  )
  if (!read.ok) {
    return { ok: false, problem: read.problem as "too-large" }
  }
  const { keptAsBinary } = read
  const skipped = [...read.skipped, ...unreadable]

  /** Whether a path may be replaced, for those that were asked about. */
  const answers = new Map<string, boolean>()
  const answerOf = (path: string) =>
    answers.get(pathClashKey(path as ProjectPath))
  let stored: Awaited<ReturnType<typeof storeImported>> | null = null
  for (;;) {
    // Asking and storing take time, so look each time at what is there now.
    const clashes = read.files.flatMap(({ path }) =>
      answerOf(path) === undefined ? (existing(project, path) ?? []) : []
    )
    if (clashes.length > 0) {
      const paths = clashes.map(({ path }) => path)
      const replace = await mayReplace(paths)
      for (const path of paths) answers.set(pathClashKey(path), replace)
      continue
    }
    if (stored) break
    const wanted = read.files.filter(({ path }) => answerOf(path) !== false)
    stored = await storeImported(wanted, blobs)
  }

  if (isReadOnly()) return { ok: false, problem: "read-only" }
  const ids: FileId[] = []
  let problem: OperationProblem | null = null
  project.doc.transact(() => {
    for (const file of stored) {
      if (answerOf(file.path) === false) continue
      const old = existing(project, file.path)
      const isText = "text" in file
      if (old && (old.kind === "text") === isText) {
        const content = isText ? file.text : file.blob
        const result = project.replaceContent(old.id, content)
        if (result.ok) ids.push(old.id)
        else problem ??= result.problem
        continue
      }
      const wasMain = old && project.view.main?.id === old.id
      if (old) project.deleteFile(old.id)
      const added = project.addFiles([file])
      if (!added.ok) {
        problem ??= added.problem
        continue
      }
      ids.push(...added.ids)
      if (wasMain) project.setMain(added.ids[0]!)
    }
  })
  return problem
    ? { ok: false, problem }
    : { ok: true, ids, skipped, keptAsBinary }
}

const existing = (project: Project, path: string | ImportedFile["path"]) =>
  project.view.files.find(
    (file) => pathClashKey(file.path) === pathClashKey(path as ProjectPath)
  )
