import {
  baseName,
  ConfirmDialog,
  describeProblem,
  foldersOf,
  ImportReport,
  PathList,
  TextDialog,
  useDialog,
  useText,
  whyNotStored,
  type FileActions,
  type Refusal,
  type TreeItem,
} from "@unitex/app-ui"
import type {
  FileId,
  KeptAsBinary,
  ProjectPath,
  SkippedFile,
} from "@unitex/project-model"
import { useMemo } from "react"

import { addFilesTo } from "../add-files.ts"
import { pickFiles } from "../device-files.ts"
import type { Workbench } from "../workbench.ts"

const documents = { latex: /\.(tex|ltx)$/i, typst: /\.typ$/i }
export const isDocument = (path: string) =>
  documents.latex.test(path) || documents.typst.test(path)

/** What went wrong, for the bar over the window. */
export interface Report {
  title: string
  detail?: string
}

/** Creates, adds, renames and deletes files, and the dialogs for it. */
export function useFileActions(
  { storage, document: { project }, files, isReadOnly }: Workbench,
  report: (report: Report) => void
) {
  const text = useText()
  const newFile = useDialog<{ folder: string }>()
  const rename = useDialog<TreeItem>()
  const remove = useDialog<TreeItem>()
  const replace = useDialog<{
    paths: ProjectPath[]
    answer: (replace: boolean) => void
  }>()
  const added = useDialog<{
    skipped: SkippedFile[]
    keptAsBinary: KeptAsBinary[]
  }>()
  const { show: showNewFile } = newFile
  const { show: showRename } = rename
  const { show: showRemove } = remove
  const { show: showReplace } = replace
  const { show: showAdded } = added

  const actions = useMemo<FileActions>(() => {
    const canBeMain = (path: string) => {
      const { target } = project.view
      return target ? documents[target.language].test(path) : isDocument(path)
    }
    const addFiles = async (folder: string) => {
      const picked = await pickFiles({ multiple: true })
      if (picked.length === 0) return
      const askFirst = (paths: ProjectPath[]) =>
        new Promise<boolean>((answer) => showReplace({ paths, answer }))
      try {
        const { blobs } = storage
        const result = await addFilesTo(
          { project, blobs },
          folder,
          picked,
          askFirst,
          isReadOnly
        )
        if (!result.ok) {
          const { problem } = result
          return report({
            title: text.filesNotAdded,
            detail:
              problem === "read-only"
                ? text.readOnlyDetail
                : typeof problem === "string"
                  ? text.importProblem[problem]
                  : describeProblem(problem, text),
          })
        }
        const { ids, skipped, keptAsBinary } = result
        if (skipped.length > 0) showAdded({ skipped, keptAsBinary })
        if (ids[0]) files.open(ids[0])
      } catch (error) {
        report({ title: text.filesNotAdded, detail: whyNotStored(error, text) })
      }
    }
    return {
      onNewFile: (folder) => showNewFile({ folder }),
      onAddFiles: (folder) => void addFiles(folder),
      onRename: showRename,
      onDelete: showRemove,
      onSetMain: (id) => project.setMain(id as FileId),
      canBeMain,
    }
  }, [
    project,
    storage,
    files,
    isReadOnly,
    text,
    report,
    showNewFile,
    showRename,
    showRemove,
    showReplace,
    showAdded,
  ])

  const createFile = (path: string): Refusal => {
    const result = project.addFiles([{ path, text: "" }])
    if (!result.ok) return describeProblem(result.problem, text)
    const [id] = result.ids as [FileId]
    if (!project.view.main && actions.canBeMain(path)) project.setMain(id)
    newFile.close()
    files.open(id)
    files.focus()
    return null
  }

  const renameItem = (item: TreeItem, path: string): Refusal => {
    const result =
      item.kind === "file"
        ? project.renameFile(item.id as FileId, path)
        : project.renameFolder(item.path, path)
    if (!result.ok) return describeProblem(result.problem, text)
    const { expandedFolders } = files.getState()
    if (item.kind === "file") {
      files.setExpandedFolders(
        new Set([...expandedFolders, ...foldersOf(path)])
      )
    } else {
      const moved = [...expandedFolders].map((folder) =>
        folder === item.path || folder.startsWith(`${item.path}/`)
          ? path + folder.slice(item.path.length)
          : folder
      )
      files.setExpandedFolders(new Set(moved))
    }
    rename.close()
    return null
  }

  const filesIn = (folder: string) =>
    project.view.files.filter(({ path }) => path.startsWith(`${folder}/`))

  const deleteItem = (item: TreeItem) => {
    if (item.kind === "file") {
      files.close(item.id as FileId)
      project.deleteFile(item.id)
    } else {
      for (const { id } of filesIn(item.path)) files.close(id)
      project.deleteFolder(item.path)
    }
    remove.close()
  }

  const example =
    project.view.target?.language === "typst"
      ? "chapters/intro.typ"
      : "chapters/intro.tex"
  const { about: doomed } = remove
  const dialogs = (
    <>
      <TextDialog
        open={newFile.open}
        title={text.newFile}
        label={text.path}
        hint={text.pathDetail(example)}
        submit={text.create}
        value={newFile.about?.folder && `${newFile.about.folder}/`}
        onSubmit={createFile}
        onClose={newFile.close}
      />
      <TextDialog
        open={rename.open}
        title={text.renameOrMove}
        label={text.path}
        hint={text.pathDetail(example)}
        submit={text.save}
        value={rename.about?.path}
        onSubmit={(path) => renameItem(rename.about!, path)}
        onClose={rename.close}
      />
      <ConfirmDialog
        open={remove.open}
        destructive
        title={
          !doomed
            ? ""
            : doomed.kind === "file"
              ? text.deleteFile(baseName(doomed.path))
              : text.deleteFolder(doomed.path)
        }
        detail={
          doomed?.kind === "folder"
            ? text.deleteFolderDetail(filesIn(doomed.path).length)
            : text.deleteFileDetail
        }
        confirm={text.delete}
        onConfirm={() => deleteItem(doomed!)}
        onClose={remove.close}
      />
      <ConfirmDialog
        open={replace.open}
        destructive
        title={text.replaceFiles(replace.about?.paths ?? [])}
        detail={text.replaceFilesDetail(replace.about?.paths ?? [])}
        confirm={text.replace}
        cancel={text.keepExisting}
        onConfirm={() => {
          replace.about?.answer(true)
          replace.close()
        }}
        onClose={() => {
          // After `onConfirm`, this answer comes too late to count.
          replace.about?.answer(false)
          replace.close()
        }}
      >
        {(replace.about?.paths.length ?? 0) > 1 && (
          <PathList items={replace.about!.paths.map((path) => ({ path }))} />
        )}
      </ConfirmDialog>
      <ImportReport
        open={added.open}
        title={text.filesNotAdded}
        skipped={added.about?.skipped ?? []}
        keptAsBinary={added.about?.keptAsBinary ?? []}
        onClose={added.close}
      />
    </>
  )
  return { actions, dialogs }
}
