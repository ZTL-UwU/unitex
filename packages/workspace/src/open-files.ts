import { foldersOf } from "@unitex/app-ui"
import type { Diagnostic, SourceLocation } from "@unitex/compiler-api"
import {
  createEditor,
  type CodeEditor,
  type LanguageService,
  type ModelBinding,
  type ProjectEditor,
  type TextModel,
} from "@unitex/editor"
import { MonacoBinding } from "@unitex/monaco-yjs"
import "@unitex/monaco-yjs/styles.css"
import {
  pathClashKey,
  type FileId,
  type OperationProblem,
  type Project,
  type ProjectPath,
} from "@unitex/project-model"
import * as Y from "yjs"

import type { Place, ProjectMemory } from "./device-state.ts"
import type { ServerSync } from "./server/server-document.ts"
import { createStore, type Store } from "./store.ts"

export interface OpenFile {
  id: FileId
  path: ProjectPath
  kind: "text" | "binary"
  /** Someone else deleted it. The editor still has its text. */
  isDeleted: boolean
}

export interface OpenFilesState {
  /** The tabs, from left to right. */
  files: readonly OpenFile[]
  activeId: FileId | null
  expandedFolders: ReadonlySet<string>
  /** Null until it has loaded. */
  editor: ProjectEditor | null
  editorFailed: boolean
}

export interface OpenFilesOptions {
  project: Project
  memory: ProjectMemory
  /** Shares carets with the others. Left out if there are none. */
  awareness?: ServerSync["awareness"]
  onShowInPreview: (location: SourceLocation) => void
  /** The caret has not moved for a moment. */
  onCaretRest: (location: SourceLocation) => void
  /** What completes and explains the text. Called when the editor loads. */
  loadServices?: () => Promise<LanguageService[]>
}

/** The files open in the window, and the editor that shows one of them. */
export interface OpenFiles extends Store<OpenFilesState> {
  /** Loads the editor. Call it once the editor can be seen. */
  load(): Promise<void>
  open(id: FileId): void
  close(id: FileId): void
  focus(): void
  /** Formats the file that is shown. */
  format(): void
  /** Opens the file, too. */
  jumpTo(location: SourceLocation): void
  /** Makes a new file of the text of one that was deleted. */
  addAgain(id: FileId): OperationProblem | null
  setExpandedFolders(folders: ReadonlySet<string>): void
  setDiagnostics(diagnostics: readonly Diagnostic[]): void
  setCanShowInPreview(can: boolean): void
  /** The person may not type now. */
  setReadOnly(readOnly: boolean): void
  dispose(): void
}

/** How long a caret stays before it counts as resting. */
const REST = 400

interface Bound {
  model: TextModel
  text: Y.Text
}

