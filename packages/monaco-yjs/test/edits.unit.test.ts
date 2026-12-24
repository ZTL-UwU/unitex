import { describe, expect, test } from "vitest"
import * as Y from "yjs"

import {
  apply,
  difference,
  fromDelta,
  hold,
  move,
  moveBack,
  OBJECT,
  rebase,
  release,
  replaceLoneHalves,
  takeBack,
  totalGrowth,
  type Edit,
  type Edits,
} from "../src/edits.ts"
import { forSeeds, type Random } from "./random.ts"

const edit = (offset: number, length: number, text = ""): Edit => ({
  offset,
  length,
  text,
})

declare const process: { env: Record<string, string | undefined> }

/** Types `change` into the editor and returns both texts afterwards. */
function type(editor: string, held: Edits, change: Edit) {
  const result = rebase(held, change)
  const next = apply([change], editor)
  const shared = apply(result.shared, apply(held, editor))
  expect(apply(result.held, next)).toBe(shared)
  return shared
}

describe("local edits while remote ones are held", () => {
  test("an insert goes before held text at the same place", () => {
    expect(type("AAABBB", [edit(3, 0, "X")], edit(3, 0, "ni"))).toBe(
      "AAAniXBBB"
    )
  })

  test("a replacement goes after held text at its start", () => {
    expect(type("AAAniBBB", [edit(3, 0, "X")], edit(3, 2, "你"))).toBe(
      "AAAX你BBB"
    )
    // Someone replaced the first letter of the composed text.
    expect(type("AAAniBBB", [edit(3, 1, "X")], edit(3, 2, "你"))).toBe(
      "AAAX你BBB"
    )
  })

  test("held text inside a replaced range stays", () => {
    const change = edit(3, 2, "你")
    expect(type("AAAniBBB", [edit(4, 0, "X")], change)).toBe("AAA你XBBB")
    expect(rebase([edit(4, 0, "X")], change).shared).toEqual([
      edit(3, 1, "你"),
      edit(5, 1),
    ])
  })

  test("what both deleted is deleted once", () => {
    expect(type("AAAniBBB", [edit(2, 4)], edit(3, 2, "你"))).toBe("AA你BB")
    expect(type("AAAniBBB", [edit(4, 3)], edit(3, 2))).toBe("AAAB")
    expect(rebase([edit(3, 2)], edit(3, 2))).toEqual({ held: [], shared: [] })
  })
})

test("edits that touch are joined", () => {
  const held = hold([edit(3, 0, "X")], [edit(4, 0, "Y")])
  expect(held).toEqual([edit(3, 0, "XY")])
  expect(hold(held, [edit(3, 2)])).toEqual([])
  expect(hold([edit(2, 1), edit(4, 1)], [edit(2, 1)])).toEqual([edit(2, 3)])
})

test("a caret stays before an insert, and a selection keeps its text", () => {
  const edits = [edit(3, 0, "XX"), edit(6, 2, "YY")]
  expect(move(edits, 3, "before")).toBe(3)
  expect(move(edits, 3, "after")).toBe(5)
  expect(move(edits, 7, "before")).toBe(8)
  expect(move(edits, 7, "after")).toBe(10)
  expect(move(edits, 9, "before")).toBe(11)
  expect(move([edit(3, 9, "XXXX")], 5, "near")).toBe(5)
  expect(move([edit(3, 9, "XXXX")], 11, "near")).toBe(7)
})

test("releases some edits and moves the others", () => {
  const held = [edit(0, 0, "a"), edit(5, 0, "b"), edit(9, 1), edit(20, 1, "c")]
  const stays = ({ offset }: Edit) => offset === 5 || offset === 9
  expect(release(held, stays)).toEqual({
    released: [edit(0, 0, "a"), edit(20, 1, "c")],
    held: [edit(6, 0, "b"), edit(10, 1)],
  })
})

test("the difference of two texts never divides a character", () => {
  expect(difference("same", "same")).toEqual([])
  expect(difference("aXc", "abbc")).toEqual([edit(1, 1, "bb")])
  expect(difference("aa", "aaa")).toEqual([edit(2, 0, "a")])
  // These share their first or their last half.
  expect(difference("😀", "😁")).toEqual([edit(0, 2, "😁")])
  expect(difference("a\u{1f600}", "a\u{1fa00}")).toEqual([
    edit(1, 2, "\u{1fa00}"),
  ])
  expect(replaceLoneHalves("a\ud83db😀\ude00")).toBe("a\ufffdb😀\ufffd")
})

