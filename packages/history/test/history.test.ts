import { foldParts, type ContentHash } from "@unitex/project-model"
import { expect, test } from "vitest"

import { openHistory } from "../src/index.ts"
import {
  ana,
  ben,
  changesOf,
  chi,
  DAY,
  Desk,
  idOf,
  MINUTE,
  show,
  stateOf,
} from "./helpers.ts"

const blob = (digit: string) => ({
  hash: digit.repeat(64) as ContentHash,
  size: 1,
})
const moved = "The probes were calibrated before and after the campaign."

function paper() {
  return new Desk([
    {
      path: "main.tex",
      text: String.raw`\documentclass{article}
\begin{document}
\begin{abstract}
We measured turbulence over one tidal cycle.
\end{abstract}
\input{intro}
\input{methods}
\end{document}
`,
    },
    {
      path: "intro.tex",
      text: String.raw`\section{Introduction}
Where a river meets the sea, fresh water flows out over salt water.
How fast the two mix decides how far the salt reaches inland.

This has been known for a long time.
`,
    },
    {
      path: "methods.tex",
      text: `\\section{Methods}\nWe visited five stations.\n${moved}\n`,
    },
    { path: "a.sty", text: "" },
    { path: "map.png", blob: blob("1") },
  ])
}

test("shows words that changed, by whom, when and where", () => {
  const desk = paper()
  const before = desk.seq
  desk.wait(DAY)
  // Letter by letter, and so that a letter of the old word stays.
  desk.write(ben, "main.tex", "one", "o")
  desk.write(ben, "main.tex", "over o", "over two")
  desk.wait(MINUTE)
  desk.write(chi, "intro.tex", "time.\n", "time.\nNobody knows why it is.\n")
  const history = desk.open()
  const comparison = history.compare(before, history.latest)
  expect(comparison.files.map(({ path }) => path)).toEqual([
    "main.tex",
    "intro.tex",
  ])
  expect(show(comparison.files[0]!.rows)).toContain(
    "~ We measured turbulence over [-one-]{+two+} tidal cycle."
  )
  expect(show(comparison.files[1]!.rows).slice(-2)).toEqual([
    "  This has been known for a long time.",
    "+ Nobody knows why it is.",
  ])
  expect(comparison.files[1]!.rows!.at(-1)).toMatchObject({
    line: 6,
    lineBefore: null,
  })
  expect(changesOf(comparison)).toMatchObject([
    {
      kind: "reworded",
      authors: [ben],
      added: "two",
      removed: "one",
      place: { type: "heading", text: "Abstract" },
      start: desk.now - MINUTE,
      revert: "possible",
    },
    {
      kind: "added",
      authors: [chi],
      added: "Nobody knows why it is.",
      place: { type: "heading", text: "Introduction" },
    },
  ])
  // The same moments give the same.
  expect(desk.open().compare(before, history.latest)).toEqual(comparison)
})

test("tells other line breaks from other words", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "intro.tex", "water.\nHow fast", "water. How\nfast")
  const history = desk.open()
  const { files } = history.compare(1, history.latest)
  expect(show(files[0]!.rows).slice(1, 3)).toEqual([
    "= Where a river meets the sea, fresh water flows out over salt water. How",
    "= fast the two mix decides how far the salt reaches inland.",
  ])
  expect(files[0]!.changes).toMatchObject([
    { kind: "reflowed", added: "", removed: "", authors: [ben] },
  ])
})

test("keeps changes of two people beside each other apart", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "stations.\n", "stations.\nBen was here.\n")
  desk.write(chi, "methods.tex", "here.\n", "here.\nChi came later.\n")
  const history = desk.open()
  const comparison = history.compare(1, history.latest)
  const changes = changesOf(comparison)
  expect(changes).toMatchObject([
    { authors: [ben], added: "Ben was here." },
    { authors: [chi], added: "Chi came later." },
  ])
  desk.do(ana, (project) => {
    const { id } = changes[0]!
    expect(history.revert(project, comparison, id)).toEqual({ ok: true })
    expect(project.textOf(idOf(project, "methods.tex"))).toContain(
      "stations.\nChi came later.\n"
    )
  })
})

