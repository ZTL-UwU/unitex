import {
  gatherParts,
  type ContentHash,
  type FileId,
  type Project,
} from "@unitex/project-model"
import { describe, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { compareTexts, follow } from "../src/align.ts"
import {
  openHistory,
  type Change,
  type Comparison,
  type ProjectHistory,
  type RevertResult,
} from "../src/index.ts"
import {
  ana,
  ben,
  changesOf,
  chi,
  DAY,
  Desk,
  MINUTE,
  stateOf,
} from "./helpers.ts"

type State = ReturnType<typeof stateOf>

/** Small and fast, and the same for the same seed. */
function randomFrom(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
  }
  const below = (end: number) => Math.floor(next() * end)
  const pick = <T>(from: readonly T[]) => from[below(from.length)]!
  return { below, pick, chance: (part: number) => next() < part }
}
type Random = ReturnType<typeof randomFrom>

const words =
  "the tide mixes salt and fresh water in 潮汐 shallow \\emph{estuary} é 𝛼 a, b.".split(
    " "
  )
const people = [ana, ben, chi]

const sentence = (random: Random) =>
  Array.from({ length: 1 + random.below(9) }, () => random.pick(words)).join(
    random.chance(0.1) ? "\n" : " "
  )
const lines = (random: Random, count: number) =>
  Array.from({ length: count }, () =>
    random.chance(0.2) ? "" : sentence(random)
  ).join("\n")

/** One thing that a person might do. */
function act(random: Random, project: Project, old: () => Project): void {
  const { files } = project.view
  const texts = files.flatMap((file) => (file.kind === "text" ? [file] : []))
  const file = random.pick(texts)
  if (!file) return void project.addFiles([{ path: "main.tex", text: "a\n" }])
  const { text } = file
  // Nobody types into the middle of one character.
  const whole = (at: number) =>
    /[\ud800-\udbff]/.test(text.toString()[at - 1] ?? "") ? at - 1 : at
  const at = whole(random.below(text.length + 1))
  const some = whole(at + random.below(Math.min(text.length - at, 40) + 1)) - at
  const action = random.below(100)
  if (action < 35) {
    const more = random.chance(0.4) ? `\n${sentence(random)}` : " tide"
    text.insert(at, more)
  } else if (action < 55) text.delete(at, some)
  else if (action < 62) {
    project.doc.transact(() => {
      text.delete(at, some)
      text.insert(at, sentence(random))
    })
  } else if (action < 72) {
    // Moves lines, also to other files.
    const content = text.toString()
    const start = content.lastIndexOf("\n", at) + 1
    const end = content.indexOf("\n", at + some) + 1 || content.length
    if (start >= end) return
    const target = random.pick(texts).text
    project.doc.transact(() => {
      text.delete(start, end - start)
      const lines = target.toString().split("\n")
      const before = lines.slice(0, random.below(lines.length)).join("\n")
      target.insert(before.length, content.slice(start, end))
    })
  } else if (action < 77) {
    const path = `${random.pick(["", "part/"])}${random.below(1e6)}.tex`
    project.addFiles([{ path, text: lines(random, 6) }])
  } else if (action < 82) {
    const { id } = random.pick(files)
    if (files.length > 1) project.deleteFile(id)
  } else if (action < 87) {
    project.renameFile(random.pick(files).id, `${random.below(1e6)}.tex`)
  } else if (action < 90) {
    const blob = {
      hash: String(random.below(10)).repeat(64) as ContentHash,
      size: 1,
    }
    const picture = files.find(({ kind }) => kind === "binary")
    if (picture) project.replaceContent(picture.id, blob)
    else project.addFiles([{ path: `${random.below(1e6)}.png`, blob }])
  } else if (action < 95) {
    // Files that were deleted come back, as other objects.
    project.restoreFrom(old())
  } else if (action < 97) {
    // What only another app would write.
    const entries = project.doc.getMap("files")
    if (random.chance(0.5)) entries.set("junk", random.below(9))
    else entries.set(random.pick(files).id, "junk")
  } else if (action < 98) text.insertEmbed(at, { an: "object" })
  else if (files.length > 1) project.setMain(random.pick(files).id)
}

