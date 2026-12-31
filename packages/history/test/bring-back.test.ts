import type { ContentHash, FileId } from "@unitex/project-model"
import { expect, test } from "vitest"
import * as Y from "yjs"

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

function edit(desk: Desk, old: string, wanted: string, path = "main.tex") {
  desk.do(chi, (project) => {
    const file = project.fileAt(path)
    if (file?.kind !== "text") throw new Error(path)
    const at = file.text.toString().indexOf(old)
    file.text.delete(at, old.length)
    file.text.insert(at, wanted)
  })
}

test("never cuts a word, even if the rest is a word somewhere else", () => {
  const added = deskOf({ "main.tex": "A shop.\n\nEnd.\n" })
  const later = seenLater(
    added,
    () => added.write(ben, "main.tex", "\n\n", "\nwork\n"),
    () => added.write(chi, "main.tex", "work", "workshop")
  )
  expectRefused(added, later, "added")

  const before = deskOf({ "main.tex": "A pre.\n\nEnd.\n" })
  const start = seenLater(
    before,
    () => before.write(ben, "main.tex", "\n\n", "\nview\n"),
    () => edit(before, "\nview", "\npreview")
  )
  // It is typed before the word, which stays the same characters.
  const typed = deskOf({ "main.tex": "A pre.\n\nEnd.\n" })
  const inFront = seenLater(
    typed,
    () => typed.write(ben, "main.tex", "\n\n", "\nview\n"),
    () =>
      typed.do(chi, (project) => {
        const file = project.fileAt("main.tex")
        if (file?.kind === "text") file.text.insert(7, "pre")
      })
  )
  expectRefused(before, start, "added")
  expectRefused(typed, inFront, "added")
})

test.each([
  ["Start here.", "Start here. Third.\n"],
  // Then the word would be cut.
  ["Start here", null],
])("a space at the border may be missing (%s)", (start, result) => {
  const desk = deskOf({ "main.tex": "First one. Third.\n" })
  const { history, old } = seenLater(
    desk,
    () => desk.write(ben, "main.tex", "one.", "one. Second added."),
    // With the space that was added in front of the sentence.
    () => edit(desk, "First one. ", start)
  )
  const change = changesOf(old)[0]!
  if (result === null) {
    expect(change.revert).toBe("changed-since")
    return
  }
  expect(change.revert).toBe("possible")
  const { after } = revert(desk, history, old, change.id)
  expect(after.files["main.tex"]!.content).toBe(result)
})

test("an addition that was wholly replaced has changed, and is not gone", () => {
  const desk = deskOf({ "main.tex": "Alpha\nGamma\n" })
  const later = seenLater(
    desk,
    () => desk.write(ben, "main.tex", "Alpha\n", "Alpha\nBeta\n"),
    () => edit(desk, "\nBeta\n", "\nDelta\n")
  )
  expectRefused(desk, later, "added")
})

test("does not take text that moved on to a line nearby for back", () => {
  const desk = deskOf({ "main.tex": `One.\n${moved}2\nThree.\n` })
  const later = seenLater(
    desk,
    () =>
      desk.do(ben, () => {
        cut(desk, "main.tex")
        put(desk, "main.tex", "Three.\n")
      }),
    () =>
      desk.do(ben, () => {
        cut(desk, "main.tex")
        put(desk, "main.tex", "2\n")
      })
  )
  expectRefused(desk, later, "moved-away")
  expectRefused(desk, later, "moved-here")
})

test("restores no part that would leave the project without a main file", () => {
  const desk = deskOf({ "main.tex": "Old\n", "b.tex": "" })
  const main = idOf(desk.at(ana), "main.tex")
  desk.wait(DAY)
  desk.do(ben, (project) => {
    project.addFiles([{ path: "new.tex", text: "New\n" }])
    project.setMain(idOf(project, "new.tex"))
    project.deleteFile(main)
  })
  const history = desk.open()
  const project = desk.receive(ana)
  const added = idOf(project, "new.tex")
  const before = stateOf(project)
  expect(history.restore(project, 1, new Set([added]))).toEqual({
    ok: false,
    problem: { type: "no-main" },
    inTheWay: added,
  })
  expect(stateOf(project)).toEqual(before)
  expect(history.restore(project, 1, new Set([added, main])).ok).toBe(true)
  expect(project.view.main?.path).toBe("main.tex")
})