test("finds text that moved, and moves it back", () => {
  const desk = paper()
  const before = stateOf(desk.at(ana))
  desk.wait(DAY)
  desk.write(ben, "methods.tex", `${moved}\n`, "")
  desk.write(ben, "intro.tex", "inland.\n", `inland.\n${moved}\n`)
  const history = desk.open()
  const comparison = history.compare(1, history.latest)
  const [here, away] = changesOf(comparison)
  expect(here).toMatchObject({ kind: "moved-here", twin: away!.id })
  expect(away).toMatchObject({ kind: "moved-away", twin: here!.id })
  expect(history.deletedPassages()).toEqual([])
  desk.do(ana, (project) => {
    expect(history.revert(project, comparison, here!.id).ok).toBe(true)
    expect(stateOf(project)).toEqual(before)
    // The history does not have this edit yet.
    expect(history.revert(project, comparison, away!.id)).toEqual({
      ok: false,
      reason: "done",
    })
  })
})

test("counts text that went and came back as unchanged or returned", () => {
  const desk = paper()
  const line = "This has been known for a long time.\n"
  desk.wait(DAY)
  const gone = desk.write(ben, "intro.tex", line, "")
  desk.wait(DAY)
  const history = desk.open()
  const [passage] = history.deletedPassages()
  expect(passage).toMatchObject({
    text: line.trim(),
    author: ben,
    path: "intro.tex",
    sitting: gone,
    replaced: false,
    wholeFile: false,
  })
  const { from } = history.sittings().find(({ to }) => to === gone)!
  const comparison = history.compare(from, history.latest)
  expect(changesOf(comparison)).toMatchObject([
    { id: passage!.change, kind: "removed", revert: "possible" },
  ])
  desk.do(chi, (project) => {
    history.revert(project, comparison, passage!.change)
  })
  history.add(desk.parts().filter(({ first }) => first > gone))
  expect(changesOf(history.compare(1, history.latest))).toEqual([])
  expect(history.deletedPassages()).toEqual([])
  const [back] = changesOf(history.compare(gone, history.latest))
  expect(back).toMatchObject({ kind: "returned", authors: [chi] })
  expect(changesOf(history.compare(1, gone))[0]).toMatchObject({
    kind: "removed",
    revert: "done",
  })
})

test("does not guess where someone wrote over a change", () => {
  const desk = paper()
  desk.wait(DAY)
  const second = desk.write(ben, "methods.tex", "five", "six")
  desk.wait(DAY)
  desk.write(chi, "methods.tex", "six", "seven")
  const history = desk.open()
  const old = history.compare(1, second)
  const [change] = changesOf(old)
  expect(change!.revert).toBe("changed-since")
  desk.do(ana, (project) => {
    expect(history.revert(project, old, change!.id)).toEqual({
      ok: false,
      reason: "changed-since",
    })
  })
})

test("leaves alone what is typed while a change is taken back", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "visited five", "went to six")
  const history = desk.open()
  const comparison = history.compare(1, history.latest)
  const [change] = changesOf(comparison)
  // Chi has typed something that nobody has yet, Ana not even the history.
  const offline = desk.receive(chi)
  desk.write(ana, "methods.tex", "\\section{Methods}\n", "\\section{How}\n\n")
  const file = offline.fileAt("methods.tex")
  if (file?.kind === "text") file.text.insert(file.text.length, "Yes.")
  desk.do(ana, (project) => {
    expect(history.revert(project, comparison, change!.id).ok).toBe(true)
  })
  desk.send(chi)
  const project = desk.receive(ana)
  expect(project.textOf(idOf(project, "methods.tex"))).toBe(
    `\\section{How}\n\nWe visited five stations.\n${moved}\nYes.`
  )
})

