import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { readFile, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  createProject,
  projectPath,
  type Bytes,
  type Project,
} from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { projectKeySchema } from "../src/project-key.ts"
import { createChoices } from "../src/main/choices.ts"
import { requests, type Desktop } from "../src/messages.ts"
import { syncFolder, type FolderSync } from "../src/page/folder-sync.ts"

const id = projectKeySchema.parse(crypto.randomUUID())
const main = projectPath("main.tex")
const never = () => Promise.reject(new Error("Not asked"))
let home: string
let picked: string
let choices: ReturnType<typeof createChoices>
let project: Project
let blobs: MemoryBlobStore
let sync: FolderSync | null
/** What the app says of its own storage. */
let saveProblem: "full" | null
let isReadOnly: boolean
let saved: Set<() => void>

const ask = vi.fn<Desktop["folder"]>(async (request) =>
  requests.folder.output.parse(
    structuredClone(
      await choices.folder(
        requests.folder.input.parse(structuredClone(request))
      )
    )
  )
)

beforeEach(async () => {
  home = mkdtempSync(join(realpathSync(tmpdir()), "unitex-sync-"))
  picked = "paper"
  mkdirSync(join(home, "paper"))
  choices = createChoices({
    data: join(home, "data"),
    file: join(home, "choices.json"),
    records: join(home, "records"),
    pickFolder: async () => join(home, picked),
    accountOf: () => null,
    askToMix: never,
    askToRepair: never,
    askForShellEscape: never,
    show: never,
    onShellEscape: never,
  })
  await choices.ask(id, "chooseFolder")
  blobs = new MemoryBlobStore()
  const created = createProject({
    target: { language: "latex", engine: "pdflatex", texlive: "2026" },
    main,
    files: [{ path: main, text: "1" }],
  })
  if (!created.ok) throw new Error("No project")
  project = created.project
  saveProblem = null
  isReadOnly = false
  saved = new Set()
  ask.mockClear()
})
afterEach(async () => {
  sync?.stop()
  sync = null
  await choices.close()
  rmSync(home, { recursive: true })
})

const start = () =>
  (sync = syncFolder({
    id,
    document: {
      project,
      save: () => Promise.resolve(saveProblem === null),
      getSaveProblem: () => saveProblem,
      isReadOnly: () => isReadOnly,
      subscribe(listener) {
        saved.add(listener)
        return () => saved.delete(listener)
      },
    },
    blobs,
    ask,
  }))
function setSaveProblem(problem: typeof saveProblem) {
  saveProblem = problem
  for (const listener of [...saved]) listener()
}
const outside = (path: string) => join(home, "paper", path)
const written = (path: string, text: string) =>
  vi.waitFor(async () => {
    expect(await readFile(outside(path), "utf8")).toBe(text)
  }, 5000)
const edit = (text: string) =>
  project.replaceContent(project.fileAt(main)!.id, text)
const conflicts = () => sync!.getState().conflicts
/** Lets the main process answer `op` only after `work`. */
function during(op: string, work: () => unknown) {
  const real = ask.getMockImplementation()!
  ask.mockImplementation(async (request) => {
    const reply = await real(request)
    if (request.op === op) {
      ask.mockImplementation(real)
      await work()
    }
    return reply
  })
}

test("writes the project, and then each change", async () => {
  const bytes = new TextEncoder().encode("picture") as Bytes
  const hash = await blobs.put(bytes)
  const blob = { hash, size: bytes.length }
  project.addFiles([{ path: "a.png", blob }])
  start()
  await written("main.tex", "1")
  await written("a.png", "picture")
  edit("2")
  project.addFiles([{ path: "parts/b.tex", text: "b" }])
  project.deleteFile(project.fileAt("a.png")!.id)
  await written("main.tex", "2")
  await written("parts/b.tex", "b")
  await expect(readFile(outside("a.png"))).rejects.toThrow("ENOENT")
  // Only what changed is sent.
  expect(ask.mock.calls.map(([{ op }]) => op)).toEqual([
    "open",
    "write",
    "check",
    "apply",
  ])
})

test("keeps a file in the folder whose content cannot be loaded", async () => {
  await writeFile(outside("a.png"), "from before")
  const hash = await new MemoryBlobStore().put(
    new TextEncoder().encode("elsewhere") as Bytes
  )
  project.addFiles([{ path: "a.png", blob: { hash, size: 9 } }])
  start()
  await written("main.tex", "1")
  edit("2")
  await written("main.tex", "2")
  await written("a.png", "from before")
})

