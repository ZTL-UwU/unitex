import {
  BuildButton,
  Collaborators,
  EditorFrame,
  EditorNotLoaded,
  EmptyProject,
  EnginePicker,
  EnginePickerPlace,
  FileDeleted,
  FilesPanel,
  HistoryButton,
  FileTabs,
  MakingPdf,
  NameVersionDialog,
  Message,
  NoFileOpen,
  NotSaved,
  OpeningProject,
  ProblemsPanel,
  ReadOnlyBadge,
  SettingsDialog,
  targetName,
  TopBar,
  useDialog,
  useFrame,
  useText,
  describeProblem,
  baseName,
  type AppCommands,
  type Person,
  type System,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { canFormat } from "@unitex/editor"
import { usePreviewValue } from "@unitex/preview"
import type { FileId, ProjectId, ProjectStorage } from "@unitex/project-model"
import { can } from "@unitex/server-api"
import { TriangleAlertIcon } from "lucide-react"
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

import type { AvailableEngine } from "../compile-session.ts"
import { fileNameOf, saveFile } from "../device-files.ts"
import { readLayout, writeLayout } from "../device-state.ts"
import type { DocumentSession, SaveProblem } from "../document-session.ts"
import type { OpenFiles } from "../open-files.ts"
import { exportProject, onProjectsChanged } from "../projects.ts"
import type { ServerHome, ServerSync } from "../server/server-document.ts"
import { useProjectAccess } from "../server/use-project-access.tsx"
import { useStore } from "../store.ts"
import { targetVersions } from "../templates.ts"
import {
  openWorkbench,
  type ConnectLatexServer,
  type ProjectHome,
  type Workbench,
} from "../workbench.ts"
import { BinaryView } from "./binary-view.tsx"
import { useBuildState } from "./build-state.ts"
import { engineOptions, keyOf, refOf, refOfKey } from "./engine-options.ts"
import { PreviewSide } from "./preview-side.tsx"
import {
  isLost,
  LostProject,
  ProblemPage,
  SyncNotice,
  SyncStatus,
  useIsOnline,
  usePeople,
  useSaveProblem,
} from "./server-parts.tsx"
import { isDocument, useFileActions, type Report } from "./use-file-actions.tsx"
import {
  ProjectHistoryWindow,
  useChangesSince,
  versionAction,
} from "./project-history.tsx"
import { nameVersion } from "./history.ts"
import { usePdf } from "./use-pdf.tsx"

/** The open project, for what a computer does with it. */
export interface OpenOnComputer {
  document: DocumentSession
  storage: ProjectStorage
  focusEditor: () => void
}

/** What only a computer can do with a project, and a browser cannot. */
export interface ComputerParts {
  system: System
  /** The person lets the document run programs. */
  shellEscape: boolean
  /** Shows the folder that the project is written to, if there is one. */
  onOpenFolder?: () => void
  /** What there is to say about that folder. */
  notice: ReactNode
  /** Hears of the project once it is open. Returns how to stop. Keep the same. */
  follow: (it: OpenOnComputer) => () => void
  /** Counts how often the person asked to look for compilers again. */
  compilerChecks: number
}

export interface ProjectWindowProps {
  /** The storage of this browser, or a server. Keep the same one. */
  home: ProjectHome
  id: ProjectId
  /** Of this machine. Keep the same list while the window is open. */
  engines: readonly AvailableEngine[]
  /** If this machine has one. */
  connectLatexServer?: ConnectLatexServer
  /** Where the editor reads Typst's packages, if the page may connect there. */
  typstPackagesUrl?: string
  onAllProjects: () => void
  /** For the menus. */
  app: AppCommands
  /** `AccountMenu`. */
  accountMenu?: ReactNode
  /** Where the project is, for people who have several places. */
  place?: string
  /** What went wrong in something that the shell added. */
  report?: Report | null
  onCloseReport?: () => void
  computer?: ComputerParts
  /** Leaving now loses text while this is not null. */
  onSaveProblem?: (problem: SaveProblem | null) => void
}

/** The window of one project. Fills its parent. */
export function ProjectWindow(props: ProjectWindowProps) {
  const { home, id, engines, connectLatexServer, onAllProjects } = props
  const server = "client" in home ? home : null
  /** Counts how often this was opened again. */
  const [round, setRound] = useState(0)
  const reopen = useCallback(() => setRound((round) => round + 1), [])
  const [opened, setOpened] = useState<Awaited<
    ReturnType<typeof openWorkbench>
  > | null>(null)

  const shellEscape = props.computer?.shellEscape ?? false
  // Changing it does not open the project again: `OpenProject` passes it on.
  const open = useEffectEvent(() =>
    openWorkbench(home, id, engines, {
      connectLatexServer,
      shellEscape,
      typstPackagesUrl: props.typstPackagesUrl,
    })
  )

  useEffect(() => {
    let isGone = false
    let close = () => {}
    open()
      .catch((error: unknown) => {
        console.error("The project could not be opened:", error)
        return { ok: false, problem: { type: "storage", error } } as const
      })
      .then((result) => {
        if (result.ok) close = () => void result.workbench.close()
        if (isGone) close()
        else setOpened(result)
      }, console.error)
    return () => {
      isGone = true
      close()
      setOpened(null)
    }
  }, [home, id, engines, round])

  if (!opened) return <OpeningProject />
  if (!opened.ok) {
    return (
      <ProblemPage
        problem={opened.problem}
        server={server}
        onAllProjects={onAllProjects}
        onReopen={reopen}
      />
    )
  }
  const { workbench } = opened
  const { sync } = workbench
  return server && sync ? (
    <ServerProject
      {...props}
      workbench={workbench}
      server={server}
      sync={sync}
      onReopen={reopen}
    />
  ) : (
    <OpenProject {...props} workbench={workbench} />
  )
}

/** What a project on a server has besides: sharing, and losing it. */
function ServerProject({
  server,
  sync,
  onReopen,
  ...props
}: ProjectWindowProps & {
  workbench: Workbench
  server: ServerHome
  sync: ServerSync
  onReopen: () => void
}) {
  const text = useText()
  const { workbench, onAllProjects } = props
  const { id } = workbench
  const state = useStore(sync)
  const [problem, setProblem] = useState<string | null>(null)
  const refresh = useCallback(
    () => void sync.refresh().catch(console.warn),
    [sync]
  )
  const access = useProjectAccess({
    onChange: refresh,
    onProblem: setProblem,
  })
  useEffect(() => {
    // Someone else can have given it another name.
    addEventListener("focus", refresh)
    return () => removeEventListener("focus", refresh)
  }, [refresh])

  const { name, role } = state
  const isGone = isLost(state)
  // Without its copy, the window opens again with what the server has.
  const mustReopen = state.isDeleted && !isGone
  useEffect(() => {
    if (mustReopen) onReopen()
  }, [mustReopen, onReopen])

  if (isGone) {
    return (
      <LostProject
        sync={sync}
        problem={problem}
        onDownload={() => {
          const { document, storage } = workbench
          exportProject(document.project, storage, sync.getWaiting()).then(
            ({ zip, problems }) => {
              saveFile(`${fileNameOf(name)}.zip`, zip, "application/zip")
              const paths = problems.map(({ path }) => path).join(", ")
              setProblem(paths && `${text.incompleteCopyDetail} ${paths}`)
            },
            (error: unknown) => {
              console.error(error)
              setProblem(text.somethingFailed)
            }
          )
        }}
        onAllProjects={onAllProjects}
      />
    )
  }
  return (
    <>
      <OpenProject
        {...props}
        historyKey={state.end === "signed-out" ? "signed-out" : role}
        isReadOnly={state.isReadOnly}
        connection={<SyncStatus workbench={workbench} sync={sync} />}
        onShare={
          can(role, "manage")
            ? () =>
                access.share({
                  id,
                  name,
                  role,
                  access: {
                    client: server.client,
                    origin: server.origin,
                    account: server.copies.account,
                  },
                })
            : undefined
        }
        notice={(download) => (
          <>
            <SyncNotice
              workbench={workbench}
              sync={sync}
              onDownload={download}
            />
            {problem && (
              <ReportBar
                report={{ title: text.somethingFailed, detail: problem }}
                onClose={() => setProblem(null)}
              />
            )}
          </>
        )}
      />
      {access.dialogs}
    </>
  )
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
const buildShortcut = isMac
  ? { keys: "Meta+S", label: "⌘S" }
  : { keys: "Control+S", label: "Ctrl+S" }

function OpenProject({
  home,
  workbench,
  onAllProjects,
  app,
  accountMenu,
  place,
  report: shellReport,
  onCloseReport,
  onSaveProblem,
  computer,
  historyKey,
  isReadOnly = false,
  connection,
  onShare,
  notice,
}: ProjectWindowProps & {
  workbench: Workbench
  /** Then nothing here offers a change. */
  isReadOnly?: boolean
  historyKey?: string
  connection?: ReactNode
  onShare?: () => void
  notice?: (download: () => void) => ReactNode
}) {
  const text = useText()
  const { document: session, compile, files, storage, engines } = workbench
  const { project } = session
  const view = useSyncExternalStore(
    useCallback((listener) => project.onChange(listener), [project]),
    () => project.view
  )
  const open = useStore(files)
  const state = useStore(compile)
  const build = useBuildState(state)
  const name = useProjectName(workbench)
  const saveProblem = useSaveProblem(
    useSyncExternalStore(session.subscribe, session.getSaveProblem),
    workbench.sync
  )
  const canLose = saveProblem === "on-server" ? null : saveProblem
  useEffect(() => {
    onSaveProblem?.(canLose)
    return () => onSaveProblem?.(null)
  }, [onSaveProblem, canLose])

  const [report, setReport] = useState<Report | null>(null)
  const fileActions = useFileActions(workbench, setReport, isReadOnly)
  const { actions: allActions, dialogs } = fileActions
  const actions = isReadOnly ? undefined : allActions
  const onNewFile =
    actions && (() => actions.onNewFile(fileActions.selectedFolder()))
  const onAddFiles = actions && (() => actions.onAddFiles(""))
  const pdf = usePdf(compile, name)
  const hasPages = usePreviewValue(
    compile.preview,
    ({ pageCount }) => pageCount > 0
  )
  const settings = useDialog<true>()
  const showSettings = isReadOnly ? undefined : () => settings.show(true)
  const [layout] = useState(() => {
    const isPhone = matchMedia("(max-width: 40rem)").matches
    return isPhone
      ? { view: "preview" as const, ...readLayout() }
      : readLayout()
  })

  const [historyOpen, setHistoryOpen] = useState(false)
  /** Whoever opened the history knows who changed something. */
  const [changesSeen, setChangesSeen] = useState(false)
  const naming = useDialog<true>()
  const server = "client" in home ? home : undefined
  const pickRef = useRef(() => {})
  const showHistory = useCallback(() => {
    setChangesSeen(true)
    setHistoryOpen(true)
  }, [])
  const closeHistory = () => {
    setHistoryOpen(false)
    requestAnimationFrame(() => focusUnlessTouch(files))
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "h" ||
        !event.shiftKey ||
        event.altKey ||
        !(isMac ? event.metaKey : event.ctrlKey)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      // Monaco's search is one too, and stays in the page when it is closed.
      const isBusy = document.querySelector(
        '[role="dialog"]:not(.monaco-editor *)'
      )
      if (!isBusy) showHistory()
    }
    addEventListener("keydown", shortcut, true)
    return () => removeEventListener("keydown", shortcut, true)
  }, [showHistory])
  useBuildShortcut(() => {
    if (!historyOpen) compile.build()
  })

  const { shellEscape = false, follow } = computer ?? {}
  useEffect(() => compile.setShellEscape(shellEscape), [compile, shellEscape])
  useEffect(
    () =>
      follow?.({
        document: session,
        storage,
        focusEditor: () => focusUnlessTouch(files),
      }),
    [follow, session, storage, files]
  )
  const { compilerChecks = 0 } = computer ?? {}
  useEffect(() => {
    if (compilerChecks > 0) compile.lookForEngines()
  }, [compile, compilerChecks])

  const chooseEngine = (key: string | null) => {
    const engine = key === null ? null : refOfKey(key)
    workbench.memory.set({ engine })
    compile.setOverride(engine)
  }
  const { target } = view
  const { engine: remembered } = workbench.memory.state
  const downloadProject = async () => {
    setReport(null)
    try {
      const { zip, problems } = await exportProject(
        project,
        storage,
        workbench.sync?.getWaiting()
      )
      saveFile(`${fileNameOf(name)}.zip`, zip, "application/zip")
      if (problems.length > 0) {
        setReport({
          title: text.incompleteCopy,
          detail: `${text.incompleteCopyDetail} ${problems.map(({ path }) => path).join(", ")}`,
        })
      }
    } catch (error) {
      console.error("The project could not be exported:", error)
      setReport({ title: text.somethingFailed })
    }
  }

  const problems = useProblems(workbench)
  const notArrived = workbench.sync
    ? state.fileProblems.flatMap(({ path, problem }) =>
        problem === "missing" ? [path] : []
      )
    : []
  const isOnline = useIsOnline(workbench.sync)
  const changes = useChangesSince(
    server && isOnline && !changesSeen && !isReadOnly ? server : null,
    workbench
  )
  const people = usePeople(workbench)
  const goToPerson = ({ id, file }: Person) => {
    const caret = workbench.people?.caretOf(id)
    if (caret) files.jumpTo(caret)
    else if (file) files.open(file.id as FileId)
  }
  const active = open.files.find(({ id }) => id === open.activeId)
  const activeFile = active && project.file(active.id)
  const canFormatActive =
    activeFile?.kind === "text" &&
    !active?.isDeleted &&
    canFormat(activeFile.path)
  const { choice } = state
  const canDownloadPdf =
    hasPages && !pdf.isMaking && !state.problem && Boolean(choice?.chosen)

  return (
    <>
      <div
        className="h-full"
        inert={historyOpen}
        style={historyOpen ? { visibility: "hidden" } : undefined}
      >
        <EditorFrame
          defaultLayout={layout}
          onLayoutChange={writeLayout}
          topBar={
            <TopBar
              onAllProjects={onAllProjects}
              projectName={name}
              place={place}
              badge={isReadOnly && <ReadOnlyBadge />}
              status={
                <>
                  {connection}
                  {pdf.isMaking && <MakingPdf />}
                </>
              }
              people={
                people.length > 0 && (
                  <Collaborators people={people} onChoose={goToPerson} />
                )
              }
              onShare={onShare}
              history={<HistoryButton changes={changes} onOpen={showHistory} />}
              build={
                <BuildButton
                  stage={build.stage}
                  shortcut={buildShortcut}
                  onBuild={() => compile.build()}
                  onStop={compile.stop}
                />
              }
              engine={
                target &&
                (choice ? (
                  <EnginePicker
                    engines={engineOptions(engines, choice, text)}
                    activeId={choice.chosen && keyOf(refOf(choice.chosen))}
                    choice={remembered && keyOf(remembered)}
                    target={targetName(target)}
                    onChoose={chooseEngine}
                    onSettings={showSettings}
                    onComputerSettings={app.onComputerSettings}
                  />
                ) : (
                  !state.problem && <EnginePickerPlace />
                ))
              }
              account={accountMenu}
              app={app}
              file={{
                onNameVersion: isReadOnly ? undefined : () => naming.show(true),
                onNewFile,
                onAddFiles,
                onFormatFile: isReadOnly
                  ? undefined
                  : canFormatActive
                    ? files.format
                    : null,
                formatKeys: isMac ? "⇧⌥F" : "Shift+Alt+F",
                onDownloadPdf: canDownloadPdf ? pdf.download : null,
                onDownloadProject: () => void downloadProject(),
                onSettings: showSettings,
                onOpenFolder: computer?.onOpenFolder,
                onAllProjects,
              }}
            />
          }
          notice={
            <>
              {saveProblem && (
                <NotSaved
                  reason={saveProblem}
                  onDownload={() => void downloadProject()}
                  onRetry={() => void session.save()}
                />
              )}
              {notice?.(() => void downloadProject())}
              {computer?.notice}
              {pdf.notice}
              {report && (
                <ReportBar report={report} onClose={() => setReport(null)} />
              )}
              {shellReport && (
                <ReportBar report={shellReport} onClose={onCloseReport} />
              )}
            </>
          }
          files={
            <FilesPanel
              files={view.files}
              activeId={open.activeId}
              mainId={view.main?.id}
              people={people}
              expandedFolders={open.expandedFolders}
              onExpandedFoldersChange={files.setExpandedFolders}
              onOpen={(id) => {
                files.open(id as FileId)
                focusUnlessTouch(files)
              }}
              onSelect={fileActions.select}
              naming={fileActions.naming}
              actions={actions}
              onNewFile={onNewFile}
              onAddFiles={onAddFiles}
            />
          }
          editor={
            <FileTabs
              files={open.files}
              activeId={open.activeId}
              onActiveChange={(id) => {
                files.open(id as FileId)
                focusUnlessTouch(files)
              }}
              onClose={(id) => files.close(id as FileId)}
              empty={
                view.files.length > 0 ? (
                  <NoFileOpen />
                ) : (
                  <EmptyProject onNewFile={onNewFile} onAddFiles={onAddFiles} />
                )
              }
            >
              {activeFile?.kind === "binary" ? (
                <BinaryView
                  file={activeFile}
                  blobs={storage.blobs}
                  sync={workbench.sync}
                />
              ) : (
                <div className="flex h-full flex-col">
                  {active?.isDeleted && (
                    <div className="p-2">
                      <FileDeleted
                        name={baseName(active.path)}
                        onAddAgain={
                          isReadOnly
                            ? undefined
                            : () => {
                                const problem = files.addAgain(active.id)
                                if (problem) {
                                  setReport({
                                    title: text.filesNotAdded,
                                    detail: describeProblem(problem, text),
                                  })
                                }
                              }
                        }
                        onCloseFile={() => files.close(active.id)}
                      />
                    </div>
                  )}
                  <EditorBox files={files} />
                </div>
              )}
            </FileTabs>
          }
          problems={
            <ProblemsPanel
              problems={problems}
              trouble={build.trouble}
              onOpen={({ file, range }) => {
                if (file?.in !== "project") return
                const { line = 1, column } = range ?? {}
                files.jumpTo({ path: file.path, line, column })
              }}
            />
          }
          preview={
            <>
              <FrameFollower workbench={workbench} pickRef={pickRef} />
              <PreviewSide
                compile={compile}
                engines={engines}
                target={target}
                onChooseEngine={chooseEngine}
                onSettings={showSettings}
                system={computer?.system}
                onComputerSettings={app.onComputerSettings}
                notArrived={notArrived}
                isOnline={isOnline}
                onDownload={pdf.download}
                canDownload={canDownloadPdf}
              />
            </>
          }
        />
      </div>
      {historyOpen && (
        <div className="absolute inset-0 bg-sidebar">
          <ProjectHistoryWindow
            key={historyKey}
            workbench={workbench}
            server={server}
            projectName={name}
            online={!server || isOnline}
            access={isReadOnly ? "read" : "edit"}
            onClose={closeHistory}
            onOpenFile={(id, line) => {
              const file = project.file(id)
              closeHistory()
              if (!file) return
              pickRef.current()
              if (line && file.kind === "text")
                files.jumpTo({ path: file.path, line, column: 1 })
              else files.open(id)
            }}
          />
        </div>
      )}
      {!isReadOnly && (
        <NameVersionDialog
          open={naming.open}
          onClose={naming.close}
          onSave={async (name) => {
            const problem = await versionAction(
              () => nameVersion(workbench, server?.client, name, null),
              text.notDone
            )
            if (!problem) naming.close()
            return problem
          }}
        />
      )}
      {!isReadOnly && dialogs}
      {pdf.dialog}
      <SettingsDialog
        open={settings.open && !isReadOnly}
        settings={{ mainId: view.main?.id ?? null, target }}
        files={view.files.filter(({ path }) => isDocument(path))}
        versions={targetVersions}
        onSave={({ mainId, target }) => {
          project.doc.transact(() => {
            if (mainId) project.setMain(mainId as FileId)
            if (target) project.setTarget(target)
          })
          settings.close()
        }}
        onClose={settings.close}
      />
    </>
  )
}

