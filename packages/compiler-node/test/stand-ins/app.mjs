// An app that starts a build. The test then kills it.
import { projectPath } from "@unitex/project-model"

import { createToolchainDriver } from "../../src/driver.ts"

const { manifest, folder, outputFolder } = JSON.parse(process.argv[2])
const main = projectPath("main.tex")
const driver = createToolchainDriver({
  manifest,
  folder: { root: folder, write: async () => {} },
  outputFolder,
})
const session = await driver.open(
  {
    requirement: {
      language: "latex",
      engine: "pdflatex",
      texlive: "2026",
      main,
    },
    files: [],
  },
  { shellEscape: false, clean: false, timeoutMs: 60_000 }
)
for await (const _ of session.compile({ revision: 0 }));
