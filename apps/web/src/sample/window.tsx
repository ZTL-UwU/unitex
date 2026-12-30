import {
  type AppCommands,
  BuildButton,
  Collaborators,
  ConnectionStatus,
  EditorFrame,
  EnginePicker,
  type EngineOption,
  FilesPanel,
  HistoryButton,
  FileTabs,
  NoFileOpen,
  PreviewPanel,
  ProblemsPanel,
  type ProjectFile,
  TopBar,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { PreviewControls, PreviewNotice, PreviewPages } from "@unitex/preview"
import { type CSSProperties, useState } from "react"

import * as data from "./data.ts"
import { EditorBox, SampleDiff, useSampleEditor } from "./editor.tsx"
import { sampleCompiler } from "./preview.ts"
import type { SampleState } from "./states.tsx"

const ignore = () => {}

export function SampleWindow({
  state,
  app,
}: {
  state: SampleState
  app: AppCommands
}) {
  const {
    files = data.files,
    problems = data.warnings,
    engines = data.engines as readonly EngineOption[],
    connection = "online",
    stage = null,
    trouble = null,
    titleBar,
  } = state
  const [open, setOpen] = useState<readonly ProjectFile[]>(
    state.openFiles ?? data.openFiles
  )
  const [activeId, setActiveId] = useState(
    state.activeId === undefined ? "chapters/methods.tex" : state.activeId
  )
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    new Set(state.expanded ?? ["chapters"])
  )
  const [choice, setChoice] = useState<string | null>(null)
  const [noticeOpen, setNoticeOpen] = useState(true)

  const { preview } = sampleCompiler(state.preview)

  const { editor, jumpTo } = useSampleEditor({
    files: open,
    activeId,
    problems,
  })

  const openFile = (id: string) => {
    const file = files.find((file) => file.id === id)
    if (!file) return
    if (!open.includes(file)) setOpen([...open, file])
    setActiveId(id)
  }
  const openProblem = ({ file, range }: Diagnostic) => {
    if (file?.in !== "project") return
    openFile(file.path)
    const { path } = file
    const found = files.find((file) => file.path === path)
    if (found && range) {
      jumpTo(found, { path, line: range.line, column: range.column })
    }
  }
  const closeFile = (id: string) => {
    const index = open.findIndex((file) => file.id === id)
    const rest = open.filter((file) => file.id !== id)
    setOpen(rest)
    if (id === activeId) {
      setActiveId((rest[index] ?? rest[index - 1])?.id ?? null)
    }
  }

  return (
    <div
      className="h-svh"
      style={
        titleBar &&
        ({
          "--titlebar-start": titleBar.start,
          "--titlebar-end": titleBar.end,
        } as CSSProperties)
      }
    >
      <EditorFrame
        defaultLayout={{
          problemsOpen: state.problemsOpen ?? false,
          view: state.view ?? "split",
        }}
        topBar={
          <TopBar
            projectName={data.projectName}
            status={<ConnectionStatus connection={connection} />}
            build={
              <BuildButton
                stage={stage}
                shortcut={{ keys: "Control+S", label: "Ctrl+S" }}
                onBuild={ignore}
                onStop={ignore}
              />
            }
            engine={
              <EnginePicker
                engines={engines}
                activeId={choice ?? state.activeEngine ?? "texyon"}
                choice={choice}
                target={state.target ?? data.target}
                onChoose={setChoice}
              />
            }
            people={
              <Collaborators
                people={connection === "online" ? data.people : []}
                onChoose={({ file }) => file && openFile(file.id)}
              />
            }
            onShare={ignore}
            history={<HistoryButton onOpen={ignore} />}
            app={app}
            file={{
              onNewFile: ignore,
              onAddFiles: ignore,
              onDownloadPdf: state.previewMessage ? null : ignore,
              onDownloadProject: ignore,
              onSettings: ignore,
              onAllProjects: ignore,
            }}
          />
        }
        files={
          <FilesPanel
            files={files}
            activeId={activeId}
            mainId={state.mainId ?? "main.tex"}
            expandedFolders={expanded}
            onExpandedFoldersChange={setExpanded}
            onOpen={openFile}
            onNewFile={ignore}
            onAddFiles={ignore}
          />
        }
        editor={
          <FileTabs
            files={open}
            activeId={activeId}
            onActiveChange={setActiveId}
            onClose={closeFile}
            empty={state.editorMessage ?? <NoFileOpen />}
          >
            {state.diff ? <SampleDiff /> : <EditorBox editor={editor} />}
          </FileTabs>
        }
        problems={
          <ProblemsPanel
            problems={problems}
            trouble={trouble}
            onOpen={openProblem}
          />
        }
        preview={
          <PreviewPanel
            notice={
              state.notice ? (
                noticeOpen && state.notice(() => setNoticeOpen(false))
              ) : (
                <PreviewNotice preview={preview} onDownload={ignore} />
              )
            }
            controls={
              <PreviewControls
                preview={preview}
                hidden={Boolean(state.previewMessage)}
                onDownload={state.previewMessage ? null : ignore}
              />
            }
          >
            {state.previewMessage ?? <PreviewPages preview={preview} />}
          </PreviewPanel>
        }
      />
      {state.dialog}
    </div>
  )
}
