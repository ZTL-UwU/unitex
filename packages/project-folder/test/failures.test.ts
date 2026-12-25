import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"

import { describe, expect, test } from "vitest"

import { openProjectFolder } from "../src/index.ts"
import { hashOf } from "../src/files.ts"
import { idOf } from "../src/place.ts"
import {
  clean,
  listing,
  makeDisk,
  openFolder,
  project,
  report,
  type Disk,
} from "./setup.ts"

const at = (disk: Disk, name: string) => path.join(disk.folder, name)
/** Makes changes in the folder fail. Windows and root do not care. */
const cannotFail = process.platform === "win32" || process.getuid?.() === 0
function failing<T>(disk: Disk, work: () => Promise<T>): Promise<T> {
  chmodSync(disk.folder, 0o500)
  return work().finally(() => chmodSync(disk.folder, 0o700))
}

describe.skipIf(cannotFail)("after a failure", () => {
  test("a file that we could not write is not ours", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const { failed } = await failing(disk, () =>
      report(folder.write(project({ "a.tex": "same" })))
    )
    expect(failed).toEqual([{ path: "a.tex", problem: "not-allowed" }])
    writeFileSync(at(disk, "a.tex"), "same")
    await folder.write([])
    expect(listing(disk.folder)).toEqual(["a.tex"])
  })

  test("a file that we could not delete is as it was before", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    const files = project({ "a.tex": "a", "b.tex": "b" })
    await folder.write(files)
    const { failed } = await failing(disk, () => report(folder.write([])))
    expect(failed).toHaveLength(2)
    writeFileSync(at(disk, "a.tex"), "theirs")
    unlinkSync(at(disk, "b.tex"))
    const { conflicts } = await report(folder.write(files))
    expect(conflicts).toMatchObject([
      { path: "a.tex", kind: "changed" },
      { path: "b.tex", kind: "deleted" },
    ])
    expect(listing(disk.folder)).toEqual(["a.tex"])
  })
})

describe.skipIf(cannotFail)("after a failure to make the folder", () => {
  test("nothing is claimed for the project", async () => {
    const disk = makeDisk()
    const folder = path.join(disk.outside, "folder")
    const open = (project: string) =>
      openProjectFolder({ ...disk, folder, project, create: true })
    chmodSync(disk.outside, 0o500)
    const refused = await open("one")
    chmodSync(disk.outside, 0o700)
    expect(refused).toEqual({ ok: false, problem: "not-allowed" })
    const other = await open("two")
    if (!other.ok) throw new Error(other.problem)
    await other.folder.close()
  })
})

describe("after a crash", () => {
  /** What is in the records if we are killed between two steps. */
  async function crashed(disk: Disk, sql: () => string) {
    const folder = await openFolder(disk)
    await folder.write(project({ "main.tex": "m", "b.tex": "b" }))
    await folder.close()
    const records = new DatabaseSync(path.join(disk.records, "folders.db"))
    records.exec(sql())
    records.close()
  }

  test("a new file is only ours if we made it", async () => {
    const disk = makeDisk()
    const hash = hashOf(Buffer.from("same"))
    await crashed(
      disk,
      () => `INSERT INTO file (folder, path, next, removing, written)
       SELECT id, 'a.tex', '${hash}', 0, 1 FROM folder`
    )
    // Killed before we made it. Then a person makes it.
    writeFileSync(at(disk, "a.tex"), "same")
    const folder = await openFolder(disk)
    await folder.write(project({ "main.tex": "m", "b.tex": "b" }))
    expect(readFileSync(at(disk, "a.tex"), "utf8")).toBe("same")
  })

  test("a new file that we made is ours", async () => {
    const disk = makeDisk()
    await crashed(disk, () => {
      const id = idOf(lstatSync(at(disk, "b.tex"), { bigint: true }))
      return `UPDATE file SET hash = NULL, next = hash, fresh = '${id}'
              WHERE path = 'b.tex'`
    })
    const folder = await openFolder(disk)
    expect(await folder.write(project({ "main.tex": "m" }))).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["main.tex"])
  })

  const removing = () => "UPDATE file SET removing = 1 WHERE path = 'b.tex'"
  const files = project({ "main.tex": "m", "b.tex": "b" })

  test("a deletion that did not happen is forgotten", async () => {
    const disk = makeDisk()
    await crashed(disk, removing)
    const folder = await openFolder(disk)
    unlinkSync(at(disk, "b.tex"))
    const { conflicts } = await report(
      folder.write(project({ "main.tex": "m", "b.tex": "b2" }))
    )
    expect(conflicts).toMatchObject([{ path: "b.tex", kind: "deleted" }])
  })

  test("a deletion that happened is not someone else's", async () => {
    const disk = makeDisk()
    await crashed(disk, removing)
    unlinkSync(at(disk, "b.tex"))
    const folder = await openFolder(disk)
    expect(await folder.write(files)).toEqual(clean)
    expect(listing(disk.folder)).toEqual(["b.tex", "main.tex"])
  })
})

describe("opening", () => {
  test("makes no folder if it says no", async () => {
    const disk = makeDisk()
    const one = await openFolder(disk)
    const open = (folder: string, project = "two") =>
      openProjectFolder({
        folder,
        project,
        records: disk.records,
        create: true,
      })
    const inner = at(disk, "inner")
    expect(await open(inner)).toMatchObject({ problem: "taken" })
    const own = path.join(disk.records, "inner")
    expect(await open(own)).toMatchObject({ problem: "unsuitable" })
    const other = path.join(disk.outside, "one")
    expect(await open(other, "one")).toMatchObject({ problem: "busy" })
    for (const folder of [inner, own, other]) {
      expect(existsSync(folder)).toBe(false)
    }

    // A call that fails later claims nothing.
    const deep = path.join(disk.outside, "none", "deep")
    expect(await open(deep)).toMatchObject({ problem: "missing" })
    await one.close()
    const result = await open(other)
    if (!result.ok) throw new Error(result.problem)
    expect(result).toMatchObject({ known: false, occupied: false })
    await result.folder.close()
  })

  test("does not look through links for our files", async () => {
    const disk = makeDisk()
    const folder = await openFolder(disk)
    await folder.write(project({ "sub/a.tex": "a" }))
    await folder.close()
    renameSync(disk.folder, `${disk.folder} away`)
    mkdirSync(disk.folder)
    writeFileSync(path.join(disk.outside, "a.tex"), "a")
    symlinkSync(disk.outside, at(disk, "sub"), "junction")
    expect(await openProjectFolder({ ...disk, project: "one" })).toEqual({
      ok: false,
      problem: "other-folder",
    })
  })
})

test("a folder that someone made again is not ours", async () => {
  const disk = makeDisk()
  const folder = await openFolder(disk)
  await folder.write(project({ "a/b.tex": "b", "c.tex": "c" }))
  rmSync(at(disk, "a"), { recursive: true })
  mkdirSync(at(disk, "a"))
  expect(await folder.write(project({ "c.tex": "c" }))).toEqual(clean)
  expect(listing(disk.folder)).toEqual(["a/", "c.tex"])
})