test("all of a time in which two files had one name can come back", () => {
  const desk = deskOf({ "main.tex": "Text\n" })
  desk.receive(ana)
  desk.receive(ben)
  desk.at(ana).addFiles([{ path: "fig.tex", text: "One\n" }])
  desk.at(ben).addFiles([{ path: "Fig.tex", text: "Two\n" }])
  desk.send(ana)
  const both = desk.send(ben)
  const then = stateOf(desk.receive(ana))
  const { files } = desk.receive(ana).view
  const winner = files.find(({ path }) => /^fig\.tex$/i.test(path))!
  desk.wait(DAY)
  desk.do(ana, (project) => project.deleteFile(winner.id))

  const history = desk.open()
  const project = desk.receive(ana)
  const plan = history.restorePlan(both).map(({ file }) => file)
  expect(plan).toEqual([winner.id])
  expect(history.restore(project, both, new Set(plan)).ok).toBe(true)
  expect(stateOf(project)).toEqual(then)
})

test("joins no lines that were never one", () => {
  const desk = deskOf({ "main.tex": "An old note?\nEnd.\n" })
  desk.wait(DAY)
  desk.write(ben, "main.tex", "old note?", "new one:\n")
  desk.write(chi, "main.tex", "one:\n", "one:\nText here")
  const history = desk.open()
  const old = history.compare(1, desk.seq)
  // The line break after the note is Ben's, and the one after the text is old.
  const [note, text] = changesOf(old)
  expect([note!.authors, text!.authors]).toEqual([[ben], [chi]])
  expect(note!.revert).toBe("changed-since")
  const first = revert(desk, history, old, note!.id)
  expect(first.result).toEqual(refused)
  expect(first.after).toEqual(first.before)

  // Without the other one, it can go.
  expect(revert(desk, history, old, text!.id).result).toEqual({ ok: true })
  const { result } = revert(desk, history, old, note!.id)
  expect(result).toEqual({ ok: true })
  expect(desk.receive(ana).textOf(idOf(desk.at(ana), "main.tex"))).toBe(
    "An old note?\nEnd.\n"
  )
})

test("joins lines again that were one", () => {
  const desk = deskOf({ "main.tex": "Alpha beta. Gamma.\nEnd.\n" })
  const { history, old } = seenLater(
    desk,
    () => desk.write(ben, "main.tex", " beta. ", "\n"),
    // Elsewhere in the same line.
    () => desk.write(chi, "main.tex", "Gamma.", "Gamma. More.")
  )
  const { result } = revert(desk, history, old, changesOf(old)[0]!.id)
  expect(result).toEqual({ ok: true })
  expect(desk.receive(ana).textOf(idOf(desk.at(ana), "main.tex"))).toBe(
    "Alpha beta. Gamma. More.\nEnd.\n"
  )
})

