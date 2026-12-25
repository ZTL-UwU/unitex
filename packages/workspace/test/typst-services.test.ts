import type { TypstLanguage } from "@unitex/language-typst"
import type { PreviewState } from "@unitex/preview"
import { createProject, type BlobStore } from "@unitex/project-model"
import { beforeEach, expect, test, vi } from "vitest"

import type { CompileState } from "../src/compile-session.ts"
import { languageServices } from "../src/language-services.ts"
import { createStore } from "../src/store.ts"

const tinymist = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock("@unitex/language-typst", () => ({
  createTypstLanguage: tinymist.create,
}))
const start = vi.fn()
const dispose = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  tinymist.create.mockReturnValue({
    language: "typst",
    start,
    dispose,
  } satisfies TypstLanguage)
})

const typst = { language: "typst", version: "0.15.1" } as const
const latex = {
  language: "latex",
  engine: "pdflatex",
  texlive: "2026",
} as const

function open(target: typeof typst | typeof latex = typst) {
  const created = createProject({
    target,
    main: "main.typ",
    files: [{ path: "main.typ", text: "" }],
  })
  if (!created.ok) throw new Error("Not created")
  const { project } = created
  const compile = createStore({ choice: null, live: null } as CompileState)
  const preview = createStore({ pageCount: 0, failed: false } as PreviewState)
  const languages = languageServices({
    project,
    compile: { ...compile, commands: async () => [] },
    typst: { blobs: {} as BlobStore, preview: preview as never },
  })
  /** The build has ended, and the first page is drawn. */
  const showPage = () => {
    compile.set({
      choice: {},
      live: { result: {}, previewRevision: 1 },
    } as never)
    preview.set({ pageCount: 1 })
  }
  return { project, compile, preview, languages, showPage }
}

test("Tinymist starts after the first page", async () => {
  const { languages, compile, showPage } = open()
  const services = await languages.load()
  expect(services.map(({ language }) => language)).toContain("typst")
  compile.set({ choice: {}, live: {} } as never)
  compile.set({ live: { result: {}, previewRevision: 1 } } as never)
  expect(start).not.toHaveBeenCalled()
  showPage()
  expect(start).toHaveBeenCalled()

  languages.dispose()
  expect(dispose).toHaveBeenCalledOnce()
  start.mockClear()
  compile.set({})
  expect(start).not.toHaveBeenCalled()
})

test("it starts if there will be no page", async () => {
  const { languages, compile } = open()
  await languages.load()
  compile.set({ choice: {}, live: { failure: {} } } as never)
  expect(start).toHaveBeenCalled()
})

test("it starts for LaTeX only once the project is Typst's", async () => {
  const { project, languages, showPage } = open(latex)
  await languages.load()
  showPage()
  expect(start).not.toHaveBeenCalled()
  project.setTarget(typst)
  expect(start).toHaveBeenCalled()
})

test("one language that fails to load does not take the other along", async () => {
  const { languages } = open()
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  tinymist.create.mockImplementationOnce(() => {
    throw new Error("No connection")
  })
  const services = await languages.load()
  expect(services.map(({ language }) => language)).toContain("latex")
  expect(error).toHaveBeenCalledOnce()
  // The next try only loads what is missing.
  const again = await languages.load()
  expect(again).toEqual([...services, expect.objectContaining({ start })])
})
