import { expect, test } from "vitest"

import type { FileContent, ProjectPath } from "@unitex/project-model"

import { parseTypstShort } from "../src/typst-short.ts"
import { text } from "./harness.ts"

const files = new Map<ProjectPath, FileContent>([
  ["main.typ" as ProjectPath, text("one\u2028two\né😀 #foo\n")],
])
const parse = (output: string) => parseTypstShort(output, files)

test("places count as in the editor", () => {
  // Typst also ends a line at U+2028, and counts characters from 0.
  expect(parse("main.typ:3:4: error: unknown variable: foo")).toEqual([
    {
      severity: "error",
      message: "unknown variable: foo",
      file: { in: "project", path: "main.typ" },
      range: { line: 2, column: 6 },
      hints: [],
    },
  ])
})

test("files that are not in the project show no folder", () => {
  expect(
    parse(
      "@preview/a:0.1.0/lib.typ:2:0: warning: x\n/home/me/b.typ:1:1: error: y"
    )
  ).toMatchObject([
    {
      severity: "warning",
      file: { in: "toolchain", name: "@preview/a:0.1.0/lib.typ" },
    },
    { file: { in: "toolchain", name: "b.typ" }, range: { line: 1, column: 2 } },
  ])
})

test("messages without a place, with more lines, or about a package", () => {
  expect(
    parse(
      "error: input file not found\r\nmore\nmain.typ:1:0: error: package not found (searched for @preview/a:0.1.0)"
    )
  ).toMatchObject([
    { message: "input file not found\nmore", file: null, range: null },
    { missing: { kind: "package", name: "@preview/a:0.1.0" } },
  ])
})
