import {
  createProject,
  type OperationProblem,
  type OperationResult,
  type Project,
} from "@unitex/project-model"
import { expect, test } from "vitest"

import { findNameProblem } from "../src/name-problem.ts"

const paths = ["main.tex", "a/x.tex", "a/b/y.tex", "c/x.tex", "Ä/ß.tex"]

function newProject(): Project {
  const result = createProject({
    files: paths.map((path) => ({ path, text: "" })),
    main: "main.tex",
    target: { language: "typst", version: "0.15.1" },
  })
  if (!result.ok) throw new Error(result.problem.type)
  return result.project
}

const names = [
  ...paths,
  ...["", "new.tex", "MAIN.tex", "a", "A/X.tex", "a/b", "a/b/c/d.tex", "c"],
  ...["main.tex/x", "a//b", "a/", "../x", "aux.tex", "/x", "x.", "ä/SS.tex"],
  "é".repeat(127) + "/" + "é".repeat(127),
]

/** Of several files in the way, any can be the one that is named. */
const simple = (problem: OperationProblem | null) =>
  problem?.type === "clash"
    ? [problem.existing.toLowerCase() === problem.path.toLowerCase()]
    : problem

test.each(names)("says what the project would say to %j", (name) => {
  const said = (result: OperationResult) =>
    simple(result.ok ? null : result.problem)
  const { files } = newProject().view

  const added = newProject().addFiles([{ path: name, text: "" }])
  expect(simple(findNameProblem(files, name, null))).toEqual(said(added))

  for (const path of ["main.tex", "a/x.tex"]) {
    const project = newProject()
    const { id } = project.fileAt(path)!
    const problem = findNameProblem(project.view.files, name, {
      kind: "file",
      id,
    })
    expect(simple(problem)).toEqual(said(project.renameFile(id, name)))
  }

  const moved = newProject().renameFolder("a", name)
  const folder = { kind: "folder", path: "a" } as const
  expect(simple(findNameProblem(files, name, folder))).toEqual(said(moved))
})

test("says when a file or folder is gone", () => {
  const gone = { type: "not-found" }
  const folder = { kind: "folder", path: "a" } as const
  expect(findNameProblem([], "b", folder)).toEqual(gone)
  expect(findNameProblem([], "b", { kind: "file", id: "1" })).toEqual(gone)
})
