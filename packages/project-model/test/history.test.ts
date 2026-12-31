import { expect, test } from "vitest"
import * as Y from "yjs"

import {
  decodeFramedParts,
  decodeParts,
  encodeFramedParts,
  encodeFramedPartsStart,
  encodeParts,
  filesInUpdates,
  foldParts,
  foldPartsInTurns,
  gatherParts,
  isFoldingWorth,
  isTooLarge,
  MAX_HISTORY_BYTES,
  WINDOW_MS,
  type HistoryPart,
  type TimedUpdate,
} from "../src/index.ts"
import { decodeUtf8Lossy } from "../src/utf8.ts"
import { hash } from "./helpers.ts"

const ana = "00000000-0000-4000-8000-00000000000a"
const ben = "00000000-0000-4000-8000-00000000000b"

/** Records what people do to one text, as a server would. */
function record() {
  const doc = new Y.Doc()
  const updates: TimedUpdate[] = []
  const states = new Map([[0, ""]])
  const clients = new Map<string, Y.Doc>()
  return {
    updates,
    /** What the text was after each update. */
    states,
    text: () => doc.getText().toString(),
    edit(user: string, at: number, change: (text: Y.Text) => void) {
      let client = clients.get(user)
      if (!client) clients.set(user, (client = new Y.Doc()))
      Y.applyUpdate(client, Y.encodeStateAsUpdate(doc))
      const send = (update: Uint8Array) => {
        updates.push({ seq: updates.length + 1, at, user, update })
        Y.applyUpdate(doc, update)
        states.set(updates.length, doc.getText().toString())
      }
      client.on("update", send)
      change(client.getText())
      client.off("update", send)
    },
  }
}

/** The text at the end of each window, from the parts alone. */
function replay(parts: readonly HistoryPart[]) {
  const doc = new Y.Doc({ gc: false })
  const found = new Map<number, string>()
  for (const { seq, update } of parts) {
    Y.applyUpdate(doc, update)
    found.set(seq, doc.getText().toString())
  }
  expect(doc.store.pendingStructs).toBeNull()
  expect(doc.store.pendingDs).toBeNull()
  return found
}

test("puts what two people wrote at once into one window", () => {
  const log = record()
  log.edit(ana, 1000, (text) => text.insert(0, "Hello"))
  log.edit(ben, 2000, (text) => text.insert(5, " world"))
  log.edit(ana, 3000, (text) => text.insert(11, "!"))
  log.edit(ben, 4000, (text) => text.delete(0, 5))

  const parts = gatherParts(log.updates)
  expect(parts).toMatchObject([
    { first: 1, seq: 4, start: 1000, end: 3000, user: ana },
    { first: 1, seq: 4, start: 2000, end: 4000, user: ben },
  ])
  expect(replay(parts).get(4)).toBe(" world!")
})

test("ends a window after some time and at named moments", () => {
  const log = record()
  for (let i = 0; i < 8; i++) {
    log.edit(ana, (i * WINDOW_MS) / 4, (text) => text.insert(i, String(i)))
  }
  const ends = gatherParts(log.updates, [2]).map(({ first, seq }) => [
    first,
    seq,
  ])
  expect(ends).toEqual([
    [1, 2],
    [3, 6],
    [7, 8],
  ])
})

test("starts a new window when the clock goes back", () => {
  const log = record()
  log.edit(ana, 5 * WINDOW_MS, (text) => text.insert(0, "a"))
  log.edit(ana, 1000, (text) => text.insert(0, "b"))
  expect(gatherParts(log.updates)).toHaveLength(2)
})

test("shows each window's end exactly, for random edits", () => {
  let seed = 1
  const random = (limit: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % limit
  }
  for (let run = 0; run < 20; run++) {
    const log = record()
    for (let i = 0; i < 60; i++) {
      log.edit(random(2) ? ana : ben, i * 60_000, (text) => {
        const at = random(text.length + 1)
        if (random(3)) text.insert(at, "abcdef".slice(0, 1 + random(6)))
        else text.delete(at, Math.min(random(9), text.length - at))
      })
    }
    // Deleting nothing makes no update.
    const stops = [7, 20, log.updates.length]
    const parts = gatherParts(log.updates, stops)
    for (const [seq, text] of replay(parts)) {
      expect(text).toBe(log.states.get(seq))
    }

    const folded = foldParts(parts, stops)
    expect(folded.map(({ first, seq }) => [first, seq])).toEqual([
      [1, 7],
      [8, 20],
      [21, log.updates.length],
    ])
    for (const [seq, text] of replay(folded)) {
      expect(text).toBe(log.states.get(seq))
    }
  }
})

