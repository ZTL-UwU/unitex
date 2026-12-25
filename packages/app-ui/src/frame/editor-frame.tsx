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
  useEffectEvent,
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

/** Height of the problems when closed: its header stays visible. */
const PROBLEMS_CLOSED = 36

/** How the panels are arranged. The app can keep it for the next window. */
export interface FrameLayout {
  view: FrameView
  filesOpen: boolean
  /** In pixels. */
  filesWidth: number
  /** Of the space that the editor and the preview split, from 0 to 1. */
  editorShare: number
  problemsOpen: boolean
  /** In pixels. Null until it was open. */
  problemsHeight: number | null
}

const usualLayout: FrameLayout = {
  view: "split",
  filesOpen: true,
  filesWidth: 232,
  editorShare: 0.5,
  problemsOpen: false,
  problemsHeight: null,
}

/** The line between two parts of the raised panel. */
const line =
  "z-10 transition-colors hover:bg-ring focus-visible:bg-ring focus-visible:ring-2 data-[separator=active]:bg-ring"

/** The gap beside the raised panel. It shows a line only when it is of use. */
const gap =
  "w-2 bg-transparent after:inset-y-3.5 after:w-0.5 after:rounded-full after:transition-colors hover:after:bg-ring/60 focus-visible:ring-0 focus-visible:after:w-1 focus-visible:after:bg-ring data-[separator=active]:after:bg-ring"

/** With the usual 10 px, the handle would cover half of the editor's scroll bar. */
const handleSize = { coarse: 20, fine: 5 }

/** Lets the shadow of the raised panel out. */
const unclipped = { overflow: "visible", minWidth: 0 }

/** A landmark that F6 can reach. `inert` while it has no size. */
function Region({
  as: Tag = "section",
  label,
  hidden,
  className,
  children,
  ref,
}: {
  as?: "section" | "main" | "nav"
  label: string
  hidden?: boolean
  /** The corners of the panel that this one fills, for the mark of the focus. */
  className?: string
  children: ReactNode
  ref?: Ref<HTMLElement>
}) {
  return (
    <Tag
      ref={ref}
      data-region
      aria-label={label}
      tabIndex={-1}
      inert={hidden}
      className={cn(
        "relative h-full overflow-hidden outline-none focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:z-20 focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
        className
      )}
    >
      {children}
    </Tag>
  )
}