function ReportBar({
  report,
  onClose,
}: {
  report: Report
  onClose?: () => void
}) {
  return (
    <Message
      layout="bar"
      icon={<TriangleAlertIcon className="text-warning!" />}
      title={report.title}
      detail={report.detail}
      onClose={onClose}
    />
  )
}

/** On a touch screen, the keyboard would cover half of the text. */
function focusUnlessTouch(files: OpenFiles) {
  if (!matchMedia("(pointer: coarse)").matches) files.focus()
}

/** The place of the editor, which moves with it and is loaded by it. */
function EditorBox({ files }: { files: OpenFiles }) {
  const box = useRef<HTMLDivElement>(null)
  const { editor, editorFailed } = useStore(files)
  useEffect(() => {
    // In a phone's preview, the box is there and has no width.
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) void files.load()
    })
    if (!editorFailed) observer.observe(box.current!)
    return () => observer.disconnect()
  }, [files, editorFailed])
  useEffect(() => {
    if (!editor) return
    box.current!.append(editor.element)
    return () => editor.element.remove()
  }, [editor])
  return (
    <div ref={box} className="min-h-0 flex-1">
      {editorFailed && <EditorNotLoaded onRetry={() => void files.load()} />}
    </div>
  )
}

/** Brings what someone asked for into view, also when a panel hides it. */
function FrameFollower({
  workbench,
  pickRef,
}: {
  workbench: Workbench
  pickRef: { current: () => void }
}) {
  const frame = useFrame()
  useEffect(() => {
    pickRef.current = () => frame?.filePicked()
  }, [frame, pickRef])
  useEffect(
    () => workbench.onShowPreview(() => frame?.showPreview()),
    [workbench, frame]
  )

  const { files, activeId } = useStore(workbench.files)
  const known = useRef(files)
  useEffect(() => {
    const isNew = !known.current.some(({ id }) => id === activeId)
    known.current = files
    // Such as one just created, while the files lie over the editor.
    if (activeId && isNew) frame?.filePicked()
  }, [files, activeId, frame])
  return null
}