test("the difference is where the changes are", () => {
  // Each line with the one that it became.
  expect(difference("ab\ncd\nef", "aXb\ncd\nX")).toEqual([
    edit(1, 0, "X"),
    edit(6, 2, "X"),
  ])
  // Also in one line, and with more lines than before.
  const text = "We saw teh first one, teh second one and teh third one."
  expect(difference(text, text.replaceAll("teh", "the"))).toHaveLength(3)
  expect(difference(text, text.replaceAll("one", "one\n"))).toEqual([
    edit(20, 0, "\n"),
    edit(36, 0, "\n"),
    edit(54, 0, "\n"),
  ])
  // Nothing in common for a long way.
  const long = "x".repeat(1000)
  expect(difference(`a${long}\nb`, "a1\n2\nb")).toEqual([edit(1, 1000, "1\n2")])
})

test("random differences", () =>
  forSeeds(3000, process.env, (random) => {
    const words = ["a", "bb ", "\n", "ccc", "😀", "😁", "a longer one"]
    const some = (count: number) =>
      Array.from({ length: random.below(count) }, () => random.pick(words))
    const before = some(40)
    const after = random.chance(0.2)
      ? some(40)
      : before.flatMap((word) => (random.chance(0.2) ? some(3) : [word]))
    const from = before.join("")
    const edits = difference(from, after.join(""))
    check(apply(edits, from) === after.join(""), "difference")
    for (const [i, { offset, length, text }] of edits.entries()) {
      const last = edits[i - 1]
      const isApart = !last || offset > last.offset + last.length
      check(isApart && (length > 0 || text !== ""), "separate edits")
      check(replaceLoneHalves(text) === text, "whole characters that come")
      const gone = from.slice(offset, offset + length)
      check(replaceLoneHalves(gone) === gone, "whole characters that go")
    }
  }))

test("reads what Yjs reports, without the formatting", () => {
  const doc = new Y.Doc()
  const text = doc.getText()
  text.insert(0, "one two three")
  const seen: Edits[] = []
  text.observe((event) => seen.push(fromDelta(event.delta)))
  doc.transact(() => {
    text.format(0, 3, { bold: true })
    text.insertEmbed(4, { image: "x" })
    text.delete(5, 3)
    text.insert(text.length, "!")
  })
  expect(seen).toEqual([[edit(4, 3, OBJECT), edit(13, 0, "!")]])
})

/**
 * Every character has an identity here, so a sequence checks what people
 * meant and not only that the texts agree.
 */
interface Char {
  readonly char: string
}
const replace = (chars: Char[], { offset, length }: Edit, by: Char[]) => [
  ...chars.slice(0, offset),
  ...by,
  ...chars.slice(offset + length),
]
const same = (a: Char[], b: Char[]) =>
  a.length === b.length && a.every((char, i) => char === b[i])
const textOf = (chars: Char[]) => chars.map(({ char }) => char).join("")

