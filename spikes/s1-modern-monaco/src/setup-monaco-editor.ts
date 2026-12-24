// The way out: the same app on Microsoft's package and Shiki. No import map, no plugin.
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker"
import * as monaco from "monaco-editor/editor"
import "monaco-editor/features/register.all"
import { shikiToMonaco } from "@shikijs/monaco"
import { createHighlighterCore } from "shiki/core"
import { createOnigurumaEngine } from "shiki/engine/oniguruma"
import { grammarSets, loadGrammar } from "virtual:grammars"
import dark from "tm-themes/themes/github-dark.json"
import light from "tm-themes/themes/github-light.json"

export async function setup() {
  ;(globalThis as any).MonacoEnvironment = { getWorker: () => new EditorWorker() }
  const names = [...new Set([...grammarSets.latex, ...grammarSets.typst])]
  const highlighter = await createHighlighterCore({
    themes: [light, dark] as any,
    langs: await Promise.all(names.map(loadGrammar)),
    engine: createOnigurumaEngine(import("shiki/wasm")),
  })
  for (const id of ["latex", "typst"]) monaco.languages.register({ id })
  shikiToMonaco(highlighter, monaco as any)
  return monaco as any
}
