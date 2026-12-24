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

test("lists the folders of a path", () => {
  expect(foldersOf("a/b/c.tex")).toEqual(["a", "a/b"])
  expect(foldersOf("main.tex")).toEqual([])
})
