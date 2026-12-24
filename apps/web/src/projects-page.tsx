import {
  ConfirmDialog,
  ImportReport,
  Message,
  MoreMenu,
  NewProjectDialog,
  ProjectsScreen,
  TextDialog,
  TopBar,
  useDialog,
  useText,
  whyNotStored,
  type ListedProject,
} from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import {
  createFromTemplate,
  deleteProject,
  exportStoredProject,
  fileNameOf,
  forgetProjectState,
  importProject,
  onProjectsChanged,
  pickFiles,
  renameProject,
  saveFile,
  type ImportOutcome,
  type ImportSource,
} from "@unitex/workspace"
import { Link, useNavigate } from "@tanstack/react-router"
import { TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { useShellMenu } from "./shell-menu.tsx"
import { askToKeep, storage } from "./storage.ts"

type Listed = ListedProject & { id: ProjectId }
interface Report {
  title: string
  detail?: string
}

export function ProjectsPage() {
  const text = useText()
  const navigate = useNavigate()
  const { items, themeMenu, dialog } = useShellMenu()
  const [report, setReport] = useState<Report | null>(null)
  const { projects, reload } = useProjects(setReport)
  const [isImporting, setImporting] = useState(false)
  const newProject = useDialog<true>()
  const renaming = useDialog<Listed>()
  const deleting = useDialog<Listed>()
  const imported = useDialog<Extract<ImportOutcome, { ok: true }>>()

  const open = (id: ProjectId) =>
    navigate({ to: "/projects/$id", params: { id } })
  const failed = (error: unknown) => {
    console.error(error)
    setReport({
      title: text.somethingFailed,
      detail: whyNotStored(error, text),
    })
  }

  const importFrom = async (kind: "folder" | "zip") => {
    const files = await pickFiles(
      kind === "zip" ? { accept: ".zip" } : { folder: true }
    )
    if (!files[0]) return
    const source: ImportSource =
      kind === "zip" ? { kind, file: files[0] } : { kind, files }
    setReport(null)
    setImporting(true)
    try {
      const outcome = await importProject(storage, source)
      if (!outcome.ok) {
        const detail = text.importProblem[outcome.problem]
        return setReport({ title: text.importFailed, detail })
      }
      askToKeep()
      const { skipped, keptAsBinary } = outcome
      if (skipped.length === 0 && keptAsBinary.length === 0) {
        return await open(outcome.id)
      }
      reload()
      imported.show(outcome)
    } catch (error) {
      console.error(error)
      setReport({ title: text.importFailed, detail: whyNotStored(error, text) })
    } finally {
      setImporting(false)
    }
  }

  const download = async ({ id, name }: Listed) => {
    const result = await exportStoredProject(id, storage)
    if (!result) return setReport({ title: text.projectDamaged })
    saveFile(`${fileNameOf(name)}.zip`, result.zip, "application/zip")
    if (result.problems.length > 0) {
      const paths = result.problems.map(({ path }) => path).join(", ")
      setReport({
        title: text.incompleteCopy,
        detail: `${text.incompleteCopyDetail} ${paths}`,
      })
    }
  }

  const remove = async ({ id, name }: Listed) => {
    if (await deleteProject(storage, id)) {
      forgetProjectState(id)
      return reload()
    }
    setReport({
      title: text.projectIsOpen(name),
      detail: text.projectIsOpenDetail,
    })
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar
        menu={
          <>
            {themeMenu}
            <MoreMenu label={text.more} items={items} />
          </>
        }
      />
      <ProjectsScreen
        projects={projects}
        importing={isImporting}
        notice={
          report && (
            <Message
              layout="bar"
              icon={<TriangleAlertIcon className="text-warning!" />}
              title={report.title}
              detail={report.detail}
              onClose={() => setReport(null)}
            />
          )
        }
        link={(project, className) => (
          <Link
            to="/projects/$id"
            params={{ id: project.id }}
            className={className}
          >
            {project.name}
          </Link>
        )}
        onNew={() => newProject.show(true)}
        onImport={(from) => void importFrom(from)}
        onRename={(project) => renaming.show(project as Listed)}
        onDownload={(project) => void download(project as Listed).catch(failed)}
        onDelete={(project) => deleting.show(project as Listed)}
      />
      {dialog}
      <NewProjectDialog
        open={newProject.open}
        onCreate={async (name, language) => {
          try {
            const id = await createFromTemplate(storage, name, language)
            askToKeep()
            await open(id)
            return null
          } catch (error) {
            console.error(error)
            return whyNotStored(error, text)
          }
        }}
        onClose={newProject.close}
      />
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
          void remove(deleting.about!).catch(failed)
        }}
        onClose={deleting.close}
      />
      <ImportReport
        open={imported.open}
        title={text.imported(imported.about?.name ?? "")}
        skipped={imported.about?.skipped ?? []}
        keptAsBinary={imported.about?.keptAsBinary ?? []}
        onClose={() => void open(imported.about!.id)}
      />
    </div>
  )
}

/** Newest first. It follows what other windows do. */
function useProjects(report: (report: Report) => void) {
  const text = useText()
  const [projects, setProjects] = useState<Listed[] | null>(null)
  const reload = useCallback(() => {
    storage.projects.list().then(
      (records) =>
        setProjects(
          records
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map(({ id, name, updatedAt }) => ({
              id,
              name,
              changedAt: new Date(updatedAt),
            }))
        ),
      (error: unknown) => {
        console.error(error)
        report({ title: text.storageFailed, detail: text.storageFailedDetail })
      }
    )
  }, [report, text])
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
  return { projects, reload }
}
