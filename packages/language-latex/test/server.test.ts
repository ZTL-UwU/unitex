import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type {
  LatexServer,
  ServerCompletions,
  ServerQuestion,
} from "../src/index.ts"
import { TestProject } from "./ask.ts"

type Item = ServerCompletions["items"][number]
const complete = vi.fn<LatexServer["complete"]>()
const explain = vi.fn<LatexServer["explain"]>()
const server: LatexServer = { complete, explain, close: () => {} }

beforeEach(() => {
  complete.mockReset().mockResolvedValue(null)
  explain.mockReset().mockResolvedValue(null)
})
afterEach(() => void vi.useRealTimers())

/** The word before the caret is replaced, as TexLab does it. */
const says = (items: (Item | string)[], isIncomplete = false) =>
  complete.mockImplementation(async ({ text, line, character }) => {
    const before = text.split("\n")[line]!.slice(0, character)
    return {
      isIncomplete,
      from: before.search(/[\w.-]*$/),
      to: character,
      items: items.map((item) =>
        typeof item === "string" ? { label: item } : item
      ),
    }
  })

test("adds commands to our own, each once", async () => {
  says([
    { label: "alpha", detail: "α, built-in" },
    { label: "aleph", detail: "ℵ, built-in" },
    { label: "alertsomeone", detail: "beamer.cls" },
    { label: "algebra", detail: "user-defined" },
    { label: "al@inside", detail: "x.sty" },
    { label: "left(" },
  ])
  const alone = await new TestProject().list("Text \\al|")
  const project = new TestProject({}, server)
  const list = (await project.list("Text \\al|"))!
  const labels = list.map(({ label }) => label)
  // Before those that need another package.
  expect(labels.slice(0, 5)).toEqual([
    ...["\\alph", "\\Alph", "\\alpha", "\\aleph", "\\alertsomeone"],
  ])
  expect(labels.filter((label) => label !== "\\alertsomeone")).toEqual(
    alone!.map(({ label }) => label)
  )
  expect(list[4]).toMatchObject({
    hint: "beamer",
    kind: "command",
  })
  expect(labels).not.toContain("\\algebra")
  expect(labels).not.toContain("\\al@inside")
  expect(await project.accept("Text \\ale|", "\\alertsomeone")).toBe(
    "Text \\alertsomeone|"
  )
})

test("changes nothing without an answer", async () => {
  const alone = new TestProject()
  const joined = new TestProject({}, server)
  for (const [marked, path] of [
    ["\\al|"],
    ["\\begin{al|}"],
    ["\\usepackage{ti|}"],
    ["@ar|", "a.bib"],
    ["@article{a,\n  ti|", "a.bib"],
  ] as const) {
    expect(await joined.list(marked, path)).toEqual(
      await alone.list(marked, path)
    )
  }
  expect(complete).toHaveBeenCalledTimes(5)
  vi.spyOn(console, "warn").mockImplementation(() => {})
  complete.mockRejectedValue(new Error("Failed"))
  expect(await joined.list("\\al|")).toEqual(await alone.list("\\al|"))
})

test("does not wait long, and asks again then", async () => {
  vi.useFakeTimers()
  complete.mockReturnValue(new Promise(() => {}))
  const project = new TestProject({}, server)
  const place = project.place("\\al|")
  const signal = new AbortController().signal
  const answer = project.language.services[0]!.complete!(place, signal)
  await vi.advanceTimersByTimeAsync(50)
  expect(await answer).toMatchObject({ isIncomplete: true })
  expect((await answer)!.items.length).toBeGreaterThan(100)
  expect(vi.getTimerCount()).toBe(0)
})

test("does not wait again until the server has caught up", async () => {
  vi.useFakeTimers()
  let finish = () => {}
  complete.mockReturnValue(
    new Promise((resolve) => (finish = () => resolve(null)))
  )
  const project = new TestProject({}, server)
  const service = project.language.services[0]!
  const ask = (signal = new AbortController().signal) =>
    service.complete!(project.place("\\al|"), signal)
  const first = ask()
  await vi.advanceTimersByTimeAsync(50)
  expect(await first).toMatchObject({ isIncomplete: true })
  expect(await ask()).toMatchObject({ isIncomplete: true })
  expect(complete).toHaveBeenCalledOnce()
  finish()
  await vi.advanceTimersByTimeAsync(0)
  // Nobody wants this one any more.
  complete.mockResolvedValue(null)
  expect(await ask(AbortSignal.abort())).toBeNull()
  expect(complete).toHaveBeenCalledTimes(2)
})

