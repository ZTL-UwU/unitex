import {
  openStoredProject,
  parseProjectPath,
  type ImportedFile,
  type ProjectId,
  type ProjectStorage,
} from "@unitex/project-model"
import { zipSync } from "fflate"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import { addFilesTo } from "../src/add-files.ts"
import { fileNameOf } from "../src/device-files.ts"
import { guessMain } from "../src/guess-main.ts"
import { openIndexedDbStorage } from "../src/indexeddb.ts"
import { holdOpen } from "../src/project-lock.ts"
import {
  cleanName,
  createFromTemplate,
  deleteProject,
  deleteUnusedFiles,
  exportStoredProject,
  importProject,
} from "../src/projects.ts"
import { newProject } from "../src/templates.ts"
import { unpackZip } from "../src/zip.ts"

const newStorage = () => openIndexedDbStorage(`projects-${crypto.randomUUID()}`)
const encode = (text: string) => new TextEncoder().encode(text)
const picture = new Uint8Array([137, 80, 78, 71, 0, 255])
const zipFile = (name: string, files: Record<string, string | Uint8Array>) =>
  new File(
    [
      zipSync(
        Object.fromEntries(
          Object.entries(files).map(([path, content]) => [
            path,
            typeof content === "string" ? encode(content) : content,
          ])
        )
      ),
    ],
    name
  )
async function openIn(storage: ProjectStorage, id: ProjectId) {
  const opened = openStoredProject((await storage.documents.load(id)).updates)
  return opened.ok ? opened.project : expect.fail("It does not open")
}

const files = (texts: Record<string, string>): ImportedFile[] =>
  Object.entries(texts).map(([path, text]) => {
    const parsed = parseProjectPath(path)
    if (!parsed.ok) throw new Error(path)
    return { path: parsed.path, kind: "text", text }
  })

test.each([
  ["the only document", { "notes.md": "", "paper.tex": "x" }, "paper.tex"],
  [
    "the file with a class, not its chapters",
    { "a.tex": "A", "z.tex": "\\documentclass{article}\\begin{document}" },
    "z.tex",
  ],
  [
    "not a class that is commented out",
    { "a.tex": "% \\documentclass{x}", "b.tex": "\\documentclass{x}" },
    "b.tex",
  ],
  [
    "the outer of two, and main before others",
    {
      "examples/main.tex": "\\documentclass{x}\n\\begin{document}",
      "main.tex": "\\documentclass{x}\n\\begin{document}",
      "slides.tex": "\\documentclass{x}\n\\begin{document}",
    },
    "main.tex",
  ],
  [
    "the parent of subfiles",
    {
      "one.tex": "\\documentclass[book]{subfiles}\n\\begin{document}",
      "book.tex": "\\documentclass{book}\n\\begin{document}",
    },
    "book.tex",
  ],
  ["main.typ", { "a.typ": "", "main.typ": "" }, "main.typ"],
])("builds %s", (_, texts, main) => {
  expect(guessMain(files(texts as Record<string, string>))?.main).toBe(main)
})

test.each([
  ["\\documentclass{article}", "lualatex"],
  ["% !TeX program = LuaLaTeX\n\\documentclass{article}", "lualatex"],
  ["%!TEX TS-program = xelatex\n\\documentclass{article}", "xelatex"],
  ["\\documentclass{article}\n\\usepackage{amsmath, fontspec}", "xelatex"],
  ["\\documentclass{ctexart}", "xelatex"],
  ["\\documentclass{article}\n\\usepackage{luacode}", "lualatex"],
  ["\\documentclass{article}\n% \\usepackage{fontspec}", "lualatex"],
])("reads from the document what it needs: %s", (text, engine) => {
  expect(guessMain(files({ "main.tex": text }))?.target).toMatchObject({
    language: "latex",
    engine,
  })
})

test.each([
  ["latexmkrc", "$pdf_mode = 1;", "", "pdflatex"],
  [".latexmkrc", "$pdf_mode=5;", "", "xelatex"],
  ["latexmkrc", "$pdf_mode=4;", "\\usepackage{fontspec}", "lualatex"],
  ["latexmkrc", "$pdf_mode=1;", "% !TeX program = xelatex", "xelatex"],
  ["latexmkrc", "# $pdf_mode = 5;", "", "lualatex"],
])("imports %s with %s and %s", async (path, config, text, engine) => {
  const storage = newStorage()
  const result = await importProject(storage, {
    kind: "zip",
    file: zipFile("Paper.zip", { "main.tex": text, [path]: config }),
  })
  if (!result.ok) return expect.fail(result.problem)
  expect((await openIn(storage, result.id)).view.target).toMatchObject({
    engine,
  })
})

