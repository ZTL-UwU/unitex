import { projectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import { createTypstLanguage } from "../src/index.ts"
import { localServer, open, type Opened } from "./harness.ts"

const never = new AbortController().signal
const format = ({ language }: Opened, text: string, path = "main.typ") =>
  language.format!({ path: projectPath(path), text }, never)

test("formats the text of the editor", async () => {
  const opened = await open({ "main.typ": "old" })
  const text = `= Title 😀
#let   f( x,y )=x+y
#table(columns:3,[a],[b])
Prose   stays
in its lines. 😀 #f(1,2)
`
  const result = await format(opened, text)
  expect(result).toBe(`= Title 😀
#let f(x, y) = x + y
#table(
  columns: 3,
  [a], [b],
)
Prose   stays
in its lines. 😀 #f(1, 2)
`)
  expect(await format(opened, result!)).toBe(result)
})

test("does not touch a text with a mistake in it", async () => {
  const opened = await open({ "main.typ": "" })
  expect(await format(opened, "#let f(x = \n")).toBeNull()
})

test("starts when it is needed, also if LaTeX builds the project", async () => {
  const opened = await open({ "main.typ": "", "a.typ": "" })
  opened.language.dispose()
  const { project } = opened
  project.setTarget({ language: "latex", engine: "pdflatex", texlive: "2026" })
  const language = createTypstLanguage({
    project,
    blobs: { get: async () => null } as never,
    startServer: localServer(),
  })
  expect(await format({ ...opened, language }, "#f( 1 )\n", "a.typ")).toBe(
    "#f(1)\n"
  )
  language.dispose()
})

test("says so if there is no Tinymist", async () => {
  const opened = await open({ "main.typ": "" })
  opened.language.dispose()
  await expect(format(opened, "a")).rejects.toThrow("not there")
})

test("tries again when asked, after it was given up", async () => {
  const { project } = await open({ "main.typ": "" })
  let isOffline = true
  let starts = 0
  const start = localServer()
  const language = createTypstLanguage({
    project,
    blobs: { get: async () => null } as never,
    startServer: async (host) => {
      starts++
      if (isOffline) throw new Error("Offline")
      return start(host)
    },
  })
  const opened = { language } as Opened
  await expect(format(opened, "#f( 1 )\n")).rejects.toThrow("not there")
  expect(starts).toBe(2)
  isOffline = false
  expect(await format(opened, "#f( 1 )\n")).toBe("#f(1)\n")
  expect(starts).toBe(3)
  language.dispose()
})