test("takes the version from the folder into the project, when asked", async () => {
  start()
  await written("main.tex", "1")
  await writeFile(outside("main.tex"), "from outside")
  await sync!.check()
  expect(conflicts()).toMatchObject([{ path: main, kind: "changed" }])
  // Nothing happens before the person decides.
  edit("2")
  await sync!.check()
  expect(await readFile(outside("main.tex"), "utf8")).toBe("from outside")

  await sync!.resolve(conflicts(), "folder")
  expect(project.textOf(project.fileAt(main)!.id)).toBe("from outside")
  expect(conflicts()).toEqual([])
  edit("3")
  await written("main.tex", "3")
})

test("replaces the file in the folder, when asked, but not a later version", async () => {
  start()
  await written("main.tex", "1")
  await writeFile(outside("main.tex"), "from outside")
  await sync!.check()
  const seen = conflicts()
  await writeFile(outside("main.tex"), "even later")
  await sync!.resolve(seen, "project")
  expect(await readFile(outside("main.tex"), "utf8")).toBe("even later")
  await sync!.resolve(seen, "folder")
  expect(sync!.getState().notTaken).toEqual([{ path: main, reason: "changed" }])
  expect(project.textOf(project.fileAt(main)!.id)).toBe("1")
  await sync!.resolve(conflicts(), "project")
  await written("main.tex", "1")
  expect(conflicts()).toEqual([])
})

test("a file that was deleted outside comes back or goes from the project", async () => {
  project.addFiles([{ path: "b.tex", text: "b" }])
  start()
  await written("b.tex", "b")
  await unlink(outside("b.tex"))
  await sync!.check()
  expect(conflicts()).toMatchObject([{ path: "b.tex", kind: "deleted" }])
  await sync!.resolve(conflicts(), "project")
  await written("b.tex", "b")
  await unlink(outside("b.tex"))
  await sync!.check()
  await sync!.resolve(conflicts(), "folder")
  expect(project.fileAt("b.tex")).toBeNull()
  expect(conflicts()).toEqual([])
})

test("a file that the project deleted, but someone changed, is left or deleted", async () => {
  project.addFiles([
    { path: "b.tex", text: "b" },
    { path: "c.tex", text: "c" },
  ])
  start()
  await written("c.tex", "c")
  for (const name of ["b.tex", "c.tex"]) {
    await writeFile(outside(name), "changed")
    project.deleteFile(project.fileAt(name)!.id)
  }
  await sync!.check()
  expect(conflicts()).toMatchObject([
    { path: "b.tex", deleting: true },
    { path: "c.tex", deleting: true },
  ])
  const [b, c] = conflicts()
  await sync!.resolve([b!], "folder")
  await sync!.resolve([c!], "project")
  expect(conflicts()).toEqual([])
  expect(await readFile(outside("b.tex"), "utf8")).toBe("changed")
  await expect(readFile(outside("c.tex"))).rejects.toThrow("ENOENT")
})

test("says that the folder is gone, and writes there again when asked", async () => {
  start()
  await written("main.tex", "1")
  rmSync(join(home, "paper"), { recursive: true })
  await sync!.check()
  expect(sync!.getState().problem).toBe("other-folder")
  edit("2")
  await sync!.check()
  expect(sync!.getState().problem).toBe("other-folder")
  await sync!.retry(true)
  expect(sync!.getState().problem).toBeNull()
  await written("main.tex", "2")
})

test("does nothing without a folder, until there is one", async () => {
  await choices.ask(id, "leaveFolder")
  start()
  await sync!.check()
  edit("2")
  expect(sync!.getState()).toMatchObject({ problem: null, conflicts: [] })
  await choices.ask(id, "chooseFolder")
  await sync!.retry()
  await written("main.tex", "2")
  await choices.ask(id, "leaveFolder")
  await sync!.retry()
  edit("3")
  await sync!.check()
  expect(sync!.getState().problem).toBeNull()
  await written("main.tex", "2")
})

test("writes the last change when it stops, at once", async () => {
  start()
  await written("main.tex", "1")
  edit("2")
  ask.mockClear()
  sync!.stop()
  // The window may be gone after this.
  expect(ask).toHaveBeenCalledTimes(1)
  await written("main.tex", "2")
  edit("3")
  expect(ask).toHaveBeenCalledTimes(1)
})

