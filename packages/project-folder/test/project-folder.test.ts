import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

import { projectPath } from "@unitex/project-model"
import { describe, expect, test, vi } from "vitest"

import {
  forgetProjectFolder,
  forgetProjectFolders,
  openProjectFolder,
  setAsideRecords,
} from "../src/index.ts"
import {
  binary,
  clean,
  deletes,
  listing,
  makeDisk,
  openFolder,
  project,
  report,
  text,
  writes,
  type Disk,
} from "./setup.ts"

const windows = process.platform === "win32"
const root = process.getuid?.() === 0

const at = (disk: Disk, name: string) => path.join(disk.folder, name)
const read = (disk: Disk, name: string) => readFileSync(at(disk, name), "utf8")
const modified = (disk: Disk, name: string) =>
  statSync(at(disk, name), { bigint: true }).mtimeNs

const options = (disk: Disk) => ({
  folder: disk.folder,
  records: disk.records,
  project: "one",
})

describe("writing", () => {
  test("writes a project, and then only what changed", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const image = await binary("fig/a b/plot.png", Uint8Array.of(0, 255, 10))
    const files = [...project({ "main.tex": "é\n", "sec/one.tex": "1" }), image]
    expect(await folder.write(files)).toEqual(clean)
    expect(listing(disk.folder)).toEqual([
      "fig/",
      "fig/a b/",
      "fig/a b/plot.png",
      "main.tex",
      "sec/",
      "sec/one.tex",
    ])
    expect(read(disk, "main.tex")).toBe("é\n")
    expect([...readFileSync(at(disk, image.path))]).toEqual([0, 255, 10])

    const before = modified(disk, "main.tex")
    expect(await folder.apply([writes("sec/one.tex", "2")])).toEqual(clean)
    expect(await folder.write([...files.slice(0, 2), image])).toEqual(clean)
    expect(read(disk, "sec/one.tex")).toBe("1")
    expect(modified(disk, "main.tex")).toBe(before)
  })

  test("renames, and lets a file and a folder change places", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a/b.tex": "b", c: "c", "old/x.tex": "x" }))
    const changed = project({ a: "file", "c/d.tex": "d", "new/x.tex": "x" })
    expect(await folder.write(changed)).toEqual(clean)
    expect(listing(disk.folder)).toEqual([
      "a",
      "c/",
      "c/d.tex",
      "new/",
      "new/x.tex",
    ])
  })

  test("changes only the case of a name", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "Intro.tex": "x", "Fig/a.tex": "a" }))
    expect(
      await folder.write(project({ "intro.tex": "x", "fig/a.tex": "a" }))
    ).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["fig/", "fig/a.tex", "intro.tex"])
  })

  test("keeps folders that hold anything else", async () => {
    const disk = makeDisk()
    mkdirSync(at(disk, "theirs"))
    const folder = await openFolder(disk)
    await folder.write(project({ "theirs/a": "a", "ours/b": "b" }))
    writeFileSync(at(disk, "ours/notes"), "mine")
    expect(await folder.write([])).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["ours/", "ours/notes", "theirs/"])
  })

  test("does not delete a file whose content is not at hand", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "main.tex": "m", "plot.png": "p" }))
    const unavailable = [projectPath("plot.png")]
    expect(
      await folder.write(project({ "main.tex": "n" }), { unavailable })
    ).toEqual(clean)
    expect(read(disk, "plot.png")).toBe("p")
    expect(await folder.apply([deletes("plot.png")])).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["main.tex"])
  })

  test("can be told later that a content is not at hand", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "main.tex": "m", "plot.png": "p" }))
    const unavailable = [projectPath("plot.png")]
    const gone = [deletes("plot.png")]
    expect(await folder.apply(gone, { unavailable })).toEqual(clean)
    expect(await folder.apply([writes("main.tex", "n")])).toEqual(clean)
    expect(read(disk, "plot.png")).toBe("p")
    expect(await folder.apply([], { unavailable: [] })).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["main.tex"])
  })

  test("writes the first of files that cannot exist together", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const { skipped, conflicts } = await report(
      folder.write([
        ...project({ "a.tex": "1", "A.tex": "2", b: "3", "B/c": "4" }),
        text("a.tex", "5"),
      ])
    )
    expect(conflicts).toEqual([])
    expect(skipped.map(({ path, reason }) => `${path} ${reason}`)).toEqual([
      "A.tex clash",
      "B/c clash",
      "a.tex clash",
    ])
    expect(listing(disk.folder)).toEqual(["a.tex", "b"])
    expect(read(disk, "a.tex")).toBe("1")
    const freed = await folder.apply([deletes("a.tex"), deletes("b")])
    expect(freed).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["A.tex", "B/", "B/c"])
  })

  test("writes paths longer than Windows usually allows", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const long = `${"d".repeat(120)}/${"e".repeat(120)}/${"f".repeat(200)}.tex`
    expect(await folder.write(project({ [long]: "deep" }))).toEqual(clean)
    expect(await folder.write([])).toEqual(clean)
    expect(listing(disk.folder)).toEqual([])
  })

  test.skipIf(windows)("never makes a file executable", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "run.sh": "1" }))
    expect(statSync(at(disk, "run.sh")).mode & 0o111).toBe(0)
    chmodSync(at(disk, "run.sh"), 0o700)
    expect(await folder.write(project({ "run.sh": "2" }))).toEqual(clean)
    expect(statSync(at(disk, "run.sh")).mode & 0o777).toBe(0o600)
  })
})

