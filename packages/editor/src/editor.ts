import type { Diagnostic } from "@unitex/compiler-api"
import type { FileId, ProjectPath } from "@unitex/project-model"

import type { GrammarName } from "./grammars.ts"
import { languageOf, languageRules } from "./languages.ts"
import { createModel, monaco, setLanguage } from "./monaco.ts"
import { baseOptions, createElement } from "./options.ts"
import { rememberPlaces } from "./places.ts"
import { connectServices } from "./connect-services.ts"
import { caretPosition, markerRange } from "./ranges.ts"
import type { LanguageService } from "./services.ts"
import { english } from "./text.ts"
import type {
  EditorOptions,
  EditorSettings,
  ModelBinding,
  ProjectEditor,
  ReadOnlyReason,
  TextModel,
} from "./types.ts"

interface File {
  id: FileId
  path: ProjectPath
  readOnly: ReadOnlyReason | null
  model: TextModel
  binding: ModelBinding | void
  /** Brings back the carets and the scroll position from when it was shown. */
  goBack: (() => void) | undefined
}

/** How long a jump marks its line, in milliseconds. */
const markTime = 1500

const severities = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
}

/** Monaco's name for the condition of our own command. */
const canShowKey = "unitex.canShowInPreview"

/** Commands of the features we use that need something we do not have. */
const useless = new Set([
  "editor.action.marker.nextInFiles",
  "editor.action.marker.prevInFiles",
  "editor.action.showDefinitionPreviewHover",
  "editor.actions.findWithArgs",
  "editor.toggleImportFold",
])
// F8 would go on to other files, which Monaco cannot show here.
monaco.editor.addKeybindingRules([
  { keybinding: monaco.KeyCode.F8, command: "editor.action.marker.next" },
  {
    keybinding: monaco.KeyMod.Shift | monaco.KeyCode.F8,
    command: "editor.action.marker.prev",
  },
])

let count = 0

