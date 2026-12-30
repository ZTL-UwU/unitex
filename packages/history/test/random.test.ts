import {
  gatherParts,
  openStoredProject,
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
  type DiffRow,
  type ProjectHistory,
  type RevertResult,
} from "../src/index.ts"
import { countWords, FEW_WORDS } from "../src/words.ts"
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

const words = [
  ..."the tide mixes salt and fresh water in 潮汐 shallow \\emph{estuary}".split(
    " "
  ),
  ..."é e\u0301 𝛼 a, b. 👩‍👩‍👧 ❤️ 👍🏽 % //".split(" "),
]
/** Typed onto a word, these make another one of it. */
const endings = ["s", "tide", "\u0301", "\u200d👧"]
/** Some are one name on some computers, or a file and a folder. */
const names = [
  "fig.tex",
  "Fig.tex",
  "fig.tex/a.tex",
  "part/x.tex",
  "Part/x.tex",
  "caf\u00e9.tex",
  "cafe\u0301.tex",
]
const people = [ana, ben, chi]

const sentence = (random: Random) =>
  Array.from({ length: 1 + random.below(9) }, () => random.pick(words)).join(
    random.chance(0.1) ? random.pick(["\n", "\r\n"]) : " "
  )
const lines = (random: Random, count: number) =>
  Array.from({ length: count }, () =>
    random.chance(0.2) ? "" : sentence(random)
  ).join("\n")

