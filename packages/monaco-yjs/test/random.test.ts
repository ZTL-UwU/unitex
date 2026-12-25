/**
 * Random edits by several people at once. Every character that anyone types is
 * a different one, so the tests can tell what became of each: that the texts
 * agree says nothing about whether they are what people meant.
 */
import { describe, expect, test } from "vitest"

import {
  Client,
  connectAwareness,
  frames,
  input,
  Network,
  pair,
  stateOf,
  Y,
  person,
} from "./client.ts"
import { forSeeds, type Random } from "./random.ts"

const env = import.meta.env as { SEED?: string; SEQUENCES?: string }
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

/** Faster than `expect`, which counts with so many checks. */
function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Wrong: ${what}`)
}

/** Those of the start, and those that `Record` gives out. */
const LETTER = /^[a-z\u4e00-\u9fff]$/

/** What people did, to compare the texts with. */
class Record {
  private next = 0x4e00
  private readonly typed = new Set<string>()
  private readonly deleted = new Set<string>()
  /** Undo and redo of several people can restore one character twice. */
  private readonly undone = new Set<string>()
  private readonly touched = new Map<Client, Set<string>>()
  /** Characters that have to stay in this order. */
  private readonly runs: string[] = []

  constructor(start: string) {
    this.runs.push(start)
    for (const char of start) this.typed.add(char)
  }

  isUnique(char: string): boolean {
    return LETTER.test(char) && !this.undone.has(char)
  }

  /** Text that nobody has typed yet. */
  text(random: Random, length: number): string {
    return Array.from({ length }, () =>
      random.chance(0.1) ? "\n" : String.fromCharCode(this.next++)
    ).join("")
  }

  /** One or two letters by someone who has no editor to `watch`. */
  word(random: Random): string {
    const word = this.text(random, 1 + random.below(2)).replaceAll("\n", "")
    const text = word || String.fromCharCode(this.next++)
    for (const char of text) this.typed.add(char)
    this.runs.push(text)
    return text
  }

  /** Runs something that changes the text of this person's editor. */
  watch(client: Client, act: () => void, isUndo = false): void {
    const before = client.value
    act()
    const after = client.value
    const left = new Set(before)
    const now = new Set(after)
    if (!this.touched.has(client)) this.touched.set(client, new Set())
    const touched = this.touched.get(client)!
    const changed = [
      ...[...before].filter((char) => !now.has(char)),
      ...[...after].filter((char) => !left.has(char)),
    ].filter((char) => LETTER.test(char))
    for (const char of changed) {
      if (isUndo) {
        check(touched.has(char), "undo of someone else's edit")
        this.undone.add(char)
      } else {
        touched.add(char)
        if (left.has(char)) this.deleted.add(char)
        else {
          this.typed.add(char)
          const at = after.indexOf(char)
          this.runs.push(after.slice(Math.max(0, at - 1), at + 2))
        }
      }
    }
  }

  check(text: string): void {
    const places = new Map([...text].map((char, i) => [char, i]))
    for (const char of this.typed) {
      if (!this.isUnique(char)) continue
      const count = text.split(char).length - 1
      const name = char.charCodeAt(0).toString(16)
      if (this.deleted.has(char)) check(count === 0, `${name} came back`)
      else check(count === 1, `${name} is there ${count} times`)
    }
    for (const run of this.runs) {
      const order = [...run]
        .filter((char) => this.isUnique(char))
        .flatMap((char) => places.get(char) ?? [])
      check(
        order.every((place, i) => i === 0 || order[i - 1]! < place),
        "order of the text"
      )
    }
  }
}

/** Which of the characters are left of the caret. */
function sides(client: Client) {
  const { value, caret } = client
  return new Map([...value].map((char, i) => [char, i < caret]))
}

describe.each([
  { name: "edits and compositions", undo: false },
  { name: "edits, compositions, undo and redo", undo: true },
])("3 people, $name", ({ undo }) => {
  async function sequence(random: Random): Promise<void> {
    const start = "abcdef\nghijkl\nmnopqr"
    const state = stateOf(start)
    const people = ([1, 2, 3] as const).map(
      (color) =>
        new Client(state, {
          user: { ...person, name: `Person ${color}`, color },
          editContext: color === 1,
          clientID: random.below(1e9),
        })
    )
    const network = new Network(...people.map(({ doc }) => doc))
    network.paused = true
    connectAwareness(...people)
    for (const { editor } of people) editor.focus()
    const record = new Record(start)
    /** The unfinished text of each person. */
    const composed = new Map<Client, string>()

    const type = (client: Client, id: string, args?: unknown) =>
      client.editor.trigger("keyboard", id, args)
    const compose = (client: Client) => {
      const old = composed.get(client)
      if (old === undefined) {
        client.caret = random.below(client.value.length + 1)
        if (random.chance(0.2)) {
          const { caret } = client
          const end = Math.min(client.value.length, caret + random.below(4))
          client.selections = [[caret, end]]
        }
        type(client, "compositionStart")
      } else {
        const { value, caret } = client
        check(value.slice(0, caret).endsWith(old), "text at the caret")
      }
      const isLast = old !== undefined && random.chance(0.3)
      const text = isLast && random.chance(0.3) ? "" : record.text(random, 2)
      const plain = text.replaceAll("\n", "")
      // As Monaco's textarea mode does it.
      record.watch(client, () =>
        old
          ? type(client, "compositionType", {
              text: plain,
              replacePrevCharCnt: old.length,
              replaceNextCharCnt: 0,
              positionDelta: 0,
            })
          : type(client, "type", { text: plain })
      )
      composed.set(client, plain)
      if (isLast) {
        type(client, "compositionEnd")
        composed.delete(client)
      }
    }
    const edit = async (client: Client) => {
      const size = client.value.length
      const places = Array.from({ length: random.chance(0.2) ? 3 : 1 }, () => {
        const from = random.below(size + 1)
        return [from, Math.min(size, from + random.below(4))] as [
          number,
          number,
        ]
      })
      const way = random.next()
      if (way < 0.5) {
        client.selections = places
        // Every caret types the same, so with several it is a line break.
        const text = places.length > 1 ? "\n" : record.text(random, 1)
        record.watch(client, () =>
          random.chance(0.3)
            ? type(client, "deleteLeft")
            : type(client, "type", { text })
        )
        return
      }
      const [from, to] = places[0]!
      const text = record.text(random, random.below(4))
      // `setValue` brings back what is deleted by an edit that is held.
      if (way >= 0.9) await pause()
      record.watch(client, () => {
        if (way < 0.9) client.edit(from, to - from, text)
        else {
          const { value } = client
          client.model.setValue(value.slice(0, from) + text + value.slice(to))
        }
      })
    }
    const receive = (from: Client, to: Client) => {
      const before = sides(to)
      const value = to.value
      network.deliverOne(from.doc, to.doc)
      if (composed.has(to)) check(to.value === value, "text is held")
      for (const [char, isLeft] of sides(to)) {
        if (!before.has(char) || !record.isUnique(char)) continue
        check(before.get(char) === isLeft, "side of the caret")
      }
    }

    for (let step = 0; step < 60; step++) {
      const client = random.pick(people)
      const action = random.next()
      if (composed.has(client) && action < 0.5) compose(client)
      else if (action < 0.1) compose(client)
      else if (action < 0.5) await edit(client)
      else if (action < 0.85) {
        const others = people.filter((other) => other !== client)
        receive(random.pick(others), client)
      } else if (action < 0.95 || !undo) await pause()
      else if (!composed.has(client)) {
        await pause()
        const id = random.chance(0.6) ? "undo" : "redo"
        record.watch(client, () => void client.model[id](), true)
      }
    }

    for (const client of composed.keys()) type(client, "compositionEnd")
    await pause(2)
    network.deliver()
    await pause(2)
    const [first] = people as [Client]
    for (const client of people) {
      expect(client.value).toBe(first.value)
      expect(client.shared).toBe(first.value)
      expect(client.mismatches).toEqual([])
    }
    record.check(first.value)

    // Everyone sees the carets of the others where they are.
    await frames()
    for (const viewer of people) {
      const carets = viewer.model
        .getAllDecorations()
        .filter(({ options }) => options.beforeContentClassName)
        .map(({ range, options }) => [
          Number(options.beforeContentClassName!.slice(-1)),
          viewer.model.getOffsetAt(range.getStartPosition()),
        ])
      expect(Object.fromEntries(carets)).toEqual(
        Object.fromEntries(
          people
            .map((other, i) => [i + 1, other.caret])
            .filter((_, i) => people[i] !== viewer)
        )
      )
    }
    for (const client of people) client.destroy()
  }

  test("each finds what they meant", { timeout: 900_000 }, () =>
    forSeeds(60, env, sequence)
  )
})

describe.each([{ editContext: true }, { editContext: false }])(
  "a real composition, editContext: $editContext",
  ({ editContext }) => {
    test("between random remote edits", { timeout: 900_000 }, () =>
      forSeeds(5, env, async (random) => {
        const { a, b } = await pair("abcdef\nghi|jkl\nmnopqr", { editContext })
        const record = new Record("abcdef\nghijkl\nmnopqr")
        const remote = () => {
          // Mostly near the text that is being composed.
          const { value } = b
          const near = value.indexOf(a.value.charAt(a.caret - 1))
          const from = random.chance(0.7)
            ? Math.max(0, near - 2 + random.below(5))
            : random.below(value.length + 1)
          const length = random.chance(0.6) ? 0 : random.below(4)
          const text = record.text(random, random.below(3))
          record.watch(b, () =>
            b.edit(
              Math.min(from, value.length),
              Math.min(length, Math.max(0, value.length - from)),
              text
            )
          )
        }
        for (let word = 0; word < 4; word++) {
          let last = ""
          for (let i = random.below(3); i >= 0; i--) {
            const before = a.value
            const at = a.caret - last.length
            const text = record.text(random, 1 + i).replaceAll("\n", "x")
            await input.compose(text)
            check(
              a.value ===
                before.slice(0, at) + text + before.slice(at + last.length),
              "composed text"
            )
            last = text
            for (let n = random.below(3); n > 0; n--) remote()
          }
          const before = a.value
          const at = a.caret - last.length
          const word = random.chance(0.2)
            ? ""
            : record.text(random, 2).replaceAll("\n", "y")
          const isLeft = sides(a)
          if (word) await input.insert(word)
          else await input.cancel()
          await pause()
          // The word is in one piece, and everything else is where it was.
          check(a.value.includes(word), "committed text")
          check(a.value.slice(0, a.caret).endsWith(word), "caret")
          const rest = before.slice(0, at) + before.slice(at + last.length)
          for (const [char, left] of sides(a)) {
            if (char !== "\n" && rest.includes(char)) {
              check(isLeft.get(char) === left, "side of the word")
            }
          }
        }
        expect(a.value).toBe(b.value)
        expect(a.shared).toBe(b.value)
        expect(a.mismatches).toEqual([])
        a.destroy()
        b.destroy()
      })
    )
  }
)

/**
 * A script, say, that writes what our clients never do: carriage returns,
 * objects and formatting. The repairs must take away nothing else.
 */
test("2 people, and someone without a binding", { timeout: 900_000 }, () =>
  forSeeds(100, env, async (random) => {
    const start = "abcdef\nghijkl"
    const state = stateOf(start)
    const people = [
      new Client(state, { clientID: random.below(1e9) }),
      new Client(state, { clientID: random.below(1e9) }),
    ] as const
    const other = new Y.Doc()
    other.clientID = random.below(1e9)
    Y.applyUpdate(other, state)
    const text = other.getMap("files").get("main") as Y.Text
    const docs = [...people.map(({ doc }) => doc), other]
    const network = new Network(...docs)
    network.paused = true
    const record = new Record(start)
    let lines = 1

    /** A character for each place, also for an object. */
    const content = () =>
      (text.toDelta() as { insert: unknown }[])
        .map(({ insert }) => (typeof insert === "string" ? insert : "\ufffc"))
        .join("")
    const write = () => {
      const all = content()
      const places = Array.from({ length: all.length + 1 }, (_, i) => i).filter(
        // Not inside a CRLF, which would make it two.
        (i) => all.slice(i - 1, i + 1) !== "\r\n"
      )
      const cr = all.indexOf("\r")
      // Mostly right before or after a CR, if there is one.
      const near = places.filter((i) => i === cr || i === cr + 1)
      const at =
        near.length > 0 && cr >= 0 && random.chance(0.6)
          ? random.pick(near)
          : random.pick(places)
      const action = random.next()
      if (action < 0.35) {
        text.insert(at, record.word(random))
      } else if (action < 0.6) {
        // Between letters, so that each stays a line break of its own.
        const isCRLF = random.chance(0.3)
        const cr = isCRLF ? "\r\n" : "\r"
        text.insert(at, record.word(random) + cr + record.word(random))
        lines++
      } else if (action < 0.75) text.insertEmbed(at, { image: "x" })
      else if (action < 0.85) text.insert(at, "😀")
      else {
        const from = random.below(all.length)
        const length = 1 + random.below(all.length - from)
        text.format(from, length, { bold: random.chance(0.5) || null })
      }
    }

    for (let step = 0; step < 50; step++) {
      const action = random.next()
      const client = random.pick(people)
      if (action < 0.3) write()
      else if (action < 0.5) {
        const size = client.value.length
        const from = random.below(size + 1)
        // Line breaks stay, so that they can be counted.
        const isLetter = /[^\n\ud800-\udfff]/.test(client.value.charAt(from))
        const length = Number(isLetter && random.chance(0.4))
        const typed = record.text(random, random.below(3))
        lines += typed.split("\n").length - 1
        record.watch(client, () => client.edit(from, length, typed))
      } else if (action < 0.55) await pause()
      else {
        const from = random.pick(docs)
        const to = random.pick(docs.filter((doc) => doc !== from))
        network.deliverOne(from, to)
      }
    }
    network.deliver()
    await pause()
    const [a, b] = people
    for (const client of people) {
      expect(client.value).toBe(b.value)
      expect(client.shared).toBe(b.value)
      expect(client.text.length).toBe(b.value.length)
      expect(client.mismatches).toEqual([])
    }
    // Yjs can split an emoji for the one who formats it, and for nobody else.
    const halves = (value: string) =>
      value.replace(/[\ud800-\udfff]/g, "\ufffd")
    expect(halves(content())).toBe(halves(b.value))
    expect(b.value).not.toContain("\r")
    record.check(b.value)
    expect(b.value.split("\n")).toHaveLength(lines + 1)
    a.destroy()
    b.destroy()
  })
)