test("handles names, pictures, new and deleted files", () => {
  const desk = paper()
  const before = stateOf(desk.at(ana))
  desk.wait(DAY)
  desk.do(ben, (project) => {
    project.renameFile(idOf(project, "intro.tex"), "chapters/intro.tex")
    project.replaceContent(idOf(project, "map.png"), blob("2"))
    project.deleteFile(idOf(project, "methods.tex"))
    project.addFiles([{ path: "new.tex", text: "One\nTwo\n" }])
  })
  const history = desk.open()
  const comparison = history.compare(1, history.latest)
  expect(
    comparison.files.map(({ path, status, was, changes }) => [
      path,
      status,
      was,
      ...changes.map(({ kind, authors }) => `${kind} ${authors.join()}`),
    ])
  ).toEqual([
    ["chapters/intro.tex", "changed", "intro.tex", `renamed ${ben}`],
    ["methods.tex", "deleted", null, `deleted-file ${ben}`],
    ["map.png", "changed", null, `picture ${ben}`],
    ["new.tex", "new", null, `new-file ${ben}`],
  ])
  expect(history.files().at(-1)).toMatchObject({
    path: "methods.tex",
    exists: false,
  })
  expect(history.deletedPassages()).toMatchObject([
    { path: "methods.tex", wholeFile: true, author: ben },
  ])
  desk.do(ana, (project) => {
    for (const { id } of changesOf(comparison)) {
      expect(history.revert(project, comparison, id)).toEqual({ ok: true })
    }
    expect(stateOf(project)).toEqual(before)
  })
})

test("divides time into sittings and names them", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "five", "six")
  desk.wait(20 * MINUTE)
  desk.write(chi, "intro.tex", "This has been", `So far, ${moved} It was`)
  desk.wait(20 * MINUTE)
  desk.write(chi, "intro.tex", "So far,", "")
  desk.wait(31 * MINUTE)
  desk.do(ben, (project) => project.renameFile(idOf(project, "a.sty"), "b.sty"))
  expect(desk.open().sittings()).toMatchObject([
    { from: 0, to: 1, authors: [ana] },
    {
      from: 1,
      to: 4,
      authors: [chi, ben],
      title: { place: { type: "heading", text: "Introduction" }, others: 1 },
    },
    {
      from: 4,
      to: 5,
      authors: [ben],
      title: {
        place: { type: "renamed", path: "b.sty", was: "a.sty" },
        others: 0,
      },
    },
  ])
})

test("says if a sitting only deleted something", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "intro.tex", "This has been known for a long time.\n", "")
  desk.do(ben, (project) => project.deleteFile(idOf(project, "a.sty")))
  desk.wait(DAY)
  desk.write(ben, "main.tex", "over one", "over two")
  desk.write(ben, "methods.tex", moved, "")
  const titles = desk
    .open()
    .sittings()
    .map(({ title }) => title)
  expect(titles).toMatchObject([
    { onlyDeleted: false },
    { onlyDeleted: true },
    { onlyDeleted: false },
  ])
})

test("keeps the names of changes while people write elsewhere", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "main.tex", "over one", "over two")
  desk.write(chi, "intro.tex", "fresh water", "lighter water")
  desk.write(chi, "intro.tex", "This has been known for a long time.\n", "")
  desk.do(ben, (project) => project.deleteFile(idOf(project, "a.sty")))
  const history = desk.open()
  const known = changesOf(history.compare(1, history.latest))
  expect(known).toHaveLength(4)
  const update = () => {
    // The last window grows, or there is a new one.
    history.add(desk.parts().filter(({ seq }) => seq >= history.latest))
    const now = changesOf(history.compare(1, history.latest))
    for (const { id, kind, added, removed } of known) {
      expect(now).toContainEqual(
        expect.objectContaining({ id, kind, added, removed })
      )
    }
  }
  // Letter by letter, in the same files and in another one.
  for (const [path, before] of [
    ["intro.tex", "\\section{Introduction}"],
    ["methods.tex", "stations."],
    ["main.tex", "\\end{document}"],
  ] as const) {
    let text = before
    for (const letter of " New text.") {
      desk.wait(MINUTE)
      desk.write(ana, path, text, text + letter)
      text += letter
      update()
    }
  }
  desk.wait(DAY)
  desk.do(ana, (project) => project.addFiles([{ path: "b.tex", text: "B" }]))
  update()
})