/** The editor or the preview, and the problems below one of them. */
function Column({
  children,
  problems,
  problemsOpen,
  problemsHeight,
  onProblemsResized,
}: {
  children: ReactNode
  /** The region of the problems, or null if they are in the other column. */
  problems: ReactNode
  problemsOpen: boolean
  problemsHeight: number | null
  /** By the person. Null if they are closed now. */
  onProblemsResized: (height: number | null) => void
}) {
  const text = useText()
  const panel = useRef<PanelImperativeHandle>(null)
  const height = useEffectEvent(() => problemsHeight)

  useEffect(() => {
    const { current } = panel
    if (!current || current.isCollapsed() !== problemsOpen) return
    const chosen = height()
    if (!problemsOpen) current.collapse()
    else if (chosen) current.resize(chosen)
    else current.expand()
  }, [problemsOpen])

  return (
    <ResizablePanelGroup
      orientation="vertical"
      onLayoutChanged={(_, { isUserInteraction }) => {
        const { current } = panel
        if (!isUserInteraction || !current) return
        onProblemsResized(
          current.isCollapsed() ? null : current.getSize().inPixels
        )
      }}
    >
      <ResizablePanel id="content" minSize={96}>
        {children}
      </ResizablePanel>
      {problems && (
        <>
          <ResizableHandle
            id="problems-handle"
            aria-label={text.resizeProblems}
            className={line}
          />
          <ResizablePanel
            id="problems"
            panelRef={panel}
            collapsible
            collapsedSize={PROBLEMS_CLOSED}
            defaultSize={
              problemsOpen ? (problemsHeight ?? "28%") : PROBLEMS_CLOSED
            }
            minSize={112}
            groupResizeBehavior="preserve-pixel-size"
          >
            {problems}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

/**
 * The window of an open project, laid out like shadcn's inset sidebar: the top
 * bar and the files lie on the window itself. The editor, the problems and the
 * preview share one raised panel, with lines between them.
 *
 * It fills its parent, and each slot fills a panel that has a fixed size and
 * does not scroll, so the content scrolls.
 *
 * Slots stay mounted when panels close, when the view changes and when the
 * window gets narrower. There are two exceptions. `files` moves between a panel
 * and a sheet, so its state is kept outside: see `FileTree`. `problems` are
 * below the editor, or below the preview while that is alone, so that their
 * header is always in view.
 */
export function EditorFrame({
  topBar,
  notice,
  files,
  editor,
  problems,
  preview,
  defaultLayout,
  onLayoutChange,
}: {
  topBar: ReactNode
  /** A bar below it, for what concerns the whole project. */
  notice?: ReactNode
  files: ReactNode
  /** `FileTabs` with the editor in it. */
  editor: ReactNode
  /** `ProblemsPanel`. */
  problems: ReactNode
  /** `PreviewPanel` with the viewer in it. */
  preview: ReactNode
  /** Where to start. What is left out is as usual. */
  defaultLayout?: Partial<FrameLayout>
  /** Someone moved, opened or closed a panel. */
  onLayoutChange?: (layout: FrameLayout) => void
}) {
  const text = useText()
  const size = useFrameSize()
  const wide = size === "wide"
  const narrow = size === "narrow"
  // In a narrow window one of the two has all the space, however small.
  const minWidth = narrow ? 0 : 280
  const { handlers: regionFocus, lastIn } = useRegionFocus()
  const editorRegion = useRef<HTMLElement>(null)

  const [initial] = useState(() => ({ ...usualLayout, ...defaultLayout }))
  const [filesDocked, setFilesDocked] = useState(initial.filesOpen)
  const [filesInSheet, setFilesInSheet] = useState(false)
  const [problemsOpen, setProblemsOpen] = useState(initial.problemsOpen)
  const [problemsHeight, setProblemsHeight] = useState(initial.problemsHeight)
  const [chosenView, setView] = useState(initial.view)
  const view = narrow && chosenView === "split" ? "editor" : chosenView

  const work = useRef<GroupImperativeHandle>(null)
  const filesPanel = useRef<PanelImperativeHandle>(null)
  /** The sizes that people chose. The panels forget them when they close. */
  const sizes = useRef({
    filesWidth: initial.filesWidth,
    editorShare: initial.editorShare,
  })
  const report = () =>
    onLayoutChange?.({
      ...sizes.current,
      view: chosenView,
      filesOpen: filesDocked,
      problemsOpen,
      problemsHeight,
    })
  const reportChange = useEffectEvent(report)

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
    const { editorShare } = sizes.current
    const share = { editor: 1, split: editorShare, preview: 0 }[view]
    work.current?.setLayout({ editor: 100 * share, preview: 100 * (1 - share) })
  }, [view])

  const hasReported = useRef(false)
  useEffect(() => {
    if (hasReported.current) reportChange()
    hasReported.current = true
  }, [chosenView, filesDocked, problemsOpen, problemsHeight])

  const onFilesResized = ({ files = 0 }: Layout, byUser: boolean) => {
    if (!byUser || !wide) return
    setFilesDocked(files > 0)
    if (files > 0) {
      sizes.current.filesWidth = filesPanel.current!.getSize().inPixels
    }
    report()
  }

  const onWorkResized = (
    { editor = 0, preview = 0 }: Layout,
    byUser: boolean
  ) => {
    if (!byUser) return
    if (editor > 0 && preview > 0) {
      sizes.current.editorShare = editor / (editor + preview)
    }
    setView(editor === 0 ? "preview" : preview === 0 ? "editor" : "split")
    report()
  }

  const toggleFiles = useCallback(() => {
    if (wide) setFilesDocked((open) => !open)
    else setFilesInSheet((open) => !open)
  }, [wide])

  const showFiles = useCallback(
    () => (wide ? setFilesDocked : setFilesInSheet)(true),
    [wide]
  )

  const frame = useMemo<Frame>(
    () => ({
      size,
      filesOpen: wide ? filesDocked : filesInSheet,
      toggleFiles,
      showFiles,
      filePicked: () => {
        setFilesInSheet(false)
        if (view === "preview") setView("split")
      },
      problemsOpen,
      setProblemsOpen,
      showProblems: () => setProblemsOpen(true),
      view,
      setView,
      showPreview: () => {
        if (view === "editor") setView(narrow ? "preview" : "split")
      },
      lastInEditor: () => lastIn(editorRegion.current),
    }),
    [
      size,
      wide,
      narrow,
      filesDocked,
      filesInSheet,
      toggleFiles,
      showFiles,
      problemsOpen,
      view,
      lastIn,
    ]
  )

  /** The corners of the raised panel that each part has. */
  const corners =
    view === "split"
      ? {
          text: "rounded-tl-xl",
          problems: "rounded-bl-xl",
          preview: "rounded-r-xl",
        }
      : {
          text: "rounded-t-xl",
          problems: "rounded-b-xl",
          preview: "rounded-t-xl",
        }
  const problemsRegion = (
    <Region label={text.problems} className={cn(!narrow && corners.problems)}>
      {problems}
    </Region>
  )
  const column = {
    problemsOpen,
    problemsHeight,
    onProblemsResized: (height: number | null) => {
      setProblemsOpen(height !== null)
      if (height !== null) setProblemsHeight(height)
    },
  }

  return (
    <FrameContext value={frame}>
      <div
        className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
        {...regionFocus}
      >
        {topBar}
        <div className="flex shrink-0 flex-col gap-2 px-2 pb-2 empty:hidden">
          {notice}
        </div>
        <div
          className={cn(
            "min-h-0 flex-1",
            !narrow && "pr-2 pb-2",
            // Otherwise, the handle of the files is the margin.
            !narrow && !filesShown && "pl-2"
          )}
        >
          <ResizablePanelGroup
            style={unclipped}
            onLayoutChanged={(layout, { isUserInteraction }) =>
              onFilesResized(layout, isUserInteraction)
            }
          >
            <ResizablePanel
              id="files"
              panelRef={filesPanel}
              collapsible
              defaultSize={initial.filesWidth}
              minSize={160}
              maxSize="40%"
              groupResizeBehavior="preserve-pixel-size"
            >
              {wide && (
                <Region
                  as="nav"
                  label={text.files}
                  hidden={!filesDocked}
                  className="rounded-tr-xl"
                >
                  {files}
                </Region>
              )}
            </ResizablePanel>
            <ResizableHandle
              id="files-handle"
              aria-label={text.resizeFiles}
              disabled={!wide}
              className={cn(gap, !filesDocked && "w-0", !wide && "hidden")}
            />

            <ResizablePanel id="work" style={unclipped}>
              <div
                className={cn(
                  "size-full overflow-hidden bg-background text-foreground",
                  narrow ? "border-t" : "rounded-xl panel-edge"
                )}
              >
                <ResizablePanelGroup
                  groupRef={work as Ref<GroupImperativeHandle>}
                  resizeTargetMinimumSize={handleSize}
                  onLayoutChanged={(layout, { isUserInteraction }) =>
                    onWorkResized(layout, isUserInteraction)
                  }
                >
                  <ResizablePanel id="editor" collapsible minSize={minWidth}>
                    <Column
                      {...column}
                      problems={view !== "preview" && problemsRegion}
                    >
                      <Region
                        ref={editorRegion}
                        as="main"
                        label={text.editor}
                        hidden={view === "preview"}
                        className={cn(!narrow && corners.text)}
                      >
                        {editor}
                      </Region>
                    </Column>
                  </ResizablePanel>
                  <ResizableHandle
                    id="preview-handle"
                    aria-label={text.resizePreview}
                    disabled={narrow}
                    className={cn(
                      line,
                      // At a side of the panel, which has its edge there.
                      view !== "split" && "bg-transparent",
                      narrow && "hidden"
                    )}
                  />
                  <ResizablePanel id="preview" collapsible minSize={minWidth}>
                    <Column
                      {...column}
                      problems={view === "preview" && problemsRegion}
                    >
                      <Region
                        label={text.preview}
                        hidden={view === "editor"}
                        className={cn(!narrow && corners.preview)}
                      >
                        {preview}
                      </Region>
                    </Column>
                  </ResizablePanel>
                </ResizablePanelGroup>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
      </div>

      <Sheet
        open={!wide && filesInSheet}
        onOpenChange={(open) => setFilesInSheet(open)}
      >
        <SheetContent
          side="left"
          showCloseButton={false}
          className="w-72! max-w-[85%] bg-sidebar pt-(--titlebar-height,env(titlebar-area-height,0px))"
        >
          <SheetTitle className="sr-only">{text.files}</SheetTitle>
          {files}
        </SheetContent>
      </Sheet>
    </FrameContext>
  )
}
