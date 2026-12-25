import { describe, test } from "vitest"

import {
  compilerDriverContract,
  type DriverHarness,
} from "@unitex/compiler-api/contract"
import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import { projectPath, type ProjectSnapshot } from "@unitex/project-model"

import {
  createDriver,
  isInstalled,
  latex,
  latexmk,
  standIn,
  text,
  typst,
  typstCli,
} from "./harness.ts"

const latexProject = latex({
  "main.tex":
    "\\documentclass{article}\n\\begin{document}\nOne\n\\include{parts/two}\n\\end{document}\n",
  "parts/two.tex": "Two\n",
})
const latexBroken = {
  changes: [
    {
      type: "write" as const,
      path: projectPath("parts/two.tex"),
      content: text("Two\n\\undefinedcommand\n"),
    },
  ],
  at: { path: projectPath("parts/two.tex"), line: 2 },
}
const typstProject = typst({
  "main.typ": 'One\n#pagebreak()\n#include "parts/two.typ"\n',
  "parts/two.typ": "Two\n",
})
const typstBroken = {
  changes: [
    {
      type: "write" as const,
      path: projectPath("parts/two.typ"),
      content: text("Two\n#undefined-name\n"),
    },
  ],
  at: { path: projectPath("parts/two.typ"), line: 2 },
}
const standInProject = latex({
  "main.tex": "One\n\\input{parts/two.tex}\n",
  "parts/two.tex": "Two\n",
})

const drivers: [
  ToolchainManifest,
  ProjectSnapshot,
  DriverHarness["broken"],
  isHere: boolean,
][] = [
  [standIn("compiler.mjs"), standInProject, latexBroken, true],
  [latexmk, latexProject, latexBroken, isInstalled("latexmk")],
  [typstCli, typstProject, typstBroken, isInstalled("typst")],
]

for (const [manifest, project, broken, isHere] of drivers) {
  describe.skipIf(!isHere)(manifest.id, () => {
    const cases = compilerDriverContract({
      createDriver: async () => createDriver(manifest),
      project,
      broken,
      methods: [],
    })
    test.each(cases)("$name", ({ run }) => run(), 60_000)
  })
}
