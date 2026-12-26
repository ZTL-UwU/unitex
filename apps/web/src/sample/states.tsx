import {
  type BuildStage,
  BuildStopped,
  type BuildTrouble,
  ComputerSettingsDialog,
  type Connection,
  EmptyProject,
  EngineFailed,
  FirstPreview,
  foldersOf,
  type FrameView,
  NoCompiler,
  NoExactEngine,
  NothingToPreview,
  OldPreview,
  PartOfPreview,
  type ProjectFile,
  SomethingMissing,
  type EngineOption,
  type TexlabState,
  type TexyonState,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import type { ReactNode } from "react"

import * as data from "./data.ts"
import type { SampleOptions } from "./preview.ts"

const ignore = () => {}

/** Nothing offers Texyon in the desktop app yet, so it is only seen here. */
const SampleSettings = ({
  texyon,
  download = null,
}: {
  texyon: TexyonState
  download?: TexlabState["download"]
}) => (
  <ComputerSettingsDialog
    open
    problem={null}
    project={{
      folder: "/home/ann/Documents/tidal-mixing",
      skipped: [{ path: ".envrc", reason: "acts-by-itself" }],
      shellEscape: false,
      onChooseFolder: ignore,
      onOpenFolder: ignore,
      onLeaveFolder: ignore,
      onShellEscape: ignore,
    }}
    system="linux"
    compilers={data.computerCompilers}
    descriptions={[]}
    sites={["https://ctan.org"]}
    texlab={{ is: "missing", download }}
    texyon={texyon}
    onCheckCompilers={ignore}
    onForgetSite={ignore}
    onDownloadTexlab={ignore}
    onCancelTexlab={ignore}
    onDownloadTexyon={ignore}
    onClose={ignore}
  />
)

/** What the sample window shows. Everything has a default in `window.tsx`. */
export interface SampleState {
  title: string
  files?: readonly ProjectFile[]
  openFiles?: readonly ProjectFile[]
  activeId?: string | null
  expanded?: readonly string[]
  /** Of the build that runs. */
  stage?: BuildStage
  trouble?: BuildTrouble
  problems?: readonly Diagnostic[]
  problemsOpen?: boolean
  engines?: readonly EngineOption[]
  activeEngine?: string
  target?: string
  mainId?: string
  connection?: Connection
  notice?: (close: () => void) => ReactNode
  preview?: Partial<SampleOptions>
  /** Takes the place of the pages. */
  previewMessage?: ReactNode
  editorMessage?: ReactNode
  dialog?: ReactNode
  /** Shows two versions of a file in place of the editor. */
  diff?: boolean
  view?: FrameView
  /** Space for the window's own buttons, as on macOS and on Windows. */
  titleBar?: { start: string; end: string }
}

export const states = {
  main: { title: "Main layout" },
  "empty-project": {
    title: "Empty project",
    files: [],
    openFiles: [],
    trouble: "not-built",
    problems: [],
    editorMessage: <EmptyProject onNewFile={ignore} onAddFiles={ignore} />,
    previewMessage: <NothingToPreview />,
  },
  "no-file-open": { title: "No file open", openFiles: [], activeId: null },
  "first-preview": {
    title: "First preview loading",
    stage: "loading",
    problems: [],
    previewMessage: <FirstPreview stage="loading" />,
  },
  "build-stopped": {
    title: "First build stopped",
    problems: [],
    previewMessage: <BuildStopped onBuild={ignore} />,
  },
  "document-errors": {
    title: "Document errors, last good preview kept",
    problems: data.errors,
    problemsOpen: true,
    notice: () => <OldPreview errors={2} />,
  },
  "first-pages-only": {
    title: "Errors in the first build, after some pages",
    problems: data.errors,
    problemsOpen: true,
    notice: () => <PartOfPreview errors={2} />,
  },
  "engine-failed": {
    title: "Engine failed, another one offered",
    trouble: "failed",
    problems: [],
    previewMessage: (
      <EngineFailed
        engine="Texyon"
        reason="memory"
        other={data.otherEngine}
        onUseOther={ignore}
        onRetry={ignore}
      />
    ),
  },
  "engine-failed-with-preview": {
    title: "Engine failed, last good preview kept",
    trouble: "failed",
    problems: [],
    notice: () => (
      <EngineFailed
        layout="bar"
        engine="Texyon"
        reason="crash"
        other={data.otherEngine}
        onUseOther={ignore}
        onRetry={ignore}
      />
    ),
  },
  "missing-package": {
    title: "Package missing",
    trouble: "missing",
    problems: [],
    previewMessage: (
      <SomethingMissing items={data.missingPackage} onRetry={ignore} />
    ),
  },
  "missing-several": {
    title: "Packages and a font missing",
    trouble: "missing",
    problems: [],
    previewMessage: (
      <SomethingMissing items={data.missingSeveral} onRetry={ignore} />
    ),
  },
  "missing-toolchain": {
    title: "Toolchain missing",
    trouble: "missing",
    problems: [],
    activeEngine: "latexmk",
    previewMessage: (
      <SomethingMissing
        items={data.missingToolchain}
        other={data.otherEngine}
        onUseOther={ignore}
        onRetry={ignore}
      />
    ),
  },
  "no-exact-engine": {
    title: "No exact engine",
    engines: data.enginesWithoutExact,
    activeEngine: "texyon",
    notice: (close) => (
      <NoExactEngine target={data.target} engine="Texyon" onClose={close} />
    ),
  },
  building: { title: "A build that takes a while", stage: "running" },
  offline: { title: "Offline", connection: "offline" },
  reconnecting: { title: "Reconnecting", connection: "reconnecting" },
  crowded: {
    title: "Long name, deep tree and many problems",
    files: data.manyFiles,
    openFiles: data.manyOpenFiles,
    activeId: data.deepFile,
    expanded: foldersOf(data.deepFile),
    problems: data.manyProblems,
    problemsOpen: true,
    notice: () => <OldPreview errors={2} />,
  },
  typst: {
    title: "Typst project",
    files: data.typstFiles,
    openFiles: data.typstFiles.slice(0, 3),
    activeId: "main.typ",
    mainId: "main.typ",
    problems: data.typstErrors,
    target: data.typstTarget,
    engines: data.typstEngines,
    activeEngine: "typst",
    preview: { kind: "typst-vector" },
    notice: () => <OldPreview errors={1} />,
  },
  incomplete: {
    title: "Text missing in the preview",
    preview: { incomplete: true },
  },
  "preview-stopped": {
    title: "Preview stopped working",
    preview: { kind: "pdf", broken: true },
  },
  diff: { title: "Two versions of a file", diff: true },
  "no-compiler": {
    title: "Desktop: no LaTeX compiler",
    trouble: "missing",
    problems: [],
    previewMessage: (
      <NoCompiler
        system="macos"
        isBroken={false}
        onRetry={ignore}
        onSettings={ignore}
      />
    ),
  },
  "computer-settings": {
    title: "Desktop: settings on this computer",
    dialog: <SampleSettings texyon="open" download="running" />,
  },
  "texyon-refused": {
    title: "Desktop: Texyon was not wanted",
    dialog: <SampleSettings texyon="refused" download="offline" />,
  },
  "desktop-title-bar": {
    title: "Title bar on the desktop",
    titleBar: { start: "78px", end: "0px" },
  },
} satisfies Record<string, SampleState>