/** People work, sometimes offline, and the state after each update is kept. */
function work(seed: number) {
  const random = randomFrom(seed)
  // The lowest ID wins when two files have one name.
  const ids = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    const digits = Array.from({ length: 12 }, () => random.below(10)).join("")
    return `00000000-0000-4000-8000-${digits}`
  })
  const desk = new Desk([
    { path: "main.tex", text: lines(random, 12) },
    { path: "part/one.tex", text: lines(random, 8) },
    { path: "two.typ", text: lines(random, 8) },
  ])
  const states = new Map<number, State>()
  const note = () => {
    // A copy, because reading it must not depend on how it came about.
    states.set(desk.seq, stateOf(desk.receive("server")))
  }
  note()
  let older = desk.updates.slice(0, 1)
  const old = () => {
    const history = openHistory(gatherParts(older))
    return history.projectAt(history.latest)
  }
  for (let step = 0; step < 60; step++) {
    if (random.chance(0.3)) desk.wait(random.below(90) * MINUTE)
    if (random.chance(0.1)) older = desk.updates.slice()
    const user = random.pick(people)
    if (random.chance(0.3)) act(random, desk.at(user), old)
    else {
      desk.receive(user)
      act(random, desk.at(user), old)
      desk.send(user)
    }
    if (desk.seq > states.size) note()
  }
  for (const user of people) {
    desk.send(user)
    note()
  }
  ids.mockRestore()
  return { random, desk, states }
}

const textIn = (state: State | null, id: FileId) => {
  const file = Object.values(state?.files ?? {}).find((f) => f.id === id)
  return typeof file?.content === "string" ? file.content : null
}

/** Rebuilds both texts from the rows, and checks how the changes fit. */
function check(comparison: Comparison, a: State | null, b: State): void {
  const known = new Set(
    [a, b].flatMap((state) =>
      Object.values(state?.files ?? {}).map(({ id }) => id)
    )
  )
  for (const id of known) {
    const file = comparison.files.find((each) => each.id === id)
    const before = textIn(a, id)
    const after = textIn(b, id)
    if (!file) {
      expect(before).toBe(after)
      continue
    }
    expect(file.changes.length).toBeGreaterThan(0)
    const ids = new Set(file.changes.map(({ id }) => id))
    expect(ids.size).toBe(file.changes.length)
    if (!file.rows) continue
    let line = 0
    let lineBefore = 0
    const olds: string[] = []
    const news: string[] = []
    const used = new Set<string>()
    for (const row of file.rows) {
      if (row.line !== null) expect(row.line).toBe(++line)
      if (row.kind !== "same") {
        expect(ids).toContain(row.change)
        used.add(row.change!)
      } else expect(row.change).toBeNull()
      const textWithout = (state: string) =>
        row.pieces
          .filter((piece) => piece.state !== state)
          .map(({ text }) => text)
          .join("")
      if (row.line !== null) news.push(textWithout("removed"))
      if (row.kind === "reflowed") continue
      if (row.lineBefore !== null) {
        expect(row.lineBefore).toBeGreaterThan(lineBefore)
        lineBefore = row.lineBefore
        olds.push(textWithout("added"))
        // Rows of a text that was only divided differently have no old text.
        const text = before!.split("\n")[lineBefore - 1]
        expect(olds.at(-1)).toBe(text)
      }
    }
    if (after !== null) expect(news.join("\n")).toBe(after.replace(/\n$/, ""))
    for (const { id, kind, twin, authors, start, end } of file.changes) {
      if (!["renamed", "picture"].includes(kind) && (after || before)) {
        expect(used).toContain(id)
      }
      expect(authors.length).toBeGreaterThan(0)
      expect(start).toBeLessThanOrEqual(end)
      expect(end).toBeGreaterThan(0)
      if (!kind.startsWith("moved")) continue
      const other = changesOf(comparison).find((change) => change.id === twin)
      expect(other?.twin).toBe(id)
    }
  }
}

const filesOf = (project: Project) =>
  new Map(
    Object.entries(stateOf(project).files).map(([path, { id, content }]) => [
      id,
      { path, content },
    ])
  )

