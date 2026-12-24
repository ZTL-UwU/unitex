import { expect, test } from "vitest"
import * as Y from "yjs"

import { Random } from "./helpers.ts"

/**
 * Tests `patches/yjs@13.6.33.patch`. Without it, undoing the typing of a text
 * that an earlier undo had brought back also deletes what was joined to that
 * text since then, even if someone else wrote it. Or it leaves a part behind.
 *
 * When Yjs is updated: remove the patch, and keep it out if these tests pass.
 */
function setUp(theirs: string) {
  const other = new Y.Doc()
  other.getText().insert(0, theirs)
  const doc = new Y.Doc()
  const sync = () => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), "remote")
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc), "remote")
  }
  sync()
  const text = doc.getText()
  const undoManager = new Y.UndoManager(text, {
    captureTimeout: 0,
    trackedOrigins: new Set(["me"]),
  })
  return {
    text,
    undoManager,
    others: other.getText(),
    sync,
    type: (at: number, typed: string) =>
      doc.transact(() => text.insert(at, typed), "me"),
    remove: (at: number, length: number) =>
      doc.transact(() => text.delete(at, length), "me"),
  }
}

test("undo leaves the text of others alone", () => {
  const { text, undoManager, type, remove } = setUp("ABCD")
  type(1, "a")
  remove(2, 2)
  undoManager.undo()
  remove(1, 3)
  undoManager.undo()
  expect(text.toString()).toBe("AaBCD")
  undoManager.undo()
  expect(text.toString()).toBe("ABCD")
})

test("undo leaves nothing of the user's text behind", () => {
  const { text, undoManager, others, sync, type, remove } = setUp("")
  type(0, "hello")
  remove(0, 5)
  undoManager.undo()
  sync()
  others.insert(2, "Z")
  sync()
  expect(text.toString()).toBe("heZllo")
  undoManager.undo()
  expect(text.toString()).toBe("Z")
})

test("undoing everything leaves what others wrote", () => {
  // The user types small letters and the others Chinese ones, each only once.
  const isTheirs = (letter: string) => letter >= "\u4e00"
  for (let seed = 1; seed <= 500; seed++) {
    const random = new Random(seed)
    let small = 0x61
    let chinese = 0x4e00
    const next = (length: number, isMine: boolean) =>
      Array.from({ length }, () =>
        String.fromCharCode(isMine ? small++ : chinese++)
      ).join("")
    const client = setUp(next(4, false))
    const { text, others, undoManager, sync } = client
    const deleted = new Set<string>()

    for (let i = 0; i < 25; i++) {
      const kind = random.below(100)
      const at = random.below(text.length + 1)
      if (kind < 25) client.type(at, next(1 + random.below(3), true))
      else if (kind < 50) {
        const length = Math.min(1 + random.below(5), text.length - at)
        if (length > 0) client.remove(at, length)
      } else if (kind < 70) undoManager.undo()
      else if (kind < 78) undoManager.redo()
      else {
        sync()
        const place = random.below(others.length + 1)
        if (kind < 90) others.insert(place, next(1 + random.below(2), false))
        else {
          const length = Math.min(2, others.length - place)
          const gone = others.toString().slice(place, place + length)
          for (const letter of gone) deleted.add(letter)
          if (length > 0) others.delete(place, length)
        }
        if (random.below(3) > 0) sync()
      }
    }
    sync()
    while (undoManager.undoStack.length > 0) undoManager.undo()
    sync()

    const result = text.toString()
    const written = Array.from({ length: chinese - 0x4e00 }, (_, i) =>
      String.fromCharCode(0x4e00 + i)
    )
    const lost = written.filter(
      (letter) => !deleted.has(letter) && !result.includes(letter)
    )
    const left = [...result].filter((letter) => !isTheirs(letter))
    expect({ seed, lost, left }).toEqual({ seed, lost: [], left: [] })
    expect(others.toString()).toBe(result)
  }
})
