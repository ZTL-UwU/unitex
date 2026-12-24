import { languageOf } from "./languages.ts"
import { createModel, monaco } from "./monaco.ts"
import { baseOptions, createElement } from "./options.ts"
import { english } from "./text.ts"
import type { CodeEditor, DiffOptions, DiffView } from "./types.ts"

let count = 0

export function createDiffView(options: DiffOptions): DiffView {
  const { path, text = english } = options
  const element = createElement()
  const language = languageOf(path)
  const name = `diff-${++count}`
  const original = createModel(options.before, language, `${name}/before`)
  const modified = createModel(options.after, language, `${name}/after`)
  const view = monaco.editor.createDiffEditor(element, {
    ...baseOptions(options),
    diffWordWrap: options.wrap === false ? "off" : "on",
    readOnly: true,
    domReadOnly: true,
    renderMarginRevertIcon: false,
    renderOverviewRuler: false,
  })
  view.setModel({ original, modified })
  setLabel(view.getOriginalEditor(), `${text.before}: ${path}`)
  setLabel(view.getModifiedEditor(), `${text.after}: ${path}`)

  return {
    element,
    dispose() {
      // The view lets go of the models before they are disposed.
      view.setModel(null)
      view.dispose()
      original.dispose()
      modified.dispose()
      element.remove()
    },
  }
}

/**
 * For screen readers. The diff editor has options for this, but it clears the
 * labels whenever another option changes, even while it starts.
 */
function setLabel(editor: CodeEditor, ariaLabel: string) {
  const update = () => {
    if (editor.getRawOptions().ariaLabel !== ariaLabel) {
      editor.updateOptions({ ariaLabel })
    }
  }
  update()
  editor.onDidChangeConfiguration(update)
}
