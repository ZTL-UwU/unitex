import { expect, test } from "vitest"

import { pathInProject } from "./paths.ts"

test.each([
  ["parts/./one.tex", "", "parts/one.tex"],
  ["./one.tex", "paper/", "paper/one.tex"],
  ["parts/../one.tex", "paper/", "paper/one.tex"],
  ["../images/a.png", "paper/", "images/a.png"],
  ["../images/a.png", "papers/first/", "papers/images/a.png"],
  ["../../a.png", "paper/", null],
  ["../a.png", "", null],
])("finds %s from %j", (path, home, found) => {
  expect(pathInProject(path, home)).toBe(found)
})
