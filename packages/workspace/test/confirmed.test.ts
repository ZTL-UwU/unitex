import { expect, test } from "vitest"
import * as Y from "yjs"

import {
  addUpdate,
  isConfirmed,
  joinConfirmed,
  nothingConfirmed,
  without,
} from "../src/server/confirmed.ts"

/** A document, and each of its edits as an update of its own. */
function edited(...edits: ((text: Y.Text) => void)[]) {
  const doc = new Y.Doc()
  const updates: Uint8Array[] = []
  doc.on("update", (update: Uint8Array) => updates.push(update))
  for (const edit of edits) edit(doc.getText("notes"))
  return { doc, updates }
}

test("everything counts as sent only when each edit was", () => {
  const { updates } = edited(
    (text) => text.insert(0, "one"),
    (text) => text.insert(3, " two"),
    (text) => text.insert(7, " three"),
    (text) => text.delete(0, 2)
  )
  const doc = new Y.Doc()
  for (const update of updates.slice(0, 3)) Y.applyUpdate(doc, update)
  const [one, two, three, deletion] = updates as [
    Uint8Array,
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ]
  // What is not in it leaves a gap, and says nothing about the edit there.
  const here = nothingConfirmed()
  addUpdate(here, Y.mergeUpdates([one, three]))
  expect(isConfirmed(doc, here)).toBe(false)
  addUpdate(here, two)
  expect(isConfirmed(doc, here)).toBe(true)

  Y.applyUpdate(doc, deletion)
  expect(isConfirmed(doc, here)).toBe(false)
  const there = nothingConfirmed()
  addUpdate(there, deletion)
  expect(isConfirmed(doc, there)).toBe(false)
  expect(isConfirmed(doc, joinConfirmed(here, there))).toBe(true)
  expect(isConfirmed(doc, null)).toBe(false)
})

test("counts edits that the document has and cannot show", () => {
  const { updates } = edited(
    (text) => text.insert(0, "one"),
    (text) => text.insert(3, " two"),
    (text) => text.delete(0, 2)
  )
  const [one, two, deletion] = updates as [Uint8Array, Uint8Array, Uint8Array]
  for (const later of [two, deletion]) {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, later)
    const confirmed = nothingConfirmed()
    addUpdate(confirmed, one)
    expect(isConfirmed(doc, confirmed)).toBe(false)
    addUpdate(confirmed, later)
    expect(isConfirmed(doc, confirmed)).toBe(true)
  }
})

test("takes edits out of an update, and leaves all others whole", () => {
  const mine = edited(
    (text) => text.insert(0, "one"),
    (text) => text.insert(3, " two"),
    (text) => text.insert(7, " three"),
    (text) => text.delete(0, 1)
  )
  const theirs = edited(
    (text) => text.insert(0, "🙂 theirs"),
    (text) => text.delete(0, 2)
  )
  const [one, two, three, deletion] = mine.updates as [
    Uint8Array,
    Uint8Array,
    Uint8Array,
    Uint8Array,
  ]
  const all = Y.mergeUpdates([...mine.updates, ...theirs.updates])
  const textOf = (...updates: Uint8Array[]) => {
    const doc = new Y.Doc()
    for (const update of updates) Y.applyUpdate(doc, update)
    return doc.getText("notes").toString()
  }
  for (const removed of [
    [two],
    [one, deletion],
    [three],
    [two, three],
    [deletion],
    theirs.updates,
  ]) {
    const rest = without(all, Y.mergeUpdates(removed))!
    expect(rest).not.toBe(all)
    // Nothing of it is left, and all else is.
    expect(without(rest, Y.mergeUpdates(removed))).toBe(rest)
    expect(textOf(rest, ...removed)).toBe(textOf(all))
    const others = [...mine.updates, ...theirs.updates].filter(
      (update) => !removed.includes(update)
    )
    expect(textOf(rest)).toBe(textOf(...others))
    expect(without(rest, Y.mergeUpdates(others))).toBeNull()
  }
  expect(without(all, all)).toBeNull()
  expect(without(one, two)).toBe(one)
  // Only a part of the edit is to go, so all of it stays.
  const whole = Y.encodeStateAsUpdate(edited((t) => t.insert(0, "abc")).doc)
  expect(without(whole, two)).toBe(whole)
})
