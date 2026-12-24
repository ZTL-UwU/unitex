import {
  type BuildState,
  type Connection,
  EmptyProject,
  EngineFailed,
  FirstPreview,
  foldersOf,
  type FrameView,
  NoExactEngine,
  NothingToPreview,
  OldPreview,
  type ProjectFile,
  SomethingMissing,
  type EngineOption,
} from "@unitex/app-ui"
import type { Diagnostic } from "@unitex/compiler-api"
import type { ReactNode } from "react"

import * as data from "./data.ts"
import type { SampleOptions } from "./preview.ts"

const ignore = () => {}

/** What the sample window shows. Everything has a default in `window.tsx`. */
export interface SampleState {
  title: string
  files?: readonly ProjectFile[]
  openFiles?: readonly ProjectFile[]
  activeId?: string | null
  expanded?: readonly string[]
  build?: BuildState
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
    build: { state: "idle" },
    problems: [],
    editorMessage: <EmptyProject onNewFile={ignore} onAddFiles={ignore} />,
    previewMessage: <NothingToPreview />,
  },
  "no-file-open": { title: "No file open", openFiles: [], activeId: null },
  "first-preview": {
    title: "First preview loading",
    build: { state: "loading" },
    problems: [],
    previewMessage: <FirstPreview stage="loading" />,
  },
  "document-errors": {
    title: "Document errors, last good preview kept",
    build: { state: "done", errors: 2, warnings: 2 },
    problems: data.errors,
    problemsOpen: true,
    notice: () => <OldPreview errors={2} />,
  },
  "engine-failed": {
    title: "Engine failed, another one offered",
    build: { state: "failed" },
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
    build: { state: "failed" },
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
    build: { state: "missing" },
    problems: [],
    previewMessage: (
      <SomethingMissing items={data.missingPackage} onRetry={ignore} />
    ),
  },
  "missing-several": {
    title: "Packages and a font missing",
    build: { state: "missing" },
    problems: [],
    previewMessage: (
      <SomethingMissing items={data.missingSeveral} onRetry={ignore} />
    ),
  },
  "missing-toolchain": {
    title: "Toolchain missing",
    build: { state: "missing" },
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
  offline: { title: "Offline", connection: "offline" },
  reconnecting: { title: "Reconnecting", connection: "reconnecting" },
  crowded: {
    title: "Long name, deep tree and many problems",
    files: data.manyFiles,
    openFiles: data.manyOpenFiles,
    activeId: data.deepFile,
    expanded: foldersOf(data.deepFile),
    build: { state: "done", errors: 2, warnings: 162 },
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
    build: { state: "done", errors: 1, warnings: 0 },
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
  "desktop-title-bar": {
    title: "Title bar on the desktop",
    titleBar: { start: "78px", end: "0px" },
  },
} satisfies Record<string, SampleState>