/** A file that had to give way may get its own name when the other one goes. */
function expectSamePath(id: FileId, before?: string, after?: string): void {
  if (before !== after) expect(before).toContain(`(${id.slice(0, 8)}`)
}

/** Chinese has no spaces between words. */
const wordsIn = (text: string) =>
  new Set(text.match(/(?:(?!\p{sc=Han})[\p{L}\p{N}\p{M}])+/gu) ?? [])

/** Whether these characters are there in this order. */
function hasInOrder(text: string, part: string): boolean {
  let at = 0
  for (const character of part.replace(/\s/g, "")) {
    at = text.indexOf(character, at) + character.length
    if (at < character.length) return false
  }
  return true
}

/** Takes one change back, and looks at everything else too. */
function checkRevert(
  history: ProjectHistory,
  project: Project,
  comparison: Comparison,
  change: Change
): RevertResult {
  const all = changesOf(comparison)
  const twin = all.find(({ id }) => id === change.twin)
  const own = [change, ...(twin ? [twin] : [])]
  const then = filesOf(history.projectAt(comparison.from))
  const before = filesOf(project)
  const problems = project.view.problems.length
  const typed: { id: FileId; from: string; to: string }[] = []
  const watch = (events: Y.YEvent<never>[]) => {
    for (const event of events) {
      if (!(event instanceof Y.YTextEvent)) continue
      const id = event.path[0] as FileId
      let at = 0
      const old = before.get(id)!.content as string
      for (const { retain, insert, delete: gone } of event.delta) {
        const from = gone ? old.slice(at, at + gone) : ""
        typed.push({ id, from, to: (insert as string) ?? "" })
        at += (retain ?? 0) + (gone ?? 0)
      }
    }
  }
  const files = project.doc.getMap("files")
  files.observeDeep(watch as never)
  const result = history.revert(project, comparison, change.id)
  files.unobserveDeep(watch as never)
  const after = filesOf(project)
  if (!result.ok) {
    expect(after).toEqual(before)
    return result
  }
  expect(project.view.problems.length).toBeLessThanOrEqual(problems)

  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const [old, now] = [before.get(id), after.get(id)]
    const mine = own.find(({ file }) => file === id)
    if (!mine) {
      expect(now?.content).toEqual(old?.content)
      expectSamePath(id, old?.path, now?.path)
      continue
    }
    const { kind } = mine
    if (kind === "new-file") {
      // Nobody did anything to it since.
      const file = comparison.files.find((file) => file.id === id)!
      expect(old!.path).toBe(file.path)
      expect(now).toBeUndefined()
    } else if (kind === "deleted-file") expect(now).toEqual(then.get(id))
    else if (kind === "renamed") {
      expect(now).toEqual({ ...old, path: then.get(id)!.path })
    } else if (kind === "picture") {
      expect(now).toEqual({ ...old, content: then.get(id)!.content })
    } else {
      expect(now!.path).toBe(old!.path)
      const words = [
        ...wordsIn(old!.content as string),
        ...wordsIn(then.get(id)!.content as string),
      ]
      expect(words).toEqual(
        expect.arrayContaining([...wordsIn(now!.content as string)])
      )
    }
  }
  // All that was typed is in the rows of the change.
  for (const { id, from, to } of typed) {
    const rows = comparison.files
      .find((file) => file.id === id)!
      .rows!.filter(({ change }) => own.some(({ id }) => id === change))
    const textWithout = (state: string) =>
      rows
        .flatMap(({ pieces }) => pieces)
        .filter((piece) => piece.state !== state)
        .map(({ text }) => text)
        .join("")
    expect(hasInOrder(textWithout("removed"), from)).toBe(true)
    if (rows.some(({ kind }) => kind === "reflowed")) continue
    expect(hasInOrder(textWithout("added"), to)).toBe(true)
  }
  return result
}

let stuckSeeds = 0

