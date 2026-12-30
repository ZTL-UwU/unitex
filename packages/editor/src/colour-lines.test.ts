import { expect, test } from "vitest"

import { colourLines } from "./colour-lines.ts"
import { dark, light } from "./themes.ts"

const both = (name: "command" | "keyword" | "muted") =>
  `light-dark(${light[name]}, ${dark[name]})`

test("colours text as the editor does, in both themes", async () => {
  const lines = ["\\begin{abstract}", "", "% a note", "Salt \\alpha"]
  const coloured = (await colourLines("latex", lines))!
  expect(coloured.map((line) => line.map(({ text }) => text).join(""))).toEqual(
    lines
  )
  const colorOf = (line: number, text: string) =>
    coloured[line]!.find((piece) => piece.text.includes(text))?.color
  expect(colorOf(0, "begin")).toBe(both("keyword"))
  expect(colorOf(2, "note")).toBe(both("muted"))
  expect(colorOf(3, "Salt")).toBeNull()
  expect(colorOf(3, "alpha")).toBe(both("command"))
})

test("remembers where it is across the pauses", async () => {
  const lines = ["/*", ...Array<string>(1_000).fill("in a comment"), "*/", "a"]
  const coloured = (await colourLines("typst", lines))!
  expect(coloured).toHaveLength(lines.length)
  expect(coloured[1_000]![0]!.color).toBe(both("muted"))
  expect(coloured.at(-1)![0]!.color).toBeNull()
})

test("has nothing for plain text", async () => {
  expect(await colourLines("plaintext", ["a"])).toBeNull()
})
