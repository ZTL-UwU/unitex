import {
  ConfirmDialog,
  storageProblemOf,
  TextDialog,
  useDialog,
  useText,
  whyNotStored,
  type ListedProject,
  type StorageProblem,
} from "@unitex/app-ui"
import type { ProjectId, ProjectStorage } from "@unitex/project-model"
import { useCallback, useEffect, useState } from "react"

import { fileNameOf, saveFile } from "../device-files.ts"
import { forgetProjectState } from "../device-state.ts"
import {
  deleteProject,
  exportStoredProject,
  onProjectsChanged,
  renameProject,
} from "../projects.ts"

/** Where projects are that no server has. It is no address of a server. */
export const HERE = "here"

export type StoredProject = ListedProject & { id: ProjectId }

/** Something to tell the person above the list. */
export interface ListReport {
  title: string
  detail?: string
}

/**
 * The projects in the storage of this device, and what people do with them. The
 * list follows what other windows do.
 */
export function useLocalProjects(
  storage: ProjectStorage,
  /** Keep the same one. */
  onReport: (report: ListReport | null) => void
) {
  const text = useText()
  /** Null while they load. */
  const [projects, setProjects] = useState<StoredProject[] | null>(null)
  const [problem, setProblem] = useState<StorageProblem | null>(null)
  const renaming = useDialog<StoredProject>()
  const deleting = useDialog<StoredProject>()

  const reload = useCallback(() => {
    storage.projects.list().then(
      (records) => {
        setProblem(null)
        setProjects(
          records.map(({ id, name, updatedAt }) => ({
            id,
            name,
            place: HERE,
            changedAt: new Date(updatedAt),
          }))
        )
      },
      (error: unknown) => {
        console.error(error)
        const problem = storageProblemOf(error)
        setProblem(problem)
        onReport(text.storageProblem[problem])
      }
    )
  }, [storage, onReport, text])
  useEffect(() => {
    reload()
    // Also when someone comes back from another tab, or with the Back button.
    addEventListener("focus", reload)
    addEventListener("pageshow", reload)
    const stop = onProjectsChanged(reload)
    return () => {
      removeEventListener("focus", reload)
      removeEventListener("pageshow", reload)
      stop()
    }
  }, [reload])

  const failed = (error: unknown) => {
    console.error(error)
    onReport({ title: text.somethingFailed, detail: whyNotStored(error, text) })
  }

  const downloadZip = async ({ id, name }: StoredProject) => {
    onReport(null)
    const result = await exportStoredProject(id, storage)
    if (!result) return onReport({ title: text.projectDamaged })
    saveFile(`${fileNameOf(name)}.zip`, result.zip, "application/zip")
    if (result.problems.length > 0) {
      const paths = result.problems.map(({ path }) => path).join(", ")
      onReport({
        title: text.incompleteCopy,
        detail: `${text.incompleteCopyDetail} ${paths}`,
      })
    }
  }

  const deleteNow = async ({ id, name }: StoredProject) => {
    if (await deleteProject(storage, id)) {
      forgetProjectState(id)
      return reload()
    }
    onReport({
      title: text.projectIsOpen(name),
      detail: text.projectIsOpenDetail,
    })
  }

  return {
    projects,
    /** Why the list could not be read the last time. It was reported. */
    problem,
    reload,
    askName: renaming.show,
    askToDelete: deleting.show,
    /** Without asking. */
    remove: (project: StoredProject) => void deleteNow(project).catch(failed),
    download: (project: StoredProject) =>
      void downloadZip(project).catch(failed),
    dialogs: (
      <>
        <TextDialog
          open={renaming.open}
          title={text.renameProject}
          label={text.name}
          submit={text.rename}
          value={renaming.about?.name}
          onSubmit={async (name) => {
            if (!name) return text.nameNeeded
            try {
              await renameProject(storage, renaming.about!.id, name)
            } catch (error) {
              return whyNotStored(error, text)
            }
            reload()
            renaming.close()
            return null
          }}
          onClose={renaming.close}
        />
        <ConfirmDialog
          open={deleting.open}
          destructive
          title={text.deleteProject(deleting.about?.name ?? "")}
          detail={text.deleteProjectDetail}
          confirm={text.delete}
          onConfirm={() => {
            deleting.close()
            void deleteNow(deleting.about!).catch(failed)
          }}
          onClose={deleting.close}
        />
      </>
    ),
  }
}
