import {
  codeToTokensBase,
  createShikiPrimitiveAsync,
  getLastGrammarState,
} from "shiki/core"
import { createOnigurumaEngine } from "shiki/engine/oniguruma"

import { grammarLoader } from "./grammar-loader.ts"
import { type GrammarName, grammars } from "./grammars.ts"
import type { LanguageId } from "./languages.ts"
import { themes } from "./themes.ts"
import type { ColouredText } from "./types.ts"

/** Lines at a time. Between them, the page can do something else. */
const AT_ONCE = 400
/** Longer ones are data and not something to read. */
const MAX_LINE = 5_000

/**
 * Not the one that Monaco has. That one always tokenizes in the theme that was
 * chosen last, so it would get the colours of ours.
 */
async function start() {
  const shiki = await createShikiPrimitiveAsync({
    themes: [themes.light],
    engine: createOnigurumaEngine(import("shiki/wasm")),
  })
  return {
    shiki,
    load: grammarLoader(grammars, (list) => shiki.loadLanguage(...list)),
  }
}
let started: ReturnType<typeof start> | undefined

/** Both themes have the same rules in the same order. */
const inBoth = new Map(
  themes.light.settings.map(({ settings }, i) => {
    const light = settings.foreground!.toLowerCase()
    const dark = themes.dark.settings[i]!.settings.foreground!
    return [light, `light-dark(${light}, ${dark})`]
  })
)
const plain = themes.light.fg.toLowerCase()

export async function colourLines(
  language: LanguageId,
  lines: readonly string[]
): Promise<ColouredText[][] | null> {
  if (language === "plaintext") return null
  if (!started) {
    started = start()
    started.catch(() => (started = undefined))
  }
  const { shiki, load } = await started
  await load(language satisfies GrammarName)

  const result: ColouredText[][] = []
  let grammarState: ReturnType<typeof getLastGrammarState> | undefined
  for (let i = 0; i < lines.length; i += AT_ONCE) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve))
    const tokens = codeToTokensBase(
      shiki,
      lines.slice(i, i + AT_ONCE).join("\n"),
      {
        lang: language,
        theme: themes.light.name,
        grammarState,
        tokenizeMaxLineLength: MAX_LINE,
      }
    )
    grammarState = getLastGrammarState(shiki, tokens)
    for (const line of tokens) {
      result.push(
        line.map(({ content, color = plain, fontStyle = 0 }) => ({
          text: content,
          color:
            color.toLowerCase() === plain
              ? null
              : (inBoth.get(color.toLowerCase()) ?? null),
          // As in vscode-textmate: 1 is italic, 2 is bold.
          isItalic: (fontStyle & 1) !== 0,
          isBold: (fontStyle & 2) !== 0,
        }))
      )
    }
  }
  return result
}
