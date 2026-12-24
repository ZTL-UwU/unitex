import type { LanguageRegistration } from "shiki/core"

import type { GrammarEntry } from "./grammars.ts"

/**
 * Loads a language together with the ones it embeds, each file once.
 *
 * `add` gets all of them in one call, because a grammar only finds those that
 * are there when it is first used. A file that fails to load is left out, so
 * its code blocks are plain text, and is tried again next time. Rejects only
 * if the language itself fails.
 */
export function grammarLoader(
  list: Readonly<Record<string, GrammarEntry>>,
  add: (grammars: LanguageRegistration[]) => Promise<void>
) {
  const files = new Map<string, Promise<LanguageRegistration>>()

  const load = (name: string) => {
    let file = files.get(name)
    if (!file) {
      file = list[name]!.load().then(
        (module) => module.default as LanguageRegistration
      )
      files.set(name, file)
      file.catch(() => files.delete(name))
    }
    return file
  }

  return async (name: string) => {
    const embedded = list[name]!.embeds.filter((other) => other in list)
    const results = await Promise.allSettled([name, ...embedded].map(load))
    const own = results[0]!
    if (own.status === "rejected") throw own.reason
    await add(
      results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
    )
  }
}
