/**
 * Every session has a folder in the browser's own file system for what does not
 * fit into memory. It is deleted when the session closes. If the browser ends
 * before that, `removeLeftovers` does it.
 *
 * This part is ours and MIT, and the app may load it without the engine.
 */
const top = "unitex-rtex"
const lockOf = (name: string) => `${top}/${name}`

export interface SessionFolder {
  /** Its path from the root. */
  path: string
  /** Deletes the files whose names start like this. */
  removeFiles(prefix: string): Promise<void>
  remove(): Promise<void>
}

/** Null where a page has no files of its own, as in some private windows. */
export async function openFolder(): Promise<SessionFolder | null> {
  // Not on pages that a browser does not trust.
  if (!navigator.locks || !navigator.storage?.getDirectory) return null
  const name = crypto.randomUUID()
  let end!: () => void
  const isOver = new Promise<void>((resolve) => (end = resolve))
  // Whoever clears up can see that someone still uses it, also in another tab.
  await new Promise<void>((resolve) => {
    void navigator.locks.request(lockOf(name), () => {
      resolve()
      return isOver
    })
  })
  try {
    const root = await navigator.storage.getDirectory()
    const parent = await root.getDirectoryHandle(top, { create: true })
    const folder = await parent.getDirectoryHandle(name, { create: true })
    return {
      path: `${top}/${name}`,
      async removeFiles(prefix) {
        for (const file of await namesIn(folder)) {
          if (file.startsWith(prefix)) await removeFrom(folder, file)
        }
      },
      async remove() {
        await removeFrom(parent, name)
        end()
      },
    }
  } catch {
    end()
    return null
  }
}

/** Deletes the folders that no open session uses. Safe to call at any time. */
export async function removeLeftovers(): Promise<void> {
  if (!navigator.locks || !navigator.storage?.getDirectory) return
  let parent: FileSystemDirectoryHandle
  try {
    const root = await navigator.storage.getDirectory()
    parent = await root.getDirectoryHandle(top)
  } catch {
    // There is none, or there are no files at all.
    return
  }
  for (const name of await namesIn(parent)) {
    await navigator.locks.request(
      lockOf(name),
      { ifAvailable: true },
      async (lock) => {
        if (lock) await removeFrom(parent, name)
      }
    )
  }
}

async function namesIn(folder: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = []
  for await (const name of folder.keys()) names.push(name)
  return names
}

/** A worker that was just ended can hold its files for some seconds. */
async function removeFrom(parent: FileSystemDirectoryHandle, name: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await parent.removeEntry(name, { recursive: true })
    } catch (error) {
      if ((error as Error).name === "NotFoundError") return
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  console.warn("Files of the LaTeX engine could not be deleted yet")
}

/** TypeScript has it only for workers, and this file is also for pages. */
interface FileHandle {
  read(to: Uint8Array, options: { at: number }): number
  write(from: Uint8Array, options: { at: number }): number
}

/** For the session's workers: a file in its folder. */
export async function openFile(path: string): Promise<FileHandle> {
  const names = path.split("/")
  const file = names.pop()!
  let folder = await navigator.storage.getDirectory()
  for (const name of names) folder = await folder.getDirectoryHandle(name)
  const handle = await folder.getFileHandle(file, { create: true })
  return (
    handle as unknown as { createSyncAccessHandle(): Promise<FileHandle> }
  ).createSyncAccessHandle()
}
