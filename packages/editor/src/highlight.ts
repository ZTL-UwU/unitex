import { shikiToMonaco } from "@shikijs/monaco"
import * as monaco from "monaco-editor/editor"
import { createShikiPrimitiveAsync } from "shiki/core"
import { createOnigurumaEngine } from "shiki/engine/oniguruma"

import { grammarLoader } from "./grammar-loader.ts"
import { type GrammarName, grammars } from "./grammars.ts"
import type { LanguageId } from "./languages.ts"
import { themes } from "./themes.ts"

type Provider = monaco.languages.TokensProvider
type State = monaco.languages.IState & {
  ruleStack: { equals(other: unknown): boolean }
}

/**
 * `shikiToMonaco` connects the grammars that are loaded when it is called. We
 * load them later, so it gets every language at once, and we keep what it makes
 * for each until the grammar is there.
 */
async function connect(afterwards: () => void) {
  const highlighter = await createShikiPrimitiveAsync({
    themes: [themes.light, themes.dark],
    engine: createOnigurumaEngine(import("shiki/wasm")),
  })
  const names = Object.keys(grammars) as GrammarName[]
  const loaded = new Set<string>()
  const providers = new Map<string, Provider>()
  shikiToMonaco(
    {
      ...highlighter,
      getLoadedLanguages: () => names,
      getLanguage: (name) =>
        loaded.has(name as string)
          ? highlighter.getLanguage(name)
          : ({ name } as ReturnType<typeof highlighter.getLanguage>),
    },
    {
      editor: monaco.editor,
      languages: {
        getLanguages: () => names.map((id) => ({ id })),
        setTokensProvider: (id: string, provider: Provider) =>
          providers.set(id, provider),
      },
    } as unknown as Parameters<typeof shikiToMonaco>[1]
  )
  afterwards()

  const load = grammarLoader(grammars, (list) =>
    highlighter.loadLanguage(...list)
  )
  return async (name: GrammarName) => {
    await load(name)
    loaded.add(name)
    monaco.languages.setTokensProvider(name, comparable(providers.get(name)!))
  }
}

/**
 * After an edit, Monaco colours the lines below until one ends in the same
 * state as before. The states of `@shikijs/monaco` 4.8.2 are never the same, so
 * each key press would colour the rest of the file again.
 */
function comparable(provider: Provider): Provider {
  const wrap = (inner: State): WrappedState => ({
    inner,
    clone: () => wrap(inner),
    equals: (other) =>
      inner.ruleStack.equals((other as WrappedState).inner.ruleStack),
  })
  return {
    getInitialState: () => wrap(provider.getInitialState() as State),
    tokenize(line, state) {
      const result = provider.tokenize(line, (state as WrappedState).inner)
      return { ...result, endState: wrap(result.endState as State) }
    },
  }
}
type WrappedState = monaco.languages.IState & { inner: State }

let connected: ReturnType<typeof connect> | undefined
const requested = new Map<GrammarName, Promise<void>>()

/**
 * Loads the colours of a language, once. If that fails, the text stays plain
 * and the next file in this language tries again.
 *
 * `afterwards` runs when the themes are connected, which selects the first one.
 */
export function highlight(language: LanguageId, afterwards: () => void) {
  if (language === "plaintext" || requested.has(language)) return
  if (!connected) {
    connected = connect(afterwards)
    connected.catch(() => (connected = undefined))
  }
  const request = connected.then((load) => load(language))
  requested.set(language, request)
  request.catch((error: unknown) => {
    requested.delete(language)
    console.warn(`No colours for ${language}:`, error)
  })
}