/** One thing that a person might do. */
function act(
  random: Random,
  project: Project,
  old: () => Project,
  wanted?: FileId
): void {
  const { files } = project.view
  const texts = files.flatMap((file) => (file.kind === "text" ? [file] : []))
  const file = texts.find(({ id }) => id === wanted) ?? random.pick(texts)
  if (!file) return void project.addFiles([{ path: "main.tex", text: "a\n" }])
  const { text } = file
  // Nobody types into the middle of one character.
  const whole = (at: number): number => {
    const before = text.toString().slice(0, at)
    const after = text.toString().slice(at)
    const isInside =
      /[\ud800-\udbff\u200d]$/.test(before) ||
      /^[\p{M}\p{EMod}\u200d]/u.test(after)
    return at > 0 && isInside ? whole(at - 1) : at
  }
  const at = whole(random.below(text.length + 1))
  const some = whole(at + random.below(Math.min(text.length - at, 40) + 1)) - at
  const action = random.below(112)
  if (action < 35) {
    const more = random.chance(0.4)
      ? `\n${sentence(random)}`
      : random.pick([" tide", random.pick(endings)])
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
    const path = random.chance(0.5)
      ? random.pick(names)
      : `${random.pick(["", "part/"])}${random.below(1e6)}.tex`
    project.addFiles([{ path, text: lines(random, 6) }])
  } else if (action < 82) {
    const id = wanted ?? random.pick(files).id
    if (files.length > 1) project.deleteFile(id)
  } else if (action < 87) {
    const { id, path } = random.pick(files)
    const other = random.pick(files)
    // Nobody takes over a name that a file only has because it gave way.
    const isOwn = !`${path}${other.path}`.includes("(")
    if (random.chance(0.3) && other.id !== id && isOwn) {
      // Two files swap their names.
      project.doc.transact(() => {
        project.renameFile(id, "between.tex")
        project.renameFile(other.id, path)
        project.renameFile(id, other.path)
      })
    } else {
      const number = random.below(1e6)
      const name = `${number}.${number % 2 ? "typ" : "tex"}`
      const wantedName = random.chance(0.5) ? random.pick(names) : name
      project.renameFile(wanted ?? id, wantedName)
    }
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
  else if (action < 100) {
    if (files.length > 1) project.setMain(random.pick(files).id)
  } else if (action < 108) {
    // Comments something out, or takes such a mark away again.
    const content = text.toString()
    const start = at > 0 ? content.lastIndexOf("\n", at - 1) + 1 : 0
    const [mark] = /^(?:%|\/\/) ?/.exec(content.slice(start)) ?? []
    if (mark) text.delete(start, mark.length)
    else {
      const place = random.chance(0.7) ? start : at
      text.insert(place, file.path.endsWith(".typ") ? "// " : "% ")
    }
  } else {
    const marks = [...text.toString().matchAll(/\\*%/g)]
    if (marks.length === 0) return
    const { index, 0: mark } = random.pick(marks)
    if (mark.length > 1 && random.chance(0.6)) text.delete(index, 1)
    else text.insert(index, random.pick(["\\", "\\\\"]))
  }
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

/** What names each character of a text, as it was after this update. */
function charactersOf(desk: Desk, seq: number, id: FileId): string[] {
  const doc = new Y.Doc()
  for (const { update } of desk.updates.slice(0, seq))
    Y.applyUpdate(doc, update)
  return charactersIn(doc, id)
}

function charactersIn(doc: Y.Doc, id: FileId): string[] {
  const file = doc.getMap("files").get(id)
  const text = file instanceof Y.Map ? (file.get("text") as unknown) : null
  const names: string[] = []
  if (!(text instanceof Y.Text)) return names
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue
    const { client, clock } = item.id
    for (let i = 0; i < item.length; i++) names.push(`${client} ${clock + i}`)
  }
  return names
}

const textOf = ({ pieces }: DiffRow) => pieces.map(({ text }) => text).join("")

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

/** Chinese has no spaces between words. Joined emoji are one of them. */
const wordPattern =
  /(?:(?!\p{sc=Han})[\p{L}\p{N}\p{M}])+|\p{ExtPict}(?:[\p{M}\p{EMod}]|\u200d\p{ExtPict})*/gu
const wordsIn = (text: string) => new Set(text.match(wordPattern) ?? [])
/** The words that end, begin or go on at this place. */
const wordsAt = (text: string, at: number) =>
  [...text.matchAll(wordPattern)].flatMap(({ index, 0: word }) =>
    index <= at && at <= index + word.length ? [{ index, word }] : []
  )

/** Whether these characters are there in this order. */
function hasInOrder(text: string, part: string): boolean {
  let at = 0
  for (const character of part.replace(/\s/g, "")) {
    at = text.indexOf(character, at) + character.length
    if (at < character.length) return false
  }
  return true
}

/**
 * Lines that a revert did not touch stay as they are. Where it did, what stood
 * in two lines comes into one only if it was in one before.
 */
function checkLines(
  kind: string,
  then: string,
  old: string,
  now: string,
  typed: readonly { from: string; to: string; at: number }[]
): void {
  /** Where each character that stayed is now. */
  const places: (number | null)[] = []
  let moved = 0
  let done = 0
  for (const { from, to, at } of [...typed, { from: "", to: "", at: -1 }]) {
    const end = at < 0 ? old.length : at
    for (; done < end; done++) places.push(done + moved)
    for (; done < end + from.length; done++) places.push(null)
    moved += to.length - from.length
  }
  const lineOf = (text: string, at: number) => {
    const start = at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0
    const end = text.indexOf("\n", at)
    const line = text.slice(start, end < 0 ? text.length : end)
    return { start, line }
  }
  /** The nearest characters with ink that stayed, in the same line. */
  const beside = (from: number, step: 1 | -1, count: number) => {
    let found = ""
    const { start, line } = lineOf(now, places[from]!)
    for (
      let i = from;
      i >= 0 && i < old.length && found.length < count;
      i += step
    ) {
      const place = places[i]
      if (typeof place !== "number" || !old[i]!.trim()) continue
      if (place < start || place >= start + line.length) break
      found = step > 0 ? found + old[i]! : old[i]! + found
    }
    return found
  }
  const wasLine = (part: string) =>
    then.split("\n").some((line) => hasInOrder(line, part))
  let last: { from: number; to: number } | null = null
  for (const [from, to] of places.entries()) {
    if (to === null || !old[from]!.trim()) continue
    const before = lineOf(old, from)
    const after = lineOf(now, to)
    const isTouched = typed.some(
      ({ from: gone, at }) =>
        at <= before.start + before.line.length &&
        at + gone.length >= before.start
    )
    if (!isTouched) expect(after.line).toBe(before.line)
    if (last && lineOf(now, last.to).start === after.start) {
      if (lineOf(old, last.from).start !== before.start) {
        const put = now.slice(last.to + 1, to)
        const { from: end } = last
        // Something else can have changed near them.
        const parts = [1, 2, 3].map(
          (count) => beside(end, -1, count) + put + beside(from, 1, 4 - count)
        )
        expect([parts, parts.some(wasLine)]).toEqual([parts, true])
      }
    }
    last = { from, to }
  }
  // What comes back does so beside what it stood beside. If it is there for
  // other text, that can be more than what was typed.
  if (kind !== "removed") return
  let shift = 0
  for (const { from, to, at } of typed) {
    const place = at + shift
    shift += to.length - from.length
    const [put = "", ...more] = to.split("\n")
    const { start, line } = lineOf(now, place)
    const left = line.slice(0, place - start)
    if (!put.trim() || !left.trim()) continue
    const right = more.length > 0 ? "" : now.slice(place + to.length)
    const isBeside = [
      left.trimEnd().slice(-1) + put,
      put + right.split("\n")[0]!.trimStart().slice(0, 1),
    ].some((part) => part.trim() !== put.trim() && wasLine(part))
    expect([left, put, isBeside]).toEqual([left, put, true])
  }
}

/** For each character whether it is in a comment, read one after another. */
function commentsIn(path: string, text: string): boolean[] {
  const isTypst = path.endsWith(".typ")
  if (!isTypst && !path.endsWith(".tex")) return Array(text.length).fill(false)
  let isIn = false
  let slashes = 0
  return Array.from({ length: text.length }, (_, i) => {
    const character = text[i]
    if (character === "\n") {
      isIn = false
      slashes = 0
    } else if (isTypst) {
      if (character === "/" && text[i + 1] === "/" && text[i - 1] !== ":") {
        isIn = true
      }
    } else if (character === "\\") slashes++
    else {
      if (character === "%" && slashes % 2 === 0) isIn = true
      slashes = 0
    }
    return isIn
  })
}

/** A text, and what names each of its characters. */
interface Named {
  path: string
  text: string
  names: readonly string[]
}

/**
 * What stays is in a comment if it is in one now, unless the change from `then`
 * to `next` has changed that. What comes back is in one if it was.
 */
function checkComments(then: Named, next: Named, old: Named, now: Named): void {
  const isThen = commentsIn(then.path, then.text)
  const nextComments = commentsIn(next.path, next.text)
  const isNext = new Map(next.names.map((name, i) => [name, nextComments[i]]))
  const isOld = new Map(
    commentsIn(old.path, old.text).map((isIn, i) => [old.names[i], isIn])
  )
  const isNow = commentsIn(now.path, now.text)
  const placesThen = new Map(then.names.map((name, i) => [name, i]))
  const lines = then.text.split("\n")
  /**
   * Text that someone put back has other names. So this looks for the same
   * character with the same one beside it, now or until the change went.
   */
  const isLike = (at: number) => {
    const oldAt = old.names.indexOf(now.names[at]!)
    const beside = [
      [now.text[at - 1], now.text[at + 1]],
      [old.text[oldAt - 1], old.text[oldAt + 1]],
    ]
    return Array.from(
      { length: then.text.length },
      (_, k) =>
        then.text[k] === now.text[at] &&
        isThen[k] === isNow[at] &&
        beside.some(
          ([left, right]) =>
            then.text[k - 1] === left || then.text[k + 1] === right
        )
    ).some(Boolean)
  }
  for (const [i, name] of now.names.entries()) {
    if (!now.text[i]!.trim()) continue
    const was = isOld.get(name)
    if (was === undefined || was === isNow[i]) continue
    const place = placesThen.get(name)
    const lineAt = now.text.slice(0, i).split("\n").length - 1
    // Of two equal words, it does not matter which one it is.
    const isSameMark = then.path.slice(-4) === now.path.slice(-4)
    const isLine = isSameMark && lines.includes(now.text.split("\n")[lineAt]!)
    // Text that is there again under other names is not in `isNext`.
    const isByChange = isNext.get(name) !== isNow[i]
    const isAsBefore =
      isLine ||
      (isByChange &&
        (place === undefined ? isLike(i) : isThen[place] === isNow[i]))
    expect([now.text.slice(i, i + 20), "stays", isAsBefore]).toEqual([
      now.text.slice(i, i + 20),
      "stays",
      true,
    ])
  }
  // What was typed in one go.
  const typed: { to: string; at: number; next: string }[] = []
  for (const [i, name] of now.names.entries()) {
    if (isOld.has(name)) continue
    const last = typed.at(-1)
    const [client, clock] = name.split(" ")
    const next = `${client} ${Number(clock) + 1}`
    if (last?.next === name && last.at + last.to.length === i) {
      last.to += now.text[i]!
      last.next = next
    } else typed.push({ to: now.text[i]!, at: i, next })
  }
  for (const { to, at } of typed) {
    if (!to.trim()) continue
    let isAsBefore = false
    for (let start = 0; start < then.text.length; start++) {
      if (!then.text.startsWith(to, start)) continue
      isAsBefore ||= Array.from(
        { length: to.length },
        (_, i) => !to[i]!.trim() || isThen[start + i] === isNow[at + i]
      ).every(Boolean)
    }
    expect([to, "comes back", isAsBefore]).toEqual([to, "comes back", true])
  }
}

/** The texts of a project, with the names of their characters. */
const namedIn = (project: Project) =>
  new Map(
    project.view.files.map(({ id, path }): [FileId, Named] => [
      id,
      {
        path,
        text: project.textOf(id) ?? "",
        names: charactersIn(project.doc, id),
      },
    ])
  )

/** The same check for all files that a revert may have written into. */
function checkAllComments(
  desk: Desk,
  comparison: Comparison,
  id: string,
  before: ReadonlyMap<FileId, Named>,
  project: Project
): void {
  const all = changesOf(comparison)
  const change = all.find((each) => each.id === id)!
  const twin = all.find((each) => each.id === change.twin)
  const now = namedIn(project)
  for (const { file, kind } of [change, ...(twin ? [twin] : [])]) {
    if (/file|renamed|picture/.test(kind)) continue
    // Not from the history, whose last window has grown since.
    const at = (moment: number): Named => {
      const updates = desk.updates.slice(0, moment)
      const opened = openStoredProject(updates.map(({ update }) => update))
      if (!opened.ok) throw new Error(opened.problem.type)
      return namedIn(opened.project).get(file)!
    }
    const [then, next] = [at(comparison.from), at(comparison.to)]
    checkComments(then, next, before.get(file)!, now.get(file)!)
  }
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
  type Typed = { id: FileId; from: string; to: string; at: number; now: number }
  const typed: Typed[] = []
  const watch = (events: Y.YEvent<never>[]) => {
    for (const event of events) {
      if (!(event instanceof Y.YTextEvent)) continue
      const id = event.path[0] as FileId
      let at = 0
      let now = 0
      const old = before.get(id)!.content as string
      for (const { retain, insert, delete: gone } of event.delta) {
        const from = gone ? old.slice(at, at + gone) : ""
        const to = (insert as string | undefined) ?? ""
        const last = typed.at(-1)
        // One that is deleted here and typed there is one replacement.
        if (last?.id === id && last.at + last.from.length === at) {
          last.from += from
          last.to += to
        } else if (from || to) typed.push({ id, from, to, at, now })
        at += (retain ?? 0) + (gone ?? 0)
        now += (retain ?? 0) + to.length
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
      const added = filesOf(history.projectAt(comparison.to)).get(id)!
      expect(old).toEqual({ path: file.path, content: added.content })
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
  for (const { file: id, kind } of own) {
    if (/file|renamed|picture/.test(kind)) continue
    const [old, now, past] = [before, after, then].map((files) =>
      files.get(id)!
    )
    checkLines(
      kind,
      past!.content as string,
      old!.content as string,
      now!.content as string,
      typed.filter((each) => each.id === id)
    )
  }
  // All that was typed is in the rows of the change.
  for (const { id, from, to, at, now } of typed) {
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
    // What stands at its borders was a word already, there or before.
    const lines = rows.map(({ pieces }) =>
      pieces.map(({ state, text }) => (state === "added" ? "" : text)).join("")
    )
    const words = wordsIn(lines.join("\n"))
    const text = after.get(id)!.content as string
    const oldText = before.get(id)!.content as string
    const known = [
      ...wordsAt(oldText, at),
      ...wordsAt(oldText, at + from.length),
    ].map(({ word }) => word)
    for (const place of [now, now + to.length]) {
      for (const { word } of wordsAt(text, place)) {
        expect([...words, ...known]).toContain(word)
      }
    }
    if (rows.some(({ kind }) => kind === "reflowed")) continue
    expect(hasInOrder(textWithout("added"), to)).toBe(true)
  }
  return result
}

let stuckSeeds = 0
/** How often something was written beside changes. */
let beside = 0

/** Takes back all changes, in an order in which names are free. */
function revertAll(
  history: ProjectHistory,
  desk: Desk,
  comparison: Comparison
): void {
  const revert = (id: string) => {
    let result: RevertResult | null = null
    desk.do(ana, (project) => {
      const before = namedIn(project)
      result = history.revert(project, comparison, id)
      if (!result.ok) return
      checkAllComments(desk, comparison, id, before, project)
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
      // When all others are back, one alone can always go back, too.
      const inTexts = stuck.filter(({ kind }) => !/file|renamed/.test(kind))
      for (const { file, id } of inTexts) {
        // What is in the way of a move can be at its other end.
        const twin = inTexts.find((c) => c.twin === id)
        const isAlone = !stuck.some(
          (c) =>
            c.id !== id &&
            // With a name that is not back, other marks can begin comments.
            (c.place.type !== "renamed" ||
              c.place.path.slice(-4) !== c.place.was.slice(-4)) &&
            c !== twin &&
            (c.file === file || c.file === twin?.file)
        )
        expect([id, isAlone]).toEqual([id, false])
      }
      // Files that swapped their names are in each other's way, too.
      if (!stuck.every(({ kind }) => kind === "renamed")) stuckSeeds++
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
          act(
            random,
            project,
            () => history.projectAt(random.pick(moments)),
            random.chance(0.5) ? change.file : undefined
          )
        }
        const textBefore = project.textOf(change.file) ?? ""
        const before = namedIn(project)
        const result = checkRevert(history, project, comparison, change)
        if (!result.ok) continue
        const { id } = change
        checkAllComments(desk, comparison, id, before, project)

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
        // Signs that stayed between two parts are shown with them.
        if (/\p{ExtPict}/u.test(added + removed)) continue
        // Other line breaks near it can still differ.
        if (!added && !removed) continue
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

    test("changes keep their names while people write beside them", () => {
      for (let i = 0; i < 6; i++) {
        // Mostly a short time, after which much of the text is still the same.
        const from = random.pick(moments.slice(random.pick([0, -15, -8]), -1))
        const known = history.compare(from, history.latest)
        // Between lines that are the same. A few words between two changes
        // are taken for a part of them, so there have to be more. Text that is
        // the same but was written anew is compared by its words, and there
        // one more line can make others a better match.
        const places = known.files.flatMap(({ id, rows }) => {
          const then = new Set(charactersOf(desk, from, id))
          const now = charactersOf(desk, desk.seq, id)
          let start = 0
          return (rows ?? []).flatMap((row, i) => {
            if (row.line === null) return []
            const at = start
            const shown = row.pieces.filter(({ state }) => state !== "removed")
            start += shown.reduce((sum, { text }) => sum + text.length, 0) + 1
            const near = now.slice(Math.max(0, at - 10), at + 10)
            const isKept = near.every((name) => then.has(name))
            const isFree = [rows!.slice(0, i).reverse(), rows!.slice(i)].every(
              (side) => {
                const end = side.findIndex(({ kind }) => kind !== "same")
                const same = end < 0 ? side : side.slice(0, end)
                return countWords(same.map(textOf).join("\n")) >= FEW_WORDS
              }
            )
            return isKept && isFree ? [{ id, at }] : []
          })
        })
        if (places.length === 0) continue
        const { id, at } = random.pick(places)
        const project = desk.copy()
        const updates = desk.updates.slice()
        project.doc.on("update", (update: Uint8Array) => {
          const at = desk.now + DAY
          updates.push({ seq: updates.length + 1, at, user: ana, update })
        })
        const file = project.file(id)
        if (file?.kind !== "text") throw new Error("Not a text.")
        beside++
        file.text.insert(at, "elsewhere\n")
        const later = openHistory(gatherParts(updates))
        const changesIn = (comparison: Comparison) =>
          changesOf(comparison).map(({ id, file, kind, added, removed }) => ({
            id,
            file,
            kind,
            added,
            removed,
          }))
        const all = changesIn(later.compare(from, later.latest))
        const isNew = ({ added }: { added: string }) => added === "elsewhere"
        expect(all.filter((change) => !isNew(change))).toEqual(changesIn(known))
        expect(all.filter(isNew)).toHaveLength(1)
      }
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
        const hadMain = project.view.main !== null
        const result = history.restore(project, moment, files)
        const after = filesOf(project)
        if (!result.ok) {
          expect(after).toEqual(before)
          if (result.problem.type === "no-main") {
            expect(result.inTheWay).toBe(project.view.main!.id)
            expect(files).toContain(result.inTheWay)
            continue
          }
          expect(result.problem.type).toBe("clash")
          expect(files).not.toContain(result.inTheWay)
          expect(before.has(result.inTheWay!)).toBe(true)
          continue
        }
        const then = filesOf(history.projectAt(moment))
        if (hadMain) expect(project.view.main).not.toBeNull()
        // Two files that were in a clash then can both go back to it.
        const clashes = project.view.problems.filter(
          (problem) =>
            problem.type === "clash" &&
            files.has(problem.file) &&
            files.has(problem.gaveWayTo)
        )
        expect(project.view.problems.length).toBeLessThanOrEqual(
          problems + clashes.length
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

test("much was written beside changes", () => {
  expect(beside).toBeGreaterThan((end - first) / 2)
})

// Mostly two people who both replaced a line break. Either alone would join two
// lines that never were one.
test("seldom a change needs another one to be taken back", () => {
  expect(stuckSeeds).toBeLessThanOrEqual(1 + (end - first) / 6)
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
