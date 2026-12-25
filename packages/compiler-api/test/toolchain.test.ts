import {
  documentMetaSchema,
  projectSnapshotSchema,
  requirementSchema,
} from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import * as api from "../src/index.ts"
import { toolchainManifestSchema } from "../src/toolchain.ts"

/** The example in docs/ARCHITECTURE.md. */
const latexmk = {
  id: "my-texlive",
  language: "latex",
  probe: ["pdflatex", "--version"],
  version: "TeX Live (\\d{4})",
  build: [
    "latexmk",
    "-norc",
    "-r",
    "{latexmkrc}",
    "{engineArgs}",
    "{shellEscape}",
    "-synctex=1",
    "-file-line-error",
    "-interaction=nonstopmode",
    "-outdir={out}",
    "{main}",
  ],
  engineArgs: {
    pdflatex: ["-pdf"],
    xelatex: ["-pdfxe"],
    lualatex: ["-pdflua"],
  },
  shellEscape: { off: ["-no-shell-escape"], on: ["-shell-escape"] },
  output: "{out}/{jobname}.pdf",
  synctex: "{out}/{jobname}.synctex.gz",
  diagnostics: "latex-log",
}

const typst = {
  id: "typst",
  language: "typst",
  probe: ["typst", "--version"],
  version: "typst (\\S+)",
  build: [
    "typst",
    "compile",
    "--diagnostic-format",
    "short",
    "{main}",
    "{out}/{jobname}.pdf",
  ],
  output: "{out}/{jobname}.pdf",
  diagnostics: "typst-short",
}

test("accepts the examples", () => {
  expect(toolchainManifestSchema.parse(latexmk)).toEqual(latexmk)
  expect(toolchainManifestSchema.parse(typst)).toEqual(typst)
})

describe("refuses", () => {
  const without = (key: keyof typeof latexmk) => {
    const copy: Partial<typeof latexmk> = { ...latexmk }
    delete copy[key]
    return copy
  }
  const latexmkWithout = (...names: string[]) => ({
    ...latexmk,
    build: latexmk.build.filter((argument) => !names.includes(argument)),
  })
  test.each<[string, object]>([
    [
      "a program picked by the project",
      { ...typst, build: ["{main}", "{out}"] },
    ],
    [
      "part of a program",
      { ...typst, build: ["./{jobname}", "{main}", "{out}"] },
    ],
    ["no program", { ...typst, build: [] }],
    ["an empty program", { ...typst, probe: [""] }],
    ["placeholders in the probe", { ...typst, probe: ["typst", "{main}"] }],
    ["an unknown placeholder", { ...typst, build: [...typst.build, "{home}"] }],
    [
      "engine arguments inside another argument",
      {
        ...latexmk,
        build: ["latexmk", "x{engineArgs}", "{shellEscape}", "{main}", "{out}"],
      },
    ],
    ["a build without the main file", { ...typst, build: ["typst", "{out}"] }],
    ["a build without the output folder", { ...typst, build: ["t", "{main}"] }],
    ["latexmk without -norc", latexmkWithout("-norc")],
    ["latexmk without our file", latexmkWithout("-r", "{latexmkrc}")],
    ["our file without -r", latexmkWithout("-r")],
    [
      "latexmk as an argument of another program",
      { ...latexmk, build: ["perl", "C:\\tex\\latexmk.pl", "{main}", "{out}"] },
    ],
    [
      "our file for another program",
      { ...typst, build: [...typst.build, "-r", "{latexmkrc}"] },
    ],
    ["LaTeX without engines", without("engineArgs")],
    ["a placeholder without its arguments", without("shellEscape")],
    ["Typst with engines", { ...typst, engineArgs: { pdflatex: [] } }],
    ["output outside the folder", { ...typst, output: "/tmp/a.pdf" }],
    ["output that climbs out", { ...typst, output: "{out}/../a.pdf" }],
    ["a bad pattern", { ...typst, version: "(" }],
    ["a command as one string", { ...typst, build: "typst {main} {out}" }],
    ["unknown keys", { ...typst, env: {} }],
    ["a bad ID", { ...typst, id: "../x" }],
  ])("%s", (_, manifest) => {
    expect(toolchainManifestSchema.safeParse(manifest).success).toBe(false)
  })
})

test("literal braces are left alone", () => {
  const build = [...typst.build, "$x=q{a b}", "{1}"]
  expect(toolchainManifestSchema.parse({ ...typst, build }).build).toEqual(
    build
  )
})

test("a manifest is not part of anything synced", () => {
  expect(Object.keys(api).filter((name) => /toolchain/i.test(name))).toEqual([])
  for (const schema of [
    documentMetaSchema,
    projectSnapshotSchema,
    requirementSchema,
    api.buildRequestSchema,
  ]) {
    expect(schema.safeParse(latexmk).success).toBe(false)
  }
})