/** `expect` is too slow for the millions of checks here. */
function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Wrong: ${what}`)
}

function sequence(random: Random): void {
  let editor: Char[] = []
  let shared: Char[] = []
  let held: Edits = []

  const someEdit = (size: number, letters: string): Edit => {
    const offset = random.below(size + 1)
    const length = random.chance(0.5)
      ? 0
      : random.below(Math.min(6, size - offset) + 1)
    const count = random.chance(0.25) ? 0 : 1 + random.below(4)
    const text = Array.from({ length: count }, () => random.pick([...letters]))
    return { offset, length, text: text.join("") }
  }
  /** Moves edits from `held` into the editor, with the same characters. */
  const write = (edits: Edits) => {
    const known = new Set(editor)
    // Characters of a text in the order in which the shared text has them.
    const added = shared.filter((char) => !known.has(char))
    const texts = new Map<Edit, Char[]>()
    let rest = added
    for (const one of held) {
      texts.set(one, rest.slice(0, one.text.length))
      rest = rest.slice(one.text.length)
    }
    for (const one of [...edits].reverse()) {
      const chars = texts.get(one)!
      check(textOf(chars) === one.text, "held characters")
      editor = replace(editor, one, chars)
    }
  }

  for (let step = 0; step < 40; step++) {
    const action = random.next()
    if (action < 0.4) {
      const change = someEdit(editor.length, "abc\n")
      const typed = [...change.text].map((char) => ({ char }))
      const left = new Set(editor.slice(0, change.offset))
      const gone = new Set(
        editor.slice(change.offset, change.offset + change.length)
      )
      const right = new Set(editor.slice(change.offset + change.length))
      const result = rebase(held, change)
      held = result.held

      const before = shared
      let inserted = 0
      for (const one of [...result.shared].reverse()) {
        if (one.text) {
          inserted++
          check(one.text === change.text, "typed text in one piece")
        }
        shared = replace(shared, one, one.text ? typed : [])
      }
      check(inserted === (change.text ? 1 : 0), "typed text once")
      // Exactly what the user deleted is gone.
      const own = new Set(typed)
      check(
        same(
          shared.filter((char) => !own.has(char)),
          before.filter((char) => !gone.has(char))
        ),
        "deleted text"
      )
      // The typed text is between the same neighbours.
      if (typed.length > 0) {
        const at = shared.indexOf(typed[0]!)
        const misplaced =
          shared.slice(at).some((char) => left.has(char)) ||
          shared.slice(0, at).some((char) => right.has(char))
        check(!misplaced, "place of the typed text")
      }
      editor = replace(editor, change, typed)
    } else if (action < 0.8) {
      // Up to three edits at once, as one update can bring.
      const edits: Edit[] = []
      let from = 0
      for (let i = random.below(3); i >= 0 && from <= shared.length; i--) {
        const one = someEdit(shared.length - from, "XYZ\n")
        if (one.length === 0 && one.text === "") continue
        edits.push({ ...one, offset: from + one.offset })
        from = from + one.offset + one.length + 1
      }
      for (const one of [...edits].reverse()) {
        const chars = [...one.text].map((char) => ({ char }))
        shared = replace(shared, one, chars)
      }
      held = hold(held, edits)
    } else if (action < 0.9) {
      write(held)
      held = []
      check(same(editor, shared), "texts after everything went in")
    } else {
      const start = random.below(editor.length + 1)
      const end = start + random.below(editor.length - start + 1)
      const busy = editor.slice(start, end)
      // Some others stay as well.
      const result = release(
        held,
        ({ offset, length }) =>
          (offset <= end && offset + length >= start) || random.chance(0.3)
      )
      write(result.released)
      held = result.held
      const at = busy.length > 0 ? editor.indexOf(busy[0]!) : 0
      check(same(editor.slice(at, at + busy.length), busy), "protected text")
    }

    // The one thing that must always be true.
    check(
      apply(held, textOf(editor)) === textOf(shared),
      "shared = editor + held"
    )
    check(editor.length + totalGrowth(held) === shared.length, "length")
    const known = [...takeBack(held, textOf(shared))]
    check(
      known.length === editor.length &&
        known.every((char, i) => char === "\0" || char === editor[i]!.char),
      "the editor's text from the shared one"
    )
    for (const [i, { offset, length, text }] of held.entries()) {
      const last = held[i - 1]
      const isApart = !last || offset > last.offset + last.length
      check(isApart, "gap between edits")
      check(length > 0 || text !== "", "no empty edit")
    }
    // Carets: whatever the editor still shows left of one stays left of it.
    const caret = random.below(editor.length + 1)
    const inShared = new Map(shared.map((char, i) => [char, i]))
    for (const side of ["before", "after", "near"] as const) {
      const moved = move(held, caret, side)
      for (const [i, char] of editor.entries()) {
        const at = inShared.get(char)
        check(at === undefined || at < moved === i < caret, "local caret")
      }
    }
    const remote = random.below(shared.length + 1)
    const back = moveBack(held, remote)
    for (const [i, char] of editor.entries()) {
      const at = inShared.get(char)
      check(at === undefined || i < back === at < remote, "remote caret")
    }
  }
}

test("random edits, holds and releases", { timeout: 600_000 }, () =>
  forSeeds(5000, process.env, sequence)
)