export function openFiles({
  project,
  memory,
  awareness,
  onShowInPreview,
  onCaretRest,
  loadServices = async () => [],
}: OpenFilesOptions): OpenFiles {
  /** The files that the editor has. It gets a file when it first shows it. */
  const bound = new Map<FileId, Bound>()
  /** What can be undone outlives the tab. */
  const undoManagers = new Map<Y.Text, Y.UndoManager>()
  let diagnostics: readonly Diagnostic[] = []
  let canShowInPreview = false
  let readOnly = false
  let loading: Promise<void> | null = null
  /** What to do once the editor is there. */
  let waiting: ((editor: ProjectEditor) => void) | null = null
  let restTimer: ReturnType<typeof setTimeout> | undefined
  let isDisposed = false

  const store = createStore<OpenFilesState>({
    ...readMemory(),
    editor: null,
    editorFailed: false,
  })

  function readMemory() {
    const stored = memory.state
    const ids = stored.openFiles ?? [project.view.main?.id]
    const files = ids.flatMap((id) => entryOf(id) ?? [])
    const active =
      files.find(({ id }) => id === stored.activeFile) ?? files.at(0) ?? null
    const expandedFolders = new Set(stored.expandedFolders)
    return { files, activeId: active?.id ?? null, expandedFolders }
  }

  function entryOf(id: FileId | undefined): OpenFile | null {
    const file = id && project.file(id)
    if (!file) return null
    return { id: file.id, path: file.path, kind: file.kind, isDeleted: false }
  }

  function set(changes: Partial<OpenFilesState>) {
    store.set(changes)
    const { files, activeId, expandedFolders } = store.getState()
    memory.set({
      openFiles: files.map(({ id }) => id),
      activeFile: activeId,
      expandedFolders: [...expandedFolders],
    })
  }

  function undoManagerOf(text: Y.Text): Y.UndoManager {
    const known = undoManagers.get(text)
    if (known) return known
    const created = new Y.UndoManager(text)
    undoManagers.set(text, created)
    return created
  }

  function bind(id: FileId, model: TextModel): ModelBinding | void {
    const file = project.file(id)
    if (file?.kind !== "text") return
    const { text } = file
    const binding = new MonacoBinding({
      text,
      model,
      awareness,
      undoManager: undoManagerOf(text),
      onMismatch: (lengths) =>
        console.error("The editor differed from the project:", lengths),
      onTextDeleted: () => {
        undoManagers.get(text)?.destroy()
        undoManagers.delete(text)
      },
    })
    bound.set(id, { model, text })
    let isNew = true
    return {
      shown(editor) {
        const detach = binding.attach(editor)
        const place = memory.state.places[id]
        const stop = isNew && place ? goTo(editor, place) : null
        isNew = false
        const forget = watchPlace(id, editor)
        return () => {
          stop?.()
          forget()
          detach()
        }
      },
      dispose() {
        binding.dispose()
        bound.delete(id)
      },
    }
  }

  function watchPlace(id: FileId, editor: CodeEditor): () => void {
    const remember = () => {
      const caret = editor.getPosition()
      if (!caret || editor.getLayoutInfo().height === 0) return
      const place: Place = {
        line: caret.lineNumber,
        column: caret.column,
        top: editor.getVisibleRanges()[0]?.startLineNumber ?? 1,
      }
      memory.set({ places: { ...memory.state.places, [id]: place } })
    }
    const subscriptions = [
      editor.onDidScrollChange(remember),
      editor.onDidChangeCursorPosition(({ position }) => {
        remember()
        clearTimeout(restTimer)
        restTimer = setTimeout(() => {
          const file = project.file(id)
          if (!file) return
          const { lineNumber: line, column } = position
          onCaretRest({ path: file.path, line, column })
        }, REST)
      }),
    ]
    return () => {
      clearTimeout(restTimer)
      for (const subscription of subscriptions) subscription.dispose()
    }
  }

  function showActive() {
    const { editor, files, activeId } = store.getState()
    if (!editor) return
    const file = files.find(({ id }) => id === activeId)
    if (!file || file.kind === "binary") return editor.show(null)
    // One that was deleted is there already. Opening twice does nothing.
    const text = project.textOf(file.id)
    if (text !== null) editor.openFile({ id: file.id, path: file.path, text })
    editor.show(file.id)
  }

  /** Files were renamed, deleted or replaced, here or elsewhere. */
  function followProject() {
    const { editor, files, activeId } = store.getState()
    const next = files.flatMap((file) => {
      const known = bound.get(file.id)
      const now = entryOf(file.id)
      if (!now) {
        if (!known) return []
        editor?.updateFile(file.id, { readOnly: "missing" })
        return { ...file, isDeleted: true }
      }
      const current = project.file(file.id)
      if (known && current?.kind === "text" && current.text === known.text) {
        if (now.path !== file.path) {
          editor?.updateFile(file.id, { path: now.path })
        }
      } else if (known) {
        // Someone restored it after it was deleted, as another text.
        editor?.closeFile(file.id)
      }
      return now
    })
    const active = next.find(({ id }) => id === activeId) ?? next.at(-1)
    set({ files: next, activeId: active?.id ?? null })
    showActive()
  }

  function open(id: FileId) {
    const { files, expandedFolders } = store.getState()
    const file = entryOf(id)
    if (!file) return
    const isOpen = files.some((file) => file.id === id)
    set({
      files: isOpen ? files : [...files, file],
      activeId: id,
      expandedFolders: new Set([...expandedFolders, ...foldersOf(file.path)]),
    })
    showActive()
  }

  function close(id: FileId) {
    const { editor, files, activeId } = store.getState()
    const index = files.findIndex((file) => file.id === id)
    if (index < 0) return
    const rest = files.filter((file) => file.id !== id)
    const next = rest[index] ?? rest[index - 1]
    set({
      files: rest,
      activeId: id === activeId ? (next?.id ?? null) : activeId,
    })
    showActive()
    editor?.closeFile(id)
  }

  async function loadEditor() {
    if (store.getState().editorFailed) store.set({ editorFailed: false })
    try {
      const editor = await createEditor({
        bind,
        onShowInPreview,
        canShowInPreview,
        services: loadServices(),
      })
      if (isDisposed) return editor.dispose()
      store.set({ editor })
      editor.updateSettings({ canShowInPreview, readOnly })
      editor.setDiagnostics(diagnostics)
      showActive()
      waiting?.(editor)
      waiting = null
    } catch (error) {
      console.error("The editor could not be loaded:", error)
      loading = null
      if (!isDisposed) store.set({ editorFailed: true })
    }
  }

  /** Now, or when the editor has loaded. Only the last one counts. */
  function withEditor(work: (editor: ProjectEditor) => void) {
    const { editor } = store.getState()
    if (editor) work(editor)
    else waiting = work
  }

  const stopFollowing = project.onChange(({ view }) => {
    if (view) followProject()
  })

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    load: () => (loading ??= loadEditor()),
    open,
    close,
    focus: () => withEditor((editor) => editor.focus()),
    format: () => withEditor((editor) => editor.format()),
    jumpTo(location) {
      const file = project.fileAt(location.path)
      if (file?.kind !== "text") return
      open(file.id)
      withEditor((editor) => editor.jumpTo(location))
    },
    addAgain(id) {
      const file = store.getState().files.find((file) => file.id === id)
      const known = bound.get(id)
      if (!file || !known) return { type: "not-found" }
      const path = freePath(file.path, project)
      const text = known.model.getValue()
      const added = project.addFiles([{ path, text }])
      if (!added.ok) return added.problem
      const [newId] = added.ids as [FileId]
      const { places } = memory.state
      if (places[id]) memory.set({ places: { ...places, [newId]: places[id] } })
      close(id)
      open(newId)
      return null
    },
    setExpandedFolders: (expandedFolders) => set({ expandedFolders }),
    setDiagnostics(next) {
      diagnostics = next
      store.getState().editor?.setDiagnostics(next)
    },
    setCanShowInPreview(can) {
      if (can === canShowInPreview) return
      canShowInPreview = can
      store.getState().editor?.updateSettings({ canShowInPreview: can })
    },
    setReadOnly(next) {
      if (next === readOnly) return
      readOnly = next
      store.getState().editor?.updateSettings({ readOnly: next })
    },
    dispose() {
      isDisposed = true
      stopFollowing()
      clearTimeout(restTimer)
      store.getState().editor?.dispose()
      for (const undoManager of undoManagers.values()) undoManager.destroy()
    },
  }
}

/** Puts the caret back. Waits with scrolling until the editor has a size. */
function goTo(editor: CodeEditor, { line, column, top }: Place): () => void {
  editor.setPosition({ lineNumber: line, column })
  const scroll = () => editor.setScrollTop(editor.getTopForLineNumber(top))
  if (editor.getLayoutInfo().height > 0) {
    scroll()
    return () => {}
  }
  const waiting = editor.onDidLayoutChange(({ height }) => {
    if (height === 0) return
    waiting.dispose()
    scroll()
  })
  return () => waiting.dispose()
}

/** `intro.tex`, or `intro 2.tex` if that is taken. */
function freePath(path: ProjectPath, project: Project): string {
  const taken = new Set(project.view.files.map((f) => pathClashKey(f.path)))
  const dot = path.lastIndexOf(".")
  const end = dot > path.lastIndexOf("/") + 1 ? dot : path.length
  let free: string = path
  for (let i = 2; taken.has(pathClashKey(free as ProjectPath)); i++) {
    free = `${path.slice(0, end)} ${i}${path.slice(end)}`
  }
  return free
}
