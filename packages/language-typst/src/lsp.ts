/**
 * The part of the Language Server Protocol 3.17 that we use, as Tinymist speaks
 * it. Lines and characters count from 0, and characters are UTF-16 units.
 */
export interface Position {
  line: number
  character: number
}

export interface Range {
  start: Position
  end: Position
}

export interface LspTextEdit {
  range: Range
  newText: string
}

export interface CompletionItem {
  label: string
  labelDetails?: { detail?: string; description?: string }
  kind?: number
  detail?: string
  documentation?: Documentation
  sortText?: string
  filterText?: string
  insertText?: string
  /** 2 for a snippet. */
  insertTextFormat?: number
  textEdit?: LspTextEdit
  additionalTextEdits?: LspTextEdit[]
  command?: { command: string }
}

export interface CompletionList {
  isIncomplete?: boolean
  items: CompletionItem[]
}

/** Markdown, unless it says otherwise. */
export type Documentation = string | { kind?: string; value: string }

export interface Hover {
  contents: Documentation | Documentation[]
  range?: Range
}

export interface SignatureHelp {
  signatures: {
    label: string
    documentation?: Documentation
    parameters?: {
      label: string | [number, number]
      documentation?: Documentation
    }[]
    activeParameter?: number
  }[]
  activeSignature?: number
  activeParameter?: number
}

/**
 * A running language server, however it is reached. In the browser it is a
 * worker. Messages arrive in the order in which they are sent.
 */
export interface LanguageServer {
  /** Rejects if the server refuses, or ends before it answers. */
  request<Answer>(method: string, params: unknown): Promise<Answer>
  notify(method: string, params: unknown): void
}
