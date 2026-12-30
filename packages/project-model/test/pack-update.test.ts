import { expect, test } from "vitest"
import * as Y from "yjs"

import { gatherParts } from "../src/index.ts"
import {
  encodeDeleted,
  hasSame,
  packUpdate,
  rangesOf,
} from "../src/pack-update.ts"

function randomFrom(seed: number) {
  return (limit: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % limit
  }
}

/** Everything that a document has, however Yjs divided it. */
function contentOf(doc: Y.Doc) {
  const text = doc.getText()
  return {
    delta: text.toDelta() as unknown,
    map: doc.getMap("map").toJSON(),
    list: doc.getArray("list").toJSON(),
    vector: Y.encodeStateVector(doc),
    deleted: encodeDeleted(Y.snapshot(doc).ds),
    structs: packUpdate(Y.encodeStateAsUpdate(doc)),
    isWaiting: !!doc.store.pendingStructs || !!doc.store.pendingDs,
  }
}

const apply = (updates: readonly Uint8Array[], gc: boolean) => {
  const doc = new Y.Doc({ gc })
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc
}

/** What three people do at once, in the order in which it is stored. */
function record(seed: number) {
  const random = randomFrom(seed)
  const updates: Uint8Array[] = []
  const people = [false, true, true].map((gc, i) => {
    const doc = new Y.Doc({ gc })
    doc.clientID = 1000 * seed + i
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "sync") updates.push(update)
    })
    return doc
  })
  const words = ["a", "bc", "👍", "é👩‍👩‍👧", "x\ny", "论文"]
  for (let i = 0; i < 150; i++) {
    const doc = people[random(3)]!
    const text = doc.getText()
    const at = random(3) ? text.length : random(text.length + 1)
    const map = doc.getMap("map")
    switch (random(9)) {
      case 0: {
        const count = Math.min(at, 1 + random(4))
        for (let j = 1; j <= count; j++) text.delete(at - j, 1)
        break
      }
      case 1:
        text.insert(at, words[random(6)]!.repeat(10))
        break
      case 2:
        map.set(String(random(3)), random(2) ? { hash: i } : i)
        break
      case 3:
        map.set("text", new Y.Text("nested"))
        break
      case 4:
        doc.getArray("list").insert(0, [i, "word"])
        break
      case 5:
        // Deleted at once, so that its content is gone.
        doc.transact(() => {
          text.insert(at, "gone")
          text.delete(at, 4)
        })
        break
      case 6:
        for (const other of people) {
          const vector = Y.encodeStateVector(doc)
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, vector), "sync")
        }
        break
      default:
        for (let j = 0; j < 5; j++) text.insert(at + j, String(j))
    }
    // Everybody at the same place now and then.
    if (i % 40 === 0) {
      for (const doc of people) doc.getText().insert(0, words[random(6)]!)
    }
  }
  return updates
}

test("means the same as before, for random edits of several people", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const random = randomFrom(seed)
    const updates = record(seed)
    const parts: Uint8Array[] = []
    for (let i = 0; i < updates.length;) {
      const end = i + 1 + random(60)
      parts.push(Y.mergeUpdates(updates.slice(i, end)))
      i = end
    }
    const packed = parts.map(packUpdate)
    for (const update of packed) expect(packUpdate(update)).toEqual(update)
    for (const gc of [true, false]) {
      const doc = apply(parts, gc)
      const wanted = contentOf(doc)
      expect(contentOf(apply(packed, gc))).toEqual(wanted)
      expect(
        contentOf(apply([packUpdate(Y.mergeUpdates(updates))], gc))
      ).toEqual(contentOf(apply([Y.mergeUpdates(updates)], gc)))
      const mixed = parts.map((part, i) => (random(2) ? part : packed[i]!))
      expect(contentOf(apply(mixed, gc))).toEqual(wanted)
      // Early and twice, as from other windows.
      const again = [...packed.toReversed(), ...parts]
      expect(contentOf(apply(again, gc))).toEqual(
        contentOf(apply([...parts.toReversed(), ...parts], gc))
      )
    }
  }
})

