import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, beforeEach, expect, test } from "vitest"

import { OutputFolder } from "../src/output-folder.ts"

let folder: string
/** The index of fonts in the output of the present state. */
let index: string
let slot: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "unitex-fonts-"))
  slot = join(folder, "output", "latexmk-lualatex-1", "0")
  index = join(slot, "fonts", "luatex-cache", "generic", "names")
  mkdirSync(index, { recursive: true })
  write("names.luc.gz")
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function write(name: string, ageMs = 60_000) {
  const path = join(index, name)
  writeFileSync(path, "an index")
  const time = new Date(Date.now() - ageMs)
  utimesSync(path, time, time)
}
/** What a build of an older state finds. */
async function copied(caches: string[] = [], name = "latexmk-lualatex-1") {
  const past = await OutputFolder.open(
    mkdtempSync(join(folder, "past-")),
    name,
    () => false
  )
  await past.prepareFonts(caches, join(folder, "output"))
  past.release()
  const copy = join(past.fonts, "luatex-cache", "generic", "names")
  return existsSync(copy)
    ? readdirSync(copy).map((name) => readFileSync(join(copy, name), "utf8"))
    : []
}

test("an older state gets a copy of the index of the present one", async () => {
  const before = readdirSync(slot, { recursive: true })
  expect(await copied()).toEqual(["an index"])
  expect(readdirSync(slot, { recursive: true })).toEqual(before)
})

test("not from another toolchain", async () => {
  expect(await copied([], "latexmk-lualatex-2")).toEqual([])
})

test("the person's own comes first", async () => {
  const own = join(folder, "own", "luatex-cache", "generic", "names")
  mkdirSync(own, { recursive: true })
  writeFileSync(join(own, "names.luc.gz"), "their own")
  expect(await copied([join(folder, "own")])).toEqual(["their own"])
})

test("none that can be half written", async () => {
  write("new.luc", 0)
  expect(await copied()).toEqual([])
  write("new.luc")
  expect(await copied()).toHaveLength(2)
  // A build runs, or was cut off.
  writeFileSync(join(slot, "building"), "")
  expect(await copied()).toEqual([])
})

// Windows lets only administrators make links.
test.skipIf(process.platform === "win32")("no links", async () => {
  const secret = join(folder, "secret")
  mkdirSync(secret)
  writeFileSync(join(secret, "names.luc.gz"), "secret")
  symlinkSync(join(secret, "names.luc.gz"), join(index, "link"))
  expect(await copied()).toEqual([])

  for (const place of [index, dirname(index), join(slot, "fonts")]) {
    rmSync(join(slot, "fonts"), { recursive: true, force: true })
    mkdirSync(dirname(place), { recursive: true })
    mkdirSync(join(secret, "luatex-cache", "generic", "names"), {
      recursive: true,
    })
    mkdirSync(join(secret, "names"), { recursive: true })
    for (const inner of [".", "names", "luatex-cache/generic/names"])
      writeFileSync(join(secret, inner, "names.luc.gz"), "secret")
    symlinkSync(secret, place)
    expect(await copied()).toEqual([])
    rmSync(place)
  }
})
