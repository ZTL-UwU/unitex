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
  whyRefused,
  type ListedProject,
  type ServerAccount,
  type Text,
} from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import { ApiError, type Account, type Project } from "@unitex/server-api"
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
import { useProjectAccess, type ServerProject } from "@unitex/workspace/server"
import { Link, useNavigate } from "@tanstack/react-router"
import { ServerOffIcon, TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"

import { useAccount } from "./account.tsx"
import { server, useServer } from "./server.ts"
import { useServerProblem } from "./server-page.tsx"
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
  const state = useServer()
  const { projects: stored, hasFailed, reload } = useLocalProjects(setReport)
  // Without the browser's storage, there are still those on the server.
  const local = hasFailed && state.status === "ready" ? noProjects : stored
  const account = state.status === "ready" ? state.account : null
  const remote = useServerProjects(account, setReport)
  const isPatient = usePatience()
  // The list comes at once and complete, so that no project pushes others
  // away. A server that takes long does not keep people from those here.
  const isWaiting =
    isPatient &&
    (state.status === "checking" || (account !== null && !remote.projects))
  const projects = useMemo(
    () =>
      local && !isWaiting
        ? [...local, ...(remote.projects ?? [])].sort(newestFirst)
        : null,
    [local, remote.projects, isWaiting]
  )
  const serverProblem = useServerProblem()
  const { menu: accountMenu, dialogs: accountDialogs } = useAccount({
    onProblem: (detail) => setReport({ title: text.somethingFailed, detail }),
  })
  const [isImporting, setImporting] = useState(false)
  const newProject = useDialog<true>()
  const renaming = useDialog<Listed>()
  const deleting = useDialog<Listed>()
  const imported = useDialog<Extract<ImportOutcome, { ok: true }>>()

  const open = (id: ProjectId) =>
    navigate({ to: "/projects/$id", params: { id } })
  const access = useProjectAccess({
    client: server.client,
    account,
    onChange: remote.reload,
    onProblem: (detail) => setReport({ title: text.somethingFailed, detail }),
  })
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
            {accountMenu}
            {themeMenu}
            <MoreMenu label={text.more} items={items} />
          </>
        }
      />
      <ProjectsScreen
        projects={projects}
        account={accountKind(state)}
        importing={isImporting}
        notice={
          (serverProblem || report) && (
            <>
              {serverProblem && (
                <Message
                  layout="bar"
                  icon={<ServerOffIcon className="text-warning!" />}
                  title={serverProblem.title}
                  detail={serverProblem.detail}
                  actions={serverProblem.action}
                />
              )}
              {report && (
                <Message
                  layout="bar"
                  icon={<TriangleAlertIcon className="text-warning!" />}
                  title={report.title}
                  detail={report.detail}
                  onClose={() => setReport(null)}
                />
              )}
            </>
          )
        }
        link={(project, className) => (
          <Link
            to={project.role ? "/server/projects/$id" : "/projects/$id"}
            params={{ id: project.id }}
            className={className}
          >
            {project.name}
          </Link>
        )}
        onSignIn={() => void navigate({ to: "/sign-in" })}
        onNew={() => newProject.show(true)}
        onImport={(from) => void importFrom(from)}
        onRename={(project) => renaming.show(project as Listed)}
        onDownload={(project) => void download(project as Listed).catch(failed)}
        onDelete={(project) =>
          isOnServer(project)
            ? access.remove(project)
            : deleting.show(project as Listed)
        }
        onShare={(project) => isOnServer(project) && access.share(project)}
        onLeave={(project) => isOnServer(project) && access.leave(project)}
      />
      {dialog}
      {accountDialogs}
      {access.dialogs}
      <NewProjectDialog
        open={newProject.open}
        hasServer={account !== null}
        onCreate={async (name, language, place) => {
          if (place === "server") {
            try {
              const { id } = await server.client.createProject({
                body: { name },
              })
              await navigate({ to: "/server/projects/$id", params: { id } })
              return null
            } catch (error) {
              return whyNameRefused(error, text)
            }
          }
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
          const project = renaming.about!
          if (isOnServer(project)) {
            try {
              await server.client.renameProject({
                params: { project: project.id },
                body: { name },
              })
            } catch (error) {
              return whyNameRefused(error, text)
            }
            remote.reload()
            renaming.close()
            return null
          }
          try {
            await renameProject(storage, project.id, name)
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

const noProjects: Listed[] = []

const newestFirst = (a: Listed, b: Listed) =>
  b.changedAt.getTime() - a.changedAt.getTime()

const isOnServer = (
  project: ListedProject
): project is Listed & ServerProject => project.role !== undefined

const accountKind = (state: ReturnType<typeof useServer>): ServerAccount =>
  state.status !== "ready"
    ? "none"
    : state.account
      ? "signed-in"
      : state.options.signUp === "first"
        ? "first"
        : "signed-out"

const whyNameRefused = (error: unknown, text: Text) =>
  error instanceof ApiError && error.code === "invalid-request"
    ? text.nameNotAllowed
    : whyRefused(error, text)

/** True for a moment, in which nearly every server answers. */
function usePatience(): boolean {
  const [isPatient, setPatient] = useState(true)
  useEffect(() => {
    const timer = setTimeout(() => setPatient(false), 3000)
    return () => clearTimeout(timer)
  }, [])
  return isPatient
}

/** Null while they load, and nobody else's after someone signs out. */
function useServerProjects(
  account: Account | null,
  report: (report: Report) => void
) {
  const text = useText()
  const [loaded, setLoaded] = useState<{ of: string; projects: Listed[] }>()
  const of = account?.id
  const reload = useCallback(() => {
    if (!of) return
    server.client.listProjects().then(
      (projects) => setLoaded({ of, projects: projects.map(toListed) }),
      (error: unknown) => {
        console.warn("The projects on the server could not be loaded:", error)
        report({
          title: text.serverProjectsFailed,
          detail: whyRefused(error, text),
        })
        // What was there before is better than nothing.
        setLoaded((before) =>
          before?.of === of ? before : { of, projects: [] }
        )
      }
    )
  }, [of, report, text])
  useEffect(() => {
    reload()
    addEventListener("focus", reload)
    return () => removeEventListener("focus", reload)
  }, [reload])
  return { projects: of && loaded?.of === of ? loaded.projects : null, reload }
}

const toListed = ({ id, name, updatedAt, role }: Project): Listed => ({
  id,
  name,
  role,
  changedAt: new Date(updatedAt),
})

/** It follows what other windows do. */
function useLocalProjects(report: (report: Report) => void) {
  const text = useText()
  const [projects, setProjects] = useState<Listed[] | null>(null)
  const [hasFailed, setFailed] = useState(false)
  const reload = useCallback(() => {
    storage.projects.list().then(
      (records) =>
        setProjects(
          records.map(({ id, name, updatedAt }) => ({
            id,
            name,
            changedAt: new Date(updatedAt),
          }))
        ),
      (error: unknown) => {
        console.error(error)
        setFailed(true)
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
  return { projects, hasFailed, reload }
}
