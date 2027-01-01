import type { Diagnostic, SourceLocation } from "@unitex/compiler-api"
import type { FileId, ProjectPath } from "@unitex/project-model"
import type { editor } from "monaco-editor/editor"

import type { LanguageService } from "./services.ts"
import type { EditorText } from "./text.ts"

/** Monaco's model of one open file. Named here so that nobody imports Monaco. */
export type TextModel = editor.ITextModel
/** Monaco's editor. */
export type CodeEditor = editor.IStandaloneCodeEditor

/**
 * Why a file cannot be edited. A `binary` file is opened with empty text, and
 * the editor says why it is empty. A `missing` one was deleted by someone else
 * and keeps its text.
 */
export type ReadOnlyReason = "binary" | "missing"

export interface OpenFile {
  id: FileId
  path: ProjectPath
  text: string
  readOnly?: ReadOnlyReason
}

export interface EditorSettings {
  /** In pixels. 13 if left out. */
  fontSize?: number
  /** Whether long lines wrap. On if left out, because these are documents. */
  wrap?: boolean
  /** For people who may only view the project. It applies to every file. */
  readOnly?: boolean
  /**
   * Turn it off while the engine cannot find a place in the preview, and there
   * is no command that does nothing. Only matters with `onShowInPreview`.
   */
  canShowInPreview?: boolean
}

/** What keeps a model equal to the shared text, such as `monaco-yjs`. */
export interface ModelBinding {
  /**
   * The editor now shows this model. Called each time someone comes back to
   * the file. What it returns runs just before the editor shows another file,
   * or none.
   */
  shown?(editor: CodeEditor): (() => void) | void
  /**
   * The file is being closed. The editor no longer shows the model, but the
   * model still exists.
   */
  dispose(): void
}

export interface EditorOptions extends EditorSettings {
  /**
   * Called with each new model, before the editor shows it. The model holds
   * the text given to `openFile`, with LF line ends, and has nothing to undo.
   * From here on it belongs to the binding: this package never changes its
   * text or replaces its methods. For `monaco-yjs`:
   *
   * ```ts
   * bind: (id, model) => {
   *   const text = project.getText(id)
   *   const binding = new MonacoBinding({ text, model, awareness, undoManager })
   *   return {
   *     shown: (editor) => binding.attach(editor),
   *     dispose: () => binding.dispose(),
   *   }
   * }
   * ```
   *
   * Pass `openFile` the same text the binding starts from, and call it in the
   * same task that read the text, so that no change is missed in between.
   */
  bind?: (id: FileId, model: TextModel) => ModelBinding | void
  /**
   * Someone double-clicked in the text, or chose "Show in preview" from the
   * menu or with Alt+Enter. Without it, there is no such command. See also
   * `canShowInPreview`.
   */
  onShowInPreview?: (location: SourceLocation) => void
  /**
   * What completes, explains and formats the text, at most one for each language. With a
   * promise, they load beside the editor, which waits for them.
   */
  services?: readonly LanguageService[] | Promise<readonly LanguageService[]>
  text?: EditorText
}

/**
 * One editor for all open files of a project. It follows the light or dark
 * theme of the page by itself.
 */
export interface ProjectEditor {
  /**
   * Fills its parent, which needs a size of its own. It can be moved and
   * removed at any time without losing anything. In React:
   *
   * ```ts
   * useEffect(() => {
   *   box.current!.append(editor.element)
   *   return () => editor.element.remove()
   * }, [editor])
   * ```
   */
  readonly element: HTMLElement
  /** Makes the model of a file, without showing it. Does nothing if open. */
  openFile(file: OpenFile): void
  /** After a rename, or when it becomes read-only. `null` makes it editable. */
  updateFile(
    id: FileId,
    changes: { path?: ProjectPath; readOnly?: ReadOnlyReason | null }
  ): void
  /** Frees the model. If it was showing, the editor is empty until `show`. */
  closeFile(id: FileId): void
  /** Shows an open file where it was left. `null` shows none. */
  show(id: FileId | null): void
  /**
   * Marks the problems of the last build and removes those of the one before.
   * Files that are opened later get theirs then.
   */
  setDiagnostics(diagnostics: readonly Diagnostic[]): void
  /**
   * Shows the file of a location, puts the caret there and marks the line for
   * a moment. A line that no longer exists becomes the last one. Returns the
   * file, to select its tab, or null if it is not open.
   */
  jumpTo(location: SourceLocation): FileId | null
  /**
   * Puts the white space of the file that is shown in order, as one step to
   * undo. If that is not possible, a message at the caret says why.
   */
  format(): void
  updateSettings(settings: EditorSettings): void
  focus(): void
  /** Closes all files and frees the editor. */
  dispose(): void
}

export interface DiffOptions extends Pick<EditorSettings, "fontSize" | "wrap"> {
  /** Only for the colours. */
  path: ProjectPath
  before: string
  after: string
  text?: EditorText
}

/** Two versions of a file, side by side or, if narrow, in one column. */
export interface DiffView {
  /** Fills its parent, like the element of `ProjectEditor`. */
  readonly element: HTMLElement
  dispose(): void
}

/** A stretch of a line of text that is only shown. */
export interface ColouredText {
  text: string
  /** For CSS. Works in both themes. Null for the colour of ordinary text. */
  color: string | null
  isBold: boolean
  isItalic: boolean
}
