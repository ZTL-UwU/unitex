import { spawnSync } from "node:child_process"
import fs, {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { afterEach, expect, test, vi } from "vitest"

import { look, readFile } from "../src/files.ts"
import {
  clean,
  later,
  listing,
  makeDisk,
  openFolder,
  project,
  report,
} from "./setup.ts"

const windows = process.platform === "win32"
afterEach(() => void vi.useRealTimers())

/** As if the files had been there for a while. */
function wait(milliseconds: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + milliseconds })
}

test("the times of a new file prove nothing yet", async () => {
  const file = path.join(makeDisk().folder, "a.tex")
  writeFileSync(file, "a")
  expect(await look(file)).toMatchObject({ kind: "file", stamp: null })
  wait(10_000)
  const found = await look(file)
  expect(found).toMatchObject({ kind: "file", stamp: expect.any(String) })
})

test("setting back the time of a file hides no change", async () => {
  const disk = makeDisk()
  const file = path.join(disk.folder, "a.tex")
  const folder = await openFolder(disk)
  await folder.write(project({ "a.tex": "ours" }))
  utimesSync(file, 1e9, 1e9)
  wait(10_000)
  // From now on it is not read again as long as its times stay the same.
  await folder.check()
  await sleep(20)
  writeFileSync(file, "them")
  utimesSync(file, 1e9, 1e9)
  expect(await folder.check()).toMatchObject({
    conflicts: [{ path: "a.tex", kind: "changed" }],
  })
})

/** Replaces a call that the app makes, until the end of the test. */
function replace<T extends "renameSync" | "unlinkSync">(
  name: T,
  make: (original: (typeof fs)[T]) => (typeof fs)[T]
) {
  const original = fs[name]
  const set = (call: (typeof fs)[T]) => {
    fs[name] = call
    syncBuiltinESMExports()
  }
  set(make(original))
  later(() => set(original))
}

test("what is written into the old file at the last moment stays", async () => {
  const disk = makeDisk()
  const file = path.join(disk.folder, "a.tex")
  const folder = await openFolder(disk)
  await folder.write(project({ "a.tex": "ours" }))

  // The time of the change is the same, as if the clock had not moved on.
  utimesSync(file, 1e9, 1e9)
  const theirs = openSync(file, "r+")
  let done = false
  replace("renameSync", (rename) => (from, to) => {
    // After the last look at the file, before it is replaced.
    if (!done && String(from).includes("-new-")) {
      writeSync(theirs, "them")
      utimesSync(file, 1e9, 1e9)
      done = true
    }
    rename(from, to)
  })
  const { conflicts } = await report(folder.write(project({ "a.tex": "new" })))
  closeSync(theirs)
  expect(done).toBe(true)
  expect(conflicts).toMatchObject([{ path: "a.tex", kind: "changed" }])
  expect(readFileSync(file, "utf8")).toBe("them")
  expect(listing(disk.folder)).toEqual(["a.tex"])
})

// Windows tries again until it works.
test.skipIf(windows)("a deletion that fails halfway is undone", async () => {
  const disk = makeDisk()
  const folder = await openFolder(disk)
  await folder.write(project({ "a.tex": "a" }))
  let done = false
  replace("unlinkSync", (unlink) => (file) => {
    if (!done && String(file).includes("-old-")) {
      done = true
      throw Object.assign(new Error(), { code: "EBUSY" })
    }
    unlink(file)
  })
  const { failed } = await report(folder.write([]))
  expect(failed).toEqual([{ path: "a.tex", problem: "in-use" }])
  expect(listing(disk.folder)).toEqual(["a.tex"])
  expect(await folder.write([])).toEqual(clean)
  expect(listing(disk.folder)).toEqual([])
})

test.skipIf(windows)("a file that becomes a pipe does not hang", async () => {
  const file = path.join(makeDisk().folder, "a.tex")
  writeFileSync(file, "a")
  const stats = lstatSync(file, { bigint: true })
  unlinkSync(file)
  spawnSync("mkfifo", [file])
  expect(await readFile(file, stats, () => {})).toBe(false)
})
