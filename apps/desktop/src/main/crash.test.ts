import { fork } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import type { ContentHash, ProjectId, VersionId } from "@unitex/project-model"
import { expect, test } from "vitest"

import { desktopStorage } from "../storage.ts"
import { sqlite } from "./sqlite.ts"

const rounds = Number(process.env.UNITEX_CRASH_ROUNDS ?? 5)
type Confirmation = { i: number } & (
  | { op: "append" | "compact" }
  | { op: "version"; id: VersionId }
  | { op: "file"; hash: ContentHash }
)

test(
  "SIGKILL during writes preserves every acknowledged change",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "unitex-kill-"))
    const file = join(folder, "projects.sqlite")
    const confirmed = new Map<ProjectId, Confirmation[]>()
    try {
      for (let i = 0; i < rounds; i++) {
        const project = crypto.randomUUID() as ProjectId
        const messages: Confirmation[] = []
        confirmed.set(project, messages)
        const child = fork(
          join(import.meta.dirname, "crash-writer.ts"),
          [file, project],
          { execArgv: [] }
        )
        let timer: NodeJS.Timeout | undefined
        child.on("message", (message: Confirmation) => {
          messages.push(message)
          if (!timer)
            timer = setTimeout(() => child.kill("SIGKILL"), Math.random() * 14)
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
          const all = Buffer.concat(updates)
          expect([...all]).toEqual(
            Array.from({ length: all.length }, (_, i) => i + 1)
          )
          for (const message of messages) {
            const { i } = message
            switch (message.op) {
              case "append":
                expect(all[i - 1]).toBe(i)
                break
              case "compact":
                expect(updates[0]!.length).toBeGreaterThanOrEqual(i)
                break
              case "version":
                expect(
                  await documents.loadVersion(project, message.id)
                ).toEqual(Uint8Array.of(i))
                break
              case "file":
                expect((await blobs.get(message.hash))?.at(-1)).toBe(i)
                break
            }
          }
        }
      } finally {
        db.close()
      }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  },
  Math.max(10000, rounds * 2000)
)
