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
  type ImportFrom,
  type ListedProject,
  type ProjectPlace,
  type ServerAccount,
  type Text,
} from "@unitex/app-ui"
import type { ProjectId } from "@unitex/project-model"
import { ApiError, type Project } from "@unitex/server-api"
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
import {
  canSend,
  copyToServer as sendCopy,
  createOnServer,
  importToServer,
  useProjectAccess,
  type CopiedProject,
  type ServerProject,
  type ServerState,
} from "@unitex/workspace/server"
import { Link, useNavigate } from "@tanstack/react-router"
import { ServerOffIcon, TriangleAlertIcon } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { useAccount } from "./account.tsx"
import { copies, server, useServer } from "./server.ts"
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
  const { account } = state
  const remote = useServerProjects(state)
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
  /** What is being done, for the button that started it. */
  const [busy, setBusy] = useState<string | null>(null)
  const isWorking = useRef(false)
  const newProject = useDialog<true>()
  const renaming = useDialog<Listed>()
  const deleting = useDialog<Listed>()
  const imported = useDialog<
    Extract<ImportOutcome, { ok: true }> & { place: ProjectPlace }
  >()
  const copied = useDialog<Listed>()

  const open = (id: ProjectId, place: ProjectPlace) =>
    navigate({
      to: place === "server" ? "/server/projects/$id" : "/projects/$id",
      params: { id },
    })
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

  const importFrom = async (kind: ImportFrom, place: ProjectPlace) => {
    const files = await pickFiles(
      kind === "zip" ? { accept: ".zip" } : { folder: true }
    )
    if (!files[0] || isWorking.current) return
    isWorking.current = true
    const source: ImportSource =
      kind === "zip" ? { kind, file: files[0] } : { kind, files }
    setReport(null)
    setBusy(text.importing)
    try {
      const outcome =
        account && place === "server"
          ? await importToServer(copies.homeOf(account), source)
          : await importProject(storage, source)
      if (!outcome.ok) {
        const detail = text.importProblem[outcome.problem]
        return setReport({ title: text.importFailed, detail })
      }
      askToKeep()
      const { skipped, keptAsBinary } = outcome
      if (skipped.length === 0 && keptAsBinary.length === 0) {
        return await open(outcome.id, place)
      }
      reload()
      remote.reload()
      imported.show({ ...outcome, place })
    } catch (error) {
      console.error(error)
      const why = place === "server" ? whyRefused : whyNotStored
      setReport({ title: text.importFailed, detail: why(error, text) })
    } finally {
      isWorking.current = false
      setBusy(null)
    }
  }

  const copyToServer = async (project: Listed) => {
    // A second click makes no second copy.
    if (isWorking.current) return
    isWorking.current = true
    setReport(null)
    setBusy(text.copying)
    try {
      const copy = await sendCopy(copies.homeOf(account!), storage, project.id)
      if (!copy) return setReport({ title: text.projectDamaged })
      remote.reload()
      if (copy.missing.length === 0) return copied.show(project)
      setReport({
        title: text.incompleteServerCopy(project.name),
        detail: `${text.incompleteCopyDetail} ${copy.missing.join(", ")}`,
      })
    } catch (error) {
      console.error(error)
      setReport({ title: text.copyFailed, detail: whyRefused(error, text) })
    } finally {
      isWorking.current = false
      setBusy(null)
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
        busy={busy}
        notice={
          (serverProblem || remote.problem || report) && (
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
              {remote.problem && (
                <Message
                  layout="bar"
                  icon={<TriangleAlertIcon className="text-warning!" />}
                  title={remote.problem.title}
                  detail={remote.problem.detail}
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
        onImport={(from, place) => void importFrom(from, place)}
        onCopyToServer={
          account
            ? (project) => void copyToServer(project as Listed)
            : undefined
        }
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
              const home = copies.homeOf(account!)
              await open(await createOnServer(home, name, language), place)
              return null
            } catch (error) {
              return whyNameRefused(error, text)
            }
          }
          try {
            const id = await createFromTemplate(storage, name, language)
            askToKeep()
            await open(id, place)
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
        onClose={() => void open(imported.about!.id, imported.about!.place)}
      />
      <ConfirmDialog
        open={copied.open}
        destructive
        title={text.copiedToServer(copied.about?.name ?? "")}
        detail={text.copiedToServerDetail}
        confirm={text.deleteOriginal}
        cancel={text.keepBoth}
        onConfirm={() => {
          copied.close()
          void remove(copied.about!).catch(failed)
        }}
        onClose={copied.close}
      />
    </div>
  )
}

const noProjects: Listed[] = []

/** Such as while the server starts again. */
const RETRY_MS = 10_000
/** A file that the server refuses is not sent over and over. */
const LONGEST_RETRY_MS = 5 * 60_000

const newestFirst = (a: Listed, b: Listed) =>
  b.changedAt.getTime() - a.changedAt.getTime()

const isOnServer = (
  project: ListedProject
): project is Listed & ServerProject => project.role !== undefined

const accountKind = (state: ServerState): ServerAccount =>
  state.account
    ? "signed-in"
    : state.status !== "ready"
      ? "none"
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

/**
 * Null while they load, and nobody else's after someone signs out. Without a
 * connection, it is what this device knows from last time.
 */
function useServerProjects({ status, account }: ServerState) {
  const text = useText()
  const [loaded, setLoaded] = useState<{ of: string; projects: Listed[] }>()
  const of = account?.id
  /** Why the server did not list them. It is asked again. */
  const [problem, setProblem] = useState<Report | null>(null)
  const latest = useRef(0)
  /** Its answer ends with the copies too. */
  const isBusy = useRef(false)

  /** What this device has comes from the disk, and so mostly at once. */
  const load = useCallback(
    async (isAsking: boolean) => {
      if (!account || (isBusy.current && !isAsking)) return
      const number = ++latest.current
      isBusy.current = isAsking
      const { copies: offline } = copies.homeOf(account)
      let listed: Project[] | null = null
      let failure: Report | null = null
      if (isAsking) {
        try {
          listed = await server.client.listProjects()
          await offline.follow(listed).catch(console.warn)
        } catch (error) {
          console.warn("The projects on the server could not be loaded:", error)
          failure = {
            title: text.serverProjectsFailed,
            detail: whyRefused(error, text),
          }
        }
      }
      const known = await offline.list().catch((error: unknown) => {
        console.warn("The offline copies could not be read:", error)
        return []
      })
      if (number !== latest.current) return
      isBusy.current = false
      if (isAsking) setProblem(failure)
      setLoaded((before) => {
        // Without the browser's storage, the server's own list has to do.
        const isPoor = known.length === 0 && !listed
        if (isPoor && before?.of === account.id) return before
        return { of: account.id, projects: merge(listed, known, status) }
      })
    },
    [status, account, text]
  )
  const reload = useCallback(
    () => void load(status === "ready"),
    [load, status]
  )
  useEffect(() => {
    if (status === "checking") return
    reload()
    addEventListener("focus", reload)
    // Only the copies: whoever changed them has asked the server.
    const stop = onProjectsChanged(() => void load(false))
    return () => {
      removeEventListener("focus", reload)
      stop()
    }
  }, [status, reload, load])

  useEffect(() => {
    if (!problem) return
    const timer = setTimeout(reload, RETRY_MS)
    return () => clearTimeout(timer)
  }, [problem, reload])

  // What was typed offline and closed goes to the server from here.
  useEffect(() => {
    if (status !== "ready" || !account) return
    let isGone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let wait = RETRY_MS
    const send = async () => {
      clearTimeout(timer)
      const isDone = await copies.sendUnsent(account).catch((error) => {
        console.warn("Changes could not be sent:", error)
        return false
      })
      clearTimeout(timer)
      if (isDone || isGone) return
      timer = setTimeout(onOnline, wait)
      wait = Math.min(2 * wait, LONGEST_RETRY_MS)
    }
    const onOnline = () => void send()
    onOnline()
    addEventListener("online", onOnline)
    return () => {
      isGone = true
      clearTimeout(timer)
      removeEventListener("online", onOnline)
    }
  }, [status, account])
  return {
    projects: of && loaded?.of === of ? loaded.projects : null,
    problem: account ? problem : null,
    reload,
  }
}

/** `listed` is null if the server did not say anything. */
function merge(
  listed: Project[] | null,
  known: CopiedProject[],
  status: ServerState["status"]
): Listed[] {
  const copyOf = new Map(known.map((copy) => [copy.id, copy]))
  const noteOf = (copy: CopiedProject | undefined) =>
    copy?.isLost
      ? "lost"
      : copy?.hasUnsent
        ? canSend(copy)
          ? "unsent"
          : "only-here"
        : status !== "ready" && !copy?.isHere
          ? "not-here"
          : undefined
  const isListed = new Set(listed?.map(({ id }) => id))
  const others = listed
    ? known.filter(({ id, isLost }) => isLost && !isListed.has(id))
    : known
  return [...(listed ?? []), ...others].map(
    ({ id, name, updatedAt, role }) => ({
      id,
      name,
      role,
      changedAt: new Date(updatedAt),
      note: noteOf(copyOf.get(id)),
    })
  )
}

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
