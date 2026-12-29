import {
  gatherParts,
  type ContentHash,
  type FileId,
  type Project,
} from "@unitex/project-model"
import { describe, expect, test, vi } from "vitest"

import { compareTexts } from "../src/align.ts"
import {
  openHistory,
  type Comparison,
  type ProjectHistory,
  type RevertResult,
} from "../src/index.ts"
import { ana, ben, changesOf, chi, Desk, MINUTE, stateOf } from "./helpers.ts"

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
    if (failed.length === left.length) {
      const change = changesOf(comparison).find(({ id }) => id === failed[0])
      const { reason } = revert(failed[0]!) as { reason: string }
      throw new Error(`${reason}: ${JSON.stringify(change)}`)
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

    test("after taking all changes back there are none", () => {
      const moment = random.pick(moments)
      const comparison = history.compare(moment, history.latest)
      revertAll(history, desk, comparison)
      const later = desk.open()
      expect(changesOf(later.compare(moment, later.latest))).toEqual([])
    })
  }
)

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
