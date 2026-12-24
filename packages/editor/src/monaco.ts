import { textmateThemeToMonacoTheme } from "@shikijs/monaco"
import * as monaco from "monaco-editor/editor"
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker"

import "./features.ts"
import "./editor.css"
import { grammars } from "./grammars.ts"
import { highlight } from "./highlight.ts"
import { type LanguageId, languageRules } from "./languages.ts"
import { themes } from "./themes.ts"

/** Sets Monaco up for the whole page. Import `monaco` from here only. */

globalThis.MonacoEnvironment = {
  ...globalThis.MonacoEnvironment,
  getWorker: () => new EditorWorker(),
}

for (const id of Object.keys(grammars)) {
  monaco.languages.register({ id })
}
for (const [id, rules] of Object.entries(languageRules)) {
  monaco.languages.setLanguageConfiguration(id, rules)
}

// The themes are there before the highlighter, and also if it fails to load.
for (const theme of Object.values(themes)) {
  monaco.editor.defineTheme(
    theme.name,
    textmateThemeToMonacoTheme(theme) as monaco.editor.IStandaloneThemeData
  )
}

/** Follows the class that `globals.css` uses. It applies to all editors. */
function applyTheme() {
  const isDark = document.documentElement.classList.contains("dark")
  monaco.editor.setTheme((isDark ? themes.dark : themes.light).name)
}
applyTheme()
new MutationObserver(applyTheme).observe(document.documentElement, {
  attributeFilter: ["class"],
})

/** Makes a model, always with a real `Uri`, a language and LF line ends. */
export function createModel(text: string, language: LanguageId, name: string) {
  highlight(language, applyTheme)
  const model = monaco.editor.createModel(
    text,
    language,
    monaco.Uri.from({ scheme: "unitex", path: `/${name}` })
  )
  // An empty file would otherwise get CRLF on Windows.
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  return model
}

/** For a file whose name has changed. */
export function setLanguage(
  model: monaco.editor.ITextModel,
  language: LanguageId
) {
  highlight(language, applyTheme)
  monaco.editor.setModelLanguage(model, language)
}

export { monaco }