test("lists the wordings of a passage", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "five", "six")
  desk.wait(DAY)
  desk.write(chi, "methods.tex", "We visited", "We went to")
  const history = desk.open()
  const text = `\\section{Methods}\n`
  const { id } = history.files().find(({ path }) => path === "methods.tex")!
  const wordings = history.wordingsAt(id, text.length + 3)
  expect(wordings.map(({ authors, isFirst }) => [...authors, isFirst])).toEqual(
    [
      [chi, false],
      [ben, false],
      [ana, true],
    ]
  )
  const pieces = wordings[1]!.pieces
  expect(pieces.filter(({ state }) => state !== "same")).toEqual([
    { text: "five", state: "removed" },
    { text: "six", state: "added" },
  ])
  const comparison = history.compare(1, history.latest)
  const [change] = changesOf(comparison)
  expect(history.wordings(comparison, change!.id)).toHaveLength(3)
  const { sitting, change: old } = wordings[1]!
  const { from } = history.sittings().find(({ to }) => to === sitting)!
  expect(changesOf(history.compare(from, sitting))[0]!.id).toBe(old)
})

test("searches for text that came or went", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "intro.tex", "This has been known for a long time.\n", "")
  desk.write(ben, "methods.tex", "five stations", "six deep stations")
  const history = desk.open()
  expect(history.search("KNOWN  for").deleted).toHaveLength(1)
  expect(history.search("deep").added).toMatchObject([
    { authors: [ben], path: "methods.tex" },
  ])
  expect(history.search("mix decides").added).toMatchObject([
    { sitting: 1, path: "intro.tex" },
  ])
  expect(history.search("introduction").sittings).toEqual([history.latest])
  expect(history.search(" ").sittings).toEqual([])
})

test("plans, warns about missing files, and restores", () => {
  const desk = paper()
  const before = stateOf(desk.at(ana))
  desk.wait(DAY)
  desk.do(ben, (project) => {
    project.renameFile(idOf(project, "intro.tex"), "chapters/intro.tex")
    project.setTarget({ ...before.target!, engine: "xelatex" } as never)
  })
  desk.write(ben, "main.tex", "{intro}", "{chapters/intro}")
  desk.write(ben, "methods.tex", "five", "six")
  const history = desk.open()
  const plan = history.restorePlan(1)
  expect(plan).toMatchObject([
    { path: "main.tex", effect: "changes" },
    { path: "chapters/intro.tex", willBe: "intro.tex", wordsBack: 0 },
    { path: "methods.tex", willBe: null, wordsBack: 1, wordsGone: 1 },
  ])
  const [main, intro, methods] = plan.map(({ file }) => file)
  expect(history.missingAfter(1, new Set([main!]))).toEqual([
    {
      by: "main.tex",
      path: "intro.tex",
      now: "chapters/intro.tex",
      fix: [intro],
    },
  ])
  expect(history.missingAfter(1, new Set([intro!]))).toMatchObject([
    { path: "chapters/intro.tex", now: "intro.tex", fix: [main] },
  ])
  expect(history.missingAfter(1, new Set([main!, intro!]))).toEqual([])
  desk.do(ana, (project) => {
    history.restore(project, 1, new Set([methods!]))
    expect(project.fileAt("chapters/intro.tex")).not.toBeNull()
    expect(project.view.target).toMatchObject({ engine: "xelatex" })
    history.restore(project, 1, new Set([main!, intro!, methods!]))
    expect(stateOf(project)).toEqual(before)
  })
})

test("replaces a window that has grown", () => {
  const desk = paper()
  const history = desk.open()
  desk.wait(DAY)
  for (let i = 0; i < 12; i++) {
    desk.wait(4 * MINUTE)
    desk.write(i % 2 ? ben : ana, "methods.tex", "five", `${i} five`)
    // Sometimes it is overtaken by windows with other borders.
    const known = history.latest
    const parts = desk.parts().filter(({ seq }) => seq > known - 1)
    if (i % 3 !== 1) history.add(parts)
  }
  history.add(desk.parts([5, 9]).filter(({ seq }) => seq > 6))
  const fresh = desk.open()
  expect(history.latest).toBe(fresh.latest)
  expect(stateOf(history.projectAt(history.latest))).toEqual(
    stateOf(desk.receive(ana))
  )
  expect(changesOf(history.compare(1, history.latest))).toMatchObject([
    { kind: "added", authors: [ana, ben] },
  ])
})