test("starts articles and imported folders with LuaLaTeX", async () => {
  const storage = newStorage()
  const id = await createFromTemplate(storage, "Paper", "latex")
  const file = new File(["\\documentclass{article}"], "main.tex")
  Object.defineProperty(file, "webkitRelativePath", { value: "Paper/main.tex" })
  const folder = await importProject(storage, { kind: "folder", files: [file] })
  if (!folder.ok) return expect.fail(folder.problem)
  for (const project of [id, folder.id]) {
    expect((await openIn(storage, project)).view.target).toEqual({
      language: "latex",
      engine: "lualatex",
      texlive: "2026",
    })
  }
})

test("writes a title that cannot break the template", () => {
  const text = (language: "latex" | "typst") => {
    const [main] = newProject('5% & "x" \\ {#1}_$', language).files
    return main && "text" in main ? main.text : ""
  }
  expect(text("latex")).toContain(
    '\\title{5\\% \\& "x" \\textbackslash{} \\{\\#1\\}\\_\\$}'
  )
  expect(text("typst")).toContain('#let title = "5% & \\"x\\" \\\\ {#1}_$"')
})

test("takes names as the storage and file systems want them", () => {
  expect(cleanName("  ")).toBe("Untitled")
  expect(cleanName(`${"a".repeat(199)}😀`)).toHaveLength(199)
  expect(fileNameOf("a/b: c.")).toBe("a-b- c")
  expect(fileNameOf("...")).toBe("project")
})

test("imports an archive and exports the same", async () => {
  const storage = newStorage()
  const content = { "main.typ": "Hi\n", "img/a.png": picture }
  const outcome = await importProject(storage, {
    kind: "zip",
    file: zipFile("My paper (2).zip", content),
  })
  if (!outcome.ok) return expect.fail(outcome.problem)
  expect(outcome.name).toBe("My paper")
  const exported = await exportStoredProject(outcome.id, storage)
  expect(exported?.problems).toEqual([])
  const again = await unpackZip(exported!.zip)
  expect(again).toMatchObject({
    ok: true,
    files: expect.arrayContaining([
      { path: "main.typ", kind: "text", text: "Hi\n" },
      { path: "img/a.png", kind: "binary", bytes: picture },
    ]),
  })
})

test("names the main file if nothing can be built because it is not UTF-8", async () => {
  const outcomeOf = (files: Record<string, string | Uint8Array>) =>
    importProject(newStorage(), {
      kind: "zip",
      file: zipFile("Paper.zip", files),
    })
  const problemOf = async (files: Record<string, string | Uint8Array>) => {
    const outcome = await outcomeOf(files)
    return outcome.ok ? null : outcome
  }
  const latin1 = (text: string) =>
    Uint8Array.from(text, (letter) => letter.charCodeAt(0))
  const main = latin1("\\documentclass{article}\n\\begin{document}caf\xe9")
  expect(
    await problemOf({
      "a.tex": latin1("caf\xe9"),
      "paper.tex": main,
      "notes.md": "x",
    })
  ).toEqual({ ok: false, problem: "not-utf8", path: "paper.tex" })
  expect(await problemOf({ "notes.txt": main })).toEqual({
    ok: false,
    problem: "no-document",
  })
  // Neither a folder around it nor a chapter makes a difference.
  expect(
    await problemOf({ "Paper/main.tex": main, "Paper/chapter.tex": "Text" })
  ).toEqual({ ok: false, problem: "not-utf8", path: "main.tex" })
  // Another whole document can be built.
  expect(
    await outcomeOf({
      "Paper/old.tex": main,
      "Paper/main.tex": "\\documentclass{article}",
    })
  ).toMatchObject({
    ok: true,
    keptAsBinary: [{ path: "old.tex", reason: "not-utf8" }],
  })
})

test("leaves the outer folder if a name would not be allowed without it", async () => {
  const storage = newStorage()
  const pathsOf = async (inner: string) => {
    const outcome = await importProject(storage, {
      kind: "zip",
      file: zipFile("paper.zip", {
        "paper/main.typ": "",
        [`paper/${inner}`]: "",
      }),
    })
    if (!outcome.ok) return outcome.problem
    const { files } = (await openIn(storage, outcome.id)).view
    return files.map(({ path }) => path)
  }
  expect(await pathsOf("b.typ")).toEqual(["b.typ", "main.typ"])
  expect(await pathsOf("-b.typ")).toEqual(["paper/-b.typ", "paper/main.typ"])
})

test("deletes a project only while no window has it open", async () => {
  const storage = newStorage()
  const id = await createFromTemplate(storage, "X", "typst")
  const release = await holdOpen(id)
  expect(await deleteProject(storage, id)).toBe(false)
  expect(await storage.projects.get(id)).not.toBeNull()
  release()
  await expect.poll(() => deleteProject(storage, id)).toBe(true)
  expect(await storage.projects.list()).toEqual([])
  expect((await storage.documents.load(id)).updates).toEqual([])
})

