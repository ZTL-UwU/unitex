import {
  ConfirmDialog,
  ImportReport,
  Message,
  NewProjectDialog,
  ProjectsScreen,
  TextDialog,
  TopBar,
  useDialog,
  useText,
  whyNotAName,
  whyNotStored,
  whyRefused,
  type ImportFrom,
  type ListedProject,
  type ProjectPlace,
  type ServerAccount,
  type StorageProblem,
  type Text,
  type UploadDialogProps,
} from "@unitex/app-ui"
import type { ProjectId, ProjectStorage } from "@unitex/project-model"
import { ApiError, routes } from "@unitex/server-api"
import { TriangleAlertIcon } from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react"

import { pickFiles } from "../device-files.ts"
import {
  createFromTemplate,
  importProject,
  type ImportOutcome,
  type ImportSource,
} from "../projects.ts"
import type { ServerState } from "../server/connection.ts"
import {
  copyToServer,
  createOnServer,
  importToServer,
} from "../server/new-project.ts"
import type { ServerHome } from "../server/server-document.ts"
import {
  useProjectAccess,
  type ServerProject,
} from "../server/use-project-access.tsx"
import {
  HERE,
  useLocalProjects,
  type ListReport,
  type StoredProject,
} from "../shell/local-projects.tsx"
import type { ShellMenu } from "../shell/shell-menu.tsx"
import { useStores } from "../store.ts"
import {
  accessIn,
  PageLink,
  useGo,
  type PageAddress,
  type Site,
} from "./site.tsx"

/** The place for a server's projects is its address. */
const placeOf = ({ connection }: Site) => connection.origin

export interface ProjectsPageProps {
  /** Of this device. */
  storage: ProjectStorage
  /** Keep the same list until there is another server. */
  sites: readonly Site[]
  menu: ShellMenu
  /** Of a project on this device. */
  localPage: (id: ProjectId) => PageAddress
  /** `AccountMenu`. */
  accountMenu?: ReactNode
  /** What the shell has to say, above everything else. */
  notice?: ReactNode
  report: ListReport | null
  onReport: (report: ListReport | null) => void
  /** Below the projects. */
  children?: ReactNode
  /** Without it, a project goes to the server at once. */
  uploadDialog?: ComponentType<UploadDialogProps>
  /** Something was stored on this device. */
  onStored?: () => void
  /** In place of the page, if this device cannot read its projects. */
  unreadable?: (problem: StorageProblem) => ReactNode
}

