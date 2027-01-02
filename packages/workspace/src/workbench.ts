import type { LatexServer } from "@unitex/language-latex"
import type { ProjectId, ProjectStorage } from "@unitex/project-model"

import {
  createCompileSession,
  type AvailableEngine,
  type CompileSession,
} from "./compile-session.ts"
import {
  memoryPlace,
  openProjectMemory,
  type ProjectMemory,
} from "./device-state.ts"
import { openDocument, type DocumentSession } from "./document-session.ts"
import { languageServices } from "./language-services.ts"
import { openFiles, type OpenFiles } from "./open-files.ts"
import { watchPeople, type People } from "./server/people.ts"
import {
  openServerDocument,
  type ServerDocumentProblem,
  type ServerHome,
  type ServerSync,
} from "./server/server-document.ts"

/** Everything that runs behind the window of one open project. */
export interface Workbench {
  readonly id: ProjectId
  readonly storage: ProjectStorage
  readonly engines: readonly AvailableEngine[]
  readonly document: DocumentSession
  readonly memory: ProjectMemory
  readonly compile: CompileSession
  readonly files: OpenFiles
  /** Null for a project that is only in this browser. */
  readonly sync: ServerSync | null
  /** Who else is there. Null like `sync`. */
  readonly people: People | null
  /** The person may only read. It can change at any moment. */
  isReadOnly(): boolean
  /** Someone asked to see a place in the preview, which can be hidden. */
  onShowPreview(listener: () => void): () => void
  close(): Promise<void>
}

/** Where a project is: in this browser, or on a server. */
export type ProjectHome = ProjectStorage | ServerHome

/** Connects a project to a language server of this machine. */
export type ConnectLatexServer = (id: ProjectId) => LatexServer

/** The project's storage, and what keeps it in sync if anything does. */
async function openAt(home: ProjectHome, id: ProjectId) {
  if ("client" in home) {
    const opened = await openServerDocument(home, id)
    if (!opened.ok) return opened
    const { session } = opened
    const { storage, sync, memory } = session
    return { ok: true, document: session, storage, sync, memory } as const
  }
  const opened = await openDocument(home, id)
  if (!opened.ok) return opened
  const document: DocumentSession = opened.session
  const memory = memoryPlace(id)
  return { ok: true, document, storage: home, sync: null, memory } as const
}

/** From a page. The viewer has checked the address. */
export const openLink = (url: string) =>
  void window.open(url, "_blank", "noopener,noreferrer")

export async function openWorkbench(
  home: ProjectHome,
  id: ProjectId,
  engines: readonly AvailableEngine[],
  {
    connectLatexServer,
    shellEscape = false,
    typstPackagesUrl,
  }: {
    connectLatexServer?: ConnectLatexServer
    shellEscape?: boolean
    typstPackagesUrl?: string
  } = {}
): Promise<
  | { ok: true; workbench: Workbench }
  | { ok: false; problem: ServerDocumentProblem }
> {
  const opened = await openAt(home, id)
  if (!opened.ok) return opened
  const { document, storage, sync, memory: place } = opened
  const { project } = document
  const memory = openProjectMemory(place)

  const showListeners = new Set<() => void>()

  const compile = createCompileSession({
    project,
    blobs: storage.blobs,
    engines,
    override: memory.state.engine,
    shellEscape,
    onPageClick: (location) => void jumpToSource(location),
    onOpenLink: openLink,
  })
  const languages = languageServices({
    project,
    compile,
    typst: {
      blobs: storage.blobs,
      preview: compile.preview,
      packagesUrl: typstPackagesUrl,
    },
    latexServer: connectLatexServer?.(id),
  })
  const files = openFiles({
    project,
    memory,
    awareness: sync?.awareness,
    loadServices: languages.load,
    onShowInPreview(location) {
      for (const listener of [...showListeners]) listener()
      void compile.showInPreview(location)
    },
    onCaretRest: (location) => compile.prepare(location),
  })

  const people = sync && watchPeople(sync.awareness, project)
  const shareFile = () => people?.showFile(files.getState().activeId)
  shareFile()
  const stopSharing = files.subscribe(shareFile)

  /** Only while the editor can be seen: a reader does not want to lose it. */
  async function jumpToSource(
    location: Parameters<CompileSession["sourceOf"]>[0]
  ) {
    const isVisible = () =>
      (files.getState().editor?.element.clientWidth ?? 0) > 0
    if (!isVisible()) return
    // A jump takes the focus. Too late, that would end what someone began since,
    // such as a selection on the page. A later click jumps by itself.
    let isLate = false
    const onPress = () => (isLate = true)
    addEventListener("pointerdown", onPress, true)
    const source = await compile
      .sourceOf(location)
      .finally(() => removeEventListener("pointerdown", onPress, true))
    if (source && !isLate && isVisible()) files.jumpTo(source)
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

  const isReadOnly = () => sync?.getState().isReadOnly ?? false
  files.setReadOnly(isReadOnly())
  const stopSync = sync?.subscribe(() => files.setReadOnly(isReadOnly()))
  let arrived = 0
  const stopArrivals = sync?.files.subscribe(() => {
    const now = sync.files.getState().arrived
    if (now === arrived) return
    arrived = now
    compile.lookForFiles()
  })

  const workbench: Workbench = {
    id,
    storage,
    engines,
    document,
    memory,
    compile,
    files,
    sync,
    people,
    isReadOnly,
    onShowPreview(listener) {
      showListeners.add(listener)
      return () => void showListeners.delete(listener)
    },
    async close() {
      removeEventListener("pagehide", memory.flush)
      stopMarking()
      stopSync?.()
      stopArrivals?.()
      stopSharing()
      people?.stop()
      languages.dispose()
      files.dispose()
      compile.close()
      memory.flush()
      await document.close()
    },
  }
  return { ok: true, workbench }
}