function useBuildShortcut(build: () => void) {
  const latest = useRef(build)
  useEffect(() => void (latest.current = build))
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const { key, altKey, shiftKey, ctrlKey, metaKey } = event
      if (key.toLowerCase() !== "s" || altKey || shiftKey) return
      if (!(isMac ? metaKey : ctrlKey)) return
      event.preventDefault()
      latest.current()
    }
    addEventListener("keydown", onKeyDown)
    return () => removeEventListener("keydown", onKeyDown)
  }, [])
}

/** Also the title of the browser's tab. */
function useProjectName({ storage, id }: Workbench): string {
  const [name, setName] = useState("")
  useEffect(() => {
    let isGone = false
    const read = () =>
      storage.projects.get(id).then((record) => {
        if (record && !isGone) setName(record.name)
      }, console.warn)
    void read()
    const stop = onProjectsChanged(() => void read())
    return () => {
      isGone = true
      stop()
    }
  }, [storage, id])
  useEffect(() => {
    if (!name) return
    const before = document.title
    document.title = `${name} – unitex`
    return () => void (document.title = before)
  }, [name])
  return name
}

/** What the build reported, and what is wrong with the project itself. */
function useProblems({ compile, sync, document: { project } }: Workbench) {
  const text = useText()
  const { live, fileProblems } = useStore(compile)
  const reported = live?.diagnostics.items
  const { files, problems } = project.view
  return useMemo(() => {
    const about = (
      path: (typeof files)[number]["path"],
      message: string
    ): Diagnostic => ({
      severity: "warning",
      message,
      file: { in: "project", path },
      range: null,
      hints: [],
    })
    const missing = fileProblems.flatMap(({ path, problem }) =>
      problem === "wrong-size"
        ? []
        : [about(path, sync ? text.notArrived([path]) : text.textMissing(path))]
    )
    const clashing = problems.flatMap((problem) => {
      if (problem.type !== "clash") return []
      const file = files.find(({ id }) => id === problem.file)
      return file ? [about(file.path, text.sharedPath(problem.stored))] : []
    })
    return [...(reported ?? []), ...missing, ...clashing]
  }, [reported, fileProblems, files, problems, sync, text])
}