test("deletes only files that nothing needs", async () => {
  const storage = newStorage()
  const outcome = await importProject(storage, {
    kind: "zip",
    file: zipFile("a.zip", { "main.typ": "", "a.png": picture }),
  })
  if (!outcome.ok) return expect.fail(outcome.problem)
  const unused = await storage.blobs.put(new Uint8Array([0, 1, 2]))
  const left = async () => {
    const hashes: string[] = []
    for await (const { hash } of storage.blobs.list()) hashes.push(hash)
    return hashes
  }
  const tomorrow = Date.now() + 24 * 60 * 60 * 1000
  await deleteUnusedFiles(storage)
  expect(await left()).toHaveLength(2)
  await deleteUnusedFiles(storage, { now: tomorrow })
  expect(await left()).toHaveLength(1)
  expect(await left()).not.toContain(unused)

  // A project that cannot be read may need anything.
  await storage.blobs.put(new Uint8Array([0, 1, 2]))
  await storage.documents.append(outcome.id, new Uint8Array([9, 9]))
  await deleteUnusedFiles(storage, { now: tomorrow })
  expect(await left()).toHaveLength(2)
})

test("keeps files that only the history has", async () => {
  const storage = newStorage()
  const outcome = await importProject(storage, {
    kind: "zip",
    file: zipFile("a.zip", { "main.typ": "", "a.png": picture }),
  })
  if (!outcome.ok) return expect.fail(outcome.problem)
  const { id } = outcome
  const project = await openIn(storage, id)
  project.deleteFile(project.fileAt("a.png")!.id)
  await storage.documents.append(id, Y.encodeStateAsUpdate(project.doc))
  const { cursor } = await storage.documents.load(id)
  const compact = (keep: "history" | "nothing") =>
    storage.documents.compact(
      id,
      cursor,
      Y.encodeStateAsUpdate(project.doc),
      keep
    )
  const count = async () => {
    let count = 0
    for await (const _ of storage.blobs.list()) count++
    return count
  }
  const now = Date.now() + 24 * 60 * 60 * 1000
  await deleteUnusedFiles(storage, { now })
  expect(await count()).toBe(1)
  await compact("history")
  await deleteUnusedFiles(storage, { now })
  expect(await count()).toBe(1)

  // It cannot tell what the history needs.
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(storage.documents, "loadHistory").mockRejectedValueOnce(new Error())
  await deleteUnusedFiles(storage, { now })
  expect(await count()).toBe(1)

  // An offline copy has no history.
  await compact("nothing")
  await deleteUnusedFiles(storage, { now, hasHistory: false })
  expect(await count()).toBe(0)
})

test("asks about files that others add while it asks", async () => {
  const storage = newStorage()
  const id = await createFromTemplate(storage, "X", "typst")
  const project = await openIn(storage, id)
  const asked: string[][] = []
  await addFilesTo(
    { project, blobs: storage.blobs },
    "",
    ["main.typ", "a.typ", "b.typ"].map((name) => new File(["mine"], name)),
    async (paths) => {
      asked.push([...paths])
      if (asked.length > 1) return false
      project.addFiles([{ path: "A.typ", text: "theirs" }])
      return true
    }
  )
  expect(asked).toEqual([["main.typ"], ["A.typ"]])
  const textAt = (path: string) => project.textOf(project.fileAt(path)!.id)
  expect(textAt("main.typ")).toBe("mine")
  expect(textAt("A.typ")).toBe("theirs")
  expect(textAt("b.typ")).toBe("mine")
})

test("adds files, and replaces only what it may", async () => {
  const storage = newStorage()
  const id = await createFromTemplate(storage, "X", "typst")
  const project = await openIn(storage, id)
  const target = { project, blobs: storage.blobs }
  const main = project.view.main!.id
  const add = (
    names: Record<string, string | Uint8Array<ArrayBuffer>>,
    may: boolean
  ) => {
    const asked: string[] = []
    const files = Object.entries(names).map(
      ([name, content]) => new File([content], name)
    )
    return addFilesTo(target, "", files, async (paths) => {
      asked.push(...paths)
      return may
    }).then((result) => ({ ok: result.ok, asked }))
  }
  expect(await add({ "a.txt": "a", "MAIN.typ": "new" }, false)).toEqual({
    ok: true,
    asked: ["main.typ"],
  })
  expect(project.textOf(main)).toContain("Introduction")
  expect(project.fileAt("a.txt")).not.toBeNull()

  await add({ "main.typ": "new" }, true)
  expect(project.textOf(main)).toBe("new")
  // Another kind of file takes its place, also as the main one.
  await add({ "main.typ": picture }, true)
  expect(project.view.main).toMatchObject({ kind: "binary", path: "main.typ" })
})
