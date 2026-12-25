import {
  ImportReport,
  Message,
  MoreMenu,
  NewProjectDialog,
  ProjectsScreen,
  TopBar,
  useDialog,
  useText,
  whyNotStored,
  type ImportFrom,
} from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import {
  createFromTemplate,
  importProject,
  pickFiles,
  type ImportOutcome,
} from "@unitex/workspace"
import {
  useLocalProjects,
  type ListReport,
  type StoredProject,
} from "@unitex/workspace/shell"
import { Link, useNavigate } from "@tanstack/react-router"
import { TriangleAlertIcon } from "lucide-react"
import { useMemo, useState } from "react"

import { useDesktopMenu } from "./menu.ts"
import { storage } from "./storage.ts"

export function ProjectsPage() {
  const text = useText()
  const navigate = useNavigate()
  const { items, themeMenu, dialog } = useDesktopMenu()
  const [report, setReport] = useState<ListReport | null>(null)
  const [isImporting, setImporting] = useState(false)
  const newProject = useDialog<true>()
  const imported = useDialog<Extract<ImportOutcome, { ok: true }>>()
  const local = useLocalProjects(storage, setReport)
  const projects = useMemo(
    () => local.projects?.toSorted((a, b) => +b.changedAt - +a.changedAt),
    [local.projects]
  )

  const open = (id: ProjectId) =>
    navigate({ to: "/projects/$id", params: { id } })

  const importFrom = async (kind: ImportFrom) => {
    const files = await pickFiles(
      kind === "zip" ? { accept: ".zip" } : { folder: true }
    )
    if (!files[0]) return
    setReport(null)
    setImporting(true)
    try {
      const outcome = await importProject(
        storage,
        kind === "zip" ? { kind, file: files[0] } : { kind, files }
      )
      if (!outcome.ok) {
        const detail = text.importProblem[outcome.problem]
        return setReport({ title: text.importFailed, detail })
      }
      const { id, skipped, keptAsBinary } = outcome
      if (skipped.length === 0 && keptAsBinary.length === 0) {
        return await open(id)
      }
      local.reload()
      imported.show(outcome)
    } catch (error) {
      console.error(error)
      const detail = whyNotStored(error, text)
      setReport({ title: text.importFailed, detail })
    } finally {
      setImporting(false)
    }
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
        projects={projects ?? null}
        busy={isImporting ? text.importing : null}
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
        onImport={(kind) => void importFrom(kind)}
        onRename={(project) => local.askName(project as StoredProject)}
        onDownload={(project) => local.download(project as StoredProject)}
        onDelete={(project) => local.askToDelete(project as StoredProject)}
      />
      {dialog}
      {local.dialogs}
      <NewProjectDialog
        open={newProject.open}
        onCreate={async (name, language) => {
          try {
            await open(await createFromTemplate(storage, name, language))
            return null
          } catch (error) {
            console.error(error)
            return whyNotStored(error, text)
          }
        }}
        onClose={newProject.close}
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
