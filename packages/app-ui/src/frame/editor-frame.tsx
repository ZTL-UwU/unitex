import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@unitex/ui/components/resizable"
import { Sheet, SheetContent, SheetTitle } from "@unitex/ui/components/sheet"
import { cn } from "@unitex/ui/lib/utils"
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import type {
  GroupImperativeHandle,
  Layout,
  PanelImperativeHandle,
} from "react-resizable-panels"

import { useText } from "../text.ts"
import { type Frame, FrameContext, type FrameView } from "./frame-context.ts"
import { useRegionFocus } from "./region-focus.ts"
import { useFrameSize } from "./use-frame-size.ts"

/** Height of the problems panel when closed: its header stays visible. */
const PROBLEMS_CLOSED = 36

const separator =
  "z-10 transition-colors hover:bg-ring focus-visible:bg-ring focus-visible:ring-2 data-[separator=active]:bg-ring"

/** A landmark that F6 can reach. `inert` while it has no size. */
function Region({
  as: Tag = "section",
  label,
  hidden,
  children,
}: {
  as?: "section" | "main" | "nav"
  label: string
  hidden?: boolean
  children: ReactNode
}) {
  return (
    <Tag
      data-region
      aria-label={label}
      tabIndex={-1}
      inert={hidden}
      className="relative h-full overflow-hidden outline-none focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:z-20 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
    >
      {children}
    </Tag>
  )
}

/**
 * The window of an open project. It fills its parent, and each slot fills a
 * panel that has a fixed size and does not scroll, so the content scrolls.
 *
 * Slots stay mounted when panels close, when the view changes and when the
 * window gets narrower. The one exception is `files`, which moves between a
 * panel and a sheet, so its state is kept outside: see `FileTree`.
 */