describe("changes from outside", () => {
  test("are left alone and reported until settled", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const files = { "a.tex": "a", "b.tex": "b", "c.tex": "c" }
    await folder.write(project(files))
    writeFileSync(at(disk, "a.tex"), "theirs")
    unlinkSync(at(disk, "b.tex"))
    writeFileSync(at(disk, "new.tex"), "also theirs")

    const checked = await folder.check()
    expect(checked).toMatchObject({
      ok: true,
      conflicts: [
        { path: "a.tex", kind: "changed", deleting: false },
        { path: "b.tex", kind: "deleted", found: null, deleting: false },
      ],
    })
    const { conflicts, failed } = await report(
      folder.write(
        project({ "a.tex": "a2", "b.tex": "b2", "c.tex": "c2", "new.tex": "n" })
      )
    )
    expect(failed).toEqual([])
    expect(conflicts.map(({ path, kind }) => `${path} ${kind}`)).toEqual([
      "a.tex changed",
      "b.tex deleted",
      "new.tex foreign",
    ])
    expect(read(disk, "a.tex")).toBe("theirs")
    expect(read(disk, "new.tex")).toBe("also theirs")
    expect(read(disk, "c.tex")).toBe("c2")
    expect(existsSync(at(disk, "b.tex"))).toBe(false)

    for (const { path, found } of conflicts) await folder.settle(path, found)
    expect(await folder.apply([])).toEqual(clean)
    expect(read(disk, "a.tex")).toBe("a2")
    expect(read(disk, "b.tex")).toBe("b2")
    expect(read(disk, "new.tex")).toBe("n")
  })

  test("can be taken over", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    writeFileSync(at(disk, "a.tex"), "theirs")
    const result = await folder.read(projectPath("a.tex"))
    if (!result.ok || result.version.kind !== "file") throw new Error()
    expect(Buffer.from(result.version.bytes).toString()).toBe("theirs")
    // Someone types before the project is written again.
    await folder.settle(projectPath("a.tex"), result.version.hash)
    expect(await folder.write(project({ "a.tex": "theirs!" }))).toEqual(clean)
    expect(read(disk, "a.tex")).toBe("theirs!")
  })

  test("are a conflict again if they go on after the person looked", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    writeFileSync(at(disk, "a.tex"), "theirs")
    const { conflicts } = await report(folder.write(project({ "a.tex": "b" })))
    writeFileSync(at(disk, "a.tex"), "theirs, later")
    await folder.settle(projectPath("a.tex"), conflicts[0]!.found)
    const again = await report(folder.apply([]))
    expect(again.conflicts).toMatchObject([{ path: "a.tex", kind: "changed" }])
    expect(read(disk, "a.tex")).toBe("theirs, later")
  })

  test("are reported by each write, whatever the project has", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const before = project({ "a.tex": "a", "b.tex": "b" })
    await folder.write(before)
    writeFileSync(at(disk, "a.tex"), "theirs")
    const changed = await report(
      folder.write(project({ "a.tex": "a2", "b.tex": "b" }))
    )
    expect(changed.conflicts).toHaveLength(1)
    // Undone in the project, but not in the folder.
    const undone = await report(folder.write(before))
    expect(undone.conflicts).toEqual(changed.conflicts)

    writeFileSync(at(disk, "a.tex"), "a")
    expect(await folder.apply([])).toEqual(clean)
  })

  test("after the person decided are a conflict again", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    writeFileSync(at(disk, "a.tex"), "theirs")
    const seen = await folder.read(projectPath("a.tex"))
    if (!seen.ok || seen.version.kind !== "file") throw new Error()
    writeFileSync(at(disk, "a.tex"), "theirs, later")
    await folder.settle(projectPath("a.tex"), seen.version.hash)
    const taken = folder.write(project({ "a.tex": "theirs" }))
    expect((await report(taken)).conflicts).toMatchObject([
      { path: "a.tex", kind: "changed" },
    ])
  })

  test("stop a deletion, until settled or released", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a", "b.tex": "b" }))
    writeFileSync(at(disk, "a.tex"), "theirs")
    writeFileSync(at(disk, "b.tex"), "theirs")
    const { conflicts } = await report(folder.write([]))
    expect(conflicts).toMatchObject([
      { path: "a.tex", kind: "changed", deleting: true },
      { path: "b.tex", kind: "changed", deleting: true },
    ])
    await folder.settle(conflicts[0]!.path, conflicts[0]!.found)
    await folder.release(conflicts[1]!.path)
    expect(await folder.write([])).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["b.tex"])
  })

  test("that match the project are no conflict", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a", "b.tex": "b" }))
    writeFileSync(at(disk, "a.tex"), "same")
    unlinkSync(at(disk, "b.tex"))
    expect(await folder.write(project({ "a.tex": "same" }))).toEqual(clean)
    expect(await folder.check()).toEqual({
      ok: true,
      conflicts: [],
      failed: [],
    })
  })

  test("are found although size and time are as before", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "aaaa" }))
    await folder.check()
    for (const content of ["bbbb", "cccc"]) {
      writeFileSync(at(disk, "a.tex"), content)
      const { conflicts } = await report(
        folder.write(project({ "a.tex": "x" }))
      )
      expect(conflicts).toHaveLength(1)
    }
  })

  test("a file that was there before with the same content is not deleted", async () => {
    const disk = makeDisk()
    writeFileSync(at(disk, "a.tex"), "a")
    writeFileSync(at(disk, "b.tex"), "b")
    const folder = await openFolder(disk)
    expect(await folder.write(project({ "a.tex": "a", "b.tex": "b" }))).toEqual(
      clean
    )
    const { conflicts } = await report(folder.write(project({ "b.tex": "b2" })))
    expect(conflicts).toMatchObject([
      { path: "a.tex", kind: "foreign", deleting: true },
    ])
    expect(read(disk, "a.tex")).toBe("a")
    expect(read(disk, "b.tex")).toBe("b2")
    // Not after we have written to it either.
    await folder.write([])
    expect(listing(disk.folder)).toEqual(["a.tex", "b.tex"])
  })
})

