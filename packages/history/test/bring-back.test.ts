import type { ContentHash, FileId } from "@unitex/project-model"
import { expect, test } from "vitest"

import type { Comparison, ProjectHistory } from "../src/index.ts"
import {
  ana,
  ben,
  changesOf,
  chi,
  DAY,
  Desk,
  idOf,
  stateOf,
} from "./helpers.ts"

/**
 * Bringing back does exactly what it says, or changes nothing and says why.
 */
const refused = { ok: false, reason: "changed-since" }
const moved = "The probes were calibrated before and after the campaign.\n"

const deskOf = (texts: Record<string, string>) =>
  new Desk(Object.entries(texts).map(([path, text]) => ({ path, text })))

/** Takes a change back and says what came of it. */
function revert(
  desk: Desk,
  history: ProjectHistory,
  old: Comparison,
  id: string
) {
  const before = stateOf(desk.receive(ana))
  let result
  desk.do(ana, (project) => (result = history.revert(project, old, id)))
  const after = stateOf(desk.receive(ana))
  return { result, before, after }
}

/** A comparison of what happened first, seen after something else did. */
function seenLater(desk: Desk, first: () => void, then: () => void) {
  desk.wait(DAY)
  first()
  const to = desk.seq
  desk.wait(DAY)
  then()
  const history = desk.open()
  return { history, old: history.compare(1, to) }
}

function expectRefused(
  desk: Desk,
  { history, old }: { history: ProjectHistory; old: Comparison },
  kind: string
) {
  const change = changesOf(old).find((change) => change.kind === kind)!
  expect(change.revert).toBe("changed-since")
  const { result, before, after } = revert(desk, history, old, change.id)
  expect(result).toEqual(refused)
  expect(after).toEqual(before)
}

test("restores no file to where another one is", () => {
  const desk = deskOf({ "main.tex": "", "intro.tex": "old\n", "b.tex": "" })
  const [intro, other] = ["intro.tex", "b.tex"].map((path) =>
    idOf(desk.at(ana), path)
  ) as [FileId, FileId]
  desk.wait(DAY)
  desk.do(ben, (project) => {
    project.renameFile(intro, "start.tex")
    project.renameFile(other, "intro.tex")
  })
  const history = desk.open()
  const plan = history.restorePlan(1)
  expect(plan.map(({ file, inTheWay }) => [file, inTheWay])).toEqual(
    expect.arrayContaining([
      [intro, [other]],
      [other, []],
    ])
  )
  desk.do(ana, (project) => {
    const before = stateOf(project)
    expect(history.restore(project, 1, new Set([intro]))).toEqual({
      ok: false,
      problem: { type: "clash", path: "intro.tex", existing: "intro.tex" },
      inTheWay: other,
    })
    expect(stateOf(project)).toEqual(before)
    expect(project.view.problems).toEqual([])
    expect(history.restore(project, 1, new Set([intro, other])).ok).toBe(true)
    expect(project.file(intro)!.path).toBe("intro.tex")
    expect(project.file(other)!.path).toBe("b.tex")
  })
})

test("takes back no addition of which words were replaced", () => {
  const desk = deskOf({ "main.tex": "Alpha Gamma\n" })
  const later = seenLater(
    desk,
    () => desk.write(ben, "main.tex", "Alpha Gamma", "Alpha Beta Gamma"),
    () =>
      desk.do(chi, (project) => {
        const file = project.fileAt("main.tex")
        if (file?.kind !== "text") return
        file.text.delete(6, 4)
        file.text.insert(6, "Delta")
      })
  )
  expectRefused(desk, later, "added")
})

test("joins and cuts no words", () => {
  // Someone went on with the word that was added.
  const desk = deskOf({ "main.tex": "Alpha Gamma\n" })
  const later = seenLater(
    desk,
    () => desk.write(ben, "main.tex", "Alpha Gamma", "Alpha Beta Gamma"),
    () => desk.write(chi, "main.tex", "Beta", "Betas")
  )
  expectRefused(desk, later, "added")
})

test("leaves the space that is left of an addition", () => {
  const desk = deskOf({ "main.tex": "Alpha Gamma\n" })
  const { history, old } = seenLater(
    desk,
    () => desk.write(ben, "main.tex", "Alpha Gamma", "Alpha Beta Gamma"),
    () => desk.write(chi, "main.tex", "Beta", "")
  )
  const [change] = changesOf(old)
  expect(change!.revert).toBe("gone")
  const { before, after } = revert(desk, history, old, change!.id)
  expect(after).toEqual(before)
})

test.each<[string, (desk: Desk) => void]>([
  ["edited", (desk) => desk.write(chi, "new.tex", "text", "better text")],
  [
    "renamed",
    (desk) =>
      desk.do(chi, (project) =>
        project.renameFile(idOf(project, "new.tex"), "good.tex")
      ),
  ],
])("does not delete a new file that was %s since", (_, then) => {
  const desk = deskOf({ "main.tex": "" })
  const later = seenLater(
    desk,
    () =>
      desk.do(ben, (project) =>
        project.addFiles([{ path: "new.tex", text: "Some text\n" }])
      ),
    () => then(desk)
  )
  expectRefused(desk, later, "new-file")
})

