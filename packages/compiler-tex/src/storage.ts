// Per-worker scratch space. No compiler imports, so a shell can also sweep
// abandoned files before loading the engine.
const folder = "unitex-tex-checkpoints"
const lockName = (name: string) => folder + "/" + name

interface ScratchFile {
  read(buffer: Uint8Array, options: { at: number }): number
  write(buffer: Uint8Array, options: { at: number }): number
  truncate(length: number): void
  close(): void
}

async function directory() {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(folder, { create: true })
}

export async function cleanCheckpointFiles() {
  try {
    const dir = await directory()
    for await (const name of (
      dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
    ).keys()) {
      if (!/^worker-[a-f0-9-]{36}$/.test(name)) continue
      await navigator.locks.request(
        lockName(name),
        { ifAvailable: true },
        async (lock) => {
          if (lock) await dir.removeEntry(name).catch(() => {})
        }
      )
    }
  } catch {
    // OPFS or Web Locks may be unavailable in this browsing context.
  }
}

/** Hold the lock from before creation until after removal. If the worker
 * dies, the next sweep can acquire its lock and reclaim the file. */
export async function withCheckpointFile<T>(
  run: (file?: ScratchFile) => Promise<T>
): Promise<T> {
  await cleanCheckpointFiles()
  let entered = false
  try {
    const name = "worker-" + crypto.randomUUID()
    return await navigator.locks.request(lockName(name), async () => {
      const dir = await directory()
      const handle = await dir.getFileHandle(name, { create: true })
      try {
        const file = await (
          handle as FileSystemFileHandle & {
            createSyncAccessHandle(): Promise<ScratchFile>
          }
        ).createSyncAccessHandle()
        entered = true
        try {
          return await run(file)
        } finally {
          file.close()
        }
      } finally {
        await dir.removeEntry(name).catch(() => {})
      }
    })
  } catch (error) {
    if (entered) throw error
    return run()
  }
}
