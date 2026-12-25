import { existsSync, renameSync } from "node:fs"
import { join } from "node:path"

import type { Input, StorageRequest } from "../messages.ts"
import { storageWorker } from "./storage.ts"

/** The database with the projects, and what a person can do if it fails. */
export function projectsFile({
  folder,
  show,
  askToSetAside,
}: {
  folder: string
  show: (file: string) => void
  askToSetAside: () => Promise<boolean>
}) {
  const file = join(folder, "projects.sqlite")
  let worker = storageWorker(folder)
  let isRepairing = false

  /** Runs `work` while nobody has the file open. */
  async function reopen(work = () => {}) {
    await worker.close()
    try {
      work()
    } finally {
      worker = storageWorker(folder)
    }
  }

  async function repair(how: Input<"repairStorage">): Promise<boolean> {
    if (how === "show") {
      show(file)
      return false
    }
    // Only for a file that really cannot be read.
    const reply = await worker.ask({ op: "projects" })
    if (!("error" in reply)) return true
    if (how === "setAside") {
      if (reply.error !== "damaged" || !(await askToSetAside())) return false
      const date = new Date().toISOString().replace(/[:.]/g, "-")
      await reopen(() => {
        // The other two belong to it: they can hold the latest edits. So they
        // go first, or a new database would find them if this breaks off.
        for (const end of ["-wal", "-shm", ""]) {
          const from = file + end
          if (!existsSync(from)) continue
          renameSync(
            from,
            join(folder, `projects-damaged-${date}.sqlite${end}`)
          )
        }
      })
    } else await reopen()
    return true
  }

  return {
    ask(request: StorageRequest) {
      // An open project tries to store its edits until it works.
      if (worker.hasDied()) worker = storageWorker(folder)
      return worker.ask(request)
    },
    close: () => worker.close(),
    async repair(how: Input<"repairStorage">): Promise<boolean> {
      if (isRepairing) return false
      isRepairing = true
      try {
        return await repair(how)
      } finally {
        isRepairing = false
      }
    },
  }
}
