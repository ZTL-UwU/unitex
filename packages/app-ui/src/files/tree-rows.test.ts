import { expect, test } from "vitest"

import { foldersOf, treeRows } from "./tree-rows.ts"

const files = ["main.tex", "b/fig10.pdf", "b/fig2.pdf", "a/x/y.tex"].map(
  (path) => ({ id: path, path })
)

test("shows folders first and hides what is in closed ones", () => {
  const rows = treeRows(files, new Set(["b"]))
  expect(rows.map((row) => [row.path, row.depth])).toEqual([
    ["a", 0],
    ["b", 0],
    ["b/fig2.pdf", 1],
    ["b/fig10.pdf", 1],
    ["main.tex", 0],
  ])
  expect(rows.map((row) => `${row.position}/${row.siblings}`)).toEqual([
    "1/3",
    "2/3",
    "1/2",
    "2/2",
    "3/3",
  ])
})

test("puts a new file above the files of its folder, which opens", () => {
  const rows = treeRows(files, new Set(), "b")
  expect(
    rows.map((row) => [row.kind, row.path, row.depth, row.position])
  ).toEqual([
    ["folder", "a", 0, 1],
    ["folder", "b", 0, 2],
    ["new", "b/", 1, 1],
    ["file", "b/fig2.pdf", 1, 2],
    ["file", "b/fig10.pdf", 1, 3],
    ["file", "main.tex", 0, 3],
  ])
  expect(rows[2]!.siblings).toBe(3)
})

test("puts a new file for the root below the folders", () => {
  const rows = treeRows(files, new Set(), "")
  expect(rows.map((row) => row.path)).toEqual(["a", "b", "", "main.tex"])
  expect(treeRows([], new Set(), "")).toHaveLength(1)
})

test("keeps the row of a new file whose folder is gone", () => {
  const rows = treeRows([], new Set(), "a/x")
  expect(rows.map((row) => [row.kind, row.path, row.depth])).toEqual([
    ["folder", "a", 0],
    ["folder", "a/x", 1],
    ["new", "a/x/", 2],
  ])
})

test("lists the folders of a path", () => {
  expect(foldersOf("a/b/c.tex")).toEqual(["a", "a/b"])
  expect(foldersOf("main.tex")).toEqual([])
})
