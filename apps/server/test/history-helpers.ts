import {
  openProject,
  type HistoryPart,
  type ProjectId,
  type TimedUpdate,
} from "@unitex/project-model"
import { eq } from "drizzle-orm"
import { expect } from "vitest"
import * as Y from "yjs"

import type { Database } from "../src/database.ts"
import { document, documentPart, documentUpdate } from "../src/schema.ts"
import { appendUpdates, compactDocument } from "../src/sync/documents.ts"
import { firstContent } from "./sync-client.ts"

export const sourceOf = (project: ProjectId) =>
  ({ project, kind: "source" }) as const

export function mainOf(doc: Y.Doc): Y.Text {
  const opened = openProject(doc)
  if (!opened.ok) throw new Error(opened.problem.type)
  const file = opened.project.fileAt("main.tex")
  // Or it would follow all changes from now on.
  opened.project.close()
  if (file?.kind !== "text") throw new Error("There is no main.tex")
  return file.text
}

/** The text of main.tex at the end of each window, from the parts alone. */
export function replay(parts: readonly HistoryPart[]) {
  const doc = new Y.Doc({ gc: false })
  const texts = new Map<number, string>()
  for (const [i, { seq, update }] of parts.entries()) {
    Y.applyUpdate(doc, update)
    if (parts[i + 1]?.seq === seq) continue
    // Nothing builds on what is not there.
    expect(doc.store.pendingStructs).toBeNull()
    expect(doc.store.pendingDs).toBeNull()
    texts.set(seq, mainOf(doc).toString())
  }
  return texts
}

/** All text that a part brings, also if it was deleted later. */
export const textIn = ({ update }: Pick<HistoryPart, "update">): string =>
  Y.decodeUpdate(update)
    .structs.map((struct) =>
      struct instanceof Y.Item && struct.content instanceof Y.ContentString
        ? struct.content.str
        : ""
    )
    .join("")

export const partsIn = (db: Database, project: ProjectId) =>
  db
    .select()
    .from(documentPart)
    .where(eq(documentPart.projectId, project))
    .orderBy(documentPart.seq, documentPart.index)

export const updatesIn = (db: Database, project: ProjectId) =>
  db
    .select()
    .from(documentUpdate)
    .where(eq(documentUpdate.projectId, project))
    .orderBy(documentUpdate.seq)

export async function documentIn(db: Database, project: ProjectId) {
  const [row] = await db
    .select()
    .from(document)
    .where(eq(document.projectId, project))
  return row!
}

/** Writes the document of an empty project as the server would, but faster. */
export function writer(db: Database, project: ProjectId) {
  const key = sourceOf(project)
  const doc = new Y.Doc()
  const people = new Map<string, Y.Doc>()
  const texts = new Map<number, string>()
  let pending: TimedUpdate[] = []
  let seq = 0
  let stored = 0
  const add = (update: Uint8Array, user: string, at: number) => {
    pending.push({ seq: ++seq, at, user, update })
    Y.applyUpdate(doc, update)
    texts.set(seq, mainOf(doc).toString())
  }
  return {
    /** The text of main.tex after each update. */
    texts,
    get seq() {
      return seq
    },
    text: () => mainOf(doc).toString(),
    start: (user: string, at: number) => add(firstContent(""), user, at),
    edit(user: string, at: number, change: (text: Y.Text) => void) {
      let own = people.get(user)
      if (!own) people.set(user, (own = new Y.Doc()))
      Y.applyUpdate(own, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(own)))
      const send = (update: Uint8Array) => add(update, user, at)
      own.on("update", send)
      change(mainOf(own))
      own.off("update", send)
    },
    async store() {
      const updates = pending.slice(stored)
      if (!updates.length) return
      await appendUpdates(db, key, updates[0]!.seq - 1, updates, false)
      stored = pending.length
    },
    async merge() {
      await this.store()
      await compactDocument(db, key, {
        seq,
        state: Y.encodeStateAsUpdate(doc),
        updates: pending,
        touch: false,
      })
      pending = []
      stored = 0
    },
  }
}

/**
 * Edits that are fast in the order they come, and slow in any other. Two people
 * insert many pieces at one place, and the first piece of one refers to the
 * last of the other, so that Yjs cannot begin with the easier one.
 */
export function slowEdits(count: number): Uint8Array[] {
  const edits: Uint8Array[] = []
  for (const clientID of [1, 2]) {
    const doc = new Y.Doc()
    doc.clientID = clientID
    if (clientID === 2) {
      doc.getArray("links").insert(0, [0])
      const [first] = doc.store.clients.get(2) as [Y.Item]
      first.origin = Y.createID(1, count - 1)
      edits.push(Y.encodeStateAsUpdate(doc))
    }
    doc.on("update", (update: Uint8Array) => edits.push(update))
    for (let done = 0; done < count; done += 50) {
      doc.transact(() => {
        for (let i = 0; i < 50; i++) doc.getArray("pieces").insert(0, [0])
      })
    }
  }
  return edits
}
