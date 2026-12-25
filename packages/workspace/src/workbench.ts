import type { ProjectId, ProjectStorage } from "@unitex/project-model"

import {
  createCompileSession,
  type AvailableEngine,
  type CompileSession,
} from "./compile-session.ts"
import { openProjectMemory, type ProjectMemory } from "./device-state.ts"
import {
  openDocument,
  type DocumentSession,
  type OpenDocumentProblem,
} from "./document-session.ts"
import { languageServices } from "./language-services.ts"
import { openFiles, type OpenFiles } from "./open-files.ts"

/** Everything that runs behind the window of one open project. */
export interface Workbench {
  readonly id: ProjectId
  readonly storage: ProjectStorage
  readonly engines: readonly AvailableEngine[]
  readonly document: DocumentSession
  readonly memory: ProjectMemory
  readonly compile: CompileSession
  readonly files: OpenFiles
  /** Someone asked to see a place in the preview, which can be hidden. */
  onShowPreview(listener: () => void): () => void
  close(): Promise<void>
}

export async function openWorkbench(
  storage: ProjectStorage,
  id: ProjectId,
  engines: readonly AvailableEngine[]
): Promise<
  | { ok: true; workbench: Workbench }
  | { ok: false; problem: OpenDocumentProblem }
> {
  const opened = await openDocument(storage, id)
  if (!opened.ok) return opened
  const document = opened.session
  const { project } = document
  const memory = openProjectMemory(id)

  const showListeners = new Set<() => void>()

  const compile = createCompileSession({
    project,
    blobs: storage.blobs,
    engines,
    override: memory.state.engine,
    onPageClick: (location) => void jumpToSource(location),
    onOpenLink: (url) => window.open(url, "_blank", "noopener,noreferrer"),
  })
  const languages = languageServices({
    project,
    compile,
    typst: { blobs: storage.blobs, preview: compile.preview },
  })
  const files = openFiles({
    project,
    memory,
    loadServices: languages.load,
    onShowInPreview(location) {
      for (const listener of [...showListeners]) listener()
      void compile.showInPreview(location)
    },
    onCaretRest: (location) => compile.prepare(location),
  })

  /** Only while the editor can be seen: a reader does not want to lose it. */
  async function jumpToSource(
    location: Parameters<CompileSession["sourceOf"]>[0]
  ) {
    const isVisible = () =>
      (files.getState().editor?.element.clientWidth ?? 0) > 0
    if (!isVisible()) return
    const source = await compile.sourceOf(location)
    if (source && isVisible()) files.jumpTo(source)
  }

  /** The editor marks what the last build reported. */
  let marked: unknown = null
  const stopMarking = compile.subscribe(() => {
    const { live } = compile.getState()
    const items = live?.diagnostics.items ?? []
    if (items !== marked) files.setDiagnostics(items)
    marked = items
    files.setCanShowInPreview(live?.methods.includes("sourceToPage") ?? false)
  })
  addEventListener("pagehide", memory.flush)

  const workbench: Workbench = {
    id,
    storage,
    engines,
    document,
    memory,
    compile,
    files,
    onShowPreview(listener) {
      showListeners.add(listener)
      return () => void showListeners.delete(listener)
    },
    async close() {
      removeEventListener("pagehide", memory.flush)
      stopMarking()
      languages.dispose()
      files.dispose()
      compile.close()
      memory.flush()
      await document.close()
    },
  }
  return { ok: true, workbench }
}