/** Takes back all changes, in an order in which names are free. */
function revertAll(
  history: ProjectHistory,
  desk: Desk,
  comparison: Comparison
): void {
  const revert = (id: string) => {
    let result: RevertResult | null = null
    desk.do(ana, (project) => {
      result = history.revert(project, comparison, id)
    })
    history.add(desk.parts().filter(({ seq }) => seq > history.latest))
    return result!
  }
  let left = changesOf(comparison).map(({ id }) => id)
  for (;;) {
    const failed = left.filter((id) => {
      const result = revert(id)
      return !result.ok && result.reason !== "done"
    })
    if (failed.length === 0) return
    // A main file does not go while it is that.
    const main = desk.receive(ana).view.main?.id
    if (main && failed.includes(`${main}:new-file`)) {
      desk.do(ana, (project) => project.doc.getMap("meta").delete("main"))
      left = failed
      continue
    }
    // One that gave way to another has its own name now that the other is gone.
    const renamed = desk.receive(ana).view.files.find((file) => {
      const { path } = comparison.files.find(({ id }) => id === file.id) ?? {}
      const isNew = failed.includes(`${file.id}:new-file`)
      return isNew && path !== file.path && path?.includes(file.id.slice(0, 8))
    })
    if (renamed) {
      desk.do(ana, (project) => project.deleteFile(renamed.id))
      left = failed.filter((id) => id !== `${renamed.id}:new-file`)
      continue
    }
    if (failed.length === left.length) {
      const stuck = changesOf(comparison).filter(({ id }) =>
        failed.includes(id)
      )
      // Two changes in one word can only be taken back together.
      // So can two files that had one name, of which one had to give way.
      const clashing = comparison.files.flatMap(({ id, path, was }) =>
        `${path} ${was}`.includes(`(${id.slice(0, 8)}`) ? [id] : []
      )
      if (clashing.length === 0) {
        expect(stuck.filter(({ kind }) => kind.endsWith("-file"))).toEqual([])
      }
      stuckSeeds++
      const files = new Set([...clashing, ...stuck.map(({ file }) => file)])
      desk.do(ana, (project) => {
        expect(history.restore(project, comparison.from, files).ok).toBe(true)
      })
      return
    }
    left = failed
  }
}

// Such as `UNITEX_HISTORY_SEEDS=100-200` for others.
const [first = 0, end = 40] = (process.env.UNITEX_HISTORY_SEEDS ?? "")
  .split("-")
  .filter(Boolean)
  .map(Number)