test("takes what only the project can know from us", async () => {
  says(["other"])
  const project = new TestProject(
    { "a.tex": "\\label{one}\\newacronym{two}{b}{c}", "three.tex": "" },
    server
  )
  for (const marked of [
    "\\ref{o|}",
    "\\hyperref[o|]",
    "\\cite{o|}",
    "\\gls{|}",
    "\\input{|}",
    "\\label{o|}",
  ]) {
    expect((await project.labels(marked)) ?? []).not.toContain("other")
  }
})

test("asks again if there are more", async () => {
  const project = new TestProject({}, server)
  const service = project.language.services[0]!
  const ask = () =>
    service.complete!(project.place("\\a|"), new AbortController().signal)
  says(["alertsomeone"], true)
  expect((await ask())!.isIncomplete).toBe(true)
  says(["alertsomeone"])
  expect((await ask())!.isIncomplete).toBe(false)
})

test("shows one text, with the packages of all", async () => {
  const project = new TestProject(
    {
      "main.tex":
        "\\documentclass{beamer}\\usepackage{tikz, x}\\usepackage{file:///a}",
    },
    server
  )
  await project.list("é𝒳\n𝒳 \\al|pha", "chapters/one.tex")
  expect(complete).toHaveBeenCalledExactlyOnceWith({
    language: "latex",
    text: "\\documentclass{beamer}\\usepackage{tikz,x}\né𝒳\n𝒳 \\alpha\n",
    line: 2,
    character: 6,
  } satisfies ServerQuestion)
})

test("does not ask in prose, comments and names of new commands", async () => {
  says(["alertsomeone"])
  const project = new TestProject({}, server)
  expect(await project.list("Some wor|")).toBeNull()
  expect(await project.list("% \\al|")).toBeNull()
  expect(complete).not.toHaveBeenCalled()
  expect(await project.list("\\newcommand{\\al|}")).toBeNull()
  expect(
    await project.list("\\begin{verbatim}\n\\al|\n\\end{verbatim}")
  ).toBeNull()
})

test("adds environments with their end", async () => {
  says(["align", { label: "alerted", detail: "beamer.cls" }])
  const project = new TestProject({}, server)
  expect(await project.accept("\\begin{ale|}", "alerted")).toBe(
    "\\begin{alerted}\n\t|\n\\end{alerted}"
  )
  const labels = (await project.labels("\\begin{al|}"))!
  expect(labels.filter((label) => label === "align")).toHaveLength(1)
  expect(await project.labels("\\begin{center}\\end{|}")).toEqual(["center"])
})

test("adds to other lists, and has some of its own", async () => {
  const project = new TestProject({}, server)
  says(["tikz", "tikz-cd"])
  expect(await project.labels("\\usepackage{tik|}")).toEqual([
    "tikz",
    "tikz-cd",
  ])
  expect(await project.accept("\\usepackage{tik|x}", "tikz-cd")).toBe(
    "\\usepackage{tikz-cd|}"
  )
  says(["rgb"])
  expect(await project.accept("\\definecolor{x}{r|}")).toBe(
    "\\definecolor{x}{rgb|}"
  )
})

test("adds kinds of entries and fields, with braces", async () => {
  const project = new TestProject({}, server)
  says([
    { label: "@article" },
    { label: "@preamble" },
    { label: "@artwork", about: "A work of the `visual` arts.\n\nMore." },
  ])
  const list = (await project.list("@art|", "a.bib"))!
  expect(list.map(({ label }) => label)).toEqual(["@article", "@artwork"])
  expect(list[1]!.hint).toBe("A work of the visual arts")
  expect(await project.accept("@artw|", "@artwork", "a.bib")).toBe(
    "@artwork{|,\n\tauthor = {},\n\ttitle = {},\n\tyear = {},\n}"
  )
  says(["title", "titleaddon"])
  const fields = "@book{a,\n  titl|"
  expect(await project.labels(fields, "a.bib")).toEqual(["title", "titleaddon"])
  expect(await project.accept(fields, "titleaddon", "a.bib")).toBe(
    "@book{a,\n  titleaddon = {|},"
  )
})

test("explains what we cannot, as plain text", async () => {
  explain.mockResolvedValue({
    from: 12,
    to: 19,
    text: "<b>Draws</b> `a` [b](c)",
  })
  const project = new TestProject({}, server)
  expect(await project.explain("\\usepackage{ti|kz}")).toEqual(["Drawings"])
  expect(explain).not.toHaveBeenCalled()
  expect(await project.explain("\\usepackage{tik|z-dimline}")).toEqual([
    "\\<b\\>Draws\\<\\/b\\> a \\[b\\]\\(c\\)",
  ])
})