test("folding keeps what a stop had, and nothing that came and went", () => {
  const log = record()
  log.edit(ana, 1, (text) => text.insert(0, "kept "))
  log.edit(ana, 2, (text) => text.insert(5, "secret"))
  log.edit(ana, 3, (text) => text.delete(5, 6))
  log.edit(ana, 4, (text) => text.delete(0, 5))
  log.edit(ana, 5, (text) => text.insert(0, "new"))

  const folded = foldParts(gatherParts(log.updates, [3]), [3, 5])
  expect(folded.map(({ user }) => user)).toEqual([null, null])
  expect(Object.fromEntries(replay(folded))).toEqual({ 3: "kept ", 5: "new" })
  const said = folded.map(({ update }) => decodeUtf8Lossy(update))
  expect(said.join()).not.toContain("secret")
})

test("folding does not repeat what was deleted before", () => {
  const log = record()
  const stops: number[] = []
  for (let i = 0; i < 100; i++) {
    log.edit(ana, i, (text) => text.insert(0, "word "))
    log.edit(ana, i, (text) => text.delete(1, 2))
    stops.push(log.updates.length)
  }
  const parts = gatherParts(log.updates, stops)
  const folded = foldParts(parts, stops)
  for (const [seq, text] of replay(folded)) {
    expect(text).toBe(log.states.get(seq))
  }
  const sizes = folded.map(({ update }) => update.length)
  expect(sizes.at(-1)).toBeLessThan(2 * sizes[0]!)
  // Folding once more changes nothing.
  expect(foldParts(folded, stops)).toEqual(folded)
})

test("folding keeps what waits for a later part", () => {
  const log = record()
  log.edit(ana, 1, (text) => text.insert(0, "one "))
  log.edit(ana, 2, (text) => text.insert(4, "two "))
  log.edit(ana, 3, (text) => text.delete(4, 2))
  const [one, ...rest] = log.updates
  // As if the first came late.
  const mixed = [...rest, one!].map((update, i) => ({ ...update, seq: i + 1 }))
  const parts = gatherParts(mixed, [1, 2])
  const all = [...foldParts(parts, [1, 2]), ...parts.slice(2)]
  const doc = new Y.Doc()
  for (const { update } of all) Y.applyUpdate(doc, update)
  expect(doc.getText().toString()).toBe("one o ")
})

test("folds only what gets a quarter smaller, and tries that seldom", () => {
  const part = (seq: number, size: number) => ({
    ...{ first: seq, seq, start: 0, end: 0, user: null },
    update: new Uint8Array(size),
  })
  const parts = [part(1, 60), part(2, 40)]
  expect(isFoldingWorth(parts, [part(2, 75)], 0)).toBe(true)
  expect(isFoldingWorth(parts, [part(2, 76)], 0)).toBe(false)
  // The first was folded before, so only the 40 of the second can be saved.
  expect(isFoldingWorth(parts, [part(2, 90)], 1)).toBe(true)
  expect(isFoldingWorth(parts, [part(2, 91)], 1)).toBe(false)
  expect(isFoldingWorth(parts, parts, 2)).toBe(false)
  expect(isTooLarge(MAX_HISTORY_BYTES)).toBe(false)
  expect(isTooLarge(MAX_HISTORY_BYTES + 1)).toBe(true)
  expect(isTooLarge(124, 100, 50)).toBe(false)
  expect(isTooLarge(125, 100, 50)).toBe(true)
})

test("a folded history goes on with ordinary parts", () => {
  const log = record()
  log.edit(ana, 1, (text) => text.insert(0, "one "))
  log.edit(ben, 2, (text) => text.insert(4, "two "))
  log.edit(ana, 3, (text) => text.delete(0, 4))
  log.edit(ben, 4, (text) => text.insert(4, "three"))
  const parts = gatherParts(log.updates, [2])
  const mixed = [
    ...foldParts(parts, [2]),
    ...parts.filter(({ seq }) => seq > 2),
  ]
  expect(Object.fromEntries(replay(mixed))).toEqual({
    2: "one two ",
    4: "two three",
  })
})

