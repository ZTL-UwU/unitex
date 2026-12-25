import { execFileSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { expect, test } from "vitest"

import samples from "../../../samples/manifest.json" with { type: "json" }
import {
  buildOnce,
  isInstalled,
  latex,
  latexmk,
  sample,
  TestFolder,
  typstCli,
} from "./harness.ts"

const hasPackage = (name: string) => {
  try {
    return execFileSync("kpsewhich", [`${name}.sty`]).length > 0
  } catch {
    return false
  }
}

for (const {
  id,
  folder,
  requirement,
  needs,
  expect: result,
  diagnostics,
} of samples.samples) {
  const isLatex = requirement.language === "latex"
  const isHere =
    needs.programs.every(isInstalled) &&
    (!isLatex || needs.packages.every(hasPackage))
  test.skipIf(!isHere)(
    id,
    async () => {
      const project = await sample(folder, requirement)
      const { last, items, pdf, log } = await buildOnce(
        project,
        isLatex ? latexmk : typstCli
      )
      expect(last, log).toMatchObject({ type: "done", ok: result === "ok" })
      if (result === "ok") expect(pdf).not.toBeNull()
      for (const { path, line, severity, message } of diagnostics) {
        expect(items).toContainEqual(
          expect.objectContaining({
            severity,
            file: { in: "project", path },
            range: expect.objectContaining({ line }),
            message: expect.stringContaining(message),
          })
        )
      }
    },
    60_000
  )
}

test.skipIf(!isInstalled("latexmk"))(
  "a missing font is an error of the document",
  async () => {
    const folder = new TestFolder()
    const main =
      "\\documentclass{article}\n\\begin{document}\n\\font\\x=unitexmissing \\x x\n\\end{document}\n"
    const project = latex({ "main.tex": main })
    const { items } = await buildOnce(project, latexmk, { folder })
    expect(items).toContainEqual(
      expect.objectContaining({
        severity: "error",
        file: { in: "project", path: "main.tex" },
        range: expect.objectContaining({ line: 3 }),
        message: expect.stringContaining("unitexmissing"),
      })
    )
    expect(readdirSync(folder.root)).toEqual(["main.tex"])
  },
  60_000
)