test("goes on in another folder, although the window got the focus meanwhile", async () => {
  start()
  await written("main.tex", "1")
  picked = "other"
  mkdirSync(join(home, "other"))
  await choices.ask(id, "chooseFolder")
  const errors = vi.spyOn(console, "error").mockReturnValue()
  // An edit while the new folder opens, and all that the focus starts.
  during("open", () => {
    edit("2")
    return sync!.check()
  })
  await sync!.retry()
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
  edit("3")
  await vi.waitFor(async () => {
    expect(await readFile(join(home, "other", main), "utf8")).toBe("3")
  }, 5000)
  expect(sync!.getState().problem).toBeNull()
  expect(await readFile(outside("main.tex"), "utf8")).toBe("1")
})

test("the folder gets nothing that the app could not store", async () => {
  start()
  await written("main.tex", "1")
  setSaveProblem("full")
  edit("2")
  await sync!.check()
  sync!.flush()
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(await readFile(outside("main.tex"), "utf8")).toBe("1")
  setSaveProblem(null)
  await written("main.tex", "2")
})

test("nor what it could not store while a file was loaded", async () => {
  const bytes = new Uint8Array([1, 2, 3])
  const hash = await blobs.put(bytes)
  const get = vi.spyOn(blobs, "get").mockImplementation(async () => {
    setSaveProblem("full")
    edit("2")
    return bytes
  })
  start()
  await written("main.tex", "1")
  project.addFiles([{ path: "a.png", blob: { hash, size: bytes.length } }])
  await vi.waitFor(() => expect(get).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(await readFile(outside("main.tex"), "utf8")).toBe("1")
  setSaveProblem(null)
  await written("main.tex", "2")
})

test("keeps a version in the folder until the app has stored it", async () => {
  start()
  await written("main.tex", "1")
  await writeFile(outside("main.tex"), "from outside")
  await sync!.check()
  setSaveProblem("full")
  await sync!.resolve(conflicts(), "folder")
  expect(sync!.getState().notTaken).toEqual([
    { path: main, reason: "not-stored" },
  ])
  // It could be the only copy.
  edit("2")
  setSaveProblem(null)
  await sync!.check()
  expect(await readFile(outside("main.tex"), "utf8")).toBe("from outside")
  expect(conflicts()).toMatchObject([{ path: main, kind: "changed" }])
})

test("a project that closes meanwhile takes nothing over", async () => {
  start()
  await written("main.tex", "1")
  await writeFile(outside("main.tex"), "from outside")
  await sync!.check()
  during("read", () => sync!.stop())
  await sync!.resolve(conflicts(), "folder")
  expect(project.textOf(project.fileAt(main)!.id)).toBe("1")
  // Found when the project opens, without waiting for the focus.
  start()
  await vi.waitFor(() =>
    expect(conflicts()).toMatchObject([{ path: main, kind: "changed" }])
  )
  expect(await readFile(outside("main.tex"), "utf8")).toBe("from outside")
})

test.each([
  ["not-text", Buffer.from("caf\xe9", "latin1")],
  ["not-text", Buffer.from("a\0b")],
  ["too-large", Buffer.alloc(6 * 1024 * 1024, "a")],
  ["too-large", Buffer.alloc(51 * 1024 * 1024, "a")],
])(
  "leaves a version that is %s in the folder, and says so",
  async (reason, bytes) => {
    start()
    await written("main.tex", "1")
    await writeFile(outside("main.tex"), bytes)
    await sync!.check()
    await sync!.resolve(conflicts(), "folder")
    expect(sync!.getState().notTaken).toEqual([{ path: main, reason }])
    expect(project.textOf(project.fileAt(main)!.id)).toBe("1")
    expect(conflicts()).toHaveLength(1)
    expect((await readFile(outside("main.tex"))).equals(bytes)).toBe(true)
    // The other version is still a choice.
    await sync!.resolve(conflicts(), "project")
    expect(sync!.getState().notTaken).toEqual([])
    await written("main.tex", "1")
  }
)

test("takes nothing into a project that the person can only read", async () => {
  start()
  await written(main, "1")
  await writeFile(outside(main), "outside")
  await sync!.check()
  isReadOnly = true
  await sync!.resolve(conflicts(), "folder")
  expect(sync!.getState().notTaken).toEqual([
    { path: main, reason: "read-only" },
  ])
  expect(project.textOf(project.fileAt(main)!.id)).toBe("1")
  expect(await readFile(outside(main), "utf8")).toBe("outside")
  // The other way still works.
  await sync!.resolve(conflicts(), "project")
  await written(main, "1")
})