test.each(["old.tex", "OLD.tex", "old.tex/part.tex"])(
  "brings no deleted file back where %s is now",
  (path) => {
    const desk = deskOf({ "main.tex": "", "old.tex": "Old\n" })
    const later = seenLater(
      desk,
      () =>
        desk.do(ben, (project) => project.deleteFile(idOf(project, "old.tex"))),
      () =>
        desk.do(chi, (project) => project.addFiles([{ path, text: "New\n" }]))
    )
    expectRefused(desk, later, "deleted-file")
  }
)

test("passes on that the project refused", () => {
  const desk = deskOf({ "main.tex": "", "old.tex": "Old\n" })
  desk.wait(DAY)
  desk.do(ben, (project) => project.deleteFile(idOf(project, "old.tex")))
  const history = desk.open()
  const comparison = history.compare(1, history.latest)
  const project = desk.receive(ana)
  // Such as while the project is closed for changes.
  project.restoreFrom = () => ({ ok: false, problem: { type: "not-found" } })
  const [change] = changesOf(comparison)
  expect(history.revert(project, comparison, change!.id)).toEqual(refused)
})

test("a picture that became text is not lost with its text", () => {
  const blob = { hash: "1".repeat(64) as ContentHash, size: 1 }
  const desk = new Desk([
    { path: "main.tex", text: "" },
    { path: "data", blob },
  ])
  const then = desk.receive(chi)
  const later = seenLater(
    desk,
    () =>
      desk.do(ben, (project) => {
        const id = idOf(project, "data")
        project.addFiles([{ path: "new", text: "Text\n" }])
        // What only another app would write.
        const files = project.doc.getMap<never>("files")
        const entry = files.get(idOf(project, "new")) as unknown as {
          clone(): { set(key: string, value: string): void }
        }
        const copy = entry.clone()
        copy.set("path", "data")
        files.set(id, copy as never)
        project.deleteFile(idOf(project, "new"))
      }),
    () => desk.write(chi, "data", "Text", "Better text")
  )
  expect(then.fileAt("data")?.kind).toBe("text")
  expectRefused(desk, later, "picture")
})

function movedAway() {
  const desk = deskOf({
    "main.tex": `One.\n${moved}Two.\n\nThree.\n`,
    "other.tex": "Other.\n",
  })
  const first = () =>
    desk.do(ben, () => {
      desk.at(ben).doc.transact(() => {
        cut(desk, "main.tex")
        put(desk, "other.tex", "Other.\n")
      })
    })
  return { desk, first }
}
function cut(desk: Desk, path: string) {
  const project = desk.at(ben)
  const file = project.fileAt(path)
  if (file?.kind !== "text") throw new Error(path)
  const at = file.text.toString().indexOf(moved)
  file.text.delete(at, moved.length)
}
function put(desk: Desk, path: string, after: string) {
  const file = desk.at(ben).fileAt(path)
  if (file?.kind !== "text") throw new Error(path)
  const at = file.text.toString().indexOf(after) + after.length
  file.text.insert(at, moved)
}

test("does not bring back moved text that was deleted there", () => {
  const { desk, first } = movedAway()
  const later = seenLater(desk, first, () =>
    desk.do(ben, () => cut(desk, "other.tex"))
  )
  expectRefused(desk, later, "moved-away")
  expectRefused(desk, later, "moved-here")
})

test("does not bring back moved text of which a word was replaced", () => {
  const { desk, first } = movedAway()
  const later = seenLater(desk, first, () =>
    desk.write(chi, "other.tex", "before", "long before")
  )
  expectRefused(desk, later, "moved-away")
  const other = movedAway()
  const partly = seenLater(other.desk, other.first, () =>
    other.desk.write(chi, "other.tex", " and after", "")
  )
  expectRefused(other.desk, partly, "moved-here")
})

test("makes no second copy of text that was moved twice", () => {
  const { desk } = movedAway()
  const later = seenLater(
    desk,
    () =>
      desk.do(ben, () => {
        cut(desk, "main.tex")
        put(desk, "main.tex", "Two.\n")
      }),
    () =>
      desk.do(ben, () => {
        cut(desk, "main.tex")
        put(desk, "main.tex", "Three.\n")
      })
  )
  expectRefused(desk, later, "moved-away")
  expectRefused(desk, later, "moved-here")
})

test("says that a move is taken back already", () => {
  const { desk, first } = movedAway()
  desk.wait(DAY)
  first()
  const history = desk.open()
  const old = history.compare(1, history.latest)
  const [change] = changesOf(old)
  expect(revert(desk, history, old, change!.id).result).toEqual({ ok: true })
  for (const { id } of changesOf(old)) {
    const { result, before, after } = revert(desk, history, old, id)
    expect(result).toEqual({ ok: false, reason: "done" })
    expect(after).toEqual(before)
  }
})