test.each([
  ["main.tex", "%"],
  ["main.typ", "//"],
])("puts no text into a comment or another line (%s)", (path, mark) => {
  const start = (text: string) =>
    deskOf({ "main.tex": "", [path]: `Start.\n${text}\nEnd.\n` })

  // Behind one that is new.
  const behind = start("Alpha beta.")
  const gone = seenLater(
    behind,
    () => behind.write(ben, path, " beta.", ""),
    () => edit(behind, "Alpha", `${mark} Gone`, path)
  )
  expectRefused(behind, gone, "removed")

  // Or a new text behind one that comes back.
  const before = start(`Alpha ${mark} note`)
  const more = seenLater(
    before,
    () => before.write(ben, path, ` ${mark} note`, ""),
    () => before.write(chi, path, "Alpha", "Alpha more")
  )
  expectRefused(before, more, "removed")

  // Also if that is at the end of the line.
  const marked = start(`Alpha ${mark} note`)
  const longer = seenLater(
    marked,
    () => marked.write(ben, path, `${mark} `, ""),
    () => marked.write(chi, path, "note", "note, and more")
  )
  expectRefused(marked, longer, "removed")

  // Nor into a line of which nothing is left.
  const other = start("Beta gamma.")
  const replaced = seenLater(
    other,
    () => other.write(ben, path, "Beta ", ""),
    () => edit(other, "gamma.", "Delta!", path)
  )
  expectRefused(other, replaced, "removed")

  // Nor out of one, if the line became one later.
  const joined = start("Alpha.\nBeta.")
  const later = seenLater(
    joined,
    () => joined.write(ben, path, "Alpha.\n", "Alpha. "),
    () =>
      joined.do(chi, (project) => {
        const file = project.fileAt(path)
        if (file?.kind === "text") file.text.insert(7, `${mark} `)
      })
  )
  const [change] = changesOf(later.old)
  expect(change!.revert).toBe("changed-since")
})

test.each([
  ["main.tex", "%"],
  ["main.typ", "//"],
])("text comes back as a comment only if it was one (%s)", (path, mark) => {
  const start = (text: string) => deskOf({ "main.tex": "", [path]: text })
  const live = start("Alpha beta.\nEnd.\n")
  const off = seenLater(
    live,
    () => live.write(ben, path, " beta.", ""),
    () => live.write(chi, path, "Alpha", `${mark} Alpha`)
  )
  expectRefused(live, off, "removed")

  const comment = start(`${mark} Alpha beta.\nEnd.\n`)
  const on = seenLater(
    comment,
    () => comment.write(ben, path, " beta.", ""),
    () => comment.write(chi, path, `${mark} `, "")
  )
  expectRefused(comment, on, "removed")
})

test("a backslash that comes back makes no comment of what is new", () => {
  const desk = deskOf({ "main.tex": String.raw`foo \\% comment` })
  const later = seenLater(
    desk,
    () =>
      desk.do(ben, (project) => {
        const file = project.fileAt("main.tex")
        if (file?.kind === "text") file.text.delete(4, 1)
      }),
    () => desk.write(chi, "main.tex", "comment", "comment live")
  )
  expectRefused(desk, later, changesOf(later.old)[0]!.kind)
})

test.each([
  ["main.tex", "%"],
  ["main.typ", "//"],
])("only its own change takes text out of a comment (%s)", (path, mark) => {
  const text = `${mark} foo ${mark} bar`
  const desk = deskOf({ "main.tex": "", [path]: text })
  const later = seenLater(
    desk,
    () => desk.write(ben, path, `foo ${mark} bar`, "foo bar"),
    () => desk.write(chi, path, `${mark} `, "")
  )
  expectRefused(desk, later, changesOf(later.old)[0]!.kind)
})

test("a file with another name can have other comments", () => {
  const desk = deskOf({ "main.tex": "", "note.tex": "// Alpha beta.\n" })
  const later = seenLater(
    desk,
    () => desk.write(ben, "note.tex", " beta.", ""),
    () =>
      desk.do(chi, (project) =>
        project.renameFile(idOf(project, "note.tex"), "note.typ")
      )
  )
  expectRefused(desk, later, "removed")
})

