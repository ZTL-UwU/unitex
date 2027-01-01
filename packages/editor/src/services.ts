import type { ProjectPath } from "@unitex/project-model"

/**
 * What completes, explains and formats the text of one language. The editor asks, and a
 * package that knows the language answers, so neither has to know the other's
 * parts. Lines and columns count from 1, and columns are UTF-16 units.
 *
 * All questions may be answered late or never. The signal says when nobody
 * waits any more. An answer that fails counts as `null`.
 */
export interface LanguageService {
  language: "latex" | "bibtex" | "typst"
  /**
   * Each of these characters asks for completions, besides the first character
   * of a word. In LaTeX a word can start with a backslash.
   */
  triggers?: string
  /**
   * Answer at the first character with everything that can follow, and the
   * editor filters it. It does not ask again while an answer is on its way, so
   * whoever types fast would get nothing if this waited for more characters.
   */
  complete?(at: TextPlace, signal: AbortSignal): Promise<Completions | null>
  /** For the text under the pointer. */
  explain?(at: TextPlace, signal: AbortSignal): Promise<Explanation | null>
  /** Each of these characters asks for the parameters of a call. */
  callTriggers?: string
  describeCall?(at: TextPlace, signal: AbortSignal): Promise<Call | null>
  /**
   * The whole text with its white space in order. Null if the text has a
   * mistake that has to be corrected first. Unlike the questions above, someone
   * waits for this one, so it says so if it fails.
   */
  format?(file: FileText, signal: AbortSignal): Promise<string | null>
}

export interface FileText {
  path: ProjectPath
  text: string
}

/** A place between two characters, and the text at the time of the question. */
export interface TextPlace {
  path: ProjectPath
  line: number
  column: number
  /** The whole line, without its end. */
  lineText: string
  /** The whole file. It is put together at each call. */
  text(): string
}

export interface Completions {
  items: Completion[]
  /**
   * Where the replaced text starts, in the same line. The word before the caret
   * if left out. While someone types on, the editor filters the items by the
   * text from here to the caret.
   */
  from?: number
  /** Where it ends, if that is behind the caret. */
  to?: number
  /** Ask again after the next character, because there are more. */
  isIncomplete?: boolean
}

/** Only decides the icon. */
export type CompletionKind =
  | "command"
  | "environment"
  | "function"
  | "parameter"
  | "variable"
  | "constant"
  | "type"
  | "keyword"
  | "symbol"
  | "label"
  | "citation"
  | "file"
  | "folder"
  | "package"
  | "color"
  | "snippet"
  | "text"

export interface Completion {
  label: string
  kind: CompletionKind
  /** Right behind the label, such as the arguments. */
  labelDetail?: string
  /** At the end of the row, such as a package or the title of a book. */
  hint?: string
  /** One line above the documentation. */
  detail?: string
  /** Markdown, without HTML. */
  documentation?: string
  /** The label if left out. */
  insert?: string
  /**
   * `insert` has places to fill in, as in `\\frac{${1:a}}{${2:b}}$0`. A tab at
   * the start of a line is one more indent than the line of the caret has.
   */
  isSnippet?: boolean
  /**
   * What to compare with the typed text. The label if left out. Only its first
   * 128 characters count.
   */
  filter?: string
  /** The order among equally good ones. The label if left out. */
  sort?: string
  /** Ask for the next completions at once, as behind `\cite{`. */
  asksAgain?: boolean
  /** Show the parameters of the call at the caret at once. */
  describesCall?: boolean
  /** Changes elsewhere, such as an import at the top. */
  edits?: TextEdit[]
}

export interface TextEdit {
  line: number
  column: number
  endLine: number
  endColumn: number
  text: string
}

export interface Explanation {
  /** Markdown without HTML, one block for each. */
  blocks: string[]
  /** What it is about, in the same line. The word if left out. */
  from?: number
  to?: number
}

export interface Call {
  /** The whole call, such as `rect(width: auto, height: auto)`. */
  label: string
  documentation?: string
  /** Where each parameter is in `label`, as offsets from 0. */
  parameters: { start: number; end: number; documentation?: string }[]
  /** The one at the caret, from 0. */
  active?: number
}
