import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  diffSnapshots,
  projectSnapshotSchema,
  sameRequirement,
  takeSnapshot,
  type Project,
  type ProjectSnapshot,
} from "../src/index.ts"
import { MemoryBlobStore } from "../src/memory.ts"
import { hash, idOf, latex, projectWith, typst } from "./helpers.ts"

const png = new Uint8Array([1, 2, 3])

async function setup() {
  const blobs = new MemoryBlobStore()
  const blob = { hash: await blobs.put(png), size: 3 }
  return {
    blobs,
    blob,
    project: projectWith("a/b.tex", { path: "c.png", blob }),
  }
}

async function take(
  project: Project,
  blobs: MemoryBlobStore,
  previous?: ProjectSnapshot
) {
  const result = await takeSnapshot(project, blobs, previous)
  if (!result.ok) throw new Error(result.problem)
  return result
}

test("a snapshot has every file and the requirement", async () => {
  const { project, blobs, blob } = await setup()
  const { snapshot, problems } = await take(project, blobs)
  expect(problems).toEqual([])
  expect(projectSnapshotSchema.parse(snapshot)).toEqual({
    requirement: { ...latex, main: "main.tex" },
    files: [
      { path: "a/b.tex", content: { kind: "text", text: "a/b.tex" } },
      {
        path: "c.png",
        content: { kind: "binary", hash: blob.hash, bytes: png },
      },
      { path: "main.tex", content: { kind: "text", text: "Hello" } },
    ],
  })
})

test("edits made while files load are not in it", async () => {
  const { project, blobs } = await setup()
  const taking = take(project, blobs)
  project.replaceContent(idOf(project, "main.tex"), "later")
  project.renameFile(idOf(project, "a/b.tex"), "z.tex")
  project.renameFile(idOf(project, "main.tex"), "other.tex")
  const { snapshot } = await taking
  expect(snapshot.requirement.main).toBe("main.tex")
  expect(snapshot.files.map(({ path }) => path)).toEqual([
    "a/b.tex",
    "c.png",
    "main.tex",
  ])
  expect(snapshot.files[2]!.content).toEqual({ kind: "text", text: "Hello" })
})

test("only what changed is read and sent again", async () => {
  const { project, blobs } = await setup()
  const get = vi.spyOn(blobs, "get")
  const read = vi.spyOn(Y.Text.prototype as { toString(): string }, "toString")
  const first = (await take(project, blobs)).snapshot
  read.mockClear()

  project.replaceContent(idOf(project, "main.tex"), "Hello!")
  const second = (await take(project, blobs, first)).snapshot
  expect(diffSnapshots(first, second)).toEqual([
    {
      type: "write",
      path: "main.tex",
      content: { kind: "text", text: "Hello!" },
    },
  ])
  expect(get).toHaveBeenCalledTimes(1)
  // Once by the operation and once to read the new text.
  expect(read.mock.contexts.every((text) => String(text) === "Hello!")).toBe(
    true
  )
  read.mockRestore()
  const third = (await take(project, blobs, second)).snapshot
  expect(diffSnapshots(second, third)).toEqual([])
})

test("deletions come first, so a file can become a folder", async () => {
  const { project, blobs } = await setup()
  const first = (await take(project, blobs)).snapshot
  project.renameFile(idOf(project, "a/b.tex"), "a")
  const second = (await take(project, blobs)).snapshot
  project.renameFile(idOf(project, "a"), "A/c")
  const third = (await take(project, blobs)).snapshot
  const steps = (a: ProjectSnapshot, b: ProjectSnapshot) =>
    diffSnapshots(a, b).map(({ type, path }) => `${type} ${path}`)
  expect(steps(first, second)).toEqual(["delete a/b.tex", "write a"])
  expect(steps(second, third)).toEqual(["delete a", "write A/c"])
})

test("content that is missing, unreadable or of another size is reported", async () => {
  const { project, blobs, blob } = await setup()
  project.addFiles([
    { path: "d.png", blob: { hash: hash("d"), size: 1 } },
    { path: "e.png", blob: { hash: blob.hash, size: 99 } },
  ])
  const first = await take(project, blobs)
  const problem = (path: string, hash: string, problem: string) => ({
    file: idOf(project, path),
    path,
    hash,
    problem,
  })
  expect(first.problems).toEqual([
    problem("d.png", hash("d"), "missing"),
    problem("e.png", blob.hash, "wrong-size"),
  ])
  expect(first.snapshot.files.map(({ path }) => path)).toEqual([
    "a/b.tex",
    "c.png",
    "e.png",
    "main.tex",
  ])

  // It turns up later, without any change to the document.
  blobs.stored.set(hash("d"), { bytes: new Uint8Array(1), storedAt: 0 })
  expect((await takeSnapshot(project, blobs)).problems[0]).toEqual(
    problem("d.png", hash("d"), "unreadable")
  )
  vi.spyOn(blobs, "get").mockResolvedValue(new Uint8Array(1))
  const second = await take(project, blobs, first.snapshot)
  expect(diffSnapshots(first.snapshot, second.snapshot)).toMatchObject([
    { type: "write", path: "d.png" },
  ])
})

test("no snapshot without a main file or with broken meta", async () => {
  const { project, blobs } = await setup()
  const main = idOf(project, "main.tex")
  project.deleteFile(main)
  expect(await takeSnapshot(project, blobs)).toEqual({
    ok: false,
    problem: "main",
    problems: [],
  })
  project.addFiles([{ path: "m", blob: { hash: hash("e"), size: 1 } }])
  project.setMain(idOf(project, "m"))
  expect(await takeSnapshot(project, blobs)).toMatchObject({
    problem: "main",
    problems: [{ path: "m", problem: "missing" }],
  })
  project.doc.getMap("meta").set("target", "x")
  expect(await takeSnapshot(project, blobs)).toMatchObject({
    problem: "target",
  })
  project.doc.getMap("meta").set("schemaVersion", 2)
  expect(await takeSnapshot(project, blobs)).toMatchObject({ problem: "meta" })
})

test("requirements are compared by value", async () => {
  const { project, blobs } = await setup()
  const read = async () => (await take(project, blobs)).snapshot.requirement
  const first = await read()
  expect(sameRequirement(first, await read())).toBe(true)
  project.setTarget({ ...latex, engine: "xelatex" })
  const second = await read()
  expect(sameRequirement(first, second)).toBe(false)
  project.setTarget(typst)
  expect(sameRequirement(second, await read())).toBe(false)
  project.setTarget(latex)
  project.renameFile(idOf(project, "main.tex"), "x.tex")
  expect(sameRequirement(first, await read())).toBe(false)
})