test.each<[string, string, string, string, [string, string], string]>([
  [
    "a change in a comment",
    "% Alpha beta.\nEnd.\n",
    "beta",
    "gamma",
    ["End.", "The end."],
    "% Alpha beta.\nThe end.\n",
  ],
  [
    "a comment that was deleted",
    "One.\n% Alpha beta.\nEnd.\n",
    "% Alpha beta.\n",
    "",
    ["One.", "% One."],
    "% One.\n% Alpha beta.\nEnd.\n",
  ],
  [
    "a comment that was added",
    "One.\nEnd.\n",
    "One.\n",
    "One.\n% Alpha beta.\n",
    ["End.", "% End."],
    "One.\n% End.\n",
  ],
  [
    "a mark",
    "Alpha beta.\nEnd.\n",
    "Alpha",
    "% Alpha",
    ["End.", "% End."],
    "Alpha beta.\n% End.\n",
  ],
  [
    "a mark that was deleted",
    "% Alpha beta.\nEnd.\n",
    "% Alpha",
    "Alpha",
    ["End.", "% End."],
    "% Alpha beta.\n% End.\n",
  ],
])("takes back %s", (_, text, old, wanted, [from, to], result) => {
  const desk = deskOf({ "main.tex": text })
  const later = seenLater(
    desk,
    () => desk.write(ben, "main.tex", old, wanted),
    () => desk.write(chi, "main.tex", from, to)
  )
  const [change] = changesOf(later.old)
  expect(change!.revert).toBe("possible")
  expect(revert(desk, later.history, later.old, change!.id).result).toEqual({
    ok: true,
  })
  const project = desk.receive(ana)
  expect(project.textOf(idOf(project, "main.tex"))).toBe(result)
})

test("two pieces come back only with the line break between them", () => {
  const desk = deskOf({ "main.tex": "Alpha one\ntwo beta.\nEnd.\n" })
  const later = seenLater(
    desk,
    () => {
      desk.write(ben, "main.tex", "one", "")
      desk.write(ben, "main.tex", "two", "")
    },
    () => edit(desk, "\n", "")
  )
  expect(changesOf(later.old)).toHaveLength(1)
  expectRefused(desk, later, changesOf(later.old)[0]!.kind)
})

test.each([
  ["as they were left", "", "", ""],
  [
    "beside a later change",
    "The efficiency",
    "Later, the efficiency",
    "The efficiency",
  ],
  // What others wrote later stays.
  [
    "after a later change among them",
    "nine stations",
    "nine old stations",
    "all stations",
  ],
])("takes back changes beside each other at once, %s", (_, from, to, was) => {
  const text = [
    "The efficiency changed by a factor of three.",
    "Most of this change happened quickly.",
    "We see no sign of such a jump.",
    "The step was the same at all stations.",
    "",
  ].join("\n")
  const desk = deskOf({ "main.tex": text })
  desk.wait(DAY)
  const write = (user: string, old: string, wanted: string) =>
    desk.write(user, "main.tex", old, wanted)
  write(ana, "happened quickly", "took two days")
  write(ben, "We see no sign of such a jump.\n", "")
  write(ana, "The step was", "A new line stands here.\nThe step was")
  write(ben, "at all stations", "at nine stations")
  const { seq } = desk
  desk.wait(DAY)
  if (from) write(chi, from, to)
  const history = desk.open()
  const old = history.compare(1, seq)
  const ids = changesOf(old).map(({ id }) => id)
  expect(ids.length).toBeGreaterThan(2)
  expect(history.canRevert(old, ids)).toBe("possible")
  for (const order of [ids, ids.toReversed()]) {
    const project = desk.copy()
    const main = project.view.main!.id
    const now = project.textOf(main)
    // As the app does it, for one undo.
    const manager = new Y.UndoManager(project.doc, {
      trackedOrigins: new Set(["undo"]),
    })
    const result = project.doc.transact(
      () => history.revert(project, old, order),
      "undo"
    )
    expect(result).toEqual({ ok: true })
    expect(project.textOf(main)).toBe(
      text.replace(was, to.replace("nine", "all"))
    )
    manager.undo()
    expect(project.textOf(main)).toBe(now)
  }
})