export function createEditor(
  options: EditorOptions & { services?: readonly LanguageService[] }
): ProjectEditor {
  const {
    bind,
    onShowInPreview,
    services = [],
    text = english,
    ...given
  } = options
  const settings: EditorSettings = given
  /** Two editors can have files with the same ID. */
  const name = `editor-${++count}`
  const files = new Map<FileId, File>()
  let shown: File | null = null
  let hide: (() => void) | void
  let diagnostics: readonly Diagnostic[] = []
  const disconnect = connectServices(services, (model) =>
    [...files.values()].find((file) => file.model === model)
  )

  const element = createElement()
  const editor = monaco.editor.create(element, {
    ...baseOptions(settings),
    model: null,
    lineNumbersMinChars: 4,
  })

  /** Monaco leaves no space before the longest line number by itself. */
  let numberWidth = 4
  function fitLineNumbers() {
    const digits = String(editor.getModel()?.getLineCount() ?? 1).length
    const width = Math.max(4, digits + 1)
    if (width === numberWidth) return
    numberWidth = width
    editor.updateOptions({ lineNumbersMinChars: width })
  }
  editor.onDidChangeModel(fitLineNumbers)
  editor.onDidChangeModelContent(fitLineNumbers)

  // The command palette lists these.
  const allActions = editor.getSupportedActions.bind(editor)
  editor.getSupportedActions = () => {
    const language = shown?.model.getLanguageId() as GrammarName | undefined
    const hasBlocks =
      language && languageRules[language]?.comments?.blockComment
    return allActions().filter(
      ({ id }) =>
        !useless.has(id) && (hasBlocks || id !== "editor.action.blockComment")
    )
  }

  const canShowInPreview = editor.createContextKey<boolean>(canShowKey, true)

  function applyOptions() {
    canShowInPreview.set(settings.canShowInPreview ?? true)
    const reason = shown?.readOnly ?? (settings.readOnly ? "viewer" : null)
    editor.updateOptions({
      ...baseOptions(settings),
      ariaLabel: shown?.path,
      readOnly: reason !== null,
      domReadOnly: reason !== null,
      readOnlyMessage: reason ? { value: text.readOnly[reason] } : undefined,
      // Only visible if the file is empty.
      placeholder: shown?.readOnly ? text.readOnly[shown.readOnly] : undefined,
    })
  }

  function mark({ path, model }: File) {
    const markers = diagnostics.flatMap(({ file, range, ...diagnostic }) =>
      range && file?.in === "project" && file.path === path
        ? {
            ...markerRange(range, model),
            severity: severities[diagnostic.severity],
            message: [diagnostic.message, ...diagnostic.hints].join("\n"),
          }
        : []
    )
    monaco.editor.setModelMarkers(model, "build", markers)
  }

  function show(id: FileId | null) {
    const next = id === null ? null : (files.get(id) ?? null)
    if (next === shown) return
    if (shown) {
      shown.goBack = rememberPlaces(editor)
      hide?.()
      hide = undefined
    }
    shown = next
    editor.setModel(next?.model ?? null)
    applyOptions()
    if (next) {
      next.goBack?.()
      hide = next.binding?.shown?.(editor)
    }
  }

  function closeFile(id: FileId) {
    const file = files.get(id)
    if (!file) return
    if (file === shown) show(null)
    files.delete(id)
    file.binding?.dispose()
    file.model.dispose()
  }

  /** Waits until the editor has a size, if it is not on the page yet. */
  function reveal(position: monaco.IPosition) {
    const { model } = shown!
    const go = () => {
      if (shown?.model === model) editor.revealPositionInCenter(position)
    }
    if (editor.getLayoutInfo().height > 0) return go()
    const waiting = editor.onDidLayoutChange(({ height }) => {
      if (height === 0) return
      waiting.dispose()
      go()
    })
  }

  if (onShowInPreview) {
    const report = ({ lineNumber, column }: monaco.IPosition) => {
      if (!shown || !canShowInPreview.get()) return
      onShowInPreview({ path: shown.path, line: lineNumber, column })
    }
    editor.addAction({
      id: "unitex.showInPreview",
      label: text.showInPreview,
      precondition: canShowKey,
      keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.Enter],
      // There, Alt+Enter selects all matches.
      keybindingContext: "editorTextFocus && !findWidgetVisible",
      contextMenuGroupId: "navigation",
      run: () => report(editor.getPosition()!),
    })
    editor.onMouseUp(({ event, target }) => {
      const onText = target.type === monaco.editor.MouseTargetType.CONTENT_TEXT
      if (event.leftButton && event.detail === 2 && onText) {
        report(target.position)
      }
    })
  }

  return {
    element,
    openFile({ id, path, text, readOnly = null }) {
      if (files.has(id)) return
      const model = createModel(text, languageOf(path), `${name}/${id}`)
      const binding = bind?.(id, model)
      const file = { id, path, readOnly, model, binding, goBack: undefined }
      files.set(id, file)
      mark(file)
    },
    updateFile(id, { path, readOnly }) {
      const file = files.get(id)
      if (!file) return
      if (path !== undefined && path !== file.path) {
        file.path = path
        setLanguage(file.model, languageOf(path))
      }
      if (readOnly !== undefined) file.readOnly = readOnly
      if (file === shown) applyOptions()
    },
    closeFile,
    show,
    setDiagnostics(list) {
      diagnostics = list
      for (const file of files.values()) mark(file)
    },
    jumpTo(location) {
      const file = [...files.values()].find(
        ({ path }) => path === location.path
      )
      if (!file) return null
      show(file.id)
      const { model } = file
      const position = caretPosition(location, model)
      editor.setPosition(position)
      reveal(position)
      editor.focus()

      const line = monaco.Range.fromPositions(position)
      const marks = model.deltaDecorations(
        [],
        [
          {
            range: line,
            options: { isWholeLine: true, className: "unitex-jump" },
          },
        ]
      )
      setTimeout(() => {
        if (!model.isDisposed()) model.deltaDecorations(marks, [])
      }, markTime)
      return file.id
    },
    updateSettings(changes) {
      Object.assign(settings, changes)
      applyOptions()
    },
    focus: () => editor.focus(),
    dispose() {
      disconnect()
      for (const id of [...files.keys()]) closeFile(id)
      editor.dispose()
      element.remove()
    },
  }
}