test("folded parts have the times of what they cover", () => {
  const log = record()
  log.edit(ana, 5000, (text) => text.insert(0, "a"))
  log.edit(ben, 2000, (text) => text.insert(0, "b"))
  log.edit(ana, 9000, (text) => text.insert(0, "c"))
  const parts = gatherParts(log.updates, [2])
  expect(foldParts(parts, [2, 3])).toMatchObject([
    { first: 1, seq: 2, start: 2000, end: 5000 },
    { first: 3, seq: 3, start: 9000, end: 9000 },
  ])
})

test("folds in turns with the same result", async () => {
  const log = record()
  log.edit(ana, 1, (text) => text.insert(0, "one "))
  log.edit(ben, 2, (text) => text.delete(0, 2))
  const parts = gatherParts(log.updates, [1])
  let turns = 0
  const folded = await foldPartsInTurns(parts, [1, 2], () => void turns++)
  expect(folded).toEqual(foldParts(parts, [1, 2]))
  async function* read() {
    yield* parts
  }
  expect(await foldPartsInTurns(read(), [1, 2], () => {})).toEqual(folded)
  expect(turns).toBe(1)
})

test("folding stops if applying a part fails", async () => {
  const log = record()
  log.edit(ana, 1, (text) => text.insert(0, "one"))
  const parts = gatherParts(log.updates)
  const folding = foldPartsInTurns(
    parts,
    [1],
    () => {},
    () => {
      throw new Error("Too slow")
    }
  )
  await expect(folding).rejects.toThrow("Too slow")
})

test("gathers more updates than are merged at once", () => {
  const log = record()
  for (let i = 0; i < 1100; i++) {
    log.edit(i % 3 ? ana : ben, 0, (text) => {
      if (i % 5) text.insert((i * 7) % (text.length + 1), `${i} `)
      else text.delete(0, Math.min(2, text.length))
    })
  }
  const parts = gatherParts(log.updates)
  expect(parts).toHaveLength(2)
  expect(replay(parts).get(log.updates.length)).toBe(log.text())
})

test("finds the files of all updates, also replaced ones", () => {
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  const file = new Y.Map<unknown>()
  doc.getMap("files").set("a", file)
  file.set("blob", { hash: hash("1"), size: 3 })
  file.set("blob", { hash: hash("2"), size: 4 })
  doc.getMap("files").delete("a")
  expect(filesInUpdates(updates)).toEqual(new Set([hash("1"), hash("2")]))
  expect(filesInUpdates([Y.mergeUpdates(updates)])).toEqual(
    new Set([hash("1"), hash("2")])
  )
})

test("encodes parts, and refuses anything else", () => {
  const log = record()
  log.edit(ana, 1000, (text) => text.insert(0, "Hällo"))
  log.edit(ben, 2000, (text) => text.insert(0, "x"))
  const parts = gatherParts(log.updates)
  const bytes = encodeParts(parts)
  expect(decodeParts(bytes)).toEqual(parts)
  expect(decodeParts(encodeParts([]))).toEqual([])
  expect(() => decodeParts(bytes.subarray(0, -1))).toThrow()
  expect(() => decodeParts(new Uint8Array(2))).toThrow()
  const damaged = bytes.slice()
  damaged[damaged.indexOf(ana.charCodeAt(0), 4)] = 0xff
  expect(() => decodeParts(damaged)).toThrow()
  const inverted = encodeParts([{ ...parts[0]!, first: 9 }])
  expect(() => decodeParts(inverted)).toThrow()
})

test("encodes framed parts with metadata, and refuses cut-off data", () => {
  const log = record()
  log.edit(ana, 1000, (text) => text.insert(0, "Hello"))
  const parts = gatherParts(log.updates)
  const meta = { latest: 1, label: "v1" }
  const bytes = encodeFramedParts(meta, parts)
  expect(decodeFramedParts(bytes)).toEqual({ meta, parts })
  expect(decodeFramedParts(encodeFramedParts(meta, []))).toEqual({
    meta,
    parts: [],
  })
  const start = encodeFramedPartsStart(
    meta,
    parts.map(({ update, ...part }) => ({ ...part, bytes: update.length }))
  )
  const combined = new Uint8Array(
    start.length + parts.reduce((sum, p) => sum + p.update.length, 0)
  )
  combined.set(start)
  let at = start.length
  for (const { update } of parts) {
    combined.set(update, at)
    at += update.length
  }
  expect(decodeFramedParts(combined)).toEqual({ meta, parts })
  expect(() => decodeFramedParts(bytes.subarray(0, -1))).toThrow()
  expect(() => decodeFramedParts(bytes.subarray(0, 6))).toThrow()
  expect(() => decodeFramedParts(new Uint8Array(2))).toThrow()
})
