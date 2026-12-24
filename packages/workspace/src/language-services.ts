import type { CommandInfo } from "@unitex/compiler-api"
import type { LanguageService } from "@unitex/editor"
import type { LatexLanguage } from "@unitex/language-latex"
import type { Project } from "@unitex/project-model"

import type { CompileSession } from "./compile-session.ts"

export interface LanguageServices {
  /** Loads the languages. An editor without them is better than none. */
  load(): Promise<LanguageService[]>
  dispose(): void
}

/** How long nothing happens before the texts are read, in milliseconds. */
const PAUSE = 1000

/** Completes and explains the texts of one project. */
export function languageServices({
  project,
  compile,
}: {
  project: Project
  compile: Pick<CompileSession, "getState" | "subscribe" | "commands">
}): LanguageServices {
  let latex: LatexLanguage | null = null
  let loading: Promise<LanguageService[]> | null = null
  let commands: readonly CommandInfo[] = []
  /** The packages that `commands` belongs to. Null before the first answer. */
  let known: string | null = null
  /** The last build whose commands have been looked at. */
  let seen: unknown = null
  let isDisposed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Reads ahead, so that the next completion has less to do. */
  function readLater() {
    if (!latex || isDisposed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      latex!.update()
      void askEngine()
    }, PAUSE)
  }

  /** After a build with other packages than the last one that answered. */
  async function askEngine() {
    const result = compile.getState().live?.result ?? null
    if (!latex || !result || result.late || result === seen) return
    seen = result
    const requirement = latex.requirement()
    if (requirement === known) return
    const answer = await compile.commands()
    // Nothing comes from an engine that is starting again.
    if (answer.length === 0) return
    commands = answer
    known = requirement
  }

  const subscriptions = [
    project.onChange(readLater),
    compile.subscribe(() => {
      if ((compile.getState().live?.result ?? null) !== seen) readLater()
    }),
  ]

  async function load(): Promise<LanguageService[]> {
    try {
      const { createLatexLanguage } = await import("@unitex/language-latex")
      latex = createLatexLanguage({
        files: () =>
          project.view.files.map(({ id, path }) => ({
            path,
            text: () => project.textOf(id),
          })),
        engineCommands: () => commands,
      })
      readLater()
      return latex.services
    } catch (error) {
      console.error("The completions could not be loaded:", error)
      loading = null
      return []
    }
  }

  return {
    load: () => (loading ??= load()),
    dispose() {
      isDisposed = true
      clearTimeout(timer)
      for (const stop of subscriptions) stop()
    },
  }
}