/** The projects of this device and of all servers. */
export function ProjectsPage({
  storage,
  sites,
  menu: { app, dialog },
  localPage,
  accountMenu,
  notice,
  report,
  onReport,
  children,
  uploadDialog: UploadDialog,
  onStored,
  unreadable,
}: ProjectsPageProps) {
  const text = useText()
  const go = useGo()
  const states = useStores(
    useMemo(() => sites.map((it) => it.connection), [sites])
  )
  const lists = useStores(
    useMemo(() => sites.map((it) => it.projects), [sites])
  )
  useEffect(() => {
    const stops = sites.map(({ projects }) => projects.follow())
    return () => stops.forEach((stop) => stop())
  }, [sites])
  const here = useLocalProjects(storage, onReport)
  // Without the storage of this device, there are still those on a server.
  const local =
    here.problem && states.some(({ status }) => status === "ready")
      ? noProjects
      : here.projects
  const isPatient = usePatience()
  /** Some server may have projects that nothing here knows of yet. */
  const isAsking = states.some(({ status, account }, i) => {
    const { projects, hasAnswered } = lists[i]!
    if (status === "checking") return true
    return account !== null && !(status === "ready" ? hasAnswered : projects)
  })
  const known = useMemo(
    () =>
      local
        ? [
            ...local,
            ...sites.flatMap((site, i) =>
              (lists[i]!.projects ?? []).map((project) => ({
                ...project,
                place: placeOf(site),
              }))
            ),
          ].sort(newestFirst)
        : null,
    [local, sites, lists]
  )
  // The list comes at once and complete, so that no project pushes others
  // away. A server that takes long does not keep people from those known here,
  // but until it answers, nobody can say that there are none.
  const isWaiting = isAsking && (isPatient || known?.length === 0)
  const projects = isWaiting ? null : known

  const signedIn = sites.filter((_, i) => states[i]!.account)
  /** The browser suggests its server, and the desktop app itself. */
  const isLocalFirst = sites.length === 0 || sites.some(({ name }) => name)
  const localPlace: ProjectPlace = {
    id: HERE,
    name: text.inThisBrowser,
    detail: text.whereDetail.browser,
  }
  const serverPlaces = signedIn.map((site) => ({
    id: placeOf(site),
    name: site.name ?? text.onTheServer,
    detail: text.whereDetail.server,
  }))
  const places = isLocalFirst
    ? [localPlace, ...serverPlaces]
    : [...serverPlaces, localPlace]

  const siteAt = (place: string) =>
    sites.find((site) => placeOf(site) === place)
  /** Rejects if someone has signed out meanwhile. */
  const homeAt = (place: string): ServerHome => {
    const site = siteAt(place)
    const account = site?.connection.getState().account
    if (!site || !account) throw new ApiError(401, "signed-out", "Signed out")
    return site.copies.homeOf(account)
  }
  const addressOf = (id: ProjectId, place: string) =>
    siteAt(place)?.pages.project(id) ?? localPage(id)
  const reloadAll = () => {
    here.reload()
    for (const { projects } of sites) projects.reload()
  }

  /** What is being done, for the button that started it. */
  const [busy, setBusy] = useState<string | null>(null)
  const isWorking = useRef(false)
  const newProject = useDialog<true>()
  const renaming = useDialog<Remote>()
  const imported = useDialog<
    Extract<ImportOutcome, { ok: true }> & { place: string }
  >()
  const uploading = useDialog<{ project: StoredProject; versions: number }>()
  const copied = useDialog<{ project: StoredProject; site: Site }>()

  const onProblem = useCallback(
    (detail: string) => onReport({ title: text.somethingFailed, detail }),
    [onReport, text]
  )
  const access = useProjectAccess({ onChange: reloadAll, onProblem })
  /** Null for a project of this device. */
  const remoteOf = (project: ListedProject): Remote | null => {
    const site = siteAt(project.place)
    const account = site?.connection.getState().account
    if (!site || !account || !project.role) return null
    const { id, name, role } = project
    return { id: id as ProjectId, name, role, access: accessIn(site, account) }
  }
  const withRemote =
    (work: (project: Remote) => void) => (project: ListedProject) => {
      const remote = remoteOf(project)
      if (remote) work(remote)
    }

  /** One at a time, so that a second click makes no second copy. */
  async function doing(what: string, work: () => Promise<unknown>) {
    if (isWorking.current) return
    isWorking.current = true
    onReport(null)
    setBusy(what)
    try {
      await work()
    } finally {
      isWorking.current = false
      setBusy(null)
    }
  }

  const importFrom = async (kind: ImportFrom, place: string) => {
    const files = await pickFiles(
      kind === "zip" ? { accept: ".zip" } : { folder: true }
    )
    if (!files[0]) return
    const source: ImportSource =
      kind === "zip" ? { kind, file: files[0] } : { kind, files }
    await doing(text.importing, async () => {
      try {
        const outcome =
          place === HERE
            ? await importProject(storage, source)
            : await importToServer(homeAt(place), source)
        if (!outcome.ok) {
          const detail =
            outcome.problem === "not-utf8"
              ? text.importNotUtf8(outcome.path)
              : text.importProblem[outcome.problem]
          return onReport({ title: text.importFailed, detail })
        }
        onStored?.()
        const { skipped, keptAsBinary } = outcome
        if (skipped.length === 0 && keptAsBinary.length === 0) {
          return await go(addressOf(outcome.id, place))
        }
        reloadAll()
        imported.show({ ...outcome, place })
      } catch (error) {
        console.error(error)
        const why = place === HERE ? whyNotStored : whyRefused
        onReport({ title: text.importFailed, detail: why(error, text) })
      }
    })
  }

  const upload = (project: StoredProject, site: Site, withVersions: boolean) =>
    doing(text.copying, async () => {
      try {
        const home = homeAt(placeOf(site))
        const copy = await copyToServer(home, storage, project.id, {
          withVersions,
        })
        if (!copy) return onReport({ title: text.projectDamaged })
        reloadAll()
        const { missing, lostVersions } = copy
        if (missing.length === 0 && lostVersions === 0) {
          return copied.show({ project, site })
        }
        const details = [
          missing.length > 0 &&
            `${text.incompleteCopyDetail} ${missing.join(", ")}.`,
          lostVersions > 0 && text.versionsNotCopied(lostVersions),
        ]
        onReport({
          title: text.incompleteServerCopy(project.name, site.name),
          detail: details.filter(Boolean).join(" "),
        })
      } catch (error) {
        console.error(error)
        onReport({ title: text.copyFailed, detail: whyRefused(error, text) })
      }
    })

  const askToUpload = async (project: StoredProject) => {
    if (!UploadDialog) return upload(project, signedIn[0]!, false)
    const versions = await storage.documents
      .listVersions(project.id)
      .catch((error: unknown) => {
        console.warn("The saved versions could not be read:", error)
        return []
      })
    uploading.show({ project, versions: versions.length })
  }

  const instead = here.problem && !local && unreadable?.(here.problem)
  if (instead) {
    return (
      <div className="flex h-full flex-col">
        <TopBar account={accountMenu} app={app} />
        {instead}
        {dialog}
      </div>
    )
  }
  const failed = sites.flatMap((site, i) => {
    const { problem } = lists[i]!
    return problem && states[i]!.account ? [{ site, problem }] : []
  })
  return (
    <div className="flex h-full flex-col">
      <TopBar account={accountMenu} app={app} />
      <ProjectsScreen
        projects={projects}
        isAsking={isWaiting && !isPatient}
        places={places}
        account={accountKind(sites, states)}
        busy={busy}
        notice={
          (notice || failed.length > 0 || report) && (
            <>
              {notice}
              {failed.map(({ site, problem }) => (
                <Message
                  key={placeOf(site)}
                  layout="bar"
                  icon={<TriangleAlertIcon className="text-warning!" />}
                  title={text.serverProjectsFailed(site.name)}
                  detail={whyRefused(problem.error, text)}
                />
              ))}
              {report && (
                <Message
                  layout="bar"
                  icon={<TriangleAlertIcon className="text-warning!" />}
                  title={report.title}
                  detail={report.detail}
                  onClose={() => onReport(null)}
                />
              )}
            </>
          )
        }
        link={({ id, name, place }, className) => (
          <PageLink
            address={addressOf(id as ProjectId, place)}
            className={className}
          >
            {name}
          </PageLink>
        )}
        onSignIn={() => {
          const [first] = sites
          if (first) void go(first.pages.signIn())
        }}
        onNew={() => newProject.show(true)}
        onImport={(from, place) => void importFrom(from, place)}
        onCopyToServer={
          signedIn.length > 0
            ? (project) => void askToUpload(project as StoredProject)
            : undefined
        }
        onRename={(project) => {
          const remote = remoteOf(project)
          if (remote) renaming.show(remote)
          else if (project.place === HERE)
            here.askName(project as StoredProject)
        }}
        onDownload={(project) => here.download(project as StoredProject)}
        onDelete={(project) => {
          const remote = remoteOf(project)
          if (remote) access.remove(remote)
          else if (project.place === HERE) {
            here.askToDelete(project as StoredProject)
          }
        }}
        onShare={withRemote(access.share)}
        onLeave={withRemote(access.leave)}
      >
        {children}
      </ProjectsScreen>
      {dialog}
      {access.dialogs}
      {here.dialogs}
      <NewProjectDialog
        open={newProject.open}
        places={places}
        onCreate={async (name, language, place) => {
          if (place !== HERE) {
            try {
              const id = await createOnServer(homeAt(place), name, language)
              await go(addressOf(id, place))
              return null
            } catch (error) {
              return whyNameRefused(name, error, text)
            }
          }
          try {
            const id = await createFromTemplate(storage, name, language)
            onStored?.()
            await go(localPage(id))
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
          const { id, access } = renaming.about!
          try {
            await access.client.renameProject({
              params: { project: id },
              body: { name },
            })
          } catch (error) {
            return whyNameRefused(name, error, text)
          }
          reloadAll()
          renaming.close()
          return null
        }}
        onClose={renaming.close}
      />
      <ImportReport
        open={imported.open}
        title={text.imported(imported.about?.name ?? "")}
        skipped={imported.about?.skipped ?? []}
        keptAsBinary={imported.about?.keptAsBinary ?? []}
        onClose={() => {
          const { id, place } = imported.about!
          void go(addressOf(id, place))
        }}
      />
      {UploadDialog && (
        <UploadDialog
          open={uploading.open}
          projectName={uploading.about?.project.name ?? ""}
          versions={uploading.about?.versions ?? 0}
          servers={serverPlaces}
          onUpload={(place, withVersions) => {
            uploading.close()
            const site = siteAt(place)
            if (site) void upload(uploading.about!.project, site, withVersions)
          }}
          onClose={uploading.close}
        />
      )}
      <ConfirmDialog
        open={copied.open}
        destructive
        title={text.copiedToServer(
          copied.about?.project.name ?? "",
          copied.about?.site.name
        )}
        detail={text.copiedToServerDetail}
        confirm={text.deleteOriginal}
        cancel={text.keepBoth}
        onConfirm={() => {
          copied.close()
          here.remove(copied.about!.project)
        }}
        onClose={copied.close}
      />
    </div>
  )
}

type Remote = ServerProject

const noProjects: StoredProject[] = []

const newestFirst = (a: ListedProject, b: ListedProject) =>
  b.changedAt.getTime() - a.changedAt.getTime()

/** For the note about where projects are. */
function accountKind(
  sites: readonly Site[],
  states: readonly ServerState[]
): ServerAccount {
  if (states.some(({ account }) => account)) return "signed-in"
  const [first] = states
  // With several servers, a list of them says where to sign in.
  if (first?.status !== "ready" || sites[0]?.name) return "none"
  return first.options.signUp === "first" ? "first" : "signed-out"
}

const whyNameRefused = (name: string, error: unknown, text: Text) =>
  error instanceof ApiError && error.code === "invalid-request"
    ? whyNotAName(routes.renameProject.body.safeParse({ name }).error, text)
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
