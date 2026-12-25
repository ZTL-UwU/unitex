import type { CommandInfo } from "@unitex/compiler-api"
import type { LanguageService } from "@unitex/editor"
import type { LatexLanguage, LatexServer } from "@unitex/language-latex"
import type { TypstLanguage } from "@unitex/language-typst"
import type { BlobStore, Project } from "@unitex/project-model"

import type { CompileSession, CompileState } from "./compile-session.ts"

export interface LanguageServices {
  /** Loads the languages. An editor without one of them is better than none. */
  load(): Promise<LanguageService[]>
  dispose(): void
}

/** How long nothing happens before the texts are read, in milliseconds. */
const PAUSE = 1000

/** On the page's own origin. Every shell serves Typst's packages there. */
const PACKAGES_URL = "/typst-packages/"

/** Completes and explains the texts of one project. */
export function languageServices({
  project,
  compile,
  typst: forTypst,
  latexServer,
}: {
  project: Project
  compile: Pick<CompileSession, "getState" | "subscribe" | "commands">
  /** Typst is not completed without it. */
  typst?: { blobs: BlobStore; preview: CompileSession["preview"] }
  /** It is closed with the project. */
  latexServer?: LatexServer
}): LanguageServices {
  let latex: LatexLanguage | null = null
  let typst: TypstLanguage | null = null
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

  /** Its 32 MB must not delay the first page, nor load for LaTeX. */
  function startTypst() {
    if (!typst || project.view.target?.language !== "typst") return
    if (isBusy(compile.getState(), forTypst!.preview)) return
    typst.start()
  }

  const subscriptions = [
    project.onChange(readLater),
    project.onChange(startTypst),
    compile.subscribe(startTypst),
    ...(forTypst ? [forTypst.preview.subscribe(startTypst)] : []),
    compile.subscribe(() => {
      if ((compile.getState().live?.result ?? null) !== seen) readLater()
    }),
  ]

  const loadLatex = once(async () => {
    const { createLatexLanguage } = await import("@unitex/language-latex")
    latex = createLatexLanguage({
      files: () =>
        project.view.files.map(({ id, path }) => ({
          path,
          text: () => project.textOf(id),
        })),
      engineCommands: () => commands,
      server: latexServer,
    })
    readLater()
    return latex.services
  })

  const loadTypst = once(async () => {
    if (!forTypst) return []
    const { createTypstLanguage } = await import("@unitex/language-typst")
    if (isDisposed) return []
    typst = createTypstLanguage({
      project,
      blobs: forTypst.blobs,
      packagesUrl: PACKAGES_URL,
    })
    startTypst()
    return [typst]
  })

  return {
    load: async () => (await Promise.all([loadLatex(), loadTypst()])).flat(),
    dispose() {
      isDisposed = true
      clearTimeout(timer)
      for (const stop of subscriptions) stop()
      typst?.dispose()
      latexServer?.close()
    },
  }
}

/** After a failure, the next call tries again. */
function once(load: () => Promise<LanguageService[]>) {
  let loading: Promise<LanguageService[]> | null = null
  return () =>
    (loading ??= load().catch((error: unknown) => {
      console.error("The completions could not be loaded:", error)
      loading = null
      return []
    }))
}

/** Until the first page is there, or it is clear that none will come. */
function isBusy(
  { problem, choice, live }: CompileState,
  preview: CompileSession["preview"]
): boolean {
  if (problem) return false
  if (!choice) return true
  if (!live || live.failure) return false
  if (!live.result) return true
  const { pageCount, failed } = preview.getState()
  return live.previewRevision !== null && pageCount === 0 && !failed
}
