import {
  BuildStatus,
  Collaborators,
  ConnectionStatus,
  EditorFrame,
  EnginePicker,
  type EngineOption,
  FilesPanel,
  FileTabs,
  IconButton,
  NoFileOpen,
  PreviewPanel,
  ProblemsPanel,
  type ProjectFile,
  TopBar,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import { ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { type CSSProperties, type ReactNode, useState } from "react"

import * as data from "./data.ts"
import { EditorBox, SampleDiff, useSampleEditor } from "./editor.tsx"
import { SamplePages } from "./placeholders.tsx"
import type { SampleState } from "./states.tsx"

const ignore = () => {}

export function SampleWindow({
  state,
  menu,
}: {
  state: SampleState
  menu: ReactNode
}) {
  const {
    files = data.files,
    problems = data.warnings,
    engines = data.engines as readonly EngineOption[],
    connection = "online",
    build = { state: "done", errors: 0, warnings: 2 },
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
  const [zoom, setZoom] = useState(100)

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
        defaultProblemsOpen={state.problemsOpen}
        defaultView={state.view}
        topBar={
          <TopBar
            projectName={data.projectName}
            connection={<ConnectionStatus connection={connection} />}
            status={<BuildStatus build={build} />}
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
              />
            }
            onShare={ignore}
            menu={menu}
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
        problems={<ProblemsPanel problems={problems} onOpen={openProblem} />}
        preview={
          <PreviewPanel
            notice={noticeOpen && state.notice?.(() => setNoticeOpen(false))}
            toolbar={
              !state.previewMessage && (
                <>
                  <span className="px-2 text-sm text-muted-foreground tabular-nums">
                    3 / 12
                  </span>
                  <IconButton
                    label="Zoom out"
                    onClick={() => setZoom(Math.max(50, zoom - 25))}
                  >
                    <ZoomOutIcon />
                  </IconButton>
                  <span className="w-11 text-center text-sm text-muted-foreground tabular-nums">
                    {zoom}%
                  </span>
                  <IconButton
                    label="Zoom in"
                    onClick={() => setZoom(Math.min(300, zoom + 25))}
                  >
                    <ZoomInIcon />
                  </IconButton>
                </>
              )
            }
          >
            {state.previewMessage ?? <SamplePages zoom={zoom} />}
          </PreviewPanel>
        }
      />
    </div>
  )
}
