import { describe, expect, test } from "vitest"

import {
  buildOnce,
  isInstalled,
  latex,
  latexmk,
  typst,
  typstCli,
} from "./harness.ts"

test.skipIf(!isInstalled("typst"))(
  "a file that is missing has its path in the project",
  async () => {
    const source = '#image("pictures/none.png")'
    const { items } = await buildOnce(typst({ "main.typ": source }), typstCli)
    expect(items).toMatchObject([
      { message: "file not found (searched at pictures/none.png)" },
    ])
  }
)

describe.skipIf(!isInstalled("latexmk"))("an entry that MakeIndex", () => {
  const source = (entry: string, print = "\\printindex") =>
    latex({
      "main.tex": `\\documentclass{article}\\usepackage{makeidx}\\makeindex\\begin{document}x\\index{${entry}}${print}\\end{document}`,
    })

  test("leaves out is a warning", async () => {
    const { items, last } = await buildOnce(source("a!b!c!d"), latexmk)
    expect(last).toMatchObject({ type: "done", ok: true })
    expect(items).toMatchObject([{ severity: "warning" }])
  })

  test("takes is none", async () => {
    const { items } = await buildOnce(source("a!b!c"), latexmk)
    expect(items).toEqual([])
  })
})