describe.each(Array.from({ length: end - first }, (_, i) => first + i))(
  "after random work %i",
  (seed) => {
    const { random, desk, states } = work(seed)
    const history = desk.open()
    const moments = [...new Set(desk.parts().map(({ seq }) => seq))]

    test("every window has the state of that time", () => {
      for (const moment of moments) {
        const project = history.projectAt(moment)
        expect(stateOf(project)).toEqual(states.get(moment))
      }
    })

    test("comparisons say how one state becomes the other", () => {
      for (let i = 0; i < 12; i++) {
        const [a, b] = [random.pick(moments), random.pick(moments)].sort(
          (x, y) => x - y
        )
        check(history.compare(a!, b!), states.get(a!)!, states.get(b!)!)
      }
      check(history.compare(0, moments[0]!), null, states.get(moments[0]!)!)
    })

    test("all the rest can be read", () => {
      for (const passage of history.deletedPassages()) {
        expect(passage.change).not.toBe("")
      }
      for (const { from, to, files } of history.sittings()) {
        const comparison = history.compare(from, to)
        expect(new Set(files)).toEqual(
          new Set(comparison.files.map(({ id }) => id))
        )
        for (const { id } of changesOf(comparison)) {
          for (const wording of history.wordings(comparison, id)) {
            void wording.change
            expect(wording.pieces.length).toBeGreaterThan(0)
          }
        }
      }
      history.search("tide")
      history.missingAfter(random.pick(moments), new Set())
    })

    test("a history that grew is like one opened at once", () => {
      const growing = openHistory([])
      for (let end = 1; end < desk.seq; end += 1 + random.below(9)) {
        const known = growing.latest
        // As a server answers: what is new, with whole windows.
        const parts = gatherParts(desk.updates.slice(0, end))
        growing.add(parts.filter(({ seq }) => seq > known))
        if (random.chance(0.5)) growing.sittings()
      }
      growing.add(desk.parts().filter(({ seq }) => seq > growing.latest))
      expect(growing.sittings()).toEqual(history.sittings())
      const a = random.pick(moments)
      expect(growing.compare(a, growing.latest)).toEqual(
        history.compare(a, history.latest)
      )
    })

    test("restoring gives exactly the state of a window", () => {
      for (let i = 0; i < 5; i++) {
        const moment = random.pick(moments)
        const project = history.projectAt(history.latest)
        const files = history.restorePlan(moment).map(({ file }) => file)
        expect(history.restore(project, moment, new Set(files)).ok).toBe(true)
        const then = states.get(moment)!
        const now = stateOf(project)
        // A project without a main file says nothing about it.
        expect(now).toEqual(then.main ? then : { ...then, main: now.main })
      }
    })

    test("taking one change back does that and nothing else", () => {
      for (let i = 0; i < 12; i++) {
        // Short times too, in which not much else happened.
        const end = random.below(moments.length)
        const start = random.chance(0.5)
          ? end - 2
          : random.below(moments.length)
        const [from, to] = [moments[Math.max(0, start)]!, moments[end]!].sort(
          (x, y) => x - y
        )
        const comparison = history.compare(from!, to!)
        const changes = changesOf(comparison)
        if (changes.length === 0) continue
        const change = random.pick(changes)
        const project = desk.copy()
        const vector = Y.encodeStateVector(project.doc)
        // Someone goes on, and the history does not know it yet.
        const more = random.below(4)
        for (let k = more; k > 0; k--) {
          act(random, project, () => history.projectAt(random.pick(moments)))
        }
        const textBefore = project.textOf(change.file) ?? ""
        const result = checkRevert(history, project, comparison, change)
        if (!result.ok) continue

        const update = Y.encodeStateAsUpdate(project.doc, vector)
        const last = { at: desk.now, user: ana, update }
        const later = openHistory(
          gatherParts([...desk.updates, { seq: desk.seq + 1, ...last }])
        )
        const rest = changesOf(later.compare(from!, later.latest))
        const left = rest.find(
          ({ id, kind, added, removed }) =>
            id === change.id &&
            kind === change.kind &&
            added === change.added &&
            removed === change.removed
        )
        const isAlone = changes.every(
          ({ id, file }) =>
            file !== change.file || id === change.id || id === change.twin
        )
        if (to === history.latest && more === 0 && isAlone) {
          // Nothing else happened to this file, so nothing is left.
          expect(rest.filter(({ file }) => file === change.file)).toEqual([])
        }
        if (!left) continue
        // When most words around it changed too, the comparison takes the few
        // that are the same for chance. But the text has to be back.
        const { file, added, removed } = change
        const count = (text: string, part: string) =>
          part ? text.replace(/\s+/g, " ").split(part).length : 0
        const now = project.textOf(file)!
        expect([
          count(now, removed) > count(textBefore, removed),
          count(now, added) < count(textBefore, added),
        ]).toContain(true)
      }
    })

    test("changes keep their names while people write elsewhere", () => {
      // The last window can still grow, and then it ends at another moment.
      const from = random.pick([0, ...moments.slice(0, -1)])
      const known = history.compare(from, history.latest)
      const project = desk.copy()
      const texts = project.view.files.filter(({ kind }) => kind === "text")
      if (texts.length === 0) return
      const file = random.pick(texts)
      if (file.kind !== "text") return
      const updates = desk.updates.slice()
      project.doc.on("update", (update: Uint8Array) => {
        // Later than the last window. That one can still show other authors:
        // who reconnects repeats what others have deleted.
        const at = desk.now + DAY
        updates.push({ seq: updates.length + 1, at, user: ana, update })
      })
      file.text.insert(file.text.length, "\nelsewhere")
      file.text.delete(file.text.length - 1, 1)
      const later = openHistory(gatherParts(updates))
      const now = later.compare(from, later.latest)
      // The other end of a move is not elsewhere.
      const near = new Set([file.id])
      for (const comparison of [known, now]) {
        const all = changesOf(comparison)
        for (const { twin, file: id } of all) {
          const other = all.find((change) => change.id === twin)
          if (other?.file === file.id) near.add(id)
        }
      }
      const namesIn = ({ files }: Comparison) =>
        files
          .filter(({ id }) => !near.has(id))
          .map(({ id, changes }) => [id, changes.map(({ id }) => id)])
      expect(namesIn(now)).toEqual(namesIn(known))
    })

    test("restoring some files does that and nothing else", () => {
      for (let i = 0; i < 8; i++) {
        const moment = random.pick(moments)
        const project = desk.copy()
        for (let k = random.below(3); k > 0; k--) {
          act(random, project, () => history.projectAt(random.pick(moments)))
        }
        const plan = history.restorePlan(moment)
        const files = new Set(
          plan.filter(() => random.chance(0.4)).map(({ file }) => file)
        )
        if (files.size === plan.length) continue
        const before = filesOf(project)
        const problems = project.view.problems.length
        const result = history.restore(project, moment, files)
        const after = filesOf(project)
        if (!result.ok) {
          expect(after).toEqual(before)
          expect(result.problem.type).toBe("clash")
          expect(files).not.toContain(result.inTheWay)
          expect(before.has(result.inTheWay!)).toBe(true)
          continue
        }
        const then = filesOf(history.projectAt(moment))
        // Whoever takes only the main file away has to choose another one.
        const mainThen = history.projectAt(moment).view.main
        const isMainLost =
          !project.view.main && !(mainThen && after.has(mainThen.id))
        // Two files that were in a clash then can both go back to it.
        const clashes = project.view.problems.filter(
          (problem) =>
            problem.type === "clash" &&
            files.has(problem.file) &&
            files.has(problem.gaveWayTo)
        )
        expect(project.view.problems.length).toBeLessThanOrEqual(
          problems + Number(isMainLost) + clashes.length
        )
        for (const id of new Set([...before.keys(), ...after.keys()])) {
          const wanted = (files.has(id) ? then : before).get(id)
          expect(after.get(id)?.content).toEqual(wanted?.content)
          expectSamePath(id, wanted?.path, after.get(id)?.path)
        }
      }
    })

    test("after taking all changes back there are none", () => {
      const moment = random.pick(moments)
      const comparison = history.compare(moment, history.latest)
      revertAll(history, desk, comparison)
      const later = desk.open()
      expect(changesOf(later.compare(moment, later.latest))).toEqual([])
    })
  }
)

