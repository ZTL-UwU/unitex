import type { CommandInfo } from "@unitex/compiler-api"
import type { LanguageService, TextPlace } from "@unitex/editor"
import { createProject, type ProjectPath } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { CompileState } from "../src/compile-session.ts"
import { languageServices } from "../src/language-services.ts"
import { createStore } from "../src/store.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const command = (name: string): CommandInfo => ({
  name,
  args: 0,
  optionalFirst: false,
})

async function open() {
  const created = createProject({
    target: { language: "latex", engine: "pdflatex", texlive: "2026" },
    main: "main.tex",
    files: [
      { path: "main.tex", text: "\\usepackage{one}\n" },
      { path: "other.tex", text: "\\newcommand{\\mine}{x}\\label{here}" },
    ],
  })
  if (!created.ok) throw new Error("Not created")
  const { project } = created
  const store = createStore({ live: null } as CompileState)
  const commands = vi.fn(async () => [command("fromengine")])
  const languages = languageServices({
    project,
    compile: {
      getState: store.getState,
      subscribe: store.subscribe,
      commands,
    },
  })
  const services = await languages.load()
  const latex = services.find(({ language }) => language === "latex")!
  let revision = 0
  return {
    project,
    commands,
    languages,
    build: (late = false) =>
      store.set({
        live: { result: { revision: ++revision, ok: true, late } } as never,
      }),
    labels: (typed: string) => labels(latex, typed),
  }
}

async function labels(service: LanguageService, typed: string) {
  const place: TextPlace = {
    path: "main.tex" as ProjectPath,
    line: 1,
    column: typed.length + 1,
    lineText: typed,
    text: () => typed,
  }
  const answer = await service.complete!(place, new AbortController().signal)
  return answer?.items.map(({ label }) => label) ?? []
}

test("completes from the project's texts, as they are now", async () => {
  const { project, labels } = await open()
  expect(await labels("\\mi")).toContain("\\mine")
  expect(await labels("\\ref{")).toEqual(["here"])
  const { id } = project.fileAt("other.tex")!
  project.deleteFile(id)
  expect(await labels("\\mi")).not.toContain("\\mine")
  expect(await labels("\\input{")).toEqual([])
})

test("asks the engine after a build, and again for other packages", async () => {
  const { project, commands, labels, build } = await open()
  // A completion never waits for the engine.
  expect(await labels("\\fr")).toContain("\\frac")
  expect(commands).not.toHaveBeenCalled()
  build()
  await vi.advanceTimersByTimeAsync(2000)
  expect(commands).toHaveBeenCalledTimes(1)
  expect(await labels("\\from")).toContain("\\fromengine")

  // The same packages have the same commands.
  build()
  await vi.advanceTimersByTimeAsync(2000)
  expect(commands).toHaveBeenCalledTimes(1)

  commands.mockResolvedValueOnce([command("newer")])
  const main = project.fileAt("main.tex")!
  if (main.kind === "text") main.text.insert(0, "\\usepackage{two}\n")
  build(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(commands).toHaveBeenCalledTimes(1)
  build()
  await vi.advanceTimersByTimeAsync(2000)
  expect(await labels("\\new")).toContain("\\newer")

  // An engine that starts again says nothing, which is no reason to forget.
  commands.mockResolvedValueOnce([])
  if (main.kind === "text") main.text.insert(0, "\\usepackage{three}\n")
  build()
  await vi.advanceTimersByTimeAsync(2000)
  expect(commands).toHaveBeenCalledTimes(3)
  expect(await labels("\\new")).toContain("\\newer")
})

test("does nothing after the project is closed", async () => {
  const { commands, languages, build } = await open()
  build()
  languages.dispose()
  build()
  await vi.advanceTimersByTimeAsync(5000)
  expect(commands).not.toHaveBeenCalled()
})
