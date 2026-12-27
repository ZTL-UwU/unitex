import { expect, test } from "vitest"

import { folderAt, movedPath } from "./tree-drop.ts"
import { treeRows } from "./tree-rows.ts"

const paths = ["main.tex", "a/one.tex", "a/x/y.tex", "ab/two.tex"]
const rows = treeRows(
  paths.map((path) => ({ id: path, path })),
  new Set(["a", "a/x", "ab"])
)
const at = (path: string) => folderAt(rows.find((row) => row.path === path)!)
const file = (path: string) => ({ kind: "file", id: path, path }) as const
const folder = (path: string) => ({ kind: "folder", path }) as const

test("lands in the folder, in that of the file, or in the root", () => {
  expect(at("a")).toBe("a")
  expect(at("a/x")).toBe("a/x")
  expect(at("a/x/y.tex")).toBe("a/x")
  expect(at("main.tex")).toBe("")
  expect(folderAt(null)).toBe("")
})

test("keeps the name of what moves", () => {
  expect(movedPath(file("main.tex"), "a/x")).toBe("a/x/main.tex")
  expect(movedPath(file("a/x/y.tex"), "")).toBe("y.tex")
  expect(movedPath(folder("a/x"), "")).toBe("x")
  expect(movedPath(folder("a"), "ab")).toBe("ab/a")
})

test("refuses the place where it is", () => {
  expect(movedPath(file("main.tex"), "")).toBeNull()
  expect(movedPath(file("a/one.tex"), "a")).toBeNull()
  expect(movedPath(folder("a/x"), "a")).toBeNull()
  expect(movedPath(folder("a"), "")).toBeNull()
})

test("refuses a folder in itself", () => {
  expect(movedPath(folder("a"), "a")).toBeNull()
  expect(movedPath(folder("a"), "a/x")).toBeNull()
})
