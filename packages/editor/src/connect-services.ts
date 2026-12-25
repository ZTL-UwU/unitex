import type { ProjectPath } from "@unitex/project-model"

import { monaco } from "./monaco.ts"
import type {
  Completion,
  CompletionKind,
  Completions,
  LanguageService,
  TextPlace,
} from "./services.ts"
import type { TextModel } from "./types.ts"

const { CompletionItemKind: Kind } = monaco.languages

const kinds: Record<CompletionKind, monaco.languages.CompletionItemKind> = {
  command: Kind.Function,
  environment: Kind.Struct,
  function: Kind.Function,
  parameter: Kind.Property,
  variable: Kind.Variable,
  constant: Kind.Constant,
  type: Kind.Class,
  keyword: Kind.Keyword,
  symbol: Kind.Operator,
  label: Kind.Reference,
  citation: Kind.Value,
  file: Kind.File,
  folder: Kind.Folder,
  package: Kind.Module,
  color: Kind.Color,
  snippet: Kind.Snippet,
  text: Kind.Text,
}

/** Asks for the next completions and for the parameters of the call, as if typed. */
const askForBoth = "unitex.askForBoth"
monaco.editor.addCommand({
  id: askForBoth,
  run() {
    const editor = monaco.editor
      .getEditors()
      .find((editor) => editor.hasTextFocus())
    editor?.trigger("", "editor.action.triggerSuggest", { auto: true })
    editor?.trigger("", "editor.action.triggerParameterHints", {})
  },
})

const commandOf = ({ asksAgain, describesCall }: Completion) =>
  asksAgain && describesCall
    ? askForBoth
    : asksAgain
      ? "editor.action.triggerSuggest"
      : describesCall
        ? "editor.action.triggerParameterHints"
        : null

/**
 * Connects the services to Monaco, until the returned function is called.
 * Monaco asks for every model of a language, so `fileOf` says which are ours.
 */
export function connectServices(
  services: readonly LanguageService[],
  fileOf: (model: TextModel) => { path: ProjectPath } | undefined
): () => void {
  const { languages } = monaco
  const connections: monaco.IDisposable[] = []
  /** Aborts what nobody waits for any more. */
  const closed = new AbortController()

  /** What the service says, or null if it cannot or it is too late. */
  async function ask<Answer>(
    question:
      | ((at: TextPlace, signal: AbortSignal) => Promise<Answer | null>)
      | undefined,
    model: TextModel,
    { lineNumber, column }: monaco.IPosition,
    token: monaco.CancellationToken
  ): Promise<Answer | null> {
    const file = fileOf(model)
    if (!question || !file) return null
    const work = new AbortController()
    const waiting = token.onCancellationRequested(() => work.abort())
    const signal = AbortSignal.any([work.signal, closed.signal])
    const at: TextPlace = {
      path: file.path,
      line: lineNumber,
      column,
      lineText: model.getLineContent(lineNumber),
      text: () => model.getValue(),
    }
    try {
      const answer = await question(at, signal)
      return signal.aborted || model.isDisposed() ? null : answer
    } catch (error) {
      if (!signal.aborted) console.warn("A language service failed:", error)
      return null
    } finally {
      waiting.dispose()
    }
  }

  for (const service of services) {
    const { language, triggers = "", callTriggers = "" } = service
    if (service.complete) {
      connections.push(
        languages.registerCompletionItemProvider(language, {
          triggerCharacters: [...triggers],
          async provideCompletionItems(model, position, _, token) {
            const answer = await ask(
              (at, signal) => service.complete!(at, signal),
              model,
              position,
              token
            )
            return answer && completionList(answer, model, position)
          },
        })
      )
    }
    if (service.explain) {
      connections.push(
        languages.registerHoverProvider(language, {
          async provideHover(model, position, token) {
            const answer = await ask(
              (at, signal) => service.explain!(at, signal),
              model,
              position,
              token
            )
            if (!answer) return null
            const word = model.getWordAtPosition(position)
            const start = answer.from ?? word?.startColumn ?? position.column
            const end = answer.to ?? word?.endColumn ?? position.column
            return {
              contents: answer.blocks.map((value) => ({ value })),
              range: inLine(position, start, end),
            }
          },
        })
      )
    }
    if (service.describeCall) {
      connections.push(
        languages.registerSignatureHelpProvider(language, {
          signatureHelpTriggerCharacters: [...callTriggers],
          signatureHelpRetriggerCharacters: [...callTriggers, ")"],
          async provideSignatureHelp(model, position, token) {
            const call = await ask(
              (at, signal) => service.describeCall!(at, signal),
              model,
              position,
              token
            )
            if (!call) return null
            const { label, documentation, parameters, active = -1 } = call
            const signature = {
              label,
              documentation: markdown(documentation),
              parameters: parameters.map(({ start, end, documentation }) => ({
                label: [start, end] as [number, number],
                documentation: markdown(documentation),
              })),
            }
            return {
              value: {
                signatures: [signature],
                activeSignature: 0,
                activeParameter: active,
              },
              dispose() {},
            }
          },
        })
      )
    }
  }

  return () => {
    closed.abort()
    for (const connection of connections) connection.dispose()
  }
}

const markdown = (value: string | undefined) =>
  value === undefined ? undefined : { value }

const inLine = (
  { lineNumber }: monaco.IPosition,
  startColumn: number,
  endColumn: number
): monaco.IRange => ({
  startLineNumber: lineNumber,
  startColumn,
  endLineNumber: lineNumber,
  endColumn,
})

/** Also before a `\` that has no letter yet, unless another one escapes it. */
function wordStart(model: TextModel, position: monaco.Position): number {
  const { startColumn } = model.getWordUntilPosition(position)
  if (startColumn < position.column || model.getLanguageId() !== "latex") {
    return startColumn
  }
  const before = model.getLineContent(position.lineNumber)
  const slashes = /\\*$/.exec(before.slice(0, startColumn - 1))![0].length
  return startColumn - (slashes % 2)
}

function completionList(
  { items, from, to, isIncomplete }: Completions,
  model: TextModel,
  position: monaco.Position
): monaco.languages.CompletionList {
  const start = from ?? wordStart(model, position)
  // Tab and Enter both replace what is there, up to the end.
  const range = inLine(
    position,
    Math.min(start, position.column),
    Math.max(to ?? position.column, position.column)
  )
  return {
    incomplete: isIncomplete,
    suggestions: items.map((item) => ({ ...completionItem(item), range })),
  }
}

function completionItem(
  item: Completion
): Omit<monaco.languages.CompletionItem, "range"> {
  const { label, labelDetail, hint, insert = label } = item
  const command = commandOf(item)
  return {
    label:
      labelDetail || hint
        ? { label, detail: labelDetail, description: hint }
        : label,
    kind: kinds[item.kind],
    detail: item.detail,
    documentation: markdown(item.documentation),
    insertText: insert,
    insertTextRules: item.isSnippet
      ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
      : undefined,
    filterText: item.filter,
    sortText: item.sort,
    command: command ? { id: command, title: "" } : undefined,
    additionalTextEdits: item.edits?.map((edit) => ({
      range: {
        startLineNumber: edit.line,
        startColumn: edit.column,
        endLineNumber: edit.endLine,
        endColumn: edit.endColumn,
      },
      text: edit.text,
    })),
  }
}