describe("the folder", () => {
  test("is known again later, also after it moved", async () => {
    const disk = makeDisk()
    const first = await openProjectFolder(options(disk))
    if (!first.ok) throw new Error(first.problem)
    expect(first).toMatchObject({ known: false, occupied: false })
    await first.folder.write(project({ "a.tex": "a" }))
    await first.folder.close()

    const moved = { ...disk, folder: `${disk.folder} moved` }
    renameSync(disk.folder, moved.folder)
    expect(await openProjectFolder(options(disk))).toEqual({
      ok: false,
      problem: "missing",
    })
    const second = await openProjectFolder(options(moved))
    if (!second.ok) throw new Error(second.problem)
    expect(second).toMatchObject({ known: true, occupied: false })
    expect(await second.folder.write([])).toEqual(clean)
    expect(listing(moved.folder)).toEqual([])
    await second.folder.close()
  })

  test("a copy starts without what we know, and keeps its files", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a", "b.tex": "b" }))
    await folder.close()
    const copy = { ...disk, folder: `${disk.folder} copy` }
    cpSync(disk.folder, copy.folder, { recursive: true })
    const opened = await openProjectFolder(options(copy))
    if (!opened.ok) throw new Error(opened.problem)
    expect(opened).toMatchObject({ known: false, occupied: true })
    const { conflicts } = await report(
      opened.folder.write(project({ "a.tex": "a", "b.tex": "newer" }))
    )
    expect(conflicts).toMatchObject([{ path: "b.tex", kind: "foreign" }])
    await opened.folder.close()
  })

  test("another one at the same place is not taken for ours", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    renameSync(disk.folder, `${disk.folder} away`)
    expect(await folder.write(project({ "a.tex": "b" }))).toEqual({
      ok: false,
      problem: "missing",
    })
    mkdirSync(disk.folder)
    expect(await folder.check()).toEqual({ ok: false, problem: "other-folder" })
    await folder.close()
    expect(await openProjectFolder(options(disk))).toEqual({
      ok: false,
      problem: "other-folder",
    })
    const again = await openFolder(disk, { startOver: true })
    expect(await again.write(project({ "a.tex": "b" }))).toEqual(clean)
  })

  test("comes back with what changed while it was away", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    renameSync(disk.folder, `${disk.folder} away`)
    await folder.apply([writes("a.tex", "b")])
    renameSync(`${disk.folder} away`, disk.folder)
    expect(await folder.apply([])).toEqual(clean)
    expect(read(disk, "a.tex")).toBe("b")
  })

  test("belongs to one project and one writer", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const busy = { ok: false, problem: "busy" }
    expect(await openProjectFolder(options(disk))).toEqual(busy)
    const taken = { ok: false, problem: "taken", project: "one" }
    const other = { ...options(disk), project: "two" }
    expect(await openProjectFolder(other)).toEqual(taken)
    const inner = at(disk, "inner")
    expect(
      await openProjectFolder({ ...other, folder: inner, create: true })
    ).toEqual(taken)
    expect(
      await openProjectFolder({ ...other, folder: path.dirname(disk.folder) })
    ).toMatchObject({ ok: false })

    const forget = { project: "one", records: disk.records }
    expect(forgetProjectFolder(forget)).toEqual(busy)
    await folder.close()
    expect(forgetProjectFolder(forget)).toEqual({ ok: true })
    await openFolder(disk, { project: "two" })
  })

  test("can be an unsuitable one", async () => {
    const disk = makeDisk()
    const problem = async (folder: string) => {
      const result = await openProjectFolder({ ...options(disk), folder })
      return result.ok ? null : result.problem
    }
    writeFileSync(at(disk, "file"), "")
    mkdirSync(disk.records)
    expect(await problem(at(disk, "file"))).toBe("not-a-folder")
    expect(await problem(at(disk, "none"))).toBe("missing")
    expect(await problem(homedir())).toBe("unsuitable")
    expect(await problem(path.parse(homedir()).root)).toBe("unsuitable")
    expect(await problem(disk.records)).toBe("unsuitable")
  })

  test.skipIf(windows || root)("can be read-only, later too", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "a.tex": "a" }))
    chmodSync(disk.folder, 0o500)
    const { failed } = await report(folder.write(project({ "a.tex": "b" })))
    expect(failed).toEqual([{ path: "a.tex", problem: "not-allowed" }])
    await folder.close()
    expect(await openProjectFolder(options(disk))).toEqual({
      ok: false,
      problem: "not-allowed",
    })
    chmodSync(disk.folder, 0o700)
    const again = await openFolder(disk)
    expect(await again.write(project({ "a.tex": "b" }))).toEqual(clean)
  })

  test("needs records that work", async () => {
    const disk = makeDisk()
    writeFileSync(disk.records, "no folder")
    const problem = { ok: false, problem: "records" }
    expect(await openProjectFolder(options(disk))).toEqual(problem)
    unlinkSync(disk.records)
    mkdirSync(disk.records)
    writeFileSync(path.join(disk.records, "folders.db"), "x".repeat(5000))
    const damaged = { ok: false, problem: "records-damaged" }
    expect(await openProjectFolder(options(disk))).toEqual(damaged)
    const { records } = disk
    expect(forgetProjectFolder({ project: "one", records })).toEqual(damaged)
  })

  test("with new records, no file from before is ours", async () => {
    const disk = makeDisk()
    const { records } = disk
    const folder = await openFolder(disk)
    const files = { "a.tex": "a", "b.tex": "b", "c.tex": "c" }
    await folder.write(project(files))
    await folder.close()
    writeFileSync(at(disk, "b.tex"), "theirs")
    writeFileSync(path.join(records, "folders.db"), "x".repeat(5000))

    setAsideRecords(records)
    const [name] = readdirSync(path.dirname(records)).filter((name) =>
      name.startsWith("records-damaged-")
    )
    const kept = path.join(path.dirname(records), name!, "folders.db")
    expect(readFileSync(kept, "utf8")).toBe("x".repeat(5000))

    const again = await openFolder(disk)
    const { conflicts } = await report(
      again.write(project({ ...files, "b.tex": "b2" }))
    )
    expect(conflicts).toMatchObject([{ path: "b.tex", kind: "foreign" }])
    // What is the same goes on, but is not ours to delete.
    const next = await report(again.write(project({ "a.tex": "a2" })))
    expect(next.conflicts).toMatchObject([
      { path: "c.tex", kind: "foreign", deleting: true },
    ])
    expect(readFileSync(at(disk, "a.tex"), "utf8")).toBe("a2")
    expect(readFileSync(at(disk, "b.tex"), "utf8")).toBe("theirs")
    expect(readFileSync(at(disk, "c.tex"), "utf8")).toBe("c")
  })

  test("sets damaged records aside next to others of the same moment", async () => {
    const { records } = makeDisk()
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      for (const content of ["1", "2", "3"]) {
        mkdirSync(records)
        writeFileSync(path.join(records, "folders.db"), content)
        setAsideRecords(records)
      }
    } finally {
      vi.useRealTimers()
    }
    const parent = path.dirname(records)
    const kept = readdirSync(parent)
      .filter((name) => name.startsWith("records-damaged-"))
      .map((name) =>
        readFileSync(path.join(parent, name, "folders.db"), "utf8")
      )
    expect(kept.sort()).toEqual(["1", "2", "3"])
  })

  test("forgets some projects, but not one that is open", async () => {
    const disk = makeDisk()
    const { records } = disk
    const isGone = (project: string) => project !== "kept"
    expect(forgetProjectFolders({ records, isGone })).toEqual({ ok: true })
    expect(existsSync(records)).toBe(false)
    const paths = ["one", "two", "kept"].map((name) =>
      path.join(disk.outside, name)
    )
    const [one, two, kept] = paths
    const open = (project: string, folder: string) =>
      openProjectFolder({ records, project, folder, create: true })
    const [first, second, third] = [
      await open("one", one!),
      await open("two", two!),
      await open("kept", kept!),
    ]
    if (!first.ok || !second.ok || !third.ok) throw new Error("Not opened")
    await first.folder.write(project({ "a.tex": "a" }))
    await first.folder.close()
    await third.folder.close()
    const busy = { ok: false, problem: "busy" }
    expect(forgetProjectFolders({ records, isGone })).toEqual(busy)
    await second.folder.close()
    expect(readFileSync(path.join(one!, "a.tex"), "utf8")).toBe("a")
    const free = await open("new", one!)
    if (!free.ok) throw new Error(free.problem)
    await free.folder.close()
    for (const [name, folder] of [
      ["two", two!],
      ["kept", kept!],
    ] as const) {
      const taken = { ok: false, problem: "taken", project: name }
      expect(await open("new", folder)).toEqual(taken)
    }
  })

  test("answers after it was closed", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const waiting = folder.write(project({ "a.tex": "a" }))
    const closing = folder.close()
    const late = folder.apply([writes("a.tex", "b")])
    expect(await waiting).toEqual(clean)
    await closing
    expect(await late).toEqual({ ok: false, problem: "closed" })
    expect(await folder.check()).toEqual({ ok: false, problem: "closed" })
    expect(read(disk, "a.tex")).toBe("a")
  })

  test("can be a private one, without records", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk, { records: null })
    expect(await folder.write(project({ "a/b.tex": "b" }))).toEqual(clean)
    expect(await folder.apply([deletes("a/b.tex")])).toEqual(clean)
    expect(listing(disk.folder)).toEqual([])
    expect(existsSync(disk.records)).toBe(false)
  })
})
