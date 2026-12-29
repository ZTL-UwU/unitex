import type { ProjectId, VersionId } from "@unitex/project-model"
import * as Y from "yjs"

import { desktopStorage } from "../storage.ts"
import { edit } from "./crash-edits.ts"
import { sqlite } from "./sqlite.ts"

const [file, id, maxHistoryBytes] = process.argv.slice(2)
const db = sqlite(file!, { maxHistoryBytes: Number(maxHistoryBytes) })
const project = id as ProjectId
const { documents, blobs } = desktopStorage({
  storage: async (request) => db.request(request),
})
// The history gets a new part every few steps.
let time = Date.now()
Date.now = () => time

const doc = new Y.Doc()
let update: Uint8Array = new Uint8Array()
doc.on("update", (made: Uint8Array) => (update = made))
for (let i = 1; i <= 255; i++) {
  time += 4 * 60_000
  doc.transact(() => edit(doc.getText(), i))
  await documents.append(project, update)
  process.send!({ op: "append", i })
  if (i % 5 === 0) {
    const id = crypto.randomUUID() as VersionId
    await documents.nameVersion(project, { id, name: String(i), seq: null })
    process.send!({ op: "name", i, id })
  }
  const { cursor, updates } = await documents.load(project)
  const stored = new Y.Doc()
  for (const update of updates) Y.applyUpdate(stored, update)
  const state = Y.encodeStateAsUpdate(stored)
  await documents.compact(project, cursor, state, "history")
  process.send!({ op: "compact", i })
  const file = new Uint8Array(64 * 1024).fill(i)
  file.set(new TextEncoder().encode(project))
  const hash = await blobs.put(file)
  process.send!({ op: "file", i, hash })
  // A large history is folded between requests.
  await new Promise((resolve) => setImmediate(resolve))
}
