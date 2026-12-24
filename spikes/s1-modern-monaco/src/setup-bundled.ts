// Vite bundles everything. No import map, no CDN option, no IndexedDB cache.
// Needs the `modernMonaco()` plugin from vite.config.ts.
import EditorWorker from "modern-monaco/editor-worker-main?worker"
import { init } from "modern-monaco/core"
import { initShiki } from "modern-monaco/shiki"
import { grammarSets, loadGrammar } from "virtual:grammars"
import dark from "tm-themes/themes/github-dark.json"
import light from "tm-themes/themes/github-light.json"

export async function setup() {
  const highlighter = await initShiki({
    themes: [light, dark] as any,
  })
  // The library calls this the first time a model uses a language. Load the
  // whole set in one call, so no grammar is compiled before its embedded ones.
  highlighter.loadGrammarFromCDN = async (...ids) => {
    const wanted = new Set(ids.flatMap((id) => grammarSets[id] ?? []))
    const loaded = new Set(highlighter.getLoadedLanguages())
    const missing = [...wanted].filter((name) => !loaded.has(name))
    if (missing.length)
      await highlighter.loadLanguage(
        ...(await Promise.all(missing.map(loadGrammar)))
      )
  }
  const monaco = await init({ highlighter, defaultTheme: "github-light" })
  // init() replaced MonacoEnvironment. The worker starts on first use, so this
  // is early enough.
  // `?library-worker` leaves it out, to show what happens then.
  if (!location.search.includes("library-worker"))
    (globalThis as any).MonacoEnvironment.getWorker = () => new EditorWorker()
  return monaco
}