// Text and where it was put later, as an index in the text after the changes.
test.each([
  [
    "text at their start that is back",
    "Alpha\nBeta\nGamma\n",
    "Beta\n",
    ["Beta\n", 6],
    "Alpha\nBeta\nGamma\n",
  ],
  [
    "text at their end that is back",
    "Alpha\nGamma\nBeta\n",
    "Beta\n",
    ["Beta\n", 12],
    "Alpha\nGamma\nBeta\n",
  ],
  [
    "text that is back before the line break at their start",
    "Alpha\nBeta\nGamma\n",
    "Beta\n",
    ["\nBeta", 5],
    "Alpha\nBeta\nGamma\n",
  ],
  [
    "text that is back after the line break at their end",
    "Alpha\nGamma\nBeta\nZeta\n",
    "\nBeta",
    ["Beta\n", 12],
    "Alpha\nGamma\n\nBeta\nZeta\n",
  ],
  [
    "one of two equal lines that is back",
    "Alpha\n}\n}\nGamma\n",
    "}\n",
    ["\n}", 5],
    "Alpha\n}\n}\nGamma\n",
  ],
  [
    "later text at their start",
    "Alpha\nBeta\nGamma\n",
    "Beta\n",
    ["Chi ", 6],
    "Alpha\nBeta\nChi Gamma\n",
  ],
  [
    "later text at their end",
    "Alpha\nGamma\nBeta",
    "\nBeta",
    [" and more", 11],
    // The line that was deleted is in the way of the rest.
    "Alpha\nGamma\n and more",
  ],
] as const)(
  "changes beside each other leave %s alone",
  (_, text, removed, [inserted, at], result) => {
    const desk = deskOf({ "main.tex": text })
    const later = seenLater(
      desk,
      () => {
        desk.write(ana, "main.tex", removed, "")
        desk.write(ben, "main.tex", "Gamma", "Delta")
      },
      () =>
        desk.do(chi, (project) => {
          const file = project.file(idOf(project, "main.tex"))
          if (file?.kind === "text") file.text.insert(at, inserted)
        })
    )
    const ids = changesOf(later.old).map(({ id }) => id)
    expect(ids.length).toBeGreaterThan(1)
    for (const order of [ids, ids.toReversed()]) {
      const project = desk.copy()
      later.history.revert(project, later.old, order)
      expect(project.textOf(project.view.main!.id)).toBe(result)
    }
  }
)

// Not said to be back already, only because it looks like it.
test.each([
  ["a part of a word", "we went in there\n", "in ", "went", "win"],
  ["the start of a word", "It is not good.\n", "not ", "good", "notable"],
  ["a longer command", "A.\n\\par\nB.\n", "\\par\n", "B.", "\\paragraph{B}"],
  ["a comment", "Alpha\nBeta\nEnd.\n", "Beta\n", "Alpha", "Alpha % no Beta"],
  ["the end of the line above", "foo\nbar\nqux\n", "bar\n", "foo", "foobar"],
  ["the start of the line below", "foo\nbar\nqux\n", "bar\n", "qux", "bar qux"],
  ["a brace before it", "\\b{o} % old\n}\nB\n", "}\n", " % old", ""],
])("takes back what is not there, with %s", (_, text, gone, from, to) => {
  const desk = deskOf({ "main.tex": text })
  const later = seenLater(
    desk,
    () => desk.write(ben, "main.tex", gone, ""),
    () => desk.write(chi, "main.tex", from, to)
  )
  const [change] = changesOf(later.old)
  expect(change!.revert).toBe("possible")
})

test("text is not back because an equal line is left and another begins alike", () => {
  const desk = deskOf({ "main.tex": "Alpha\n\\item\n\\item\n" })
  const later = seenLater(
    desk,
    () => {
      desk.write(ana, "main.tex", "\\item\n\\item\n", "\\item\n")
      desk.write(ben, "main.tex", "\\item\n", "\\item\n\\par ")
    },
    () => {}
  )
  const removed = changesOf(later.old).find(({ kind }) => kind === "removed")
  expect(removed!.revert).not.toBe("done")
})
