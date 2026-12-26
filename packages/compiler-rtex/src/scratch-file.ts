import { memoryFile, withOverflow, type ScratchFile } from "./scratch.ts"
import { openFile } from "./storage.ts"
import { StorageFull } from "./store.ts"

/** How much a file may take in bytes, so that the projects keep some space too. */
export async function shareOfSpace(part: number): Promise<number> {
  const nothing: StorageEstimate = {}
  const { quota = 0, usage = 0 } = await navigator.storage
    .estimate()
    .catch(() => nothing)
  return Math.max(0, quota - usage) * part
}

/**
 * A file in the browser's storage, or in memory if `path` is null. It goes on in
 * memory after `room` bytes, and when the browser has less than that. A browser
 * without any space cannot even open one.
 */
export async function scratchFile(
  path: string | null,
  room: number,
  open = openFile
): Promise<ScratchFile> {
  if (path === null) return memoryFile()
  let file: Awaited<ReturnType<typeof openFile>>
  try {
    file = await open(path)
  } catch (error) {
    console.warn("The LaTeX engine works without the browser's storage", error)
    return memoryFile()
  }
  return withOverflow({
    read: (at, to) => void file.read(to, { at }),
    write(at, from) {
      let count = 0
      try {
        if (at + from.length <= room) count = file.write(from, { at })
      } catch (error) {
        const { name } = error as DOMException
        if (name !== "QuotaExceededError") throw error
      }
      if (count < from.length) throw new StorageFull("No space left")
    },
  })
}
