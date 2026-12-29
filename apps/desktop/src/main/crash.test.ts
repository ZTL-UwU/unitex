import { fork } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import {
  MAX_HISTORY_BYTES,
  type ContentHash,
  type ProjectId,
  type VersionId,
} from "@unitex/project-model"
import { textsOf, textWithDeleted } from "@unitex/project-model/contract"
import { expect, test } from "vitest"
import * as Y from "yjs"

import { desktopStorage } from "../storage.ts"
import { textAfter, writtenAfter } from "./crash-edits.ts"
import { sqlite } from "./sqlite.ts"

const rounds = Number(process.env.UNITEX_CRASH_ROUNDS ?? 5)
type Confirmation = { i: number } & (
  | { op: "append" | "compact" }
  | { op: "name"; id: VersionId }
  | { op: "file"; hash: ContentHash }
)
/** So small that it is folded all the time. */
const TINY = 150

const textIn = (updates: readonly Uint8Array[]) => {
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc.getText().toString()
}

test.for([
  ["preserves every acknowledged change", MAX_HISTORY_BYTES],
  ["loses nothing while the history is folded", TINY],
] as const)(
  "SIGKILL during writes %s",
  { timeout: Math.max(10000, rounds * 2000) },
  async ([, maxHistoryBytes]) => {
    const folder = mkdtempSync(join(tmpdir(), "unitex-kill-"))
    const file = join(folder, "projects.sqlite")
    let folded = 0
    const confirmed = new Map<ProjectId, Confirmation[]>()
    try {
      for (let i = 0; i < rounds; i++) {
        const project = crypto.randomUUID() as ProjectId
        const messages: Confirmation[] = []
        confirmed.set(project, messages)
        const child = fork(
          join(import.meta.dirname, "crash-writer.ts"),
          [file, project, String(maxHistoryBytes)],
          { execArgv: [] }
        )
        let timer: NodeJS.Timeout | undefined
        child.on("message", (message: Confirmation) => {
          messages.push(message)
          // Enough to have something to fold.
          if (!timer && (maxHistoryBytes !== TINY || message.i > 20))
            timer = setTimeout(() => child.kill("SIGKILL"), Math.random() * 30)
        })
        const [, signal] = await once(child, "exit")
        expect(signal).toBe("SIGKILL")
        expect(messages.length).toBeGreaterThan(0)
        using check = new DatabaseSync(file)
        expect(
          check.prepare("PRAGMA integrity_check").get()?.integrity_check
        ).toBe("ok")
      }
      const db = sqlite(file)
      try {
        const { documents, blobs } = desktopStorage({
          storage: async (request) => db.request(request),
        })
        for (const [project, messages] of confirmed) {
          const { updates } = await documents.load(project)
          const { parts, versions, completeSince } =
            await documents.loadHistory(project)
          const text = textIn(updates)
          const last = messages.findLast(({ op }) => op === "append")!.i
          // It can have stored one more, and not said so.
          const steps = textAfter(last) === text ? last : last + 1
          expect(text).toBe(textAfter(steps))

          const texts = textsOf(parts)
          expect(Object.values(texts).at(-1)).toBe(text)
          const states = Array.from({ length: steps }, (_, i) =>
            textAfter(i + 1)
          )
          for (const text of Object.values(texts))
            expect(states).toContain(text)
          for (const { seq, name } of versions)
            expect(texts[seq]).toBe(textAfter(Number(name)))
          if (maxHistoryBytes === TINY) {
            if (completeSince > 0) folded++
          } else {
            const doc = new Y.Doc({ gc: false })
            for (const { update } of parts) Y.applyUpdate(doc, update)
            expect(textWithDeleted(doc)).toBe(writtenAfter(steps))
          }
          for (const message of messages) {
            const { i } = message
            switch (message.op) {
              case "append":
                expect(steps).toBeGreaterThanOrEqual(i)
                break
              case "compact":
                expect(states.slice(i - 1)).toContain(textIn([updates[0]!]))
                break
              case "name":
                expect(versions.map(({ id }) => id)).toContain(message.id)
                break
              case "file":
                expect((await blobs.get(message.hash))?.at(-1)).toBe(i)
                break
            }
          }
        }
        if (maxHistoryBytes === TINY) expect(folded).toBeGreaterThan(0)
      } finally {
        db.close()
      }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
)
