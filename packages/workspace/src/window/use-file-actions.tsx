import {
  baseName,
  ConfirmDialog,
  describeProblem,
  foldersOf,
  ImportReport,
  PathList,
  useDialog,
  useText,
  whyNotStored,
  type FileActions,
  type LeftOutFile,
  type NamedItem,
  type Naming,
  type Refusal,
  type TreeItem,
} from "@unitex/app-ui"
import type { FileId, KeptAsBinary, ProjectPath } from "@unitex/project-model"
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react"

import { addFilesTo } from "../add-files.ts"
import { droppedFiles, pickFiles, type DeviceFile } from "../device-files.ts"
import { findNameProblem } from "../name-problem.ts"
import { useStore } from "../store.ts"
import type { Workbench } from "../workbench.ts"

const documents = { latex: /\.(tex|ltx)$/i, typst: /\.typ$/i }
export const isDocument = (path: string) =>
  documents.latex.test(path) || documents.typst.test(path)

/** What went wrong, for the bar over the window. */
export interface Report {
  title: string
  detail?: string
}

/** Creates, adds, renames and deletes files, with what asks people about it. */
export function useFileActions(
  { storage, document: { project }, files, isReadOnly }: Workbench,
  report: (report: Report) => void,
  /** The same as `isReadOnly()`, for this render. */
  isViewer: boolean
) {
  const text = useText()
  const [named, setNamed] = useState<NamedItem | null>(null)
  const remove = useDialog<TreeItem>()
  const replace = useDialog<{
    paths: ProjectPath[]
    answer: (replace: boolean) => void
  }>()
  const added = useDialog<{
    skipped: LeftOutFile[]
    keptAsBinary: KeptAsBinary[]
    done: () => void
  }>()
  const { show: showRemove } = remove
  const { show: showReplace } = replace
  const { show: showAdded } = added

  // Nobody sees the dialogs of a viewer, and the files wait for the answer.
  const dismiss = useEffectEvent(() => {
    if (replace.open) replace.about?.answer(false)
    if (added.open) added.about?.done()
    replace.close()
    added.close()
  })
  useEffect(() => {
    if (isViewer) dismiss()
  }, [isViewer])
  /** One after the other, because they ask in the same dialog. */
  const adding = useRef(Promise.resolve())

  /** Opens the folders that a path is in. */
  const showFolders = useCallback(
    (path: string) => {
      const { expandedFolders } = files.getState()
      files.setExpandedFolders(
        new Set([...expandedFolders, ...foldersOf(path)])
      )
    },
    [files]
  )

  /** What renaming, with a name or a path, and dragging have in common. */
  const renameItem = useCallback(
    (item: TreeItem, path: string): Refusal => {
      if (isReadOnly()) return text.readOnlyDetail
      const result =
        item.kind === "file"
          ? project.renameFile(item.id as FileId, path)
          : project.renameFolder(item.path, path)
      if (!result.ok) return describeProblem(result.problem, text)
      if (item.kind === "folder") {
        const { expandedFolders } = files.getState()
        const moved = [...expandedFolders].map((folder) =>
          folder === item.path || folder.startsWith(`${item.path}/`)
            ? path + folder.slice(item.path.length)
            : folder
        )
        files.setExpandedFolders(new Set(moved))
      }
      showFolders(path)
      return null
    },
    [project, files, isReadOnly, text, showFolders]
  )

  const actions = useMemo<FileActions>(() => {
    const canBeMain = (path: string) => {
      const { target } = project.view
      return target ? documents[target.language].test(path) : isDocument(path)
    }
    const addFiles = async (
      folder: string,
      added: Iterable<DeviceFile> | AsyncIterable<DeviceFile>
    ) => {
      const askFirst = async (paths: ProjectPath[]) =>
        !isReadOnly() &&
        new Promise<boolean>((answer) => showReplace({ paths, answer }))
      try {
        const { blobs } = storage
        const result = await addFilesTo(
          { project, blobs },
          folder,
          added,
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
        if (ids[0]) files.open(ids[0])
        if (skipped.length > 0 && !isReadOnly()) {
          await new Promise<void>((done) =>
            showAdded({ skipped, keptAsBinary, done })
          )
        }
      } catch (error) {
        report({ title: text.filesNotAdded, detail: whyNotStored(error, text) })
      }
    }
    const addNext = (...what: Parameters<typeof addFiles>) => {
      adding.current = adding.current.then(() => addFiles(...what))
    }
    return {
      onNewFile: (folder) => {
        if (folder) showFolders(`${folder}/`)
        setNamed({ kind: "new", folder })
      },
      onAddFiles: (folder) =>
        void pickFiles({ multiple: true }).then((picked) => {
          if (picked.length > 0) addNext(folder, picked)
        }),
      onDropFiles: (folder, data) => addNext(folder, droppedFiles(data)),
      onRename: setNamed,
      onMove: (item, path) => {
        const refusal = renameItem(item, path)
        if (refusal === null) return true
        const title = text.notMoved(baseName(item.path))
        report({ title, detail: refusal })
        return false
      },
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
    showFolders,
    renameItem,
    showRemove,
    showReplace,
    showAdded,
  ])

  const filesIn = (folder: string) =>
    project.view.files.filter(({ path }) => path.startsWith(`${folder}/`))

  /** Where the focus was last in the tree, if no file was opened since. */
  const selected = useRef<TreeItem | null>(null)
  const { activeId } = useStore(files)
  useEffect(() => void (selected.current = null), [activeId])
  /** For a new file: the folder that is selected, or that of the file. */
  const selectedFolder = () => {
    const item = selected.current
    if (item?.kind === "folder" && filesIn(item.path).length > 0) {
      return item.path
    }
    const file =
      (item?.kind === "file" && project.file(item.id as FileId)) ||
      (activeId && project.file(activeId))
    return file ? (foldersOf(file.path).at(-1) ?? "") : ""
  }

  const createFile = (path: string, open: boolean): Refusal => {
    const result = project.addFiles([{ path, text: "" }])
    if (!result.ok) return describeProblem(result.problem, text)
    const [id] = result.ids as [FileId]
    if (!project.view.main && actions.canBeMain(path)) project.setMain(id)
    if (open) {
      files.open(id)
      files.focus()
    } else showFolders(path)
    return null
  }

  /** Someone else can delete what gets a name. */
  const isThere =
    named?.kind === "file"
      ? project.file(named.id as FileId) !== null
      : named?.kind !== "folder" || filesIn(named.path).length > 0
  const naming: Naming | null =
    named && isThere
      ? {
          ...named,
          check(path) {
            if (isReadOnly()) return text.readOnlyDetail
            const item = named.kind === "new" ? null : named
            const problem = findNameProblem(project.view.files, path, item)
            return problem && describeProblem(problem, text)
          },
          submit(path, open) {
            if (isReadOnly()) return text.readOnlyDetail
            const refusal =
              named.kind === "new"
                ? createFile(path, open)
                : renameItem(named, path)
            if (refusal === null) setNamed(null)
            return refusal
          },
          cancel: () => setNamed(null),
        }
      : null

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

  const { about: doomed } = remove
  const dialogs = (
    <>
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
        detail={text.replaceFilesDetail}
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
        onClose={() => {
          added.about?.done()
          added.close()
        }}
      />
    </>
  )
  const select = (item: TreeItem) => void (selected.current = item)
  return { actions, naming, select, selectedFolder, dialogs }
}
