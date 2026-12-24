import { expect, test } from "vitest"

import { settlePaths } from "../src/clash.ts"
import {
  parseProjectPath,
  pathClashKey,
  projectPath,
  type FileId,
} from "../src/index.ts"
import { id, Random } from "./helpers.ts"

function settle(files: [FileId, string][]): Record<string, string> {
  const placed = settlePaths(
    new Map(files.map(([id, path]) => [id, projectPath(path)]))
  )
  return Object.fromEntries(
    files.map(([id]) => [id.slice(0, 1), placed.get(id)!.path])
  )
}

test("the lowest ID keeps a path, whatever the order", () => {
  const files: [FileId, string][] = [
    [id("3"), "a/refs.bib"],
    [id("1"), "a/Refs.bib"],
    [id("2"), "A/refs.BIB"],
  ]
  const expected = {
    1: "a/Refs.bib",
    2: "A/refs (22222222).BIB",
    3: "a/refs (33333333).bib",
  }
  expect(settle(files)).toEqual(expected)
  expect(settle(files.reverse())).toEqual(expected)
})

test("a file gives way to a folder, even with the lowest ID", () => {
  expect(
    settle([
      [id("1"), "a"],
      [id("2"), "A/b"],
      [id("3"), "a/b/c"],
    ])
  ).toEqual({ 1: "a (11111111)", 2: "A/b (22222222)", 3: "a/b/c" })
})

test("a real name is never taken by an invented one", () => {
  expect(
    settle([
      [id("1"), "a.tex"],
      [id("2"), "a.tex"],
      [id("3"), "a (22222222).tex"],
      [id("4"), `a (${id("2")}).TEX/b`],
      [id("5"), `a (${id("2")}-2).tex`],
    ])[2]
  ).toBe(`a (${id("2")}-3).tex`)
})

test("where the type of a file begins", () => {
  const named = (path: string) =>
    settle([
      [id("1"), path],
      [id("2"), path],
    ])[2]
  expect(named(".latexmkrc")).toBe(".latexmkrc (22222222)")
  expect(named("a.tar.gz")).toBe("a.tar (22222222).gz")
  expect(named("a.b/c")).toBe("a.b/c (22222222)")
  expect(named("1. A long sentence here")).toBe(
    "1. A long sentence here (22222222)"
  )
})

test("long names are shortened without breaking a character", () => {
  const name = `${"👩".repeat(62)}.tex`
  const placed = settle([
    [id("1"), name],
    [id("2"), name],
  ])
  expect(placed[2]).toMatch(/^👩+ \(22222222\)\.tex$/u)
})

test("a file moves to the root if no name fits in its folder", () => {
  const folder = `${"f".repeat(250)}/${"g".repeat(250)}`
  const placed = settle([
    [id("1"), `${folder}/-b.tex`],
    [id("2"), `${folder}/-b.tex`],
  ])
  expect(placed[2]).toBe("file (22222222).tex")
})

test("any set of allowed paths gets allowed paths without clashes", () => {
  const parts = [
    ...("abAB.é -~" + "\u0301\u200c👩Σσς"),
    "aux",
    ".tex",
    "x".repeat(120),
    " (11111111)",
  ]
  for (let seed = 1; seed <= 300; seed++) {
    const random = new Random(seed)
    const name = () =>
      Array.from({ length: 1 + random.below(4) }, () =>
        random.pick(parts)
      ).join("")
    const names = Array.from({ length: 4 }, name)
    const files = new Map<FileId, ReturnType<typeof projectPath>>()
    while (files.size < 12) {
      const path = Array.from({ length: 1 + random.below(4) }, () =>
        random.pick(names)
      ).join("/")
      const parsed = parseProjectPath(path)
      if (parsed.ok) files.set(random.uuid(), parsed.path)
      else names.push(name())
    }

    const placed = settlePaths(files)
    expect(placed.size).toBe(files.size)
    const keys = Array.from(placed.values(), ({ path }) => {
      expect(parseProjectPath(path)).toEqual({ ok: true, path })
      return pathClashKey(path)
    })
    expect(new Set(keys).size, `seed ${seed}`).toBe(keys.length)
    for (const key of keys) {
      expect(keys.some((other) => other.startsWith(`${key}/`))).toBe(false)
    }
  }
})
