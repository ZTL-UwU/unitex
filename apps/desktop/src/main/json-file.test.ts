import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { z } from "zod"

import { jsonFile } from "./json-file.ts"

let folder: string
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  folder = mkdtempSync(join(tmpdir(), "unitex-json-"))
})
afterEach(() => rmSync(folder, { recursive: true }))

const open = (file: string) => jsonFile(file, z.array(z.string()), [])

test("keeps what it is given", () => {
  const file = join(folder, "new", "a.json")
  expect(open(file).get()).toEqual([])
  open(file).set(["a"])
  expect(open(file).get()).toEqual(["a"])
})

test("starts empty if the file cannot be read, and replaces it", () => {
  const file = join(folder, "a.json")
  for (const content of ["{", '{"a":1}', "[1]", ""]) {
    writeFileSync(file, content)
    expect(open(file).get(), content).toEqual([])
    expect(readFileSync(`${file}.damaged`, "utf8")).toBe(content)
  }
  open(file).set(["a"])
  expect(open(file).get()).toEqual(["a"])
  // It does not name what was in the damaged one.
  expect(open(file).isRead).toBe(false)
  rmSync(`${file}.damaged`)
  expect(open(file).isRead).toBe(true)
})

test("says that it could not store, and holds until the app ends", () => {
  const file = join(folder, "a.json")
  mkdirSync(file)
  const stored = open(file)
  expect(() => stored.set(["a"])).toThrow()
  expect(stored.get()).toEqual(["a"])
})
