import { describe, expect, test } from "vitest"
import * as Y from "yjs"

import { awarenessStateSchema, parseAwarenessState } from "../src/awareness.ts"

const position = { type: { client: 1, clock: 0 }, tname: undefined, assoc: 0 }
const user = { id: "1", name: "Ada", color: 1, isReader: false }
const nameOf = (name: unknown) =>
  parseAwarenessState({ user: { ...user, name } })?.user.name

test("keeps what the binding sends, and nothing else", () => {
  const doc = new Y.Doc()
  const text = doc.getMap("files").set("main", new Y.Text("one"))
  const at = (offset: number, assoc: number) =>
    Y.relativePositionToJSON(
      Y.createRelativePositionFromTypeIndex(text, offset, assoc)
    ) as object
  // Also as it comes out of the network.
  for (const selection of [
    { anchor: at(0, 0), head: at(3, -1) },
    { anchor: at(3, 0), head: at(0, -1) },
  ]) {
    const state = { user, file: "1", selection }
    expect(parseAwarenessState(state)).toEqual(state)
    const json = JSON.parse(JSON.stringify(state)) as unknown
    expect(parseAwarenessState(json)).toEqual(json)
  }
  expect(
    parseAwarenessState({ user: { ...user, x: 1 }, file: 5, x: 1 })
  ).toEqual({ user, file: null, selection: null })
})

test("a bad selection does not hide the person", () => {
  const good = { anchor: position, head: position }
  for (const selection of [
    undefined,
    "x",
    [],
    { anchor: position },
    { ...good, head: null },
    { ...good, head: { type: { client: -1, clock: 0 } } },
    { ...good, head: { type: { client: 1.5, clock: 0 } } },
    { ...good, head: { type: { client: 1, clock: Infinity } } },
    { ...good, head: { tname: "x".repeat(1000) } },
    { ...good, head: { tname: 5 } },
    { ...good, head: { ...position, assoc: "x" } },
  ]) {
    expect(parseAwarenessState({ user, selection })).toEqual({
      user,
      file: null,
      selection: null,
    })
  }
})

test("without an ID, a name and a colour there is nobody", () => {
  for (const state of [
    null,
    undefined,
    "x",
    {},
    { user: null },
    { user: { ...user, id: undefined } },
    { user: { ...user, name: undefined } },
    { user: { ...user, isReader: undefined } },
    ...[0, 7, 1.5, "1", "red", null, NaN].map((color) => ({
      user: { ...user, color },
    })),
  ]) {
    expect(parseAwarenessState(state)).toBeNull()
    expect(awarenessStateSchema.safeParse(state).success).toBe(false)
  }
})

describe("names", () => {
  test("in any script stay as they are", () => {
    for (const name of [
      "Ada Lovelace",
      "Zoë O’Neill-Smith 3rd",
      "李小龍",
      "Нина",
      "محمد علی",
      // With a joiner that Persian needs.
      "علی\u200cرضا",
      "👩‍🚀 Mae",
      "❤️",
      "דוד",
      "7",
      "🇫🇷",
      "...",
      "★",
    ]) {
      expect(nameOf(name)).toBe(name.normalize("NFC"))
    }
  })

  test("lose what cannot be seen, or changes the text around them", () => {
    expect(nameOf("  a \n\t b\r\n")).toBe("a b")
    expect(nameOf("a\u2028b\u2029c\u0085d")).toBe("a b cd")
    // Overrides, embeddings, isolates and marks.
    const marks =
      "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200f\u061c"
    expect(nameOf(`x${marks}y`)).toBe("xy")
    expect(nameOf("a\u0000\u0007\u001b[31mb\u007f")).toBe("a[31mb")
    expect(nameOf("a\u200b\u2060\u00ad\u{e0041}\u3164b")).toBe("ab")
    expect(nameOf("a\ud83db")).toBe("ab")
    expect(nameOf("a\ue000b")).toBe("ab")
  })

  test("are at most 40 characters long, without half an emoji", () => {
    expect(nameOf("x".repeat(1000))).toBe("x".repeat(40))
    expect(nameOf("😀".repeat(50))).toBe("😀".repeat(40))
    expect(nameOf("x".repeat(1001))).toBeUndefined()
  })

  test("with nothing to see become a question mark", () => {
    for (const name of [
      "",
      " ",
      "\u200b",
      "\u202e\n",
      "\u200d",
      "\u0301",
      // Symbols without a picture: an empty Braille cell and a musical one.
      "\u2800",
      "\u{1d159}",
    ]) {
      expect(nameOf(name)).toBe("?")
    }
    expect(nameOf(5)).toBeUndefined()
  })
})
