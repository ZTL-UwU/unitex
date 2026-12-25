import { projectPath, type ProjectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import { whySkipped } from "./names.ts"

const reasons = (platform: NodeJS.Platform, ...paths: string[]) =>
  Object.fromEntries(
    paths.map((path) => [path, whySkipped(projectPath(path), platform)])
  )
const all = (paths: string[], reason: string | null) =>
  Object.fromEntries(paths.map((path) => [path, reason]))

test("ordinary names are written on every system", () => {
  const paths = [
    "main.tex",
    "figures/50% a&b (1).png",
    "head.tex",
    "head/a.tex",
    "code/app.js",
    "bat",
    "js",
    "a.b.c",
    "kapitel/é.typ",
    "nas\u0131l\u200cx.tex",
    "a-b/c-.tex",
    "data~1.csv",
  ]
  expect(reasons("linux", ...paths)).toEqual(all(paths, null))
  const windows = paths.filter((path) => !path.includes("~"))
  expect(reasons("win32", ...windows)).toEqual(all(windows, null))
})

test("files that act by themselves are not", () => {
  const paths = [
    ".latexmkrc",
    "sub/.latexmkrc",
    "latexmkrc",
    "LatexMkRC",
    "latex\u200cmkrc",
    "latexm\u212arc",
    ".vscode/settings.json",
    "a/\u200d.github/x",
    "\u200c.envrc",
    ".unitex-0000-new-1-1",
    "fig/HEAD",
    "HEAD",
    "Desktop.ini",
    "de\u017fktop.ini",
    "autorun.inf",
    "pdflatex.exe",
    "tools/perl.BAT",
    "fig/a.url",
    "a.library-ms",
    "Microsoft.PowerShell_profile.ps1",
    "texmf.cnf",
  ]
  expect(reasons("linux", ...paths)).toEqual(all(paths, "acts-by-itself"))
  expect(reasons("win32", "pdflatex.js")).toEqual({
    "pdflatex.js": "acts-by-itself",
  })
})

test("names that something would misread are not", () => {
  const everywhere = ["fig/-rf.tex", "a/-cd/b.tex", "a.asar/b", "x.ASAR"]
  expect(reasons("linux", ...everywhere)).toEqual(
    all(everywhere, "misread-name")
  )
  const onWindows = [
    "%PATH%.tex",
    "%a/b%.tex",
    "VSCODE~1/settings.json",
    "LATEXM~1",
    "a/GI7EBA~1/hooks/x",
  ]
  expect(reasons("win32", ...onWindows)).toEqual(all(onWindows, "misread-name"))
  expect(reasons("linux", ...onWindows)).toEqual(all(onWindows, null))
})

test("the check of the project's own rules is repeated", () => {
  for (const path of [
    "../a",
    "/etc/passwd",
    "C:/a",
    "a/../../b",
    "a\\..\\..\\b",
    "a:stream",
    "NUL",
    "a.",
    "",
    "a\0b",
    "e\u0301",
  ]) {
    expect(whySkipped(path as ProjectPath)).toBe("misread-name")
  }
})