test("keeps gaps, and what was dropped", () => {
  const updates = record(7)
  const some = updates.filter((_, i) => i % 5 < 3)
  const rest = updates.filter((_, i) => i % 5 >= 3)
  const merged = Y.mergeUpdates(some)
  const kinds = new Set(
    Y.decodeUpdate(merged).structs.map((struct) => struct.constructor)
  )
  expect(kinds).toContain(Y.Skip)
  const packed = packUpdate(merged)
  expect(packed.length).toBeLessThan(merged.length)
  expect(contentOf(apply([packed, ...rest], true))).toEqual(
    contentOf(apply([merged, ...rest], true))
  )

  // A nested text that is replaced leaves nothing but its length.
  const doc = new Y.Doc()
  const text = () => doc.getMap("map").get("text") as Y.Text
  doc.getMap("map").set("text", new Y.Text())
  for (const word of ["one", "two", "three"]) text().insert(1, word)
  doc.getMap("map").delete("text")
  const state = Y.encodeStateAsUpdate(doc)
  expect(
    Y.decodeUpdate(state).structs.some((struct) => struct instanceof Y.GC)
  ).toBe(true)
  expect(contentOf(apply([packUpdate(state)], true))).toEqual(contentOf(doc))
})

/** One block for each, of client 1, and nothing deleted. */
function blocks(...texts: [clock: number, text: string][]) {
  const encoder = new Y.UpdateEncoderV1()
  encoder.writeLen(texts.length)
  for (const [clock, text] of texts) {
    encoder.writeLen(1)
    encoder.writeClient(1)
    encoder.writeLen(clock)
    const content = new Y.ContentString(text)
    new Y.Item(
      ...([Y.createID(1, clock), null, null, null, null] as const),
      ...(["" as never, null, content] as const)
    ).write(encoder, 0)
  }
  encoder.writeLen(0)
  return encoder.toUint8Array()
}

test("keeps blocks of one client apart", () => {
  const apart = blocks([0, "ab"], [5, "fg"])
  const clocks = (update: Uint8Array) =>
    Y.decodeUpdate(update).structs.map(({ id, length }) => [id.clock, length])
  expect(clocks(apart)).toEqual([
    [0, 2],
    [5, 2],
  ])
  expect(clocks(packUpdate(apart))).toEqual(clocks(apart))
  // Of these, Yjs reads only the second one.
  const next = blocks([0, "ab"], [2, "cd"])
  expect(packUpdate(next)).toBe(next)
})

test("notices when clocks or deletions are not the same", () => {
  const update = Y.mergeUpdates(record(3).slice(0, 80))
  const { structs, ds } = Y.decodeUpdate(update)
  const ranges = rangesOf(structs)
  const deleted = encodeDeleted(Y.mergeDeleteSets([ds]))
  expect(hasSame(packUpdate(update), ranges, deleted)).toBe(true)
  expect(hasSame(packUpdate(update), ranges.slice(4), deleted)).toBe(false)
  const moved = ranges.with(1, ranges[1]! + 1)
  expect(hasSame(update, moved, deleted)).toBe(false)
  expect(hasSame(update, ranges, encodeDeleted(Y.createDeleteSet()))).toBe(
    false
  )
  expect(hasSame(update.subarray(0, 9), ranges, deleted)).toBe(false)
})

test("typed text becomes one piece, also when some of it is deleted", () => {
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  const text = doc.getText()
  for (const key of "Hello wrold") text.insert(text.length, key)
  for (let i = 0; i < 4; i++) text.delete(text.length - 1, 1)
  for (const key of "orld") text.insert(text.length, key)
  const [part] = gatherParts(
    updates.map((update, i) => ({ seq: i + 1, at: i, user: null, update }))
  )
  const { structs } = Y.decodeUpdate(part!.update)
  // Yjs puts new text at the end behind the deleted text there.
  expect(structs.map(({ length }) => length)).toEqual([15])
  expect(apply([part!.update], true).getText().toString()).toBe("Hello world")
})

test("leaves what it cannot read as it was", () => {
  for (const bytes of [new Uint8Array(), new Uint8Array([9, 9, 9])]) {
    expect(packUpdate(bytes)).toBe(bytes)
  }
})