test("cuts no character in two", () => {
  for (const [a, b] of [
    ["😀", "😁"],
    ["𝛼😀", "𝛽😀"],
    ["x 😀 y", "x 😁 y"],
    // Those share their second half.
    ["\u{1f600}", "\u{1fa00}"],
  ] as const) {
    for (const { a0, a1, b0, b1 } of follow(a, b)) {
      for (const text of [a.slice(a0, a1), b.slice(b0, b1)]) {
        expect(text).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/)
      }
    }
  }
})

test("hardly ever a change needs another one to be taken back", () => {
  expect(stuckSeeds).toBeLessThanOrEqual(1 + (end - first) / 50)
})

test("compares texts of which nothing is known", () => {
  const random = randomFrom(1)
  for (let i = 0; i < 300; i++) {
    const a = lines(random, random.below(60))
    let b = a
    for (let k = random.below(5); k >= 0; k--) {
      const at = random.below(b.length + 1)
      const rest = b.slice(at + random.below(60))
      b = b.slice(0, at) + (random.chance(0.6) ? sentence(random) : "") + rest
    }
    let result = ""
    let done = 0
    for (const { a0, a1, b0, b1 } of compareTexts(a, b)) {
      expect(a0).toBeGreaterThanOrEqual(done)
      result += a.slice(done, a0)
      expect(result.length).toBe(b0)
      result += b.slice(b0, b1)
      done = a1
    }
    expect(result + a.slice(done)).toBe(b)
  }
})

// Vitest runs in Node.
declare const crypto: { randomUUID(): string }
declare const process: { env: Record<string, string | undefined> }
