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
  type SkippedFile,
} from "@unitex/project-model"

import { readFiles } from "./projects.ts"

export type AddedFiles =
  | {
      ok: true
      ids: FileId[]
      skipped: SkippedFile[]
      keptAsBinary: KeptAsBinary[]
    }
  | { ok: false; problem: "too-many-entries" | "too-large" | OperationProblem }

/**
 * Puts files from this device into a folder of the project, or "" for the root.
 * Asks before it replaces any. The others are added either way.
 */
export async function addFilesTo(
  { project, blobs }: { project: Project; blobs: BlobStore },
  folder: string,
  files: readonly File[],
  mayReplace: (paths: ProjectPath[]) => Promise<boolean>
): Promise<AddedFiles> {
  const read = await importFiles(
    readFiles(files, ({ name }) => (folder ? `${folder}/${name}` : name))
  )
  if (!read.ok) {
    return { ok: false, problem: read.problem as "too-large" }
  }
  const { skipped, keptAsBinary } = read
  const clashes = read.files.flatMap(
    ({ path }) => existing(project, path) ?? []
  )
  const replace =
    clashes.length > 0 && (await mayReplace(clashes.map(({ path }) => path)))
  const wanted = read.files.filter(
    ({ path }) => replace || !existing(project, path)
  )
  const stored = await storeImported(wanted, blobs)

  // Asking and storing took time, so look again at what is there now.
  const ids: FileId[] = []
  let problem: OperationProblem | null = null
  project.doc.transact(() => {
    for (const file of stored) {
      const old = existing(project, file.path)
      if (old && !replace) continue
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
