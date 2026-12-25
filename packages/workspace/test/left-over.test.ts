import type { ExportedFile, ProjectPath } from "@unitex/project-model"
import { expect, test } from "vitest"
import * as Y from "yjs"

import { takePending, textIn, withLeftOver } from "../src/server/left-over.ts"

/** What a document cannot add, because it lacks the first of these edits. */
function pendingOf(...edits: ((text: Y.Text) => void)[]) {
  const updates: Uint8Array[] = []
  const other = new Y.Doc()
  other.on("update", (update: Uint8Array) => updates.push(update))
  for (const edit of edits) edit(other.getText("notes"))
  const doc = new Y.Doc()
  for (const update of updates.slice(1)) Y.applyUpdate(doc, update)
  const pending = takePending(doc)
  expect(takePending(doc)).toBeNull()
  return pending ?? expect.fail("Nothing waits")
}

test("finds the text that someone typed in edits that cannot be added", () => {
  const pending = pendingOf(
    (text) => text.insert(0, "lost"),
    (text) => text.insert(4, "O"),
    (text) => text.insert(5, "ne, twoo 🙂"),
    (text) => text.delete(11, 1),
    (text) => text.insert(0, "Elsewhere")
  )
  expect(textIn(pending)).toBe("One, two 🙂\nElsewhere")
})

test("adds it to a download beside a file with the same name", () => {
  const typed = pendingOf(
    (text) => text.insert(0, "lost"),
    (text) => text.insert(4, "kept")
  )
  const only = pendingOf(
    (text) => text.insert(0, "lost"),
    (text) => text.delete(0, 2)
  )
  const path = "Changes-not-added.txt" as ProjectPath
  const files: ExportedFile[] = [
    { path, bytes: new Uint8Array(), kind: "text" },
  ]
  expect(withLeftOver(files, typed).map(({ path }) => path)).toEqual([
    path,
    "changes-not-added-2.txt",
  ])
  expect(withLeftOver(files, only)).toBe(files)
  expect(withLeftOver(files, null)).toBe(files)
})