export function EditorFrame({
  topBar,
  files,
  editor,
  problems,
  preview,
  defaultView = "split",
  defaultProblemsOpen = false,
}: {
  topBar: ReactNode
  files: ReactNode
  /** `FileTabs` with the editor in it. */
  editor: ReactNode
  /** `ProblemsPanel`. */
  problems: ReactNode
  /** `PreviewPanel` with the viewer in it. */
  preview: ReactNode
  defaultView?: FrameView
  defaultProblemsOpen?: boolean
}) {
  const text = useText()
  const size = useFrameSize()
  const wide = size === "wide"
  // In a narrow window one of the two has all the space, however small.
  const minWidth = size === "narrow" ? 0 : 280
  const regionFocus = useRegionFocus()

  const [filesDocked, setFilesDocked] = useState(true)
  const [filesInSheet, setFilesInSheet] = useState(false)
  const [problemsOpen, setProblemsOpen] = useState(defaultProblemsOpen)
  const [chosenView, setView] = useState(defaultView)
  const view =
    size === "narrow" && chosenView === "split" ? "editor" : chosenView

  const columns = useRef<GroupImperativeHandle>(null)
  const filesPanel = useRef<PanelImperativeHandle>(null)
  const problemsPanel = useRef<PanelImperativeHandle>(null)
  /** The editor's share of the space it splits with the preview. */
  const editorShare = useRef(0.5)

  // The state above decides, and these effects apply it to the panels. Dragging
  // a separator goes the other way, in the onLayoutChanged handlers below.
  // All panels stay in the group at every window size: the group refuses a
  // layout for other panels than it knows, and learns of changes too late.
  const filesShown = wide && filesDocked
  useEffect(() => {
    if (filesShown) filesPanel.current?.expand()
    else filesPanel.current?.collapse()
  }, [filesShown])

  useEffect(() => {
    if (problemsOpen) problemsPanel.current?.expand()
    else problemsPanel.current?.collapse()
  }, [problemsOpen])

  useEffect(() => {
    const group = columns.current
    if (!group) return
    const taken = group.getLayout().files ?? 0
    const share = { editor: 1, split: editorShare.current, preview: 0 }[view]
    group.setLayout({
      files: taken,
      editor: (100 - taken) * share,
      preview: (100 - taken) * (1 - share),
    })
  }, [view, filesShown])

  const onColumnsChanged = (layout: Layout, byUser: boolean) => {
    if (!byUser) return
    const {
      files: filesSize = 0,
      editor: left = 0,
      preview: right = 0,
    } = layout
    if (wide) setFilesDocked(filesSize > 0)
    if (left > 0 && right > 0) editorShare.current = left / (left + right)
    setView(left === 0 ? "preview" : right === 0 ? "editor" : "split")
  }

  const toggleFiles = useCallback(() => {
    if (wide) setFilesDocked((open) => !open)
    else setFilesInSheet((open) => !open)
  }, [wide])

  const frame = useMemo<Frame>(
    () => ({
      size,
      filesOpen: wide ? filesDocked : filesInSheet,
      toggleFiles,
      filePicked: () => {
        setFilesInSheet(false)
        if (view === "preview") setView("split")
      },
      problemsOpen,
      setProblemsOpen,
      showProblems: () => {
        setProblemsOpen(true)
        if (view === "preview") setView("split")
      },
      view,
      setView,
    }),
    [size, wide, filesDocked, filesInSheet, toggleFiles, problemsOpen, view]
  )

  return (
    <FrameContext value={frame}>
      <div
        className="flex h-full min-h-0 flex-col bg-background"
        {...regionFocus}
      >
        {topBar}
        <ResizablePanelGroup
          groupRef={columns as Ref<GroupImperativeHandle>}
          className="min-h-0 flex-1"
          onLayoutChanged={(layout, { isUserInteraction }) =>
            onColumnsChanged(layout, isUserInteraction)
          }
        >
          <ResizablePanel
            id="files"
            panelRef={filesPanel}
            collapsible
            defaultSize={232}
            minSize={160}
            maxSize="40%"
            groupResizeBehavior="preserve-pixel-size"
          >
            {wide && (
              <Region as="nav" label={text.files} hidden={!filesDocked}>
                {files}
              </Region>
            )}
          </ResizablePanel>
          <ResizableHandle
            id="files-handle"
            aria-label={text.resizeFiles}
            disabled={!wide}
            className={cn(separator, !filesDocked && "w-0", !wide && "hidden")}
          />

          <ResizablePanel id="editor" collapsible minSize={minWidth}>
            <ResizablePanelGroup
              orientation="vertical"
              onLayoutChanged={(_, { isUserInteraction }) => {
                if (!isUserInteraction) return
                setProblemsOpen(!problemsPanel.current?.isCollapsed())
              }}
            >
              <ResizablePanel id="text" minSize={96}>
                <Region
                  as="main"
                  label={text.editor}
                  hidden={view === "preview"}
                >
                  {editor}
                </Region>
              </ResizablePanel>
              <ResizableHandle
                id="problems-handle"
                aria-label={text.resizeProblems}
                className={separator}
              />
              <ResizablePanel
                id="problems"
                panelRef={problemsPanel}
                collapsible
                collapsedSize={PROBLEMS_CLOSED}
                defaultSize={defaultProblemsOpen ? "28%" : PROBLEMS_CLOSED}
                minSize={112}
                groupResizeBehavior="preserve-pixel-size"
              >
                <Region label={text.problems} hidden={view === "preview"}>
                  {problems}
                </Region>
              </ResizablePanel>
            </ResizablePanelGroup>
          </ResizablePanel>

          <ResizableHandle
            id="preview-handle"
            aria-label={text.resizePreview}
            disabled={size === "narrow"}
            className={cn(separator, size === "narrow" && "hidden")}
          />
          <ResizablePanel id="preview" collapsible minSize={minWidth}>
            <Region label={text.preview} hidden={view === "editor"}>
              {preview}
            </Region>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      <Sheet
        open={!wide && filesInSheet}
        onOpenChange={(open) => setFilesInSheet(open)}
      >
        <SheetContent
          side="left"
          showCloseButton={false}
          className="w-72! max-w-[85%] pt-(--titlebar-height,env(titlebar-area-height,0px))"
        >
          <SheetTitle className="sr-only">{text.files}</SheetTitle>
          {files}
        </SheetContent>
      </Sheet>
    </FrameContext>
  )
}