test("divides time also where nobody is named", () => {
  // As on a computer without an account.
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "five", "six")
  const parts = desk.parts().map((part) => ({ ...part, user: null }))
  const history = openHistory(parts)
  expect(history.completeSince).toBeNull()
  expect(history.sittings()).toMatchObject([
    { from: 0, to: 1, authors: [null] },
    { from: 1, to: 2, authors: [null] },
  ])
})

test("a window that others join lasts until the last of them", () => {
  const desk = paper()
  const { now } = desk
  desk.wait(DAY)
  for (let i = 0; i < 3; i++) {
    desk.wait(10 * MINUTE)
    desk.write(ben, "methods.tex", "five", `${i} five`)
  }
  const [first] = desk.parts([1])
  // Two people in one window, of which the part that is known tells less.
  const [, ...rest] = desk.parts([1])
  const early = { ...rest[0]!, first: 2, end: now + DAY + 10 * MINUTE }
  const history = openHistory([first!, early])
  const parts = [
    { ...early, first: 3, start: now + DAY + 20 * MINUTE },
    { ...rest[0]!, first: 3, user: chi, start: now + DAY + 20 * MINUTE },
  ].map((part, i) => ({ ...part, end: now + DAY + (20 + i * 10) * MINUTE }))
  history.add(parts)
  expect(history.sittings().at(-1)).toMatchObject({
    start: now + DAY + 10 * MINUTE,
    end: now + DAY + 30 * MINUTE,
  })
})

test("reads a folded history and one without times", () => {
  const desk = paper()
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "five", "six")
  desk.wait(DAY)
  const named = desk.write(ben, "methods.tex", "six", "seven")
  desk.wait(DAY)
  desk.write(ben, "methods.tex", "seven", "eight")
  const folded = foldParts(desk.parts([named]), [1, named])
  const rest = desk.parts([named]).filter(({ first }) => first > named)
  const history = openHistory([...folded, ...rest], {
    completeSince: named,
  })
  expect(history.completeSince).toMatchObject({ moment: named })
  expect(history.sittings().map(({ to }) => to)).toEqual([1, named, 4])
  expect(changesOf(history.compare(1, named))).toMatchObject([
    { authors: [null], removed: "five", added: "seven" },
  ])

  const viewer = openHistory(
    folded.map((part) => ({ ...part, start: 0, end: 0 })),
    { completeSince: named }
  )
  expect(viewer.sittings()).toEqual([])
  expect(viewer.deletedPassages()).toEqual([])
  expect(viewer.completeSince).toBeNull()
  expect(changesOf(viewer.compare(1, named))).toHaveLength(1)
})

test("an empty history has nothing to show", () => {
  const history = openHistory([])
  expect(history.latest).toBe(0)
  expect(history.compare(0, 0).files).toEqual([])
  expect(history.sittings()).toEqual([])
  expect(history.search("a").added).toEqual([])
})

test("text that was typed again as it was is no change", () => {
  const line = "The probes were calibrated before the campaign."
  const text = `Start.\n${line}\n\nEnd.\n`
  const desk = new Desk([{ path: "main.tex", text }])
  desk.wait(DAY)
  desk.do(ben, (project) => {
    const file = project.fileAt("main.tex")!
    if (file.kind !== "text") throw new Error("Not a text.")
    file.text.delete("Start.\n".length, line.length + 1)
    // Before the line break that was there.
    file.text.insert("Start.".length, `\n${line}`)
    file.text.insert(file.text.length, "More.\n")
  })
  const all = changesOf(desk.open().compare(1, desk.seq))
  expect(all.map(({ added, removed }) => [added, removed])).toEqual([
    ["More.", ""],
  ])
})
