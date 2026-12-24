import {
  BuildButton,
  BuildStatus,
  CannotOpen,
  EditorFrame,
  EditorNotLoaded,
  EmptyProject,
  EnginePicker,
  FileDeleted,
  FilesPanel,
  FileTabs,
  Message,
  MoreMenu,
  NoFileOpen,
  NotSaved,
  OpeningProject,
  ProblemsPanel,
  SettingsDialog,
  targetName,
  TopBar,
  useDialog,
  useFrame,
  useText,
  describeProblem,
  baseName,
  type MenuItem,
  type OpenProblemKind,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { DownloadButton } from "@unitex/preview"
import type { FileId, ProjectId, ProjectStorage } from "@unitex/project-model"
import { DownloadIcon, Settings2Icon, TriangleAlertIcon } from "lucide-react"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

import type { AvailableEngine } from "../compile-session.ts"
import { fileNameOf, saveFile } from "../device-files.ts"
import { readLayout, writeLayout } from "../device-state.ts"
import type { OpenDocumentProblem, SaveProblem } from "../document-session.ts"
import type { OpenFiles } from "../open-files.ts"
import { exportProject, onProjectsChanged } from "../projects.ts"
import { useStore } from "../store.ts"
import { targetVersions } from "../templates.ts"
import { openWorkbench, type Workbench } from "../workbench.ts"
import { BinaryView } from "./binary-view.tsx"
import { useBuildState } from "./build-state.ts"
import { engineOptions, keyOf, refOf, refOfKey } from "./engine-options.ts"
import { PreviewSide } from "./preview-side.tsx"
import { isDocument, useFileActions, type Report } from "./use-file-actions.tsx"
import { usePdf } from "./use-pdf.tsx"

export interface ProjectWindowProps {
  storage: ProjectStorage
  id: ProjectId
  /** Of this machine. Keep the same list while the window is open. */
  engines: readonly AvailableEngine[]
  onAllProjects: () => void
  /** What the shell adds to the menu. */
  menuItems?: readonly MenuItem[]
  /** `ThemeMenu`. */
  themeMenu?: ReactNode
  /** Leaving now loses text while this is not null. */
  onSaveProblem?: (problem: SaveProblem | null) => void
}

/** The window of one project. Fills its parent. */
export function ProjectWindow(props: ProjectWindowProps) {
  const { storage, id, engines, onAllProjects } = props
  const [opened, setOpened] = useState<Awaited<
    ReturnType<typeof openWorkbench>
  > | null>(null)

  useEffect(() => {
    let isGone = false
    let close = () => {}
    openWorkbench(storage, id, engines)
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
  }, [storage, id, engines])

  if (!opened) return <OpeningProject />
  if (!opened.ok) {
    const problem = whyNotOpen(opened.problem)
    return (
      <CannotOpen
        problem={problem}
        onAllProjects={onAllProjects}
        onReload={
          problem === "newer" || problem === "storage"
            ? () => location.reload()
            : undefined
        }
      />
    )
  }
  return <OpenProject {...props} workbench={opened.workbench} />
}

function whyNotOpen({ type }: OpenDocumentProblem): OpenProblemKind {
  switch (type) {
    case "not-found":
    case "storage":
      return type
    case "newer-schema":
      return "newer"
    default:
      return "damaged"
  }
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
const buildShortcut = isMac
  ? { keys: "Meta+S", label: "⌘S" }
  : { keys: "Control+S", label: "Ctrl+S" }

function OpenProject({
  workbench,
  onAllProjects,
  menuItems = [],
  themeMenu,
  onSaveProblem,
}: ProjectWindowProps & { workbench: Workbench }) {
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
  const saveProblem = useSyncExternalStore(
    session.subscribe,
    session.getSaveProblem
  )
  useEffect(() => {
    onSaveProblem?.(saveProblem)
    return () => onSaveProblem?.(null)
  }, [onSaveProblem, saveProblem])

  const [report, setReport] = useState<Report | null>(null)
  const { actions, dialogs } = useFileActions(workbench, setReport)
  const pdf = usePdf(compile, name)
  const settings = useDialog<true>()
  const { show: showSettings } = settings
  const [layout] = useState(() => {
    const isPhone = matchMedia("(max-width: 40rem)").matches
    return isPhone
      ? { view: "preview" as const, ...readLayout() }
      : readLayout()
  })

  useBuildShortcut(() => compile.build())

  const chooseEngine = (key: string | null) => {
    const engine = key === null ? null : refOfKey(key)
    workbench.memory.set({ engine })
    compile.setOverride(engine)
  }
  const downloadProject = async () => {
    try {
      const { zip, problems } = await exportProject(project, storage)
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
  const active = open.files.find(({ id }) => id === open.activeId)
  const activeFile = active && project.file(active.id)
  const { choice } = state
  const { target } = view

  return (
    <>
      <EditorFrame
        defaultLayout={layout}
        onLayoutChange={writeLayout}
        topBar={
          <TopBar
            onAllProjects={onAllProjects}
            projectName={name}
            status={
              <>
                <BuildStatus build={build} />
                <BuildButton
                  shortcut={buildShortcut}
                  onBuild={() => compile.build()}
                />
              </>
            }
            engine={
              choice &&
              target && (
                <EnginePicker
                  engines={engineOptions(engines, choice, text)}
                  activeId={choice.chosen && keyOf(refOf(choice.chosen))}
                  choice={
                    workbench.memory.state.engine &&
                    keyOf(workbench.memory.state.engine)
                  }
                  target={targetName(target)}
                  onChoose={chooseEngine}
                  onSettings={() => showSettings(true)}
                />
              )
            }
            download={
              <DownloadButton
                preview={compile.preview}
                onDownload={pdf.download}
                isMakingPdf={pdf.isMaking}
                disabled={state.problem !== null || !choice?.chosen}
              />
            }
            menu={
              <>
                {themeMenu}
                <MoreMenu
                  label={text.more}
                  items={[
                    {
                      label: text.downloadProject,
                      icon: <DownloadIcon />,
                      onSelect: () => void downloadProject(),
                    },
                    {
                      label: text.projectSettings,
                      icon: <Settings2Icon />,
                      onSelect: () => showSettings(true),
                    },
                    ...menuItems,
                  ]}
                />
              </>
            }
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
        }
        files={
          <FilesPanel
            files={view.files}
            activeId={open.activeId}
            mainId={view.main?.id}
            expandedFolders={open.expandedFolders}
            onExpandedFoldersChange={files.setExpandedFolders}
            onOpen={(id) => {
              files.open(id as FileId)
              focusUnlessTouch(files)
            }}
            actions={actions}
            onNewFile={() => actions.onNewFile("")}
            onAddFiles={() => actions.onAddFiles("")}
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
                <EmptyProject
                  onNewFile={() => actions.onNewFile("")}
                  onAddFiles={() => actions.onAddFiles("")}
                />
              )
            }
          >
            {activeFile?.kind === "binary" ? (
              <BinaryView file={activeFile} blobs={storage.blobs} />
            ) : (
              <div className="flex h-full flex-col">
                {active?.isDeleted && (
                  <div className="p-2">
                    <FileDeleted
                      name={baseName(active.path)}
                      onAddAgain={() => {
                        const problem = files.addAgain(active.id)
                        if (problem) {
                          setReport({
                            title: text.filesNotAdded,
                            detail: describeProblem(problem, text),
                          })
                        }
                      }}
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
            onOpen={({ file, range }) => {
              if (file?.in !== "project") return
              const { line = 1, column } = range ?? {}
              files.jumpTo({ path: file.path, line, column })
            }}
          />
        }
        preview={
          <>
            <FrameFollower workbench={workbench} />
            <PreviewSide
              compile={compile}
              engines={engines}
              target={target}
              onChooseEngine={chooseEngine}
              onSettings={() => showSettings(true)}
              onDownload={pdf.download}
              pdfNotice={pdf.notice}
            />
          </>
        }
      />
      {dialogs}
      {pdf.dialog}
      <SettingsDialog
        open={settings.open}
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
function FrameFollower({ workbench }: { workbench: Workbench }) {
  const frame = useFrame()
  useEffect(
    () =>
      workbench.onShowPreview(() => {
        if (frame?.view !== "editor") return
        frame.setView(frame.size === "narrow" ? "preview" : "split")
      }),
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
function useProblems({ compile, document: { project } }: Workbench) {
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
      problem === "wrong-size" ? [] : [about(path, text.textMissing(path))]
    )
    const clashing = problems.flatMap((problem) => {
      if (problem.type !== "clash") return []
      const file = files.find(({ id }) => id === problem.file)
      return file ? [about(file.path, text.sharedPath(problem.stored))] : []
    })
    return [...(reported ?? []), ...missing, ...clashing]
  }, [reported, fileProblems, files, problems, text])
}
